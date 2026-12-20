import type { CombatStateConfig } from '@/hooks/combat-setup/build-combat-state'

export default [7, 10, 13, 16, 19, 22, 25].map<CombatStateConfig>(infantry => ({
  system: 'TI4',
  mode: 'GROUND',
  attacker: { faction: 'ARBOREC', units: { INFANTRY: infantry, MECH: 3 } },
  defender: {
    faction: 'ARBOREC',
    units: { INFANTRY: infantry, MECH: 2, PDS: 2 },
  },
}))
