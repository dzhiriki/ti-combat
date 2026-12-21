import { beforeEach, describe, expect, it } from 'vitest'

import {
  createDefaultSurfaces,
  DEFAULT_PLANET_ID,
  SPACE_SURFACE_ID,
  type SurfaceId,
  type UnitId,
  type UnitIdList,
} from '@/types'

import { CombatSideState } from '../../combat-side-state/combat-side-state'
import {
  buildCombatDiceRollGroup,
  CombatState,
} from '../../combat-state/combat-state'
import type {
  CombatStateData,
  DiceRollContext,
  PhaseStep,
  SideStateData,
  UnitStatsEntry,
} from '../../combat-state/types'
import { isDiceRollContext } from '../../combat-state/types'
import type { Ability } from '../types'
import { AbilityContext } from './ability-api'

function makeSide(): SideStateData {
  return {
    faction: 'FEDERATION_OF_SOL',
    participatingUnits: '' as UnitIdList,
    nonParticipatingUnits: '' as UnitIdList,

    unitSurface: {},
    unitType: {},
    unitState: {},
    unitStats: {} as SideStateData['unitStats'],
    abilities: {},
    liveAbilities: {},
  }
}

function makeCombatState(): CombatState {
  const data: CombatStateData = {
    attacker: makeSide(),
    defender: makeSide(),
    combatMode: 'SPACE',
    surfaces: createDefaultSurfaces(),
    activeSurfaceId: SPACE_SURFACE_ID,
  }
  return CombatState.fromDataStandalone(data)
}

function makeAbility(key = 'TEST_ABILITY'): Ability {
  return {
    key,
    name: 'Test Ability',
    params: { isEnabled: true, uses: Infinity },
    invoke: [],
  }
}

/** Push a dice-roll group on top of pendingSteps so `currentGroupData`
 *  returns a `DiceRollContext`. */
function pushDiceRollGroup(cs: CombatState): DiceRollContext {
  cs.pendingSteps.push(buildCombatDiceRollGroup({ phase: ['SPACE_COMBAT'] }))
  const ctx = cs.currentGroupData
  if (!isDiceRollContext(ctx)) throw new Error('expected DiceRollContext')
  return ctx
}

function withAbility(
  cs: CombatState,
  side: 'attacker' | 'defender' = 'attacker',
) {
  // AbilityContext owns the ability; `ctx.api.own` is the SideApi bound to
  // `side`. (`opponent` is the other side regardless of which we pass in.)
  const ctx = new AbilityContext(side, cs.params)
  const ability = makeAbility()
  ctx.upgradeForCall(ability)
  return { ctx, api: ctx.api.own, ability }
}

describe('SideApi unit query scopes', () => {
  it('hides only bonus dice without a hit value and preserves the stored stats', () => {
    const cs = makeCombatState()
    const side = cs.data.attacker
    const id = 'a' as UnitId
    side.unitType[id] = 'CRUISER'
    side.participatingUnits = `${id}` as UnitIdList
    side.unitStats.CRUISER = {
      COMBAT: [6, 0, 1],
      UNIT_ABILITIES: {
        AFB: [undefined, 0, 1],
        BOMBARDMENT: [6, 0, 1],
        SUSTAIN_DAMAGE: true,
      },
    }
    const { api } = withAbility(cs)
    for (const key of [id, 'CRUISER']) {
      const stats = api.getUnitStats(key)
      expect(stats?.COMBAT).toEqual([6, 0, 1])
      expect(stats?.UNIT_ABILITIES?.BOMBARDMENT).toEqual([6, 0, 1])
      expect(stats?.UNIT_ABILITIES?.SUSTAIN_DAMAGE).toBe(true)
      expect(stats?.UNIT_ABILITIES?.AFB).toBeUndefined()
    }
    expect(side.unitStats.CRUISER).toHaveProperty('UNIT_ABILITIES.AFB', [
      undefined,
      0,
      1,
    ])
    expect(CombatSideState.collectDice(cs.data, 'attacker', 'COMBAT')).toEqual({
      CRUISER: [[1, 6, 1]],
    })
  })

  it('separates units in the system, on the active surface, and participating', () => {
    const cs = makeCombatState()
    const cruiserId = 'a' as UnitId
    const infantryId = 'b' as UnitId
    const pdsId = 'c' as UnitId
    const mechId = 'd' as UnitId
    const destroyerId = 'e' as UnitId
    const secondPlanetId = 'planet-2' as SurfaceId
    const side = cs.data.attacker

    side.participatingUnits = `${cruiserId}${infantryId}` as UnitIdList
    side.nonParticipatingUnits = `${pdsId}${mechId}${destroyerId}` as UnitIdList
    side.unitSurface = {
      [cruiserId]: SPACE_SURFACE_ID,
      [infantryId]: DEFAULT_PLANET_ID,
      [pdsId]: DEFAULT_PLANET_ID,
      [mechId]: secondPlanetId,
      [destroyerId]: SPACE_SURFACE_ID,
    }
    side.unitType = {
      [cruiserId]: 'CRUISER',
      [infantryId]: 'INFANTRY',
      [pdsId]: 'PDS',
      [mechId]: 'MECH',
      [destroyerId]: 'DESTROYER',
    }
    cs.data.activeSurfaceId = DEFAULT_PLANET_ID

    const { api } = withAbility(cs)
    const exact = { includeVariants: false }

    expect(api.surface.getUnits('PDS', exact)).toEqual([pdsId])
    expect(api.surface.countUnits(undefined, exact)).toBe(2)
    expect(api.surface.hasUnitType('CRUISER', exact)).toBe(false)
    expect(api.surface.getUnitTypes()).toEqual(['INFANTRY', 'PDS'])
    expect(api.surface.findUnitByPriority(['PDS', 'INFANTRY'], exact)).toBe(
      pdsId,
    )

    expect(api.participating.getUnits('CRUISER', exact)).toEqual([cruiserId])
    expect(api.participating.countUnits(undefined, exact)).toBe(2)
    expect(api.participating.hasUnitType('PDS', exact)).toBe(false)
    expect(api.participating.getUnitTypes()).toEqual(['CRUISER', 'INFANTRY'])
    expect(
      api.participating.findUnitByPriority(['PDS', 'INFANTRY'], exact),
    ).toBe(infantryId)

    expect(api.getAssignHitsTargets(1)).toEqual([infantryId])
    expect(side.participatingUnits).toBe(`${cruiserId}${infantryId}`)

    expect(api.system.getUnits('CRUISER', exact)).toEqual([cruiserId])
    expect(api.system.getUnits('PDS', exact)).toEqual([pdsId])
    expect(api.system.getUnits('MECH', exact)).toEqual([mechId])
    expect(api.system.getUnits('DESTROYER', exact)).toEqual([destroyerId])
    expect(api.system.countUnits(undefined, exact)).toBe(5)
    expect(api.system.hasUnitType('CRUISER', exact)).toBe(true)
    expect(api.system.getUnitTypes()).toEqual([
      'CRUISER',
      'INFANTRY',
      'PDS',
      'MECH',
      'DESTROYER',
    ])
    expect(api.system.findUnitByPriority(['PDS', 'INFANTRY'], exact)).toBe(
      pdsId,
    )

    cs.data.activeSurfaceId = SPACE_SURFACE_ID
    expect(api.surface.getUnits('CRUISER', exact)).toEqual([cruiserId])
    expect(api.surface.getUnits('DESTROYER', exact)).toEqual([destroyerId])
    expect(api.surface.countUnits(undefined, exact)).toBe(2)
    expect(api.participating.hasUnitType('DESTROYER', exact)).toBe(false)
    expect(api.system.countUnits(undefined, exact)).toBe(5)

    api.removeUnits(pdsId)
    expect(api.system.countUnits(undefined, exact)).toBe(4)
    expect(api.system.hasUnitType('PDS', exact)).toBe(false)
  })
})

describe('SideApi unit ability restriction scopes', () => {
  it.each([
    ['setUnitAbilityLost', 'removeUnitAbilityLost'],
    ['setUnitAbilityCannotBeUsed', 'removeUnitAbilityCannotBeUsed'],
  ] as const)(
    '%s only invalidates restrictions sourced by the affected side',
    (set, remove) => {
      const cs = makeCombatState()
      const attacker = withAbility(cs, 'attacker').ctx.api
      const defender = withAbility(cs, 'defender').ctx.api
      const blocked = () =>
        (['attacker', 'defender'] as const).map(side =>
          CombatSideState.isAbilityBlocked(cs.data, side, 'BOMBARDMENT'),
        )

      attacker.opponent.setUnitAbilityCannotBeUsed(
        'BOMBARDMENT',
        'PLANETARY_SHIELD',
      )
      defender.opponent.setUnitAbilityCannotBeUsed(
        'BOMBARDMENT',
        'PLANETARY_SHIELD',
      )
      expect(blocked()).toEqual([true, true])

      attacker.opponent[set]('PLANETARY_SHIELD', 'DISABLE_PLANETARY_SHIELD')
      expect(blocked()).toEqual([false, true])

      attacker.opponent[remove]('PLANETARY_SHIELD', 'DISABLE_PLANETARY_SHIELD')
      expect(blocked()).toEqual([true, true])

      defender.opponent[set]('PLANETARY_SHIELD', 'DISABLE_PLANETARY_SHIELD')
      expect(blocked()).toEqual([true, false])
    },
  )

  it('keeps same-key restrictions from different source sides distinct', () => {
    const cs = makeCombatState()
    const attacker = withAbility(cs, 'attacker').ctx.api
    const defender = withAbility(cs, 'defender').ctx.api
    const blocked = () =>
      CombatSideState.isAbilityBlocked(cs.data, 'attacker', 'BOMBARDMENT')

    attacker.own.setUnitAbilityCannotBeUsed('BOMBARDMENT', 'PLANETARY_SHIELD')
    defender.opponent.setUnitAbilityCannotBeUsed(
      'BOMBARDMENT',
      'PLANETARY_SHIELD',
    )
    attacker.own.setUnitAbilityLost('PLANETARY_SHIELD', 'DISABLE')
    // The attacker's own shield no longer blocks, but the defender's does.
    expect(blocked()).toBe(true)

    // Removal remains reason-based, including external effects whose
    // cleanup runs on a different side than their application (Quietus).
    defender.opponent.removeUnitAbilityCannotBeUsed(
      'BOMBARDMENT',
      'PLANETARY_SHIELD',
    )
    expect(blocked()).toBe(false)
  })

  it('applies scoped restrictions only to units on their surface and omitted scopes globally', () => {
    const cs = makeCombatState()
    const spacePds = 'a' as UnitId
    const planetPds = 'b' as UnitId
    const side = cs.data.attacker
    side.nonParticipatingUnits = `${spacePds}${planetPds}` as UnitIdList
    side.unitSurface = {
      [spacePds]: SPACE_SURFACE_ID,
      [planetPds]: DEFAULT_PLANET_ID,
    }
    side.unitType = { [spacePds]: 'PDS', [planetPds]: 'PDS' }

    const { api } = withAbility(cs)
    api.setUnitAbilityCannotBeUsed(
      'SPACE_CANNON',
      'SPACE_ONLY',
      'STRUCTURES',
      SPACE_SURFACE_ID,
    )

    expect(api.isUnitAbilityCannotBeUsed('SPACE_CANNON', spacePds)).toBe(true)
    expect(api.isUnitAbilityCannotBeUsed('SPACE_CANNON', planetPds)).toBe(false)

    CombatSideState.moveUnits(side, [planetPds], SPACE_SURFACE_ID)
    expect(api.isUnitAbilityCannotBeUsed('SPACE_CANNON', planetPds)).toBe(true)

    api.setUnitAbilityLost('PLANETARY_SHIELD', 'GLOBAL', 'PDS')
    expect(api.isUnitAbilityLost('PLANETARY_SHIELD', spacePds)).toBe(true)
    expect(api.isUnitAbilityLost('PLANETARY_SHIELD', planetPds)).toBe(true)

    api.removeUnitAbilityCannotBeUsed(
      'SPACE_CANNON',
      'SPACE_ONLY',
      'STRUCTURES',
      SPACE_SURFACE_ID,
    )
    expect(api.isUnitAbilityCannotBeUsed('SPACE_CANNON', spacePds)).toBe(false)
  })
})

describe('SideApi.getUnitTypesWithAbility', () => {
  it('lists the variants whose stats carry the ability, fielded or not', () => {
    const cs = makeCombatState()
    const exotrireme = makeAbility('EXOTRIREME')
    const other = makeAbility('OTHER')
    const unitStats: Record<string, UnitStatsEntry> = {
      CRUISER: { ABILITIES: [other] },
      DREADNOUGHT: { ABILITIES: [other, exotrireme] },
      // Subtype factories resolve against their parent's stats.
      'DREADNOUGHT:Cavalry': stats => ({ ...stats, COMBAT: [5, 2] }),
      FLAGSHIP: { ABILITIES: [exotrireme] },
      WAR_SUN: {},
    }
    cs.data.attacker.unitStats = unitStats as SideStateData['unitStats']

    const { api } = withAbility(cs)

    expect(api.getUnitTypesWithAbility('EXOTRIREME')).toEqual([
      'DREADNOUGHT',
      'DREADNOUGHT:Cavalry',
      'FLAGSHIP',
    ])
    expect(api.getUnitTypesWithAbility('SUSTAIN_DAMAGE')).toEqual([])
  })
})

describe('SideApi.declareRollTrigger', () => {
  let cs: CombatState
  beforeEach(() => {
    cs = makeCombatState()
  })

  it('throws when called outside a dice-roll group', () => {
    const { api } = withAbility(cs)
    expect(() =>
      api.declareRollTrigger({
        unitType: [],
        faces: [10],
        effect: () => {},
      }),
    ).toThrow(/dice-roll group/)
  })

  it('throws when called outside an ability context', () => {
    pushDiceRollGroup(cs)
    const ctx = new AbilityContext('attacker', cs.params)
    const api = ctx.api.own
    expect(() =>
      api.declareRollTrigger({
        unitType: [],
        faces: [10],
        effect: () => {},
      }),
    ).toThrow(/ability context/)
  })

  it('pushes a fully-filled entry with slotId 0 on first call', () => {
    const ctx = pushDiceRollGroup(cs)
    const { api, ability } = withAbility(cs, 'attacker')
    const effect = () => {}
    api.declareRollTrigger({ unitType: [], faces: [10], effect })
    expect(ctx.modifiers).toEqual([
      {
        type: 'ROLL_TRIGGER',
        slotId: 0,
        side: 'attacker',
        abilityKey: ability.key,
        unitType: [],
        faces: [10],
        effect,
      },
    ])
  })

  it('assigns slotId 1 to a second call', () => {
    const ctx = pushDiceRollGroup(cs)
    const { api } = withAbility(cs, 'attacker')
    api.declareRollTrigger({ unitType: [], faces: [10], effect: () => {} })
    api.declareRollTrigger({ unitType: [], faces: [9], effect: () => {} })
    expect(ctx.modifiers).toHaveLength(2)
    expect(ctx.modifiers![0].slotId).toBe(0)
    expect(ctx.modifiers![1].slotId).toBe(1)
  })
})

describe('SideApi.applyConditionalBonusToResult', () => {
  let cs: CombatState
  beforeEach(() => {
    cs = makeCombatState()
  })

  it('throws when called outside a dice-roll group', () => {
    const { api } = withAbility(cs)
    expect(() => api.applyConditionalBonusToResult({ amount: 1 })).toThrow(
      /dice-roll group/,
    )
  })

  it('throws when called outside an ability context', () => {
    pushDiceRollGroup(cs)
    const ctx = new AbilityContext('attacker', cs.params)
    const api = ctx.api.own
    expect(() => api.applyConditionalBonusToResult({ amount: 1 })).toThrow(
      /ability context/,
    )
  })

  it('pushes a filled entry with slotId 0', () => {
    const ctx = pushDiceRollGroup(cs)
    const { api, ability } = withAbility(cs, 'defender')
    api.applyConditionalBonusToResult({ amount: 2 })
    expect(ctx.modifiers).toEqual([
      {
        type: 'CONDITIONAL_MODIFIER',
        slotId: 0,
        side: 'defender',
        ownerSide: 'defender',
        abilityKey: ability.key,
        amount: 2,
      },
    ])
  })

  it('assigns slotId 1 to a second call', () => {
    const ctx = pushDiceRollGroup(cs)
    const { ctx: abilityCtx } = withAbility(cs)
    abilityCtx.api.own.applyConditionalBonusToResult({ amount: 1 })
    abilityCtx.api.opponent.applyConditionalBonusToResult({ amount: -1 })
    expect(ctx.modifiers).toHaveLength(2)
    expect(ctx.modifiers![1].slotId).toBe(1)
  })
})

describe('SideApi.declareReroll', () => {
  let cs: CombatState
  beforeEach(() => {
    cs = makeCombatState()
  })

  it('throws when called outside a dice-roll group', () => {
    const { api } = withAbility(cs)
    expect(() => api.declareReroll({ target: 'MISSES' })).toThrow(
      /dice-roll group/,
    )
  })

  it('throws when called outside an ability context', () => {
    pushDiceRollGroup(cs)
    const ctx = new AbilityContext('attacker', cs.params)
    const api = ctx.api.own
    expect(() => api.declareReroll({ target: 'MISSES' })).toThrow(
      /ability context/,
    )
  })

  it('pushes a filled entry with slotId 0', () => {
    const ctx = pushDiceRollGroup(cs)
    const { api, ability } = withAbility(cs, 'attacker')
    api.declareReroll({ target: 'MISSES' })
    expect(ctx.modifiers).toHaveLength(1)
    expect(ctx.modifiers![0]).toMatchObject({
      type: 'REROLL',
      slotId: 0,
      side: 'attacker',
      abilityKey: ability.key,
      target: 'MISSES',
    })
  })

  it('assigns slotId 1 to a second call', () => {
    const ctx = pushDiceRollGroup(cs)
    const { api } = withAbility(cs)
    api.declareReroll({ target: 'MISSES' })
    api.declareReroll({ target: 'MISSES' })
    expect(ctx.modifiers).toHaveLength(2)
    expect(ctx.modifiers![1].slotId).toBe(1)
  })
})

describe('SideApi.discardCurrentGroupScript', () => {
  it('pops the top dice-roll group and clears hitPool on both sides', () => {
    const cs = makeCombatState()
    pushDiceRollGroup(cs)
    cs.data.attacker.hitPool = { base: 1, additional: 0, custom: [] }
    cs.data.defender.hitPool = { base: 2, additional: 0, custom: [] }
    const { api } = withAbility(cs, 'attacker')
    api.discardCurrentGroupScript()
    expect(cs.pendingSteps).toHaveLength(0)
    expect(cs.data.attacker.hitPool).toBeUndefined()
    expect(cs.data.defender.hitPool).toBeUndefined()
  })

  it('still clears hitPool when top is not a group', () => {
    const cs = makeCombatState()
    const step: PhaseStep = {
      kind: 'timing',
      timing: 'START_OF_COMBAT_ROUND',
      phase: ['SPACE_COMBAT'],
    }
    cs.pendingSteps.push(step)
    cs.data.attacker.hitPool = { base: 1, additional: 0, custom: [] }
    const { api } = withAbility(cs)
    api.discardCurrentGroupScript()
    // Standalone step is left in place — only groups get popped.
    expect(cs.pendingSteps).toEqual([step])
    expect(cs.data.attacker.hitPool).toBeUndefined()
  })
})

describe('SideApi.pushSteps', () => {
  it('appends steps in execution order (LIFO via pushScript)', () => {
    const cs = makeCombatState()
    const stepA: PhaseStep = {
      kind: 'timing',
      timing: 'START_OF_COMBAT_ROUND',
      phase: ['SPACE_COMBAT'],
    }
    const stepB: PhaseStep = {
      kind: 'timing',
      timing: 'END_OF_COMBAT_ROUND',
      phase: ['SPACE_COMBAT'],
    }
    const { api } = withAbility(cs)
    api.pushSteps([stepA, stepB])
    // pushScript reverses execution order, so stepA ends up on top
    // (pops first), then stepB.
    expect(cs.pendingSteps).toHaveLength(2)
    expect(cs.peekStep()).toBe(stepA)
  })
})

describe('SideApi.addDiceGroup', () => {
  it('ignores dice without a hit value even when they carry a bonus', () => {
    const cs = makeCombatState()
    const group = pushDiceRollGroup(cs)
    const { api } = withAbility(cs)
    api.addDiceGroup([undefined, 0, 1])
    api.addDiceGroup([6, 0, 1])
    expect(group.modifiers).toMatchObject([
      { type: 'ADD_DICE_GROUP', hitValue: 6, dpu: 1 },
    ])
  })
})

describe('AbilityContext.resolveStep', () => {
  it('omits dice without a hit value from a custom roll', () => {
    const cs = makeCombatState()
    cs.pendingSteps.push({
      kind: 'timing',
      timing: 'AFB_STEP',
      phase: ['SPACE_COMBAT'],
    })
    const { ctx } = withAbility(cs)
    ctx.resolveStep('AFB', {
      dice: [
        [undefined, 0, 1],
        [8, 3, 1],
      ],
    })
    expect(cs.currentGroupData).toMatchObject({
      customDice: { attacker: { __custom: [[1, 8, 4]] } },
    })
  })

  it('maps OWN and OPPONENT firing sides relative to the caller', () => {
    const cs = makeCombatState()
    cs.pendingSteps.push({
      kind: 'timing',
      timing: 'AFB_STEP',
      phase: ['SPACE_COMBAT'],
    })
    const { ctx } = withAbility(cs, 'defender')

    ctx.resolveStep('AFB', { firing: ['OWN', 'OPPONENT'] })

    const group = cs.pendingSteps.at(-1)
    if (!group || group.kind !== 'group' || !isDiceRollContext(group.data)) {
      throw new Error('expected DiceRollContext')
    }
    expect(group.data.firing).toEqual(['defender', 'attacker'])
  })
})

describe('AbilityContext dice-roll group getters', () => {
  let cs: CombatState
  beforeEach(() => {
    cs = makeCombatState()
  })

  it('currentDiceRollPhase returns the group phase inside; throws outside', () => {
    const { ctx } = withAbility(cs)
    expect(() => ctx.currentDiceRollPhase).toThrow(/dice-roll group/)
    pushDiceRollGroup(cs)
    expect(ctx.currentDiceRollPhase).toEqual(['SPACE_COMBAT'])
  })
})
