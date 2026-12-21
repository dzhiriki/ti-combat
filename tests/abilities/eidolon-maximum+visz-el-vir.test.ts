import { describe, expect, it } from 'vitest'

import { combatTest } from '../utils/combat-test'

describe.forEachSide('EIDOLON_MAXIMUM + VISZ_EL_VIR', () => {
  it('removes only the flagship bonus when Visz El Vir is destroyed', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'NAAZ_ROKHA_ALLIANCE',
        units: { FLAGSHIP: 1, MECH: 1 },
        abilities: {
          EIDOLON_MAXIMUM: true,
          SUSTAIN_DAMAGE: false,
          UNIT_PRIORITY: { spaceUnitPriority: [['FLAGSHIP'], ['MECH']] },
        },
      },
      defender: { faction: 'ARBOREC', units: { CRUISER: 1 } },
    })

    t.advanceTo('SPACE_COMBAT')
    t.advanceRound({ attacker: 1 })
    expect(t.attacker.units.FLAGSHIP).toBeUndefined()
    const firstRound = t.dicePool()

    t.advanceRound()
    expect(t.dicePool().attacker).toContainDice('MECH', [4, 4])
    expect(firstRound.attacker).toContainDice('MECH', [4, 5])
  })

  it('adds a fifth die to Eidolon Maximum in ground combat', () => {
    const t = combatTest({
      mode: 'GROUND',
      attacker: {
        faction: 'NAAZ_ROKHA_ALLIANCE',
        units: { FLAGSHIP: 1, MECH: 1 },
        abilities: { EIDOLON_MAXIMUM: true },
      },
      defender: { faction: 'ARBOREC', units: { INFANTRY: 1 } },
    })

    t.advanceTo('GROUND_COMBAT')
    t.advanceRound()
    expect(t.dicePool().attacker).toContainDice('MECH', [4, 5])
  })
})
