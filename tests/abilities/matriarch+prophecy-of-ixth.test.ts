import { describe, expect, it } from 'vitest'

import { combatTest } from '../utils/combat-test'

describe('MATRIARCH + PROPHECY_OF_IXTH', () => {
  it('improves committed fighters while leaving infantry at their printed combat value', () => {
    const t = combatTest({
      mode: 'GROUND',
      attacker: {
        faction: 'NAALU_COLLECTIVE',
        units: { FLAGSHIP: 1, FIGHTER: 1, INFANTRY: 1 },
        abilities: { PROPHECY_OF_IXTH: true },
      },
      defender: { faction: 'ARBOREC', units: { INFANTRY: 1 } },
    })

    t.advanceTo('GROUND_COMBAT')
    t.advanceRound()

    const { attacker } = t.dicePool()
    expect(attacker).toContainDice('FIGHTER', [7, 1])
    expect(attacker).toContainDice('INFANTRY', [8, 1])
  })
})
