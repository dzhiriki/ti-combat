import type { CombatStateConfig } from '@/hooks/combat-setup/build-combat-state'

export default [10, 15, 20, 25, 30, 35].map<CombatStateConfig>(fighters => {
  const side = { faction: 'ARBOREC', units: { FIGHTER: fighters } }
  return { system: 'TI4', mode: 'SPACE', attacker: side, defender: side }
})
