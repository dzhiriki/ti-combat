import { describe, expect, it } from 'vitest'

import { combatTest } from '../utils/combat-test'
import { PLANET_1, PLANET_2, TWO_PLANET_INVASION } from '../utils/surface-units'

describe.forEachSide('TEKKLAR_LEGION', () => {
  it.each([PLANET_1, PLANET_2])(
    'applies both modifiers for every round of the combat on %s only',
    selected => {
      const placements = {
        [PLANET_1]: { INFANTRY: 1 },
        [PLANET_2]: { INFANTRY: 1 },
      }
      const t = combatTest({
        ...TWO_PLANET_INVASION,
        attacker: {
          faction: 'ARBOREC',
          units: {},
          placements,
          abilities: {
            TEKKLAR_LEGION: {
              isEnabled: true,
              planetUses: selected === PLANET_2 ? [[PLANET_1, 0]] : [],
            },
          },
        },
        defender: { faction: 'SARDAKK_NORR', units: {}, placements },
      })

      for (const planet of [PLANET_1, PLANET_2]) {
        t.advanceTo('GROUND_COMBAT')
        expect(t.state.activeSurfaceId).toBe(planet)
        for (const hits of [0, 1]) {
          t.advanceRound({ defender: hits })
          const { attacker, defender } = t.dicePool()
          expect(attacker).toContainDice('INFANTRY', [
            planet === selected ? 7 : 8,
            1,
          ])
          expect(defender).toContainDice('INFANTRY', [
            planet === selected ? 8 : 7,
            1,
          ])
        }
      }
      expect(t.state.attacker.abilities.TEKKLAR_LEGION.uses).toBe(0)
    },
  )

  it('improves own dice and worsens Sardakk opponent dice', () => {
    const t = combatTest({
      mode: 'GROUND',
      attacker: {
        faction: 'ARBOREC',
        units: { INFANTRY: 2 },
        abilities: {
          TEKKLAR_LEGION: true,
        },
      },
      defender: {
        faction: 'SARDAKK_NORR',
        units: { INFANTRY: 2 },
      },
    })

    t.advanceTo('GROUND_COMBAT')
    t.advanceRound()
    const pool = t.dicePool()

    // Attacker: 8 - 1(tekklar) = 7
    expect(pool.attacker).toContainDice('INFANTRY', [7, 1])
    // Defender (Sardakk): 7 + 1(tekklar penalty) = 8
    expect(pool.defender).toContainDice('INFANTRY', [8, 1])
  })

  it('only improves own dice, does not affect opponent vs non-Sardakk', () => {
    const t = combatTest({
      mode: 'GROUND',
      attacker: {
        faction: 'ARBOREC',
        units: { INFANTRY: 2 },
        abilities: {
          TEKKLAR_LEGION: true,
        },
      },
      defender: {
        faction: 'ARBOREC',
        units: { INFANTRY: 2 },
      },
    })

    t.advanceTo('GROUND_COMBAT')
    t.advanceRound()
    const pool = t.dicePool()

    // Attacker: 8 - 1(tekklar) = 7
    expect(pool.attacker).toContainDice('INFANTRY', [7, 1])
    // Defender (not Sardakk): unchanged at 8
    expect(pool.defender).toContainDice('INFANTRY', [8, 1])
  })

  it('modifier persists across multiple rounds (during this combat)', () => {
    const t = combatTest({
      mode: 'GROUND',
      attacker: {
        faction: 'ARBOREC',
        units: { INFANTRY: 3 },
        abilities: { TEKKLAR_LEGION: true },
      },
      defender: {
        faction: 'ARBOREC',
        units: { INFANTRY: 3 },
      },
    })

    t.advanceTo('GROUND_COMBAT')

    // Round 1: Tekklar fires, infantry rolls at 7
    t.advanceRound(0)
    const pool1 = t.dicePool()
    // Infantry: 8 - 1(Tekklar) = 7
    expect(pool1.attacker).toContainDice('INFANTRY', [7, 1])

    // Round 2: Tekklar should still apply (during this combat)
    t.advanceRound(0)
    const pool2 = t.dicePool()
    // Infantry: 8 - 1(Tekklar) = 7 (should persist)
    expect(pool2.attacker).toContainDice('INFANTRY', [7, 1])
  })
})
