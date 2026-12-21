import { describe, expect, it } from 'vitest'

import { combatTest } from '../utils/combat-test'

describe.forEachSide('LAST_DISPATCH + PUBLICIZE_WEAPON_SCHEMATICS', () => {
  it('destroys a war sun that lost Sustain Damage', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'RAL_NEL',
        units: { FLAGSHIP: 1 },
        abilities: { LAST_DISPATCH: true, RETREAT: true },
      },
      defender: {
        faction: 'ARBOREC',
        units: { WAR_SUN: 1 },
        abilities: { PUBLICIZE_WEAPON_SCHEMATICS: true },
      },
    })

    t.advanceTo('SPACE_COMBAT')
    t.advanceRound()

    expect(t.abilityLog('LAST_DISPATCH')).not.toHaveLength(0)
    expect(t.defender.units.WAR_SUN).toBeUndefined()
  })
})
