import type { CombatStateConfig } from '@/hooks/combat-setup/build-combat-state'

// Both fleets can return to an earlier damage pattern. Several paths
// through a cycle can depend on the same unfinished round.
export default [
  { DREADNOUGHT: 4 },
  { DREADNOUGHT: 3, FIGHTER: 3 },
  { DREADNOUGHT: 3, FIGHTER: 6 },
].map<CombatStateConfig>(units => {
  const side = {
    faction: 'ARBOREC',
    units,
    abilities: { DURANIUM_ARMOR: true },
  }
  return { system: 'TI4', mode: 'SPACE', attacker: side, defender: side }
})
