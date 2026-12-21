import { describe, expect, it } from 'vitest'

import { CombatSideState } from '@/combat'
import { createStatsInvoke } from '@/utils/create-stats-invoke'

import { combatTest } from '../utils/combat-test'

describe.forEachSide('CAVALRY', () => {
  it('supplies the barrage value and base dice while keeping any stored bonus', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'ARBOREC',
        units: { CRUISER: 1 },
        abilities: {
          TEST_BONUS_DICE: true,
          CAVALRY: { isEnabled: true, unitType: 'CRUISER' },
        },
      },
      defender: { faction: 'ARBOREC', units: { FIGHTER: 1 } },
      customAbilities: [
        {
          key: 'TEST_BONUS_DICE',
          name: 'Bonus dice',
          params: { isEnabled: false, uses: Infinity },
          invoke: [
            createStatsInvoke('CRUISER', {
              COMBAT: [undefined, 0, 1],
              UNIT_ABILITIES: { AFB: [undefined, 0, 2] },
            }),
          ],
        },
      ],
    })

    const before = CombatSideState.getUnitStats(t.state.attacker, 'CRUISER')
    expect(before?.COMBAT).toBeUndefined()
    expect(before?.UNIT_ABILITIES?.AFB).toBeUndefined()
    expect(CombatSideState.collectDice(t.state, 'attacker', 'COMBAT')).toEqual(
      {},
    )

    t.advanceToTiming('ANNOUNCE_RETREAT_STEP')
    expect(t.dicePool().attacker).toContainDice('CRUISER', [8, 5])
    t.advanceRound()
    expect(t.dicePool().attacker).toContainDice('CRUISER', [7, 3])
  })

  it('grants Nomad flagship combat stats to chosen ship', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'ARBOREC',
        units: { CRUISER: 2 },
        abilities: {
          CAVALRY: { isEnabled: true, unitType: 'CRUISER' },
        },
      },
      defender: { faction: 'ARBOREC', units: { CRUISER: 1 } },
    })

    t.advanceTo('SPACE_COMBAT')
    t.advanceRound()

    expect(t.abilityLog('CAVALRY')).not.toHaveLength(0)
    expect(
      t.attacker.units.CRUISER!.some(u => u.subtypes?.includes('Cavalry')),
    ).toBe(true)

    const pool = t.dicePool()
    // Cavalry cruiser gets Nomad flagship stats: [7, 2]
    expect(pool.attacker).toContainDice('CRUISER', [7, 2])
    // Regular cruiser: [7, 1]
    expect(pool.attacker).toContainDice('CRUISER', [7, 1])
  })

  it('grants Sustain Damage to chosen ship and uses it in combat', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'ARBOREC',
        units: { CRUISER: 1 },
        abilities: {
          CAVALRY: { isEnabled: true, unitType: 'CRUISER' },
          SUSTAIN_DAMAGE: { spacePriority: [['CRUISER:Cavalry', true]] },
        },
      },
      defender: { faction: 'ARBOREC', units: { CRUISER: 1 } },
    })

    t.advanceTo('SPACE_COMBAT')
    t.advanceRound({ attacker: 1 })

    expect(t.abilityLog('SUSTAIN_DAMAGE')).not.toHaveLength(0)
    const cavalry = t.attacker.units.CRUISER!.find(u =>
      u.subtypes?.includes('Cavalry'),
    )
    expect(cavalry?.isDamaged).toBe(true)
    expect(t.attacker.units.CRUISER).toHaveLength(1)
  })
})
