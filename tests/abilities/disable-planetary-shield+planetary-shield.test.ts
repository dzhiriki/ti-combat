import { describe, expect, it } from 'vitest'

import { combatTest } from '../utils/combat-test'

describe('DISABLE_PLANETARY_SHIELD + PLANETARY_SHIELD', () => {
  it.each([
    { attackerWarSun: 0, defenderWarSun: 0 },
    { attackerWarSun: 0, defenderWarSun: 1 },
    { attackerWarSun: 1, defenderWarSun: 0 },
    { attackerWarSun: 1, defenderWarSun: 1 },
  ])(
    'only an attacking War Sun bypasses the defender shield ($attackerWarSun attacking, $defenderWarSun defending)',
    ({ attackerWarSun, defenderWarSun }) => {
      const t = combatTest({
        mode: 'GROUND',
        attacker: {
          faction: 'ARBOREC',
          units: {
            DREADNOUGHT: 5,
            WAR_SUN: attackerWarSun,
            MECH: 2,
            INFANTRY: 4,
          },
        },
        defender: {
          faction: 'ARBOREC',
          units: { WAR_SUN: defenderWarSun, MECH: 2, INFANTRY: 4 },
        },
      })

      t.advanceTo('COMMIT_UNITS')

      const pool = t.dicePool()
      if (attackerWarSun) {
        expect(pool.attacker.DREADNOUGHT).toEqual(Array(5).fill([5, 1]))
        expect(pool.attacker).toContainDice('WAR_SUN', [3, 3])
      } else {
        expect(pool.attacker.DREADNOUGHT).toBeUndefined()
      }
    },
  )
})
