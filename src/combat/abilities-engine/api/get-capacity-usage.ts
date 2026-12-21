import { parseUnitLocator } from '@/combat/utils/parse-unit-locator'
import type { UnitBaseType } from '@/types'

import type { SideApi } from './ability-api'
import { collectFreeCargo } from './collect-free-cargo'

interface UnitCost {
  count: number
  cost: number
}

interface FleetEntry extends UnitCost {
  type: UnitBaseType
  capacityCost: number
}

/** Both limits apply to units physically in space, including nonparticipants.
 *  Cargo without a fleet pool option gets first claim on ship capacity. */
export function getCapacityUsage(api: SideApi, { duringCombat = false } = {}) {
  const free = duringCombat ? undefined : collectFreeCargo(api)
  const cargo = new Map<UnitBaseType, UnitCost>()
  const fleet: FleetEntry[] = []
  let capacity = 0
  let used = 0
  for (const type of api.surface.getUnitTypes()) {
    const stats = api.getUnitStats(type)
    if (!stats) continue
    // No transport limits apply until combat ends. New ships still cost supply.
    if (duringCombat && stats.CAPACITY_COST != null) continue
    const units = api.surface.countUnits(type, { includeVariants: true })
    const count = Math.max(0, units - (free?.get(type) ?? 0))
    if (stats.CAPACITY_COST == null) capacity += (stats.CAPACITY ?? 0) * units
    if (!count) continue
    if (stats.FLEET_POOL_COST != null) {
      fleet.push({
        type,
        count,
        cost: stats.FLEET_POOL_COST,
        capacityCost: stats.CAPACITY_COST ?? 0,
      })
    } else if (stats.CAPACITY_COST != null) {
      cargo.set(type, { count, cost: stats.CAPACITY_COST })
      used += stats.CAPACITY_COST * count
    }
  }
  // Remove unlisted ships first, then the lowest keep priority. Allocate
  // spare capacity in the opposite order when several types can use it.
  const priority = api.getAbilityConfig('FLEET_POOL')?.shipPriority
  if (priority?.length && fleet.length > 1) {
    const order = priority
      .map(([type]) => parseUnitLocator(type).baseType)
      .reverse()
    fleet.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type))
  }
  let fleetUsed = 0
  for (let i = fleet.length - 1; i >= 0; i--) {
    const ship = fleet[i]
    if (ship.capacityCost > 0 && capacity > used) {
      const carried = Math.min(
        ship.count,
        Math.floor((capacity - used) / ship.capacityCost),
      )
      used += carried * ship.capacityCost
      ship.count -= carried
    }
    fleetUsed += ship.count * ship.cost
  }
  return { capacity, used, cargo, fleet, fleetUsed }
}
