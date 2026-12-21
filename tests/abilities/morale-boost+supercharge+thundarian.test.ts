import { describe, expect, it } from 'vitest'

import { combatTest } from '../utils/combat-test'

describe.forEachSide('MORALE_BOOST + SUPERCHARGE + THUNDARIAN', () => {
  it('keeps Morale Boost and Supercharge on both rolls without spending a second use', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'NOMAD',
        units: { CRUISER: 1 },
        abilities: {
          THUNDARIAN: { isEnabled: true, ownStrategyKind: 'ALWAYS' },
          MORALE_BOOST: { uses: 2 },
        },
      },
      defender: {
        faction: 'NAAZ_ROKHA_ALLIANCE',
        units: { CRUISER: 1 },
        abilities: { SUPERCHARGE: true },
      },
    })

    t.advanceTo('SPACE_COMBAT')
    t.advanceRound()

    for (const roll of [t.dicePool(-2), t.dicePool()]) {
      expect(roll.attacker).toContainDice('CRUISER', [6, 1])
      expect(roll.defender).toContainDice('CRUISER', [6, 1])
    }
    expect(t.state.attacker.abilities.MORALE_BOOST.uses).toBe(1)
    expect(t.state.defender.abilities.SUPERCHARGE.uses).toBe(0)

    t.advanceRound()
    expect(t.dicePool().attacker).toContainDice('CRUISER', [6, 1])
    expect(t.dicePool().defender).toContainDice('CRUISER', [7, 1])
    expect(t.state.attacker.abilities.MORALE_BOOST.uses).toBe(0)
    t.advanceRound()
    expect(t.dicePool().attacker).toContainDice('CRUISER', [7, 1])
  })
})
