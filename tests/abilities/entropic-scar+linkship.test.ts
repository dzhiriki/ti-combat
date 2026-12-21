import { describe, expect, it } from 'vitest'

import { combatTest } from '../utils/combat-test'

describe.forEachSide('ENTROPIC_SCAR + TF_UPGRADE_LINKSHIP', () => {
  it('allows only the damaged dreadnought to be destroyed when two Linkships retreat', () => {
    const t = combatTest({
      system: 'TF',
      mode: 'SPACE',
      attacker: {
        faction: 'AVARICE_REX',
        units: { DESTROYER: 2 },
        abilities: { TF_UPGRADE_LINKSHIP: true, RETREAT: true },
      },
      defender: {
        faction: 'AVARICE_REX',
        units: { DREADNOUGHT: 2 },
        abilities: {
          ENTROPIC_SCAR: true,
          PRE_DAMAGED: { damagedUnits: [['DREADNOUGHT', 1]] },
        },
      },
    })

    t.advanceTo('SPACE_COMBAT')
    t.advanceRound()

    expect(t.defender.units.DREADNOUGHT).toHaveLength(1)
    expect(t.defender.units.DREADNOUGHT![0].isDamaged).toBeFalsy()
  })
})
