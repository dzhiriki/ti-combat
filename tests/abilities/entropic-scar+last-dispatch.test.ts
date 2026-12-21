import { describe, expect, it } from 'vitest'

import { combatTest } from '../utils/combat-test'

describe.forEachSide('ENTROPIC_SCAR + LAST_DISPATCH', () => {
  it('spares both damaged and undamaged ships that cannot use Sustain Damage', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'RAL_NEL',
        units: { FLAGSHIP: 1 },
        abilities: { LAST_DISPATCH: true, RETREAT: true },
      },
      defender: {
        faction: 'ARBOREC',
        units: { DREADNOUGHT: 2 },
        abilities: {
          ENTROPIC_SCAR: true,
          PRE_DAMAGED: { damagedUnits: [['DREADNOUGHT', 1]] },
        },
      },
    })

    t.advanceTo('SPACE_COMBAT')
    t.advanceRound()

    expect(t.abilityLog('LAST_DISPATCH')).toHaveLength(0)
    expect(t.defender.units.DREADNOUGHT).toHaveLength(2)
  })
})
