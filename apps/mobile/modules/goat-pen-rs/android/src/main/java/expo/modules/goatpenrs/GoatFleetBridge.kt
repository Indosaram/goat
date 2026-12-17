package expo.modules.goatpenrs

import expo.modules.goatpenrs.core.FleetProjectorHandle

/**
 * Exposes Rust's synchronous [FleetProjectorHandle] to [GoatPenRsModule], bounded per subscription
 * scope so unchanged fleet heartbeats can be filtered before crossing into JS.
 *
 * iOS twin: `ios/GoatFleetBridge.swift`.
 */
internal class GoatFleetBridge {
  private val maxScopes = 64
  private val handles = LinkedHashMap<String, FleetProjectorHandle>()

  @Synchronized
  private fun projector(scopeId: String, create: Boolean): FleetProjectorHandle? {
    handles[scopeId]?.let { return it }
    if (!create) return null
    while (handles.size >= maxScopes) {
      val oldest = handles.entries.iterator().next()
      handles.remove(oldest.key)
      oldest.value.close()
    }
    return FleetProjectorHandle().also { handles[scopeId] = it }
  }

  fun applyFleetFrame(scopeId: String, frameJson: String): Map<String, Any?> {
    if (scopeId.isEmpty()) {
      return mapOf(
        "handled" to false,
        "suppressed" to false,
        "changedCount" to 0.0,
        "totalMachines" to 0.0,
      )
    }
    val handle = projector(scopeId, create = true) ?: return mapOf(
      "handled" to false,
      "suppressed" to false,
      "changedCount" to 0.0,
      "totalMachines" to 0.0,
    )
    val outcome = handle.applyFrameJson(frameJson)
    val result = linkedMapOf<String, Any?>(
      "handled" to outcome.handled,
      "suppressed" to outcome.suppressed,
      "changedCount" to outcome.changedCount.toDouble(),
      "totalMachines" to outcome.totalMachines.toDouble(),
    )
    outcome.filteredJson?.let { result["filteredJson"] = it }
    return result
  }

  @Synchronized
  fun resetFleet(scopeId: String): Boolean {
    val handle = handles.remove(scopeId) ?: return false
    handle.reset()
    handle.close()
    return true
  }

  fun fleetStats(scopeId: String): Map<String, Double>? {
    val handle = projector(scopeId, create = false) ?: return null
    val stats = handle.stats()
    return mapOf(
      "framesIn" to stats.framesIn.toDouble(),
      "framesSuppressed" to stats.framesSuppressed.toDouble(),
      "machinesTracked" to stats.machinesTracked.toDouble(),
      "dirtyEmitted" to stats.dirtyEmitted.toDouble(),
    )
  }

  @Synchronized
  fun destroy() {
    val all = handles.values.toList()
    handles.clear()
    for (handle in all) {
      handle.reset()
      handle.close()
    }
  }
}
