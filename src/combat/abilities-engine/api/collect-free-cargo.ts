import { UNIT_TYPES } from '@/constants/units'
import type { UnitBaseType } from '@/types'

import type { SideApi } from './ability-api'

/** Allowances stack across the system, including docks on other surfaces.
 *  Only living providers contribute, so an unlimited allowance never
 *  multiplies Infinity by a zero count. */
export function collectFreeCargo(api: SideApi) {
  const free = new Map<UnitBaseType, number>()
  for (const type of api.system.getUnitTypes()) {
    const grants = api.getUnitStats(type)?.FREE_CARGO
    if (!grants) continue
    const count = api.system.countUnits(type, { includeVariants: true })
    for (const cargo of UNIT_TYPES) {
      const allowance = grants[cargo]
      if (allowance) free.set(cargo, (free.get(cargo) ?? 0) + allowance * count)
    }
  }
  return free
}
