import { type CombatSide, SPACE_SURFACE_ID, type UnitId } from '@/types'

import { CombatSideState } from '../../combat-side-state/combat-side-state'
import type { CombatStateData } from '../../combat-state/types'
import type { AbilityCallContext } from '../types'

/** Matriarch and Morphwing let Commit Ground Forces split fighters in
 *  space between planets alongside the native ground forces. */
export function commitFighters(ctx: AbilityCallContext): void {
  const fighters = ctx.api.own.system
    .getUnits('FIGHTER', { includeVariants: true })
    .filter(id => ctx.api.own.getUnitSurface(id) === SPACE_SURFACE_ID)
  ctx.api.own.grantCategory(fighters, 'GROUND_FORCES')
}

/** Return this planet's fighters to space even if their source died.
 *  Fighters on other planets keep their grant until their own combat ends. */
export function returnCommittedFighters(state: CombatStateData): CombatSide[] {
  const moved: CombatSide[] = []
  for (const sideKey of ['attacker', 'defender'] as const) {
    const side = state[sideKey]
    const grants = side.unitGrants
    if (!grants) continue
    const next = { ...grants }
    const returning: UnitId[] = []
    for (const id in grants) {
      if (grants[id] !== 'GROUND_FORCES') continue
      // Fighters held back in space also received the temporary grant.
      const surface = side.unitSurface[id]
      if (surface !== state.activeSurfaceId && surface !== SPACE_SURFACE_ID)
        continue
      returning.push(id as UnitId)
      delete next[id]
    }
    if (!returning.length) continue
    side.unitGrants = Object.keys(next).length ? next : undefined
    CombatSideState.moveUnits(side, returning, SPACE_SURFACE_ID)
    moved.push(sideKey)
  }
  return moved
}
