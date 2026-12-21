import { describe, expect, it } from 'vitest'

import { all, currentUses, unitCount } from '../utils/branches'
import { combatTest } from '../utils/combat-test'

describe('COURAGEOUS_TO_THE_END + SPACE_CANNON_OFFENSE', () => {
  it('keeps the card unspent when space cannon destroys the last ship before combat', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: { faction: 'ARBOREC', units: { CRUISER: 1, PDS: 1 } },
      defender: {
        faction: 'ARBOREC',
        units: { CRUISER: 1 },
        abilities: { COURAGEOUS_TO_THE_END: true },
      },
    })

    t.advanceToTiming(
      'BEFORE_ASSIGN_HITS',
      { defender: 1 },
      'SPACE_CANNON_OFFENSE',
    )

    expect(t.step()).toHaveBranches(
      all(
        unitCount('attacker', 'CRUISER'),
        unitCount('defender', 'CRUISER'),
        currentUses('defender', 'COURAGEOUS_TO_THE_END'),
      ),
      [{ value: [1, 0, 1], probability: 1 }],
    )
  })
})
