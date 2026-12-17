import Foundation
#if canImport(GoatNativeControls)
import GoatNativeControls
#endif

/// Synchronous native inbound frame pipeline for Rust Pen sockets:
/// 1. Suppresses unchanged `fleet_delta` heartbeat chatter and filters partial multi-machine deltas
///    in Rust (`FleetProjectorHandle`, scoped per `(socketId, generation)`).
/// 2. Coalesces inbound JS-bound text frames in Rust (`FrameBatcherHandle`, idle-first 0 ms fast path,
///    8 ms / 64 frames / 256 KiB burst window, immediate FIFO barrier flush) and emits batched
///    `"onPenSocketMessages"` events.
/// 3. Participates in `NativeSuspension` so entering background immediately flushes pending batches
///    and cancels any pending timer before iOS suspends the process.
///
/// No Expo import: compiled directly by `scripts/generate-bindings.sh --check` in the Swift 6 smoke test.
public final class GoatPenFramePipeline: SuspensionParticipant, @unchecked Sendable {
  public typealias BatchEmitter = @Sendable (_ socketId: String, _ generation: UInt64, _ frames: [String]) -> Void

  private static let maxProjectors = 64

  private let queue = DispatchQueue(label: "goat.pen-rs.frame-pipeline", qos: .userInitiated)
  private let batcher: FrameBatcherHandle
  private let nowMs: @Sendable () -> UInt64
  private let emitBatch: BatchEmitter
  private weak var suspension: NativeSuspension?

  // All mutable state below is owned exclusively by `queue`.
  private var fleetProjectors: [String: FleetProjectorHandle] = [:]
  private var projectorOrder: [String] = []
  private var pendingFlushItem: DispatchWorkItem?
  private var scheduledDeadlineMs: UInt64?
  private var fleetFramesSuppressed: UInt64 = 0
  private var destroyed = false

  public init(
    config: FfiBatcherConfig = defaultFrameBatcherConfig(),
    nowMs: @escaping @Sendable () -> UInt64 = { DispatchTime.now().uptimeNanoseconds / 1_000_000 },
    suspension: NativeSuspension? = .shared,
    emitBatch: @escaping BatchEmitter
  ) {
    self.batcher = FrameBatcherHandle(config: config)
    self.nowMs = nowMs
    self.emitBatch = emitBatch
    self.suspension = suspension
    suspension?.register(self)
  }

  /// Processes one text frame destined for JS on `(socketId, generation)`, preserving FIFO order.
  public func enqueueText(socketId: String, generation: UInt64, text: String) {
    queue.sync {
      guard !destroyed else { return }
      let outbound: String
      if text.contains("\"fleet_delta\"") || text.contains("\"fleet_summary\"") {
        let projector = projectorOnQueue(key: Self.projectorKey(socketId: socketId, generation: generation))
        let outcome = projector.applyFrameJson(frameJson: text)
        if outcome.handled && outcome.suppressed {
          fleetFramesSuppressed &+= 1
          return
        }
        outbound = outcome.filteredJson ?? text
      } else {
        outbound = text
      }
      let now = nowMs()
      let batches = batcher.pushFrame(socketId: socketId, generation: generation, text: outbound, nowMs: now)
      syncTimerOnQueue(now: now)
      for batch in batches where !batch.frames.isEmpty {
        emitBatch(batch.socketId, batch.generation, batch.frames)
      }
    }
  }

  /// Flushes any buffered tail frames for `(socketId, generation)` and runs `onClosed` strictly AFTER
  /// those frames are emitted so `onPenSocketClose` can never overtake buffered data.
  public func finishSocket(socketId: String, generation: UInt64, onClosed: () -> Void) {
    queue.sync {
      let key = Self.projectorKey(socketId: socketId, generation: generation)
      if fleetProjectors.removeValue(forKey: key) != nil {
        projectorOrder.removeAll { $0 == key }
      }
      if !destroyed, let tail = batcher.finishSocket(socketId: socketId, generation: generation), !tail.frames.isEmpty {
        emitBatch(tail.socketId, tail.generation, tail.frames)
      } else if destroyed {
        batcher.dropSocket(socketId: socketId, generation: generation)
      }
      syncTimerOnQueue(now: nowMs())
      onClosed()
    }
  }

  /// Immediately drains every pending batch and cancels the flush timer (used on background quiesce and tests).
  public func flushAllNow() {
    queue.sync {
      flushAllOnQueue()
    }
  }

  public func stats() -> [String: Double] {
    queue.sync {
      let s = batcher.stats()
      return [
        "framesIn": Double(s.framesIn),
        "batchesOut": Double(s.batchesOut),
        "barrierFlushes": Double(s.barrierFlushes),
        "sizeFlushes": Double(s.sizeFlushes),
        "windowFlushes": Double(s.windowFlushes),
        "fleetFramesSuppressed": Double(fleetFramesSuppressed),
      ]
    }
  }

  public func destroy() {
    suspension?.unregister(self)
    queue.sync {
      destroyed = true
      cancelTimerOnQueue()
      fleetProjectors.removeAll()
      projectorOrder.removeAll()
      _ = batcher.flushAll()
    }
  }

  // MARK: SuspensionParticipant

  public func willResignActive() {
    // Keep foreground interactive cadence; flush only on actual background entry.
  }

  public func didEnterBackground() {
    queue.sync {
      flushAllOnQueue()
    }
  }

  public func backgroundTimeExpiring() {
    queue.sync {
      flushAllOnQueue()
    }
  }

  public func willEnterForeground() {}

  public func didBecomeActive() {}

  public var isQuiescent: Bool {
    queue.sync {
      pendingFlushItem == nil && batcher.nextDeadlineMs() == nil
    }
  }

  // MARK: Queue-private helpers

  private static func projectorKey(socketId: String, generation: UInt64) -> String {
    "\(socketId)#\(generation)"
  }

  private func projectorOnQueue(key: String) -> FleetProjectorHandle {
    if let existing = fleetProjectors[key] {
      return existing
    }
    while projectorOrder.count >= Self.maxProjectors {
      let oldest = projectorOrder.removeFirst()
      fleetProjectors.removeValue(forKey: oldest)
    }
    let created = FleetProjectorHandle()
    fleetProjectors[key] = created
    projectorOrder.append(key)
    return created
  }

  private func flushAllOnQueue() {
    cancelTimerOnQueue()
    guard !destroyed else { return }
    let batches = batcher.flushAll()
    for batch in batches where !batch.frames.isEmpty {
      emitBatch(batch.socketId, batch.generation, batch.frames)
    }
  }

  private func cancelTimerOnQueue() {
    pendingFlushItem?.cancel()
    pendingFlushItem = nil
    scheduledDeadlineMs = nil
  }

  private func syncTimerOnQueue(now: UInt64) {
    guard !destroyed else {
      cancelTimerOnQueue()
      return
    }
    guard let deadline = batcher.nextDeadlineMs() else {
      cancelTimerOnQueue()
      return
    }
    if scheduledDeadlineMs == deadline && pendingFlushItem != nil {
      return
    }
    cancelTimerOnQueue()
    scheduledDeadlineMs = deadline
    let delayMs = deadline > now ? (deadline - now) : 1
    let item = DispatchWorkItem { [weak self] in
      self?.onTimerFiredOnQueue()
    }
    pendingFlushItem = item
    queue.asyncAfter(deadline: .now() + .milliseconds(Int(min(delayMs, UInt64(Int.max)))), execute: item)
  }

  private func onTimerFiredOnQueue() {
    pendingFlushItem = nil
    scheduledDeadlineMs = nil
    guard !destroyed else { return }
    let now = nowMs()
    let due = batcher.flushDue(nowMs: now)
    for batch in due where !batch.frames.isEmpty {
      emitBatch(batch.socketId, batch.generation, batch.frames)
    }
    syncTimerOnQueue(now: now)
  }
}
