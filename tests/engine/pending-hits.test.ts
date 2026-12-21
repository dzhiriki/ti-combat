import { describe, expect, it } from 'vitest'

import { combatTest, type CombatTest } from '../utils/combat-test'

function expectMutualDestruction(t: CombatTest) {
  const { attacker, defender, winnerSide } = t.state
  expect(t.isFinished()).toBe(true)
  expect(winnerSide).toBe('draw')
  for (const side of [attacker, defender]) {
    expect(side.participatingUnits).toHaveLength(0)
    expect(side.hitPool).toBeUndefined()
  }
}

describe.forEachSide('hits produced before the last unit is destroyed', () => {
  it.each(['IMPULSE_CORE', 'DEVOTION'])(
    'assigns the hit when %s sacrifices the last Yin cruiser',
    ability => {
      const t = combatTest({
        mode: 'SPACE',
        attacker: {
          faction: 'YIN_BROTHERHOOD',
          units: { CRUISER: 1 },
          abilities: { [ability]: true },
        },
        defender: { faction: 'ARBOREC', units: { CRUISER: 1 } },
      })

      t.advanceTo('SPACE_COMBAT')
      t.advanceRound()

      expectMutualDestruction(t)
    },
  )

  it('allows Sustain Damage after Yin sacrifices its last cruiser to Impulse Core', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'YIN_BROTHERHOOD',
        units: { CRUISER: 1 },
        abilities: { IMPULSE_CORE: true },
      },
      defender: { faction: 'ARBOREC', units: { DREADNOUGHT: 1 } },
    })

    t.advanceTo('SPACE_COMBAT')
    t.advanceRound()

    expect(t.isFinished()).toBe(true)
    expect(t.attacker.units.CRUISER).toBeUndefined()
    expect(t.defender.units.DREADNOUGHT![0].isDamaged).toBe(true)
    expect(t.state.defender.hitPool).toBeUndefined()
  })

  it.each([
    ['DIRECT_HIT', 'SPACE', 'TI4', 'ARBOREC', 'CRUISER', 'DREADNOUGHT'],
    ['TF_SPARK', 'SPACE', 'TF', 'AVARICE_REX', 'CRUISER', 'DREADNOUGHT'],
    ['TF_SPARK', 'GROUND', 'TF', 'AVARICE_REX', 'INFANTRY', 'MECH'],
  ] as const)(
    'assigns the opposing combat hit after %s destroys the last unit in %s',
    (card, mode, system, faction, unit, target) => {
      const t = combatTest({
        system,
        mode,
        attacker: {
          faction,
          units: { [unit]: 1 },
          abilities: { [card]: { uses: 1 } },
        },
        defender: { faction, units: { [target]: 1 } },
      })

      t.advanceTo(mode === 'SPACE' ? 'SPACE_COMBAT' : 'GROUND_COMBAT')
      t.advanceRound({ attacker: 1, defender: 1 })

      expectMutualDestruction(t)
    },
  )

  it('assigns both Reflective Shielding hits after Direct Hit destroys the dreadnought', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'ARBOREC',
        units: { CRUISER: 2 },
        abilities: { DIRECT_HIT: { uses: 1 } },
      },
      defender: {
        faction: 'ARBOREC',
        units: { DREADNOUGHT: 1 },
        abilities: { REFLECTIVE_SHIELDING: true },
      },
    })

    t.advanceTo('SPACE_COMBAT')
    t.advanceRound({ defender: 1 })

    expectMutualDestruction(t)
  })
})
