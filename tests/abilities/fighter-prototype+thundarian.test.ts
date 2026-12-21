import { describe, expect, it } from 'vitest'

import { combatTest } from '../utils/combat-test'

describe.forEachSide('FIGHTER_PROTOTYPE + THUNDARIAN', () => {
  it('keeps Fighter Prototype on fighters only until the first round ends', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'NOMAD',
        units: { CARRIER: 1, FIGHTER: 1 },
        abilities: {
          THUNDARIAN: { isEnabled: true, ownStrategyKind: 'ALWAYS' },
          FIGHTER_PROTOTYPE: true,
        },
      },
      defender: { faction: 'ARBOREC', units: { CRUISER: 1 } },
    })

    t.advanceTo('SPACE_COMBAT')
    t.advanceRound()

    for (const roll of [t.dicePool(-2), t.dicePool()]) {
      expect(roll.attacker).toContainDice('FIGHTER', [7, 1])
      expect(roll.attacker).toContainDice('CARRIER', [9, 1])
    }
    t.advanceRound()
    expect(t.dicePool().attacker).toContainDice('FIGHTER', [9, 1])
  })
})
