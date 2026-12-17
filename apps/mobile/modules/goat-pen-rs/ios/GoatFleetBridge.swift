import Foundation

/// Exposes Rust's synchronous `FleetProjectorHandle` (`crates/goat2-client-ffi`) to Expo's `GoatPenRsModule`,
/// bounded per subscription scope so unchanged fleet heartbeats can be filtered before crossing into JS.
final class GoatFleetBridge: @unchecked Sendable {
  private let maxScopes = 64
  private let lock = NSLock()
  private var handles: [String: FleetProjectorHandle] = [:]
  private var order: [String] = []

  private func projectorLocked(scopeId: String, create: Bool) -> FleetProjectorHandle? {
    if let existing = handles[scopeId] {
      return existing
    }
    guard create else { return nil }
    while order.count >= maxScopes {
      let oldest = order.removeFirst()
      handles.removeValue(forKey: oldest)
    }
    let created = FleetProjectorHandle()
    handles[scopeId] = created
    order.append(scopeId)
    return created
  }

  func applyFleetFrame(scopeId: String, frameJson: String) -> [String: Any] {
    guard !scopeId.isEmpty else {
      return [
        "handled": false,
        "suppressed": false,
        "changedCount": 0.0,
        "totalMachines": 0.0,
      ]
    }
    lock.lock()
    let handle = projectorLocked(scopeId: scopeId, create: true)
    lock.unlock()
    guard let handle else {
      return [
        "handled": false,
        "suppressed": false,
        "changedCount": 0.0,
        "totalMachines": 0.0,
      ]
    }
    let outcome = handle.applyFrameJson(frameJson: frameJson)
    var dict: [String: Any] = [
      "handled": outcome.handled,
      "suppressed": outcome.suppressed,
      "changedCount": Double(outcome.changedCount),
      "totalMachines": Double(outcome.totalMachines),
    ]
    if let filtered = outcome.filteredJson {
      dict["filteredJson"] = filtered
    }
    return dict
  }

  func resetFleet(scopeId: String) -> Bool {
    lock.lock()
    let handle = handles.removeValue(forKey: scopeId)
    if handle != nil {
      order.removeAll { $0 == scopeId }
    }
    lock.unlock()
    handle?.reset()
    return handle != nil
  }

  func fleetStats(scopeId: String) -> [String: Double]? {
    lock.lock()
    let handle = handles[scopeId]
    lock.unlock()
    guard let handle else { return nil }
    let stats = handle.stats()
    return [
      "framesIn": Double(stats.framesIn),
      "framesSuppressed": Double(stats.framesSuppressed),
      "machinesTracked": Double(stats.machinesTracked),
      "dirtyEmitted": Double(stats.dirtyEmitted),
    ]
  }

  func destroy() {
    lock.lock()
    let all = Array(handles.values)
    handles.removeAll()
    order.removeAll()
    lock.unlock()
    for handle in all {
      handle.reset()
    }
  }
}
