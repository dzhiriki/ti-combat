import type { CombatStateConfig } from '@/hooks/combat-setup/build-combat-state'

export default [1, 2, 3, 4, 5].map<CombatStateConfig>(dreadnoughts => ({
  system: 'TI4',
  mode: 'SPACE',
  attacker: {
    faction: 'ARBOREC',
    units: { DREADNOUGHT: dreadnoughts, FIGHTER: 5 },
    abilities: { DURANIUM_ARMOR: true },
  },
  defender: {
    faction: 'ARBOREC',
    units: { DREADNOUGHT: dreadnoughts, FIGHTER: 6 },
  },
}))
