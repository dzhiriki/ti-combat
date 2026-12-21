import {
  type Ability,
  type AbilityCallContext,
  enforceFleetPool,
} from '@/combat'
import { declareParam } from '@/combat/abilities-engine/declare-param'
import type { UnitList } from '@/types'

type Params = {
  fleetPool: number
  shipPriority: UnitList
}

declare global {
  interface AbilityConfigMap {
    FLEET_POOL: Params
  }
}

export const fleetPool: Ability<Params> = {
  key: 'FLEET_POOL',
  name: 'Enforce Fleet Pool',
  context: 'SPACE',
  params: {
    isEnabled: false,
    uses: Infinity,
    fleetPool: 8,
    shipPriority: declareParam<UnitList>({
      scope: 'type',
      default: [],
      source: 'SHIPS',
      side: 'own',
      sort: 'worth-desc',
      filter: {
        combatMode: 'SPACE',
      },
    }),
  },
  headerUI: 'isEnabled',
  invoke: [
    {
      timing: 'PREPARE',
      call: checkFleetPool,
    },
    {
      timing: 'CLEANUP',
      context: ['SPACE_COMBAT', 'SPACE_CANNON_OFFENSE'],
      call: checkFleetPool,
    },
  ],
  uiConfig: ctx => [
    {
      key: 'fleetPool',
      label: 'Fleet Pool',
      type: 'number',
      min: 1,
      max: 20,
    },
    {
      key: 'shipPriority',
      label: 'Ship Keep Priority',
      type: 'unit-list',
      mode: 'order',
      items: ctx.api.own.getUnitVariantsOptions('shipPriority'),
    },
  ],
}

function checkFleetPool(ctx: AbilityCallContext) {
  // With both limits enabled, CAPACITY resolves them together in order.
  if (!ctx.api.own.getAbilityConfig('CAPACITY')?.isEnabled) {
    enforceFleetPool(ctx.api.own)
  }
}
