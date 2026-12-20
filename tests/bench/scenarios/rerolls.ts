import type { CombatStateConfig } from '@/hooks/combat-setup/build-combat-state'

const fleet = { DREADNOUGHT: 2, CRUISER: 2, FIGHTER: 9 }

export default [
  // Reroll the defender's entire pool, then reroll its remaining misses.
  {
    system: 'TI4',
    mode: 'SPACE',
    attacker: {
      faction: 'ARBOREC',
      units: fleet,
      abilities: { WAR_FUNDING: true },
    },
    defender: {
      faction: 'BARONY_OF_LETNEV',
      units: fleet,
      abilities: { MUNITIONS_RESERVES: { uses: 1 } },
    },
  },
  // Cancel unfavorable results and repeat the roll within the same round.
  {
    system: 'TI4',
    mode: 'SPACE',
    attacker: {
      faction: 'NOMAD',
      units: fleet,
      abilities: { THUNDARIAN: true },
    },
    defender: { faction: 'ARBOREC', units: fleet },
  },
] satisfies CombatStateConfig[]
