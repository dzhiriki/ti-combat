import { z } from 'zod/mini'

import {
  type Ability,
  type AbilityCallContext,
  enforceFleetPool,
  getCapacityUsage,
} from '@/combat'
import { parseUnitLocator } from '@/combat/utils/parse-unit-locator'
import { UNIT_TYPES } from '@/constants/units'
import type { UnitList, UnitType } from '@/types'
import { UnitListSchema } from '@/types'

type Params = {
  removePriority: UnitList<never, UnitType>
}

declare global {
  interface AbilityConfigMap {
    CAPACITY: Params
  }
}

export const capacity: Ability<Params> = {
  key: 'CAPACITY',
  name: 'Enforce Capacity',
  context: 'SPACE',
  paramsSchema: z.object({
    removePriority: UnitListSchema,
  }),
  params: {
    isEnabled: false,
    uses: Infinity,
    removePriority: [['FIGHTER'], ['INFANTRY'], ['MECH']] as UnitList<
      never,
      UnitType
    >,
  },
  headerUI: 'isEnabled',
  invoke: [
    {
      timing: 'PREPARE',
      call: (ctx, params) => {
        enforceCapacity(ctx, ctx.utils.getFlat(params.removePriority))
      },
    },
    {
      timing: 'CLEANUP',
      context: ['SPACE_COMBAT', 'SPACE_CANNON_OFFENSE'],
      call: (ctx, params) => {
        enforceCapacity(ctx, ctx.utils.getFlat(params.removePriority))
      },
    },
  ],
  uiConfig: ctx => {
    const carriedBaseTypes = UNIT_TYPES.filter(t => {
      const stats = ctx.api.own.getUnitStats(t)
      return stats?.CAPACITY_COST != null
    })

    return [
      {
        key: 'removePriority',
        label: 'Removal Priority',
        type: 'unit-list',
        mode: 'order',
        items: ctx.api.own.getUnitVariantsOptions({
          include: carriedBaseTypes,
          includeNonParticipating: true,
        }),
      },
    ]
  },
}

function enforceCapacity(
  ctx: AbilityCallContext,
  removePriority: UnitType[],
): void {
  const api = ctx.api.own
  // Fleet removals can take away a transport. Resolve those first.
  const { capacity, used, cargo } =
    enforceFleetPool(api) ?? getCapacityUsage(api)
  let excess = used - capacity
  // Even zero-cost cargo (Aerie Sentinels) needs a capacity provider.
  if (capacity > 0 && excess <= 0) return

  const remove = (type: UnitType, includeVariants: boolean) => {
    const entry = cargo.get(parseUnitLocator(type).baseType)
    if (!entry?.count || (capacity > 0 && !entry.cost)) return
    const amount =
      capacity === 0
        ? entry.count
        : Math.min(entry.count, Math.ceil(excess / entry.cost))
    const units = api.surface
      .getUnits(type, { includeVariants })
      .slice(0, amount)
    if (!units.length) return
    api.removeUnits(units)
    entry.count -= units.length
    excess -= units.length * entry.cost
  }

  for (const type of removePriority) {
    remove(type, false)
    if (capacity > 0 && excess <= 0) return
  }
  // A variant created during combat may be absent from the setup list.
  for (const type of cargo.keys()) {
    remove(type, true)
    if (capacity > 0 && excess <= 0) return
  }
}
