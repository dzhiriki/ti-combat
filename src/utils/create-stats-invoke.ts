import type { AbilityInvoke } from '@/combat'
import { rollableUnitStats } from '@/combat/utils/resolve-unit-stats'
import type { DiceGroup, UnitBaseType, UnitStats } from '@/types'

export type StatsInvoke = Extract<
  AbilityInvoke<unknown>,
  { timing: 'PREPARE' }
> & {
  readonly kind: 'stats'
  readonly unitType: UnitBaseType
  readonly stats: Readonly<UnitStats<DiceGroup>>
}

/** Apply a native stat block without consuming the ability's active uses.
 *  Expose the printed rolls to copying abilities and apply the full
 *  stat block so later changes can supply a missing hit value. */
export function createStatsInvoke(
  unitType: UnitBaseType,
  stats: Readonly<UnitStats>,
): StatsInvoke {
  return {
    kind: 'stats',
    unitType,
    stats: rollableUnitStats(stats),
    timing: 'PREPARE',
    system: true,
    call: ctx => {
      ctx.api.own.modifyUnitType(unitType, stats)
    },
  }
}
