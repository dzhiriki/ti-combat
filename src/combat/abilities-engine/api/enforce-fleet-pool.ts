import type { SideApi } from './ability-api'
import { getCapacityUsage } from './get-capacity-usage'

/** Enforce the fleet limit at setup and after ship placement. */
export function enforceFleetPool(api: SideApi): void {
  const config = api.getAbilityConfig('FLEET_POOL')
  if (!config?.isEnabled || api.getCombatMode() !== 'SPACE') return

  const { fleet, fleetUsed } = getCapacityUsage(api)
  let excess = fleetUsed - config.fleetPool
  for (const ship of fleet) {
    if (excess <= 0) break
    if (!ship.count || !ship.cost) continue
    const amount = Math.min(ship.count, Math.ceil(excess / ship.cost))
    const units = api.surface.getUnits(ship.type, { includeVariants: true })
    api.removeUnits(units.slice(0, amount))
    excess -= amount * ship.cost
  }
}
