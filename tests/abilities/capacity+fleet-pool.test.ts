import { describe, expect, it } from 'vitest'

import { combatTest } from '../utils/combat-test'

describe.forEachSide('CAPACITY + FLEET_POOL', () => {
  it.each([
    ['ARBOREC', true, 1],
    ['ARBOREC', false, 1],
    ['NAALU_COLLECTIVE', true, 2],
  ] as const)(
    'rechecks %s fleet supply after Space Cannon removes the carrier (capacity enabled %s)',
    (faction, capacity, survivors) => {
      const t = combatTest({
        mode: 'SPACE',
        attacker: {
          faction,
          units: { CARRIER: 1, FIGHTER: 4 },
          upgrades: ['FIGHTER'],
          abilities: {
            CAPACITY: capacity,
            FLEET_POOL: { isEnabled: true, fleetPool: 1 },
            UNIT_PRIORITY: { spaceUnitPriority: [['CARRIER'], ['FIGHTER']] },
          },
        },
        defender: { faction: 'ARBOREC', units: { PDS: 1, CRUISER: 1 } },
      })

      expect(t.attacker.units.FIGHTER).toHaveLength(4)
      t.advanceTo('SPACE_COMBAT', { attacker: 1 })
      expect(t.attacker.units.CARRIER).toBeUndefined()
      expect(t.attacker.units.FIGHTER).toHaveLength(survivors)
    },
  )

  it('rechecks cargo and fleet supply when the fleet limit removes a carrier at setup', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'ARBOREC',
        units: { CRUISER: 1, CARRIER: 1, FIGHTER: 3, INFANTRY: 1 },
        upgrades: ['FIGHTER'],
        abilities: {
          CAPACITY: true,
          FLEET_POOL: {
            isEnabled: true,
            fleetPool: 1,
            shipPriority: [['CRUISER'], ['FIGHTER'], ['CARRIER']],
          },
        },
      },
      defender: { faction: 'ARBOREC', units: { CRUISER: 1 } },
    })

    expect(t.attacker.units.CRUISER).toHaveLength(1)
    expect(t.attacker.units.CARRIER).toBeUndefined()
    expect(t.attacker.units.FIGHTER).toBeUndefined()
    expect(t.attacker.units.INFANTRY).toBeUndefined()
  })

  it('rechecks unlisted Morphwings when the fleet limit removes A Strangled Whisper', () => {
    const t = combatTest({
      system: 'TF',
      mode: 'SPACE',
      attacker: {
        faction: 'SICKENING_LURCH',
        units: { FLAGSHIP: 1, CRUISER: 1, FIGHTER: 3 },
        abilities: {
          TF_UPGRADE_MORPHWING: true,
          CAPACITY: true,
          FLEET_POOL: {
            isEnabled: true,
            fleetPool: 1,
            shipPriority: [['CRUISER'], ['FLAGSHIP']],
          },
        },
      },
      defender: { faction: 'AVARICE_REX', units: { CRUISER: 1 } },
    })

    expect(t.attacker.units.CRUISER).toHaveLength(1)
    expect(t.attacker.units.FLAGSHIP).toBeUndefined()
    expect(t.attacker.units.FIGHTER).toBeUndefined()
  })

  it('excludes dock-supported Fighter II units from fleet supply', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: { faction: 'ARBOREC', units: { CRUISER: 1 } },
      defender: {
        faction: 'ARBOREC',
        units: { SPACE_DOCK: 1, CRUISER: 1, FIGHTER: 4 },
        upgrades: ['FIGHTER'],
        abilities: {
          CAPACITY: true,
          FLEET_POOL: { isEnabled: true, fleetPool: 1 },
        },
      },
    })

    t.advanceTo('SPACE_COMBAT')
    expect(t.defender.units.CRUISER).toHaveLength(1)
    expect(t.defender.units.FIGHTER).toHaveLength(3)
  })

  it('excess beyond capacity overflows to fleet pool', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'NAALU_COLLECTIVE',
        // Carrier(cap 4) + 8 Fighter IIs (CAPACITY_COST:1, FLEET_POOL_COST:0.5)
        // 4 fit in capacity, 4 excess → 4 × 0.5 = 2 fleet pool
        // Total fleet pool: carrier(1) + 2 = 3 ≤ 8 → all survive
        units: { CARRIER: 1, FIGHTER: 8 },
        upgrades: ['FIGHTER'],
        abilities: {
          CAPACITY: true,
          FLEET_POOL: {
            isEnabled: true,
            fleetPool: 8,
            shipPriority: [['CARRIER'], ['FIGHTER']],
          },
        },
      },
      defender: {
        faction: 'ARBOREC',
        units: { CRUISER: 1 },
      },
    })

    t.advanceTo('SPACE_COMBAT')

    t.advanceRound()

    expect(t.attacker.units.CARRIER).toHaveLength(1)
    expect(t.attacker.units.FIGHTER).toHaveLength(8)
  })

  it('removes fighters exceeding both capacity and fleet pool', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'NAALU_COLLECTIVE',
        // Cruiser(cap 0) + 6 Fighter IIs: all 6 exceed capacity → 6 × 0.5 = 3 fleet pool
        // Total fleet pool: cruiser(1) + 3 = 4, pool = 3 → excess 1 → remove 2 fighters
        units: { CRUISER: 1, FIGHTER: 6 },
        upgrades: ['FIGHTER'],
        abilities: {
          CAPACITY: true,
          FLEET_POOL: {
            isEnabled: true,
            fleetPool: 3,
            shipPriority: [['CRUISER'], ['FIGHTER']],
          },
        },
      },
      defender: {
        faction: 'ARBOREC',
        units: { CRUISER: 1 },
      },
    })

    t.advanceTo('SPACE_COMBAT')

    t.advanceRound()

    expect(t.attacker.units.CRUISER).toHaveLength(1)
    expect(t.attacker.units.FIGHTER).toHaveLength(4)
  })

  it('fighter overflow spills to the fleet pool instead of evicting infantry', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'NAALU_COLLECTIVE',
        // Carrier(cap 4) + 2 infantry + 4 Fighter IIs: the infantry claim
        // their capacity first, 2 fighters ride along, 2 are in excess →
        // 2 × 0.5 = 1 fleet pool. Pool: carrier 1 + 1 = 2 ≤ 3 → nothing
        // is removed. (Counting the fighters against capacity would have
        // evicted the infantry for an overflow the fleet pool already
        // prices in.)
        units: { CARRIER: 1, INFANTRY: 2, FIGHTER: 4 },
        upgrades: ['FIGHTER'],
        abilities: {
          CAPACITY: true,
          FLEET_POOL: {
            isEnabled: true,
            fleetPool: 3,
            shipPriority: [['CARRIER'], ['FIGHTER']],
          },
        },
      },
      defender: {
        faction: 'ARBOREC',
        units: { CRUISER: 1 },
      },
    })

    t.advanceTo('SPACE_COMBAT')

    expect(t.attacker.units.CARRIER).toHaveLength(1)
    expect(t.attacker.units.INFANTRY).toHaveLength(2)
    expect(t.attacker.units.FIGHTER).toHaveLength(4)
  })

  it('defers fighter overflow during combat and enforces it after the last round', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'NAALU_COLLECTIVE',
        // Carrier(cap 4) + 4 Fighter IIs — within capacity at start
        units: { CARRIER: 1, FIGHTER: 4 },
        upgrades: ['FIGHTER'],
        abilities: {
          CAPACITY: true,
          FLEET_POOL: {
            isEnabled: true,
            fleetPool: 1,
            shipPriority: [['CARRIER'], ['FIGHTER']],
          },
          UNIT_PRIORITY: {
            spaceUnitPriority: [['CARRIER'], ['FIGHTER']],
          },
        },
      },
      defender: {
        faction: 'ARBOREC',
        units: { CRUISER: 2 },
      },
    })

    t.advanceTo('SPACE_COMBAT')
    expect(t.attacker.units.FIGHTER).toHaveLength(4)

    // Carrier destroyed during round — fighters exceed capacity
    // But during combat, capacity is not checked → all 4 fighters keep fighting
    t.advanceRound({ attacker: 1 })

    expect(t.attacker.units.CARRIER).toBeUndefined()
    expect(t.attacker.units.FIGHTER).toHaveLength(4)

    t.advanceRound({ defender: 2 })
    expect(t.isFinished()).toBe(true)
    expect(t.attacker.units.FIGHTER).toHaveLength(2)
  })

  it('uses printed capacity for fleet supply even with cargo removal disabled', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'NAALU_COLLECTIVE',
        // Four ride on the carrier. Two more share one fleet slot.
        units: { CARRIER: 1, FIGHTER: 6 },
        upgrades: ['FIGHTER'],
        abilities: {
          FLEET_POOL: {
            isEnabled: true,
            fleetPool: 2,
            shipPriority: [['CARRIER'], ['FIGHTER']],
          },
        },
      },
      defender: {
        faction: 'ARBOREC',
        units: { CRUISER: 1 },
      },
    })

    t.advanceTo('SPACE_COMBAT')

    t.advanceRound()

    expect(t.attacker.units.CARRIER).toHaveLength(1)
    expect(t.attacker.units.FIGHTER).toHaveLength(6)
  })

  it('fleet pool disabled: excess fighters overflow freely', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'NAALU_COLLECTIVE',
        // Fleet pool disabled = infinite → excess fighters overflow without limit
        units: { CARRIER: 1, FIGHTER: 6 },
        upgrades: ['FIGHTER'],
        abilities: { CAPACITY: true },
      },
      defender: {
        faction: 'ARBOREC',
        units: { CRUISER: 1 },
      },
    })

    // 6 fighters, 4 capacity, but fleet pool is infinite → all survive
    expect(t.attacker.units.CARRIER).toHaveLength(1)
    expect(t.attacker.units.FIGHTER).toHaveLength(6)
  })
})
