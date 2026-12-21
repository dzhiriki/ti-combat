import { describe, expect, it } from 'vitest'

import { CombatEngine } from '@/combat'
import {
  buildCombatState,
  type CombatStateConfig,
} from '@/hooks/combat-setup/build-combat-state'

import { combatTest } from '../utils/combat-test'
import {
  getSurfaceUnitIds,
  PLANET_1,
  PLANET_2,
  TWO_PLANET_INVASION,
} from '../utils/surface-units'

describe('skipped combat', () => {
  describe.each([
    ['LAST_BASTION', 'PHOENIX_STANDARD'],
    ['ARBOREC', 'RAISE_THE_STANDARD'],
  ] as const)('%s with %s', (faction, ability) => {
    const config: CombatStateConfig = {
      system: 'TI4',
      mode: 'SPACE',
      attacker: {
        faction,
        units: { CRUISER: 1, PDS: 1 },
        abilities: {
          [ability]: true,
          PRE_GALVANIZED: { reinforcementTokens: 1 },
        },
      },
      defender: { faction: 'ARBOREC', units: { CRUISER: 1 } },
    }

    it('keeps the token after Space Cannon destroys the only enemy ship', () => {
      const t = combatTest(config)
      t.advanceTo('COMPLETE', { defender: 1 })

      expect(t.isFinished()).toBe(true)
      expect(t.state.winnerSide).toBe('attacker')
      expect(t.defender.units.CRUISER).toBeUndefined()
      expect(t.abilityLog(ability)).toHaveLength(0)
      expect(
        t.state.attacker.abilities.PRE_GALVANIZED.reinforcementTokens,
      ).toBe(1)
      expect(t.attacker.units.CRUISER![0].subtypes).toBeUndefined()
    })

    it('keeps precombat wins separate from wins with a galvanized survivor', () => {
      const outcomes = new CombatEngine().simulate(buildCombatState(config))
      const wins = outcomes.filter(o => o.winner === 'attacker')
      const ordinary = wins.find(o =>
        o.attacker.CRUISER?.some(unit => !unit.subtypes),
      )
      const galvanized = wins.find(o =>
        o.attacker.CRUISER?.some(unit => unit.subtypes?.includes('Galvanized')),
      )

      // PDS hits on 6+. On a miss, the attacker wins 3/8 of cruiser duels.
      expect(ordinary?.probability).toBeCloseTo(0.5, 12)
      expect(galvanized?.probability).toBeCloseTo(0.5 * (3 / 8), 12)
    })
  })

  it('runs Space Cannon cleanup once without opening a combat round for Emergency Repairs', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'ARBOREC',
        units: { DREADNOUGHT: 1 },
        abilities: { CAPACITY: true, EMERGENCY_REPAIRS: true },
      },
      defender: { faction: 'ARBOREC', units: { PDS: 1 } },
    })

    t.advanceTo('COMPLETE', { attacker: 1 })

    expect(t.attacker.units.DREADNOUGHT![0].isDamaged).toBe(true)
    expect(t.state.attacker.abilities.EMERGENCY_REPAIRS.uses).toBe(1)
    expect(
      t
        .abilityLog('CAPACITY', 'attacker')
        .filter(e => e.path.includes('CLEANUP')),
    ).toHaveLength(1)
  })

  it.each([
    [PLANET_1, PLANET_2],
    [PLANET_2, PLANET_1],
  ])(
    'only galvanizes on the contested planet %s when %s is undefended',
    (contested, empty) => {
      const t = combatTest({
        ...TWO_PLANET_INVASION,
        attacker: {
          faction: 'LAST_BASTION',
          units: {},
          placements: {
            [PLANET_1]: { INFANTRY: 1 },
            [PLANET_2]: { INFANTRY: 1 },
          },
          abilities: {
            PHOENIX_STANDARD: true,
            PRE_GALVANIZED: { reinforcementTokens: 2 },
          },
        },
        defender: {
          faction: 'ARBOREC',
          units: {},
          placements: { [contested]: { INFANTRY: 1 } },
        },
      })

      t.advanceTo('COMPLETE', { defender: 1 })

      const side = t.state.attacker
      expect(t.state.invasion?.results).toEqual(['attacker', 'attacker'])
      expect(side.unitType[getSurfaceUnitIds(side, contested)[0]]).toBe(
        'INFANTRY:Galvanized',
      )
      expect(side.unitType[getSurfaceUnitIds(side, empty)[0]]).toBe('INFANTRY')
      expect(side.abilities.PRE_GALVANIZED.reinforcementTokens).toBe(1)
    },
  )
})
