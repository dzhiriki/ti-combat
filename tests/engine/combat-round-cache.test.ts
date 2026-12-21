import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  cloneStateForBranch,
  CombatEngine,
  CombatSideState,
  CombatState,
} from '@/combat'
import { buildCombatDiceRollGroup } from '@/combat/combat-state'
import { CombatRoundCache } from '@/combat/combat-state/combat-round-cache'
import { CombatSetup, prepareSimulation } from '@/hooks/combat-setup'
import {
  buildCombatState,
  type CombatStateConfig,
} from '@/hooks/combat-setup/build-combat-state'

import { PLANET_1, PLANET_2, TWO_PLANET_INVASION } from '../utils/surface-units'

/** Run a fresh simulation with the same dice and abilities but force every
 *  joint roll through the normal branch and timing scripts. Compare the
 *  entire ordered distribution, including unrounded probabilities. */
function compareWithJointRolls(build: () => CombatState, maxRounds?: number) {
  const roll = vi.spyOn(CombatRoundCache.prototype, 'roll')
  const engine = new CombatEngine({ maxRounds })
  const actual = engine.simulate(build())
  expect(roll.mock.results.some(r => r.value !== undefined)).toBe(true)
  roll.mockReturnValue(undefined)
  vi.spyOn(CombatRoundCache.prototype, 'restart').mockReturnValue(undefined)
  expect(actual).toStrictEqual(engine.simulate(build()))
  expect(actual.reduce((sum, o) => sum + o.probability, 0)).toBeCloseTo(1, 12)
  return actual
}

const fleet = { DREADNOUGHT: 2, FIGHTER: 2 }

describe('independent combat rolls', () => {
  afterEach(() => vi.restoreAllMocks())

  it('reuses unmodified rolls across opponents without changing the distribution', () => {
    const collect = vi.spyOn(CombatSideState, 'collectDice')
    const side = { faction: 'ARBOREC', units: { FIGHTER: 6 } }
    const build = () =>
      buildCombatState({
        system: 'TI4',
        mode: 'SPACE',
        attacker: side,
        defender: side,
      })
    const outcomes = new CombatEngine().simulate(build())
    // Six possible fleet sizes per side, each matched against six opponents.
    const rolls = collect.mock.calls.filter(
      ([, , source]) => source === 'COMBAT',
    )
    expect(rolls.length).toBeLessThanOrEqual(12)
    expect(outcomes).toHaveLength(13)
  })

  it('preserves deferred probability in two-sided repair cycles', () => {
    const side = {
      faction: 'ARBOREC',
      units: { DREADNOUGHT: 4 },
      abilities: { DURANIUM_ARMOR: true },
    }
    const outcomes = compareWithJointRolls(() =>
      buildCombatState({
        system: 'TI4',
        mode: 'SPACE',
        attacker: side,
        defender: side,
      }),
    )
    // Both paths share the cycle solver. Pin its result from the original
    // engine too, including the low-probability mutual destruction case.
    expect(outcomes).toHaveLength(29)
    expect(outcomes.find(o => o.winner === 'draw')?.probability).toBeCloseTo(
      0.008109433545403893,
      14,
    )
  })

  it('preserves the last scripted step at the round limit', () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const side = { faction: 'ARBOREC', units: { FIGHTER: 3 } }
    compareWithJointRolls(
      () =>
        buildCombatState({
          system: 'TI4',
          mode: 'SPACE',
          attacker: side,
          defender: side,
        }),
      2,
    )
    expect(warning).toHaveBeenCalledWith('Exceed 2 rounds')
  })

  it('resolves external Dynamo repairs independently and bills only the sustaining side', () => {
    compareWithJointRolls(() =>
      buildCombatState({
        system: 'TI4',
        mode: 'SPACE',
        attacker: {
          faction: 'ARBOREC',
          units: fleet,
          abilities: { DYNAMO: { uses: 2 } },
        },
        defender: {
          faction: 'ARBOREC',
          units: fleet,
          abilities: { DURANIUM_ARMOR: true },
        },
      }),
    )
  })

  it.each([true, false])(
    'keeps opening bonuses separate with opposing sustain %s',
    opposingSustain => {
      compareWithJointRolls(() =>
        buildCombatState({
          system: 'TI4',
          mode: 'SPACE',
          attacker: {
            faction: 'BARONY_OF_LETNEV',
            units: fleet,
            abilities: {
              NON_EUCLIDEAN_SHIELDING: true,
              MORALE_BOOST: { uses: 1 },
            },
          },
          defender: {
            faction: 'SARDAKK_NORR',
            units: opposingSustain
              ? { DREADNOUGHT: 1, CRUISER: 2 }
              : { CRUISER: 3 },
          },
        }),
      )
    },
  )

  it('respects limited precision before crossing the hit distributions', () => {
    const setup = new CombatSetup()
    setup.setUnitCount('attacker', 'FIGHTER', 5)
    setup.setUnitCount('defender', 'DREADNOUGHT', 2)
    const build = (collapseThreshold?: number) =>
      CombatState.forSimulation({
        ...prepareSimulation(structuredClone(setup.toSimulationInput()!)),
        collapseThreshold,
      })
    const full = new CombatEngine().simulate(build())
    const limited = compareWithJointRolls(() => build(0.01))
    expect(limited).not.toStrictEqual(full)
  })

  it('carries limited shield uses and their registration separately for each side', () => {
    const side = (uses: number) => ({
      faction: 'ARBOREC',
      units: fleet,
      abilities: { SHIELDS_HOLDING: { uses } },
    })
    compareWithJointRolls(() =>
      buildCombatState({
        system: 'TI4',
        mode: 'SPACE',
        attacker: side(2),
        defender: side(1),
      }),
    )
  })

  it('preserves the continuation of a combat roll pushed by an ability', () => {
    const side = { faction: 'ARBOREC', units: { FIGHTER: 1 } }
    const state = buildCombatState({
      system: 'TI4',
      mode: 'SPACE',
      attacker: side,
      defender: side,
    })
    const callback = vi.fn()
    state.pushScript([
      buildCombatDiceRollGroup({ phase: ['SPACE_COMBAT'] }),
      { kind: 'method', phase: ['SPACE_COMBAT'], fn: callback },
    ])
    const result = state.advance(new CombatRoundCache())
    if (!Array.isArray(result)) throw new Error('Expected joint branches')
    for (const { state: branch } of result) branch.advance()
    expect(callback).toHaveBeenCalledTimes(4)
  })

  it('reuses canceled rolls only when their round bonuses match', () => {
    const restart = vi.spyOn(CombatRoundCache.prototype, 'restart')
    compareWithJointRolls(() =>
      buildCombatState({
        system: 'TI4',
        mode: 'SPACE',
        attacker: {
          faction: 'NOMAD',
          units: fleet,
          abilities: {
            MORALE_BOOST: { uses: 1 },
            // On two misses the same fleets can restart in a later round,
            // with Morale Boost spent and its bonus expired.
            THUNDARIAN: {
              isEnabled: true,
              ownStrategyKind: 'NEVER',
              opponentStrategyKind: 'IF_HITS_AMOUNT_GE',
              opponentStrategyThreshold: 1,
            },
          },
        },
        defender: { faction: 'ARBOREC', units: fleet },
      }),
    )
    expect(restart.mock.results.some(r => r.value !== undefined)).toBe(true)
  })

  it('keeps Morale Boost on the replacement roll after a miss', () => {
    const outcomes = compareWithJointRolls(() =>
      buildCombatState({
        system: 'TI4',
        mode: 'SPACE',
        attacker: {
          faction: 'NOMAD',
          units: { CRUISER: 1 },
          abilities: {
            MORALE_BOOST: { uses: 1 },
            THUNDARIAN: {
              isEnabled: true,
              ownStrategyKind: 'IF_HITS_AMOUNT_LE',
              ownStrategyThreshold: 0,
              opponentStrategyKind: 'NEVER',
            },
          },
        },
        defender: { faction: 'ARBOREC', units: { CRUISER: 1 } },
      }),
    )
    // Either boosted roll wins outright on a hit against a miss. Two
    // misses on the replacement roll leave an ordinary duel (3/8 to win).
    const win = 0.5 * 0.6
    const restart = 0.5
    const bothMiss = 0.5 * 0.6
    expect(
      outcomes.find(o => o.winner === 'attacker')?.probability,
    ).toBeCloseTo(win + restart * (win + bothMiss * (3 / 8)), 12)
  })

  it('rejoins the two hit pools before destruction can restore enemy sustain', () => {
    compareWithJointRolls(() =>
      buildCombatState({
        system: 'TI4',
        mode: 'SPACE',
        attacker: {
          faction: 'MENTAK_COALITION',
          units: { FLAGSHIP: 1, FIGHTER: 2 },
          abilities: { SALVAGE_OPERATIONS: true },
        },
        defender: { faction: 'ARBOREC', units: fleet },
      }),
    )
  })

  it('keeps placements, earlier planet results and reserved uses on their branches', () => {
    const placements = {
      [PLANET_1]: { INFANTRY: 2 },
      [PLANET_2]: { MECH: 1, INFANTRY: 1 },
    }
    const side = { faction: 'ARBOREC', units: {}, placements }
    const outcomes = compareWithJointRolls(() =>
      buildCombatState({
        system: 'TI4',
        ...TWO_PLANET_INVASION,
        attacker: {
          ...side,
          abilities: { MORALE_BOOST: { uses: 2, planetUses: [[PLANET_1, 1]] } },
        },
        defender: side,
      }),
    )
    expect(new Set(outcomes.map(o => o.planetWinners?.[PLANET_1])).size).toBe(3)
  })

  it('leaves cross-side effects in the joint script until their last use', () => {
    const config: CombatStateConfig = {
      system: 'TI4',
      mode: 'SPACE',
      attacker: {
        faction: 'ARBOREC',
        units: fleet,
        abilities: { DIRECT_HIT: { uses: 1 } },
      },
      defender: { faction: 'ARBOREC', units: fleet },
    }
    const roll = vi.spyOn(CombatRoundCache.prototype, 'roll')
    new CombatEngine().simulate(buildCombatState(config))
    const decisions = roll.mock.calls.flatMap(([, phase], i) =>
      phase.length === 1 && phase[0] === 'SPACE_COMBAT'
        ? [roll.mock.results[i].value !== undefined]
        : [],
    )
    expect(decisions[0]).toBe(false)
    expect(decisions).toContain(true)
    roll.mockRestore()
    compareWithJointRolls(() => buildCombatState(config))
  })
})

it('keeps sibling registrations isolated after identical unit losses', () => {
  const side = { faction: 'ARBOREC', units: fleet }
  const parent = buildCombatState({
    system: 'TI4',
    mode: 'SPACE',
    attacker: side,
    defender: side,
  })
  const fork = () =>
    CombatState.fromData(
      cloneStateForBranch(parent.data),
      parent.params,
      parent,
    )
  const first = fork()
  const second = fork()
  const entries = (state: CombatState) =>
    state._invokes.attacker
      .get('SPACE_COMBAT')!
      .get('BEFORE_ASSIGN_HITS')!
      .filter(entry => entry.ability.key === 'SUSTAIN_DAMAGE')
  const { source } = entries(parent)[0]
  if (source.type !== 'unit') throw new Error('Expected a unit source')
  for (const branch of [first, second]) {
    branch.params.setCombatState(branch)
    branch.params.removeUnitInvokes('attacker', [source.unitId])
  }
  first.params.setCombatState(first)
  first.params.addUnitInvokes('attacker', 'DREADNOUGHT', [source.unitId])
  expect(entries(first)).toHaveLength(2)
  expect(entries(second)).toHaveLength(1)
  expect(entries(parent)).toHaveLength(2)
})
