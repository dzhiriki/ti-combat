import { describe, expect, it } from 'vitest'

import { combatTest } from '../utils/combat-test'

describe.forEachSide('TF_UPGRADE_LINKSHIP + TF_SMOTHERING_PRESENCE', () => {
  it('destroys an undamaged dreadnought that lost Sustain Damage', () => {
    const t = combatTest({
      system: 'TF',
      mode: 'SPACE',
      attacker: {
        faction: 'AVARICE_REX',
        units: { DESTROYER: 1 },
        abilities: {
          TF_UPGRADE_LINKSHIP: true,
          TF_SMOTHERING_PRESENCE: true,
          RETREAT: true,
        },
      },
      defender: { faction: 'AVARICE_REX', units: { DREADNOUGHT: 1 } },
    })

    t.advanceTo('SPACE_COMBAT')
    t.advanceRound()

    expect(t.defender.units.DREADNOUGHT).toBeUndefined()
  })
})
