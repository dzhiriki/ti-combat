import { describe, expect, it, vi } from 'vitest'

import {
  type Ability,
  type AbilityCallContext,
  type AbilityInvoke,
  type AbilityReadContext,
  cloneStateForBranch,
  CombatEngine,
  CombatState,
} from '@/combat'
import { CombatRoundCache } from '@/combat/combat-state/combat-round-cache'
import { buildCombatState } from '@/hooks/combat-setup/build-combat-state'

declare global {
  interface TimingContextMap {
    TEST_FIRST_REACTION: void
    TEST_SECOND_REACTION: void
  }
}

function battle(own: Ability['invoke'], other: Ability['invoke'] = []) {
  const side = (key: string) => ({
    faction: 'ARBOREC',
    units: { FIGHTER: 2 },
    abilities: { [key]: true },
  })
  const ability = (key: string, invoke: Ability['invoke']): Ability => ({
    key,
    name: key,
    params: { isEnabled: false, uses: Infinity },
    invoke,
  })
  return buildCombatState({
    system: 'TI4',
    mode: 'SPACE',
    attacker: side('FIRST'),
    defender: side('SECOND'),
    customAbilities: [ability('FIRST', own), ability('SECOND', other)],
  })
}

function roll(state: CombatState, cache = new CombatRoundCache()) {
  state.loadPhaseScript('SPACE_COMBAT', 2)
  const outcome = state.advance(cache)
  if (Array.isArray(outcome)) return 'joint'
  return outcome.remaining ? 'assignment' : 'end'
}

/** Compare the complete ordered distribution against the ordinary script. */
function compare(build: () => CombatState) {
  const simulate = () => new CombatEngine().simulate(build())
  const actual = simulate()
  const spy = vi
    .spyOn(CombatRoundCache.prototype, 'roll')
    .mockReturnValue(undefined)
  try {
    expect(actual).toStrictEqual(simulate())
  } finally {
    spy.mockRestore()
  }
}

const emit = {
  timing: 'BEFORE_ASSIGN_HITS',
  independentHits: true,
  triggers: ['TEST_FIRST_REACTION'],
  isCallable: (_, ctx) => ctx.api.own.getPendingHits() > 0,
  call: ctx => ctx.trigger('TEST_FIRST_REACTION', undefined),
} satisfies AbilityInvoke
const relay = {
  timing: 'TEST_FIRST_REACTION',
  independentHits: true,
  triggers: ['TEST_SECOND_REACTION'],
  call: ctx => ctx.trigger('TEST_SECOND_REACTION', undefined),
} satisfies AbilityInvoke
const cancelOnAnyTrigger = {
  timing: 'TEST_SECOND_REACTION',
  call: ctx => ctx.api.own.reduceHits(1),
} satisfies AbilityInvoke
const cancel = { ...cancelOnAnyTrigger, independentHits: true }

describe('independent hit reactions', () => {
  it('follows declared triggers recursively and accepts shared descendants', () => {
    const build = () =>
      battle([
        { ...emit, triggers: ['TEST_FIRST_REACTION', 'TEST_SECOND_REACTION'] },
        relay,
        cancel,
      ])
    expect(roll(build())).toBe('end')
    compare(build)
  })

  it('rejects an unmarked descendant before running any guards', () => {
    const guard = vi.fn(() => false)
    const state = battle([
      { ...emit, isCallable: guard },
      relay,
      cancelOnAnyTrigger,
    ])
    expect(roll(state)).toBe('joint')
    expect(guard).not.toHaveBeenCalled()
  })

  it('rejects cycles in the declarations, even if the back edge is conditional', () => {
    const state = battle([
      emit,
      relay,
      { ...cancel, triggers: ['TEST_FIRST_REACTION'] },
    ])
    expect(roll(state)).toBe('joint')
  })

  it('treats a reaction to another side as a dependency even if it only cancels own hits', () => {
    const build = () => battle([emit, relay], [cancelOnAnyTrigger])
    expect(roll(build())).toBe('joint')
    compare(build)
  })

  it('skips opposing independent listeners before their guards on cached and joint rolls', () => {
    const guard = vi.fn(() => true)
    const build = () =>
      battle([emit, relay, cancel], [{ ...cancel, isCallable: guard }])
    expect(roll(build())).toBe('end')
    compare(build)
    expect(guard).not.toHaveBeenCalled()
  })

  it('uses the side that emitted each event when a reaction triggers another', () => {
    const attacker = vi.fn()
    const defender = vi.fn()
    const state = battle(
      [{ ...cancel, call: attacker }],
      [
        { ...relay, independentHits: false },
        { ...cancel, call: defender },
      ],
    )
    state.params.context('attacker').trigger('TEST_FIRST_REACTION')
    state.advance()
    expect(attacker).not.toHaveBeenCalled()
    expect(defender).toHaveBeenCalledOnce()

    // A pass without an emitter must not inherit the last trigger's side.
    state.params.runAbilities('TEST_SECOND_REACTION')
    expect(attacker).toHaveBeenCalledOnce()
    expect(defender).toHaveBeenCalledTimes(2)
  })

  it.each(['CRUISER', 'DREADNOUGHT'])(
    'keeps Reflective Shielding joint alongside Duranium Armor with a %s fleet',
    unit => {
      // Cruisers only see the opponent's sustain. Dreadnoughts can also
      // sustain themselves and return hits through Reflective Shielding.
      const build = () =>
        buildCombatState({
          system: 'TI4',
          mode: 'SPACE',
          attacker: { faction: 'ARBOREC', units: { DREADNOUGHT: 2 } },
          defender: {
            faction: 'ARBOREC',
            units: { [unit]: 2 },
            abilities: { DURANIUM_ARMOR: true, REFLECTIVE_SHIELDING: true },
          },
        })
      const state = build()
      const cache = new CombatRoundCache()
      expect(roll(state, cache)).toBe('joint')
      state.params.setCombatState(state)
      state.params.removeAbilityInvokes('defender', 'REFLECTIVE_SHIELDING')
      expect(roll(state, cache)).toBe('end')
      compare(build)
    },
  )

  it('rechecks both sides when a listener disappears or returns', () => {
    const state = battle([emit, relay], [cancelOnAnyTrigger])
    const cache = new CombatRoundCache()
    expect(roll(state, cache)).toBe('joint')
    state.params.setCombatState(state)
    state.params.removeAbilityInvokes('defender', 'SECOND')
    expect(roll(state, cache)).toBe('end')
    state.params.addAbilityInvokes('defender', 'SECOND', state.data)
    expect(roll(state, cache)).toBe('joint')
  })

  it('resumes independent assignment after removing the last destroy listener', () => {
    const build = () => battle([{ timing: 'WHEN_DESTROY', call: () => {} }])
    const parent = build()
    const fork = () =>
      CombatState.fromData(
        cloneStateForBranch(parent.data),
        parent.params,
        parent,
      )

    // Exercise private removal, the first shared removal and its cache hit.
    for (const state of [build(), fork(), fork()]) {
      state.params.setCombatState(state)
      expect(state.params.hasDestroyAbilities()).toBe(true)
      state.params.removeAbilityInvokes('attacker', 'FIRST')
      expect(roll(state)).toBe('end')
    }
    expect(roll(parent)).toBe('assignment')
  })

  it('rejoins at assignment when only the cleanup chain requires both sides', () => {
    const build = () =>
      battle(
        [{ ...emit, timing: 'AFTER_ASSIGN_HITS_STEP' }, relay],
        [cancelOnAnyTrigger],
      )
    expect(roll(build())).toBe('assignment')
    compare(build)
  })

  it('keeps an invoke factory on the full script', () => {
    expect(roll(battle(() => [emit, relay, cancel]))).toBe('joint')
  })

  it('discards private changes and retries an undeclared trigger on the original roll', () => {
    const build = () =>
      battle([
        {
          ...emit,
          triggers: [],
          call: (ctx: AbilityCallContext) => {
            ctx.api.own.updateAbilityConfig({ spent: true })
            ctx.api.own.reduceHits(1)
            ctx.trigger('TEST_FIRST_REACTION', undefined)
          },
        },
        relay,
        cancel,
      ])
    const state = build()
    expect(roll(state)).toBe('joint')
    expect(state.params.combatState).toBe(state)
    expect(state.data.attacker.liveAbilities.FIRST).toBeUndefined()
    compare(build)
  })

  it('rejects opposite-side reads in a guard or effect, including raw state', () => {
    const guard = () =>
      battle([
        {
          ...emit,
          isCallable: (_: unknown, ctx: AbilityReadContext) =>
            ctx.api.opponent.getPendingHits() > 0,
        },
        relay,
        cancel,
      ])
    const effect = () =>
      battle([
        emit,
        relay,
        {
          ...cancel,
          call: (ctx: AbilityCallContext) => {
            if (ctx.state.defender.hitPool) ctx.api.own.reduceHits(1)
          },
        },
      ])
    for (const build of [guard, effect]) {
      expect(roll(build())).toBe('joint')
      compare(build)
    }
  })

  it('blocks implicit destruction, extra dice and registration changes', () => {
    const calls: ((ctx: AbilityCallContext) => void)[] = [
      ctx => ctx.api.own.destroyUnits(ctx.api.own.participating.getUnits()),
      ctx => ctx.rollDice([[5, 1]], () => {}),
      ctx => ctx.api.own.updateAbilityConfig({ isEnabled: false }),
      ctx => ctx.api.own.updateAbilityConfig('SECOND', { isEnabled: true }),
    ]
    for (const call of calls) {
      const build = () => battle([emit, relay, { ...cancel, call }])
      expect(roll(build())).toBe('joint')
      compare(build)
    }
  })

  it('propagates unrelated ability errors', () => {
    const error = new Error('handler failed')
    const state = battle([
      emit,
      relay,
      {
        ...cancel,
        call: () => {
          throw error
        },
      },
    ])
    expect(() => roll(state)).toThrow(error)
    expect(state.params.combatState).toBe(state)
  })

  it.each(['attacker', 'defender'] as const)(
    'keeps Direct Hit → Van Hauge joint for the %s',
    side => {
      const build = (directHit: boolean) => {
        const yin = {
          faction: 'YIN_BROTHERHOOD',
          units: { FLAGSHIP: 1, CRUISER: 1 },
        }
        const other = {
          faction: 'ARBOREC',
          units: { CRUISER: 2 },
          abilities: { DIRECT_HIT: { uses: directHit ? 1 : 0 } },
        }
        return buildCombatState({
          system: 'TI4',
          mode: 'SPACE',
          attacker: side === 'attacker' ? yin : other,
          defender: side === 'defender' ? yin : other,
        })
      }
      expect(roll(build(true))).toBe('joint')
      expect(roll(build(false))).toBe('assignment')
      compare(() => build(true))
      compare(() => build(false))
    },
  )
})
