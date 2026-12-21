import { describe, expect, it } from 'vitest'

import { CombatSideState, makeVariantId } from '@/combat'
import { GALVANIZED } from '@/data/main/abilities/general/pre-galvanized'

import { combatTest } from '../utils/combat-test'

describe.forEachSide('PRE_GALVANIZED', () => {
  it('stores bonus dice without granting missing combat or unit ability values', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'ARBOREC',
        units: { CRUISER: 1, SPACE_DOCK: 1 },
        abilities: {
          PRE_GALVANIZED: {
            galvanizedUnits: [
              ['CRUISER', 1],
              ['SPACE_DOCK', 1],
            ],
          },
        },
      },
      defender: { faction: 'ARBOREC', units: { FIGHTER: 1 } },
    })

    const state = t.state
    const key = makeVariantId('SPACE_DOCK', [GALVANIZED])
    const stored = CombatSideState.resolveUnitStats(state.attacker, key)
    expect(stored?.COMBAT).toEqual([undefined, 0, 1])
    expect(stored?.UNIT_ABILITIES?.AFB).toEqual([undefined, 0, 1])

    const dock = CombatSideState.getUnitStats(state.attacker, key)
    expect(dock).toBeDefined()
    expect(dock?.COMBAT).toBeUndefined()
    expect(dock?.UNIT_ABILITIES?.SPACE_CANNON).toBeUndefined()
    expect(dock?.UNIT_ABILITIES?.BOMBARDMENT).toBeUndefined()
    expect(dock?.UNIT_ABILITIES?.AFB).toBeUndefined()
    for (const source of ['SPACE_CANNON', 'BOMBARDMENT', 'AFB'] as const) {
      expect(CombatSideState.collectDice(state, 'attacker', source)).toEqual({})
    }
    expect(CombatSideState.collectDice(state, 'attacker', 'COMBAT')).toEqual({
      CRUISER: [[1, 7, 2]],
    })
  })

  it('moves configured units into the Galvanized variant', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'ARBOREC',
        units: { CRUISER: 2 },
        abilities: {
          PRE_GALVANIZED: {
            isEnabled: true,
            galvanizedUnits: [['CRUISER', 1]],
          },
        },
      },
      defender: { faction: 'ARBOREC', units: { CRUISER: 1 } },
    })

    t.advanceTo('SPACE_COMBAT')

    const cruisers = t.attacker.units.CRUISER!
    expect(cruisers).toHaveLength(2)
    const galvanized = cruisers.filter(u => u.subtypes?.includes('Galvanized'))
    expect(galvanized).toHaveLength(1)
  })

  it('adds +1 combat die to galvanized units', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'ARBOREC',
        units: { CRUISER: 1 },
        abilities: {
          PRE_GALVANIZED: {
            isEnabled: true,
            galvanizedUnits: [['CRUISER', 1]],
          },
        },
      },
      defender: { faction: 'ARBOREC', units: { CRUISER: 1 } },
    })

    t.advanceTo('SPACE_COMBAT')
    t.advanceRound()

    const pool = t.dicePool()
    // Cruiser base combat [7, 1] -> galvanized [7, 2]
    expect(pool.attacker).toContainDice('CRUISER', [7, 2])
  })

  it('adds +1 die to unit abilities on galvanized units', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'ARBOREC',
        units: { DESTROYER: 1 },
        abilities: {
          PRE_GALVANIZED: {
            isEnabled: true,
            galvanizedUnits: [['DESTROYER', 1]],
          },
        },
      },
      defender: { faction: 'ARBOREC', units: { FIGHTER: 1 } },
    })

    // Stops after AFB dice are rolled (attacker AFB from destroyer)
    t.advanceToTiming('ANNOUNCE_RETREAT_STEP')

    const pool = t.dicePool()
    // Destroyer AFB base [9, 2] -> galvanized [9, 3]
    expect(pool.attacker).toContainDice('DESTROYER', [9, 3])
  })

  it('clamps galvanize count to available units', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'ARBOREC',
        units: { CRUISER: 2 },
        abilities: {
          PRE_GALVANIZED: {
            isEnabled: true,
            galvanizedUnits: [['CRUISER', 5]],
          },
        },
      },
      defender: { faction: 'ARBOREC', units: { CRUISER: 1 } },
    })

    t.advanceTo('SPACE_COMBAT')

    const cruisers = t.attacker.units.CRUISER!
    expect(cruisers).toHaveLength(2)
    const galvanized = cruisers.filter(u => u.subtypes?.includes('Galvanized'))
    expect(galvanized).toHaveLength(2)
  })

  it('leaves non-configured unit types untouched', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'ARBOREC',
        units: { CRUISER: 1, DREADNOUGHT: 1 },
        abilities: {
          PRE_GALVANIZED: {
            isEnabled: true,
            galvanizedUnits: [['CRUISER', 1]],
          },
        },
      },
      defender: { faction: 'ARBOREC', units: { CRUISER: 1 } },
    })

    t.advanceTo('SPACE_COMBAT')

    expect(t.attacker.units.CRUISER![0].subtypes).toContain('Galvanized')
    expect(t.attacker.units.DREADNOUGHT![0].subtypes).toBeUndefined()
  })
})
