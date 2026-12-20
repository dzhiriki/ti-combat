import type { CombatStateConfig } from '@/hooks/combat-setup/build-combat-state'

// Both fleets can return to an earlier damage pattern. Several paths
// through a cycle can depend on the same unfinished round.
const side = {
  faction: 'ARBOREC',
  units: { DREADNOUGHT: 4 },
  abilities: { DURANIUM_ARMOR: true },
}

export default {
  system: 'TI4',
  mode: 'SPACE',
  attacker: side,
  defender: side,
} satisfies CombatStateConfig
