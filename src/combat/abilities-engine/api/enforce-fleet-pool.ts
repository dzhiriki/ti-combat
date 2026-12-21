import type { SideApi } from './ability-api'
import { getCapacityUsage } from './get-capacity-usage'

/** Recount after each removal batch, since losing a carrier can put more
 *  units over the limit. Return the final counts for cargo removal. */
export function enforceFleetPool(api: SideApi, duringCombat = false) {
  const config = api.getAbilityConfig('FLEET_POOL')
  if (!config?.isEnabled || api.getCombatMode() !== 'SPACE') return

  let usage = getCapacityUsage(api, { duringCombat })
  while (usage.fleetUsed > config.fleetPool) {
    const ship = usage.fleet.find(entry => entry.count > 0 && entry.cost > 0)
    if (!ship) break
    const excess = usage.fleetUsed - config.fleetPool
    const amount = Math.min(ship.count, Math.ceil(excess / ship.cost))
    const units = api.surface.getUnits(ship.type, { includeVariants: true })
    api.removeUnits(units.slice(0, amount))
    usage = getCapacityUsage(api, { duringCombat })
  }
  return usage
}
