import { describe, expect, it } from 'vitest'

import { DEFAULT_PLANET_ID, SPACE_SURFACE_ID } from '@/types'

import { combatTest } from '../utils/combat-test'
import { getSurfaceUnitIds } from '../utils/surface-units'

// NO_EXPLICIT_RULING
// TI Rules 2 interprets Eidolon Maximum in space as using either capacity
// or fleet supply. https://tirules2.com/F_naaz_rokha
describe.forEachSide('CAPACITY + EIDOLON_MAXIMUM + FLEET_POOL', () => {
  it.each([true, false])(
    'lets a lone Eidolon Maximum fight without transport (fleet limit enabled %s)',
    isEnabled => {
      const t = combatTest({
        mode: 'SPACE',
        attacker: {
          faction: 'NAAZ_ROKHA_ALLIANCE',
          units: { MECH: 1 },
          abilities: {
            EIDOLON_MAXIMUM: true,
            CAPACITY: true,
            FLEET_POOL: { isEnabled, fleetPool: 3 },
          },
        },
        defender: { faction: 'ARBOREC', units: { CRUISER: 1 } },
      })

      expect(t.attacker.units.MECH).toHaveLength(1)
      t.advanceTo('SPACE_COMBAT')
      t.advanceRound()
      expect(t.dicePool().attacker).toContainDice('MECH', [4, 4])
    },
  )

  it('reserves transport for infantry and spends spare fleet supply on mechs', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'NAAZ_ROKHA_ALLIANCE',
        units: { DREADNOUGHT: 1, INFANTRY: 1, MECH: 2 },
        abilities: {
          EIDOLON_MAXIMUM: true,
          CAPACITY: true,
          FLEET_POOL: {
            isEnabled: true,
            fleetPool: 2,
            shipPriority: [['DREADNOUGHT'], ['MECH']],
          },
        },
      },
      defender: { faction: 'ARBOREC', units: { CRUISER: 1 } },
    })

    expect(t.attacker.units.DREADNOUGHT).toHaveLength(1)
    expect(t.attacker.units.INFANTRY).toHaveLength(1)
    expect(t.attacker.units.MECH).toHaveLength(1)
  })

  it.each([
    ['MECH', 'FIGHTER'],
    ['FIGHTER', 'MECH'],
  ] as const)(
    'uses the last transport space for the preferred %s',
    (keep, remove) => {
      const t = combatTest({
        mode: 'SPACE',
        attacker: {
          faction: 'NAAZ_ROKHA_ALLIANCE',
          units: { DREADNOUGHT: 1, FIGHTER: 1, MECH: 1 },
          upgrades: ['FIGHTER'],
          abilities: {
            EIDOLON_MAXIMUM: true,
            CAPACITY: true,
            FLEET_POOL: {
              isEnabled: true,
              fleetPool: 1,
              shipPriority: [['DREADNOUGHT'], [keep], [remove]],
            },
          },
        },
        defender: { faction: 'ARBOREC', units: { CRUISER: 1 } },
      })

      expect(t.attacker.units.DREADNOUGHT).toHaveLength(1)
      expect(t.attacker.units[keep]).toHaveLength(1)
      expect(t.attacker.units[remove]).toBeUndefined()
    },
  )

  it('only counts and removes mechs in space when the fleet is full', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'NAAZ_ROKHA_ALLIANCE',
        units: {},
        placements: {
          [SPACE_SURFACE_ID]: { CRUISER: 1, MECH: 1 },
          [DEFAULT_PLANET_ID]: { MECH: 1 },
        },
        abilities: {
          EIDOLON_MAXIMUM: true,
          CAPACITY: true,
          FLEET_POOL: {
            isEnabled: true,
            fleetPool: 1,
            shipPriority: [['CRUISER'], ['MECH']],
          },
        },
      },
      defender: { faction: 'ARBOREC', units: { CRUISER: 1 } },
    })

    expect(t.attacker.units.CRUISER).toHaveLength(1)
    expect(t.attacker.units.MECH).toHaveLength(1)
    expect(getSurfaceUnitIds(t.state.attacker, DEFAULT_PLANET_ID)).toHaveLength(
      1,
    )
    t.advanceTo('SPACE_COMBAT')
    t.advanceRound()
    expect(t.dicePool().attacker).toContainDice('MECH', [4, 4])
  })

  it('still requires transport for an ordinary Eidolon', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'NAAZ_ROKHA_ALLIANCE',
        units: { CRUISER: 1, MECH: 1 },
        abilities: {
          CAPACITY: true,
          FLEET_POOL: { isEnabled: true, fleetPool: 3 },
        },
      },
      defender: { faction: 'ARBOREC', units: { CRUISER: 1 } },
    })

    expect(t.attacker.units.MECH).toBeUndefined()
  })
})
