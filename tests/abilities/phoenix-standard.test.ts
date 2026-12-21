import { describe, expect, it } from 'vitest'

import { combatTest } from '../utils/combat-test'
import {
  getSurfaceUnitIds,
  PLANET_1,
  PLANET_2,
  TWO_PLANET_INVASION,
} from '../utils/surface-units'

describe('PHOENIX_STANDARD', () => {
  it.each([1, 2])(
    'galvanizes one survivor per combat while tokens remain (starting with %i)',
    reinforcementTokens => {
      const t = combatTest({
        ...TWO_PLANET_INVASION,
        attacker: {
          faction: 'LAST_BASTION',
          units: {},
          placements: {
            [PLANET_1]: { INFANTRY: 2 },
            [PLANET_2]: { INFANTRY: 2 },
          },
          abilities: {
            PHOENIX_STANDARD: true,
            PRE_GALVANIZED: { reinforcementTokens },
          },
        },
        defender: {
          faction: 'ARBOREC',
          units: {},
          placements: {
            [PLANET_1]: { INFANTRY: 1 },
            [PLANET_2]: { INFANTRY: 1 },
          },
        },
      })

      t.advanceTo('COMPLETE', { defender: 1 })

      const side = t.state.attacker
      const survivors = (planet: typeof PLANET_1) =>
        getSurfaceUnitIds(side, planet)
          .map(id => side.unitType[id])
          .sort()
      expect(survivors(PLANET_1)).toEqual(['INFANTRY', 'INFANTRY:Galvanized'])
      expect(survivors(PLANET_2)).toEqual([
        'INFANTRY',
        reinforcementTokens === 2 ? 'INFANTRY:Galvanized' : 'INFANTRY',
      ])
      expect(side.abilities.PRE_GALVANIZED.reinforcementTokens).toBe(0)
    },
  )

  it('galvanizes a surviving cruiser at end of space combat', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'LAST_BASTION',
        units: { CRUISER: 3 },
        abilities: {
          PHOENIX_STANDARD: {
            isEnabled: true,
            spaceUnitPriority: [['CRUISER']],
          },
          PRE_GALVANIZED: { reinforcementTokens: 7 },
        },
      },
      defender: { faction: 'ARBOREC', units: { CRUISER: 1 } },
    })

    t.advanceTo('SPACE_COMBAT')
    t.advanceRound({ defender: 1 })
    t.advanceTo('COMPLETE')

    expect(t.isFinished()).toBe(true)
    expect(t.defender.units.CRUISER).toBeUndefined()
    expect(t.abilityLog('PHOENIX_STANDARD')).not.toHaveLength(0)
    expect(
      t.attacker.units.CRUISER!.some(u => u.subtypes?.includes('Galvanized')),
    ).toBe(true)
  })

  it('galvanizes a surviving infantry at end of ground combat', () => {
    const t = combatTest({
      mode: 'GROUND',
      attacker: {
        faction: 'LAST_BASTION',
        units: { INFANTRY: 3 },
        abilities: {
          PHOENIX_STANDARD: {
            isEnabled: true,
            groundUnitPriority: [['INFANTRY']],
          },
          PRE_GALVANIZED: { reinforcementTokens: 7 },
        },
      },
      defender: { faction: 'ARBOREC', units: { INFANTRY: 1 } },
    })

    t.advanceTo('GROUND_COMBAT')
    t.advanceRound({ defender: 1 })
    t.advanceTo('COMPLETE')

    expect(t.isFinished()).toBe(true)
    expect(t.defender.units.INFANTRY).toBeUndefined()
    expect(t.abilityLog('PHOENIX_STANDARD')).not.toHaveLength(0)
    expect(
      t.attacker.units.INFANTRY!.some(u => u.subtypes?.includes('Galvanized')),
    ).toBe(true)
  })

  it('fires when AFB ends combat by destroying the last defender unit', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'LAST_BASTION',
        units: { DESTROYER: 2 },
        abilities: {
          PHOENIX_STANDARD: {
            isEnabled: true,
            spaceUnitPriority: [['DESTROYER']],
          },
          PRE_GALVANIZED: { reinforcementTokens: 7 },
        },
      },
      defender: { faction: 'ARBOREC', units: { FIGHTER: 1 } },
    })

    // AFB: 2 destroyers roll at [9, 2] each = 4 dice → kill the fighter
    t.advanceTo('AFB')
    t.advanceRound({ defender: 1 })
    t.advanceTo('COMPLETE')

    expect(t.isFinished()).toBe(true)
    expect(t.defender.units.FIGHTER).toBeUndefined()
    expect(t.abilityLog('PHOENIX_STANDARD')).not.toHaveLength(0)
    expect(
      t.attacker.units.DESTROYER!.some(u => u.subtypes?.includes('Galvanized')),
    ).toBe(true)
  })

  it('falls through priority when the top type is gone', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'LAST_BASTION',
        units: { CRUISER: 3 },
        abilities: {
          PHOENIX_STANDARD: {
            isEnabled: true,
            // DESTROYER never existed — ability falls through to CRUISER
            spaceUnitPriority: [['DESTROYER'], ['CRUISER']],
          },
          PRE_GALVANIZED: { reinforcementTokens: 7 },
        },
      },
      defender: { faction: 'ARBOREC', units: { CRUISER: 1 } },
    })

    t.advanceTo('SPACE_COMBAT')
    t.advanceRound({ defender: 1 })
    t.advanceTo('COMPLETE')

    expect(t.abilityLog('PHOENIX_STANDARD')).not.toHaveLength(0)
    expect(
      t.attacker.units.CRUISER!.some(u => u.subtypes?.includes('Galvanized')),
    ).toBe(true)
  })

  it('does not fire when reinforcement tokens are zero', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'LAST_BASTION',
        units: { CRUISER: 3 },
        abilities: {
          PHOENIX_STANDARD: {
            isEnabled: true,
            spaceUnitPriority: [['CRUISER']],
          },
          PRE_GALVANIZED: { reinforcementTokens: 0 },
        },
      },
      defender: { faction: 'ARBOREC', units: { CRUISER: 1 } },
    })

    t.advanceTo('SPACE_COMBAT')
    t.advanceRound({ defender: 1 })
    t.advanceTo('COMPLETE')

    expect(t.defender.units.CRUISER).toBeUndefined()
    expect(t.abilityLog('PHOENIX_STANDARD')).toHaveLength(0)
    expect(
      t.attacker.units.CRUISER!.some(u => u.subtypes?.includes('Galvanized')),
    ).toBe(false)
  })

  it('does not fire when no prioritized unit type survives', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'LAST_BASTION',
        units: { CRUISER: 2 },
        abilities: {
          PHOENIX_STANDARD: {
            isEnabled: true,
            spaceUnitPriority: [['CRUISER']],
          },
          PRE_GALVANIZED: { reinforcementTokens: 7 },
        },
      },
      defender: { faction: 'ARBOREC', units: { CRUISER: 3 } },
    })

    // Defender kills both attacker cruisers; nothing left to galvanize
    t.advanceTo('SPACE_COMBAT')
    t.advanceRound({ attacker: 2 })
    t.advanceTo('COMPLETE')

    expect(t.attacker.units.CRUISER).toBeUndefined()
    expect(t.abilityLog('PHOENIX_STANDARD')).toHaveLength(0)
  })

  it('consumes a reinforcement token when galvanizing', () => {
    const t = combatTest({
      mode: 'SPACE',
      attacker: {
        faction: 'LAST_BASTION',
        units: { CRUISER: 3 },
        abilities: {
          PHOENIX_STANDARD: {
            isEnabled: true,
            spaceUnitPriority: [['CRUISER']],
          },
          PRE_GALVANIZED: { reinforcementTokens: 3 },
        },
      },
      defender: { faction: 'ARBOREC', units: { CRUISER: 1 } },
    })

    t.advanceTo('SPACE_COMBAT')
    t.advanceRound({ defender: 1 })
    t.advanceTo('COMPLETE')

    expect(t.abilityLog('PHOENIX_STANDARD')).not.toHaveLength(0)
    expect(t.state.attacker.abilities.PRE_GALVANIZED.reinforcementTokens).toBe(
      2,
    )
  })
})
