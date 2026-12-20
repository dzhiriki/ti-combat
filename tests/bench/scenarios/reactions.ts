import type { CombatStateConfig } from '@/hooks/combat-setup/build-combat-state'

// These effects depend on both sides. Keep the full branch and ability
// scripts represented alongside rounds that can resolve independently.
const fleet = { DREADNOUGHT: 2, CRUISER: 1, FIGHTER: 5 }
const ground = { INFANTRY: 7, MECH: 2 }

export default [
  {
    system: 'TI4',
    mode: 'SPACE',
    attacker: {
      faction: 'MENTAK_COALITION',
      units: { FLAGSHIP: 1, DREADNOUGHT: 2, FIGHTER: 6 },
    },
    defender: { faction: 'ARBOREC', units: fleet },
  },
  {
    system: 'TI4',
    mode: 'SPACE',
    attacker: {
      faction: 'ARBOREC',
      units: fleet,
      abilities: { DIRECT_HIT: { uses: 1 } },
    },
    defender: {
      faction: 'ARBOREC',
      units: fleet,
      abilities: { REFLECTIVE_SHIELDING: true },
    },
  },
  {
    system: 'TI4',
    mode: 'GROUND',
    attacker: {
      faction: 'SARDAKK_NORR',
      units: ground,
      abilities: { VALKYRIE_PARTICLE_WEAVE: true },
    },
    defender: { faction: 'ARBOREC', units: ground },
  },
] satisfies CombatStateConfig[]
