import { describe, expect, it } from 'vitest'

import { combatTest } from '../utils/combat-test'

describe.forEachSide('SUPERCHARGE', () => {
  it('spends its use at round start and boosts combat dice only', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'NAAZ_ROKHA_ALLIANCE',
        units: { DESTROYER: 1 },
        abilities: { SUPERCHARGE: true },
      },
      defender: { faction: 'ARBOREC', units: { CARRIER: 1, FIGHTER: 1 } },
    })

    t.advanceTo('SPACE_COMBAT')
    expect(t.state.attacker.abilities.SUPERCHARGE.uses).toBe(1)
    t.advanceTo('AFB')
    expect(t.state.attacker.abilities.SUPERCHARGE.uses).toBe(0)
    t.advanceToTiming('ANNOUNCE_RETREAT_STEP')
    expect(t.dicePool().attacker).toContainDice('DESTROYER', [9, 2])

    t.advanceRound()
    expect(t.dicePool().attacker).toContainDice('DESTROYER', [8, 1])
  })

  it('applies -1 to combat rolls in ground combat', () => {
    const t = combatTest({
      mode: 'GROUND',
      attacker: {
        faction: 'NAAZ_ROKHA_ALLIANCE',
        units: { INFANTRY: 2 },
        abilities: { SUPERCHARGE: true },
      },
      defender: { faction: 'ARBOREC', units: { INFANTRY: 1 } },
    })

    t.advanceTo('GROUND_COMBAT')
    t.advanceRound()
    const pool = t.dicePool()

    // Infantry: 8 - 1(Supercharge) = 7
    expect(pool.attacker).toContainDice('INFANTRY', [7, 1])
  })
})
