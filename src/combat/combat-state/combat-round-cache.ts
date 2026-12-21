import type { CombatSide, SurfaceId } from '@/types'

import type { AbilityTiming, InvokeCollections } from '../abilities-engine'
import { needsJointRoll } from '../abilities-engine/independent-hits'
import { CombatSideState } from '../combat-side-state/combat-side-state'
import { singlePoolHits } from '../dice-math/fast-mode'
import type { HitsDist } from '../dice-math/reroll-strategy'
import { prepareSideDice } from '../dice-math/run-dice-math'
import { canonicalizeUnitState } from '../utils/canonicalize-unit-state'
import {
  clonePendingSteps,
  cloneStateForBranch,
  collectSideDice,
  CombatState,
} from './combat-state'
import { isCombatMeta } from './phase-utils'
import {
  isDiceRollContext,
  type MetaPhase,
  type DiceRollContext,
  type SideStateData,
} from './types'

const ROUND_END_TIMINGS: AbilityTiming[] = [
  'RETREAT_STEP',
  'END_OF_COMBAT_ROUND',
  'AFTER_COMBAT_ROUND',
]
const CLEANUP_TIMINGS: AbilityTiming[] = [
  'AFTER_ASSIGN_HITS_STEP',
  'CLEANUP_ROUND',
]

export interface ResolvedSide {
  source: SideStateData
  invokes: InvokeCollections[CombatSide]
  canonicalUnits?: SideStateData['unitState']
}

interface SideRound extends ResolvedSide {
  surface: SurfaceId
  context: CombatState['data']
  candidates: CombatState['_allInvokes'][CombatSide]
  opponentRestrictions: SideStateData['unitAbilityRestrictions']
  rolls?: HitsDist
  restart?: ResolvedSide
  beforeAssignment: ResolvedSide[]
  afterHits: ResolvedSide[]
}

interface RoundOutcome {
  side: ResolvedSide
  probability: number
}

export interface CombatRound {
  remaining?: CombatState['pendingSteps']
  attacker: RoundOutcome[]
  defender: RoundOutcome[]
}

// Hit pools and this round's sustain flags are absent from the round-start
// hash. A nested unit ability can leave them set before the combat roll.
function canCacheSide(data: SideStateData): boolean {
  if (data.hitPool || data._needsCanonicalize) return false
  for (const id in data.unitState) {
    if (data.unitState[id].usedSustainThisRound) return false
  }
  return true
}

/** Only the scheduler's ordinary, two-sided combat roll can use the
 *  precomputed transitions. A nested or custom roll owns its continuation. */
function standardRoll(
  state: CombatState,
  phase: MetaPhase[],
): DiceRollContext | undefined {
  if (state._logger || phase.length !== 1 || !isCombatMeta(phase[0]))
    return undefined
  const next = state.pendingSteps.at(-2)
  if (
    next?.kind !== 'timing' ||
    !next.standardRound ||
    next.phase[0] !== phase[0]
  )
    return undefined
  const ctx = state.currentGroupData
  if (
    !isDiceRollContext(ctx) ||
    ctx.hitSource !== 'COMBAT' ||
    ctx.isUnitAbility ||
    ctx.firing.length !== 2 ||
    ctx.selfTarget ||
    ctx.customDice ||
    ctx.sourceSurfaceId !== undefined ||
    ctx.sourceUnits ||
    ctx.abilitiesOverride
  )
    return undefined
  return ctx
}

type Split = 'assignment' | 'end' | undefined

/** Check every reachable handler, including guards that might be false for
 *  this particular hit count. A reaction by the other side depends on the
 *  emitting side even if it only changes the reacting side's own hits. */
function splitUntil(state: CombatState, meta: MetaPhase): Split {
  let jointAssignment = false
  for (const side of ['attacker', 'defender'] as const) {
    const bucket = state._invokes[side].get(meta)!
    if (bucket.has('AFTER_DICE_ROLL') || bucket.has('AFTER_DICE_ROLL_STEP'))
      return undefined
    const other =
      state._invokes[CombatSideState.getOpponentSide(side)].get(meta)!
    const checked = new Map<AbilityTiming, boolean>()
    const independent = (timing: AbilityTiming): boolean => {
      const entries = bucket.get(timing)
      if (!entries) return true
      const known = checked.get(timing)
      if (known !== undefined) return known
      // A back edge reaches this temporary false. Completed subtrees can
      // be shared by multiple triggers without being mistaken for cycles.
      checked.set(timing, false)
      for (const { ability, invoke } of entries) {
        // A factory could install new handlers when a finite use is billed.
        if (
          !invoke.independentHits ||
          invoke.declaration ||
          typeof ability.invoke === 'function'
        )
          return false
        for (const trigger of invoke.triggers ?? []) {
          // Opposing independent handlers never receive this side's event.
          // Follow the emitting side's own listeners recursively.
          if (
            other.get(trigger)?.some(entry => !entry.invoke.independentHits) ||
            !independent(trigger)
          )
            return false
        }
      }
      checked.set(timing, true)
      return true
    }
    if (!independent('BEFORE_ASSIGN_HITS')) return undefined
    for (const timing of ROUND_END_TIMINGS) {
      if (bucket.has(timing)) jointAssignment = true
    }
    if (!CLEANUP_TIMINGS.every(independent)) jointAssignment = true
  }
  return jointAssignment || state.params.hasDestroyAbilities(state._invokes)
    ? 'assignment'
    : 'end'
}

/** One simulation's deterministic combat transitions. A fleet facing many
 *  opponents rolls the same dice and responds identically to a given hit
 *  count whenever its remaining abilities act only on its own units. */
export class CombatRoundCache {
  // oxlint-disable-next-line no-unused-private-class-members -- accessed via this[side]
  private attacker = new Map<string, SideRound>()
  // oxlint-disable-next-line no-unused-private-class-members -- accessed via this[side]
  private defender = new Map<string, SideRound>()
  private splits = new WeakMap<
    InvokeCollections,
    { meta: MetaPhase; until: Split }
  >()

  private split(state: CombatState, meta: MetaPhase): Split {
    const cached = this.splits.get(state._invokes)
    if (cached?.meta === meta) return cached.until
    // Publish both indexes as shared. Registration changes (including a
    // last use) will take a private copy and get a fresh eligibility check.
    state._invokesOwned.attacker = state._invokesOwned.defender = false
    const until = splitUntil(state, meta)
    this.splits.set(state._invokes, { meta, until })
    return until
  }

  /** Canceled rolls can all lead to the same fresh roll (Thundarian).
   *  Give it a distinct identity from a new round: its start-of-round
   *  effects have already run. Resume the actual dice script on a miss. */
  restart(state: CombatState): CombatRound | undefined {
    const step = state.peekStep()
    if (
      step?.kind !== 'timing' ||
      step.timing !== 'BEFORE_DICE_ROLL' ||
      step.frame
    )
      return undefined
    const ctx = standardRoll(state, step.phase)
    if (
      !ctx ||
      ctx.modifiers ||
      !canCacheSide(state.data.attacker) ||
      !canCacheSide(state.data.defender)
    )
      return undefined
    const resume = (side: CombatSide) => {
      const round = this.side(state, side)
      round.restart ??= { source: round.source, invokes: round.invokes }
      return [{ side: round.restart, probability: 1 }]
    }
    return {
      attacker: resume('attacker'),
      defender: resume('defender'),
      remaining: state.pendingSteps,
    }
  }

  roll(
    state: CombatState,
    phase: MetaPhase[],
    collapseThreshold?: number,
  ): CombatRound | undefined {
    const ctx = standardRoll(state, phase)
    if (!ctx) return undefined
    // Only AFTER_DICE_ROLL and AFTER_DICE_ROLL_STEP should remain.
    const group = state.pendingSteps.at(-1)!
    if (group.kind !== 'group' || group.steps.length !== 2) return undefined
    // Only changes that finish before the dice are rolled. Deferred use
    // billing, rerolls, custom pools and roll effects need the joint kernel.
    for (const mod of ctx.modifiers ?? []) {
      if (
        mod.wasDeclaration ||
        (mod.type !== 'HIT_VALUE' &&
          mod.type !== 'SET_DICE_COUNT' &&
          mod.type !== 'ADD_DICE_COUNT' &&
          mod.type !== 'ADD_DICE_GROUP')
      )
        return undefined
    }

    const until = this.split(state, phase[0])
    if (
      !until ||
      !canCacheSide(state.data.attacker) ||
      !canCacheSide(state.data.defender)
    )
      return undefined
    const attacker = this.side(state, 'attacker')
    const defender = this.side(state, 'defender')
    const attackRolls = getRolls(
      state,
      attacker,
      'attacker',
      ctx,
      collapseThreshold,
    )
    const defenseRolls = getRolls(
      state,
      defender,
      'defender',
      ctx,
      collapseThreshold,
    )
    const receive = (
      round: SideRound,
      side: CombatSide,
      incoming: HitsDist,
    ) => {
      const cache = until === 'end' ? round.afterHits : round.beforeAssignment
      return incoming.map(({ hits, probability }) => {
        let result = cache[hits]
        if (!result) {
          const branch = receiveHits(state, side, hits, phase, until)
          if (until === 'end') result = this.side(branch, side)
          else {
            const source = branch.data[side]
            source._unitStateShared = true
            source._hitPoolShared = true
            result = { source, invokes: branch._invokes[side] }
          }
          cache[hits] = result
        }
        return { side: result, probability }
      })
    }
    try {
      return {
        attacker: receive(attacker, 'attacker', defenseRolls),
        defender: receive(defender, 'defender', attackRolls),
        // Drop only the dice group and BEFORE_ASSIGN_HITS. The unmodified
        // tail will assign both hit pools and handle destruction together.
        remaining:
          until === 'assignment' ? state.pendingSteps.slice(0, -2) : undefined,
      }
    } catch (error) {
      if (error !== needsJointRoll) throw error
      // The original roll is still pending. Discard the private branch and
      // let the scheduler execute the ordinary roll with both sides present.
      this.splits.set(state._invokes, { meta: phase[0], until: undefined })
      return undefined
    } finally {
      state.params.setCombatState(state)
    }
  }

  private side(state: CombatState, side: CombatSide): SideRound {
    const source = state.data[side]
    const opponentRestrictions =
      state.data[CombatSideState.getOpponentSide(side)].unitAbilityRestrictions
    const surface = state.data.activeSurfaceId
    const invokes = state._invokes[side]
    const candidates = state._allInvokes[side]
    // A repair can defer canonicalization until the next round. Hashing
    // earlier would move damage between units before END_OF_COMBAT.
    const key = canCacheSide(source)
      ? CombatSideState.getHash(source, surface)
      : undefined
    const cached = key && this[side].get(key)
    if (
      cached &&
      cached.context.roundBonuses === state.data.roundBonuses &&
      cached.context.invasion === state.data.invasion &&
      cached.context.planetUses === state.data.planetUses &&
      cached.context._nextCode === state.data._nextCode &&
      cached.surface === surface &&
      cached.invokes === invokes &&
      cached.candidates === candidates &&
      cached.source.unitType === source.unitType &&
      cached.source.unitStats === source.unitStats &&
      cached.source.unitGrants === source.unitGrants &&
      cached.source.unitSurface === source.unitSurface &&
      cached.source.unitAbilityRestrictions ===
        source.unitAbilityRestrictions &&
      cached.opponentRestrictions === opponentRestrictions
    )
      return cached

    source._unitStateShared = true
    const round = {
      source,
      context: state.data,
      surface,
      invokes,
      candidates,
      opponentRestrictions,
      beforeAssignment: [],
      afterHits: [],
    }
    if (key) this[side].set(key, round)
    return round
  }
}

/** Only cache unmodified rolls. Even a modifier on your own dice can
 *  depend on the opponent or be limited to the opening round. */
function getRolls(
  state: CombatState,
  round: SideRound,
  side: CombatSide,
  ctx: DiceRollContext,
  collapseThreshold?: number,
): HitsDist {
  const modified = ctx.modifiers?.some(m => m.side === side)
  if (!modified && round.rolls) return round.rolls
  const dice = collectSideDice(state.data, side, ctx, undefined)
  if (modified)
    prepareSideDice(
      dice,
      ctx.modifiers!,
      side,
      round.source.unitStats,
      'COMBAT',
      false,
    )
  const rolls = singlePoolHits(dice, collapseThreshold)
  if (!modified) round.rolls = rolls
  return rolls
}

/** Execute the usual assignment, triggers and cleanup on a private branch.
 *  The opposite side receives no hits and its result is discarded. Both
 *  participants' results are combined before testing for combat end. */
function receiveHits(
  state: CombatState,
  side: CombatSide,
  hits: number,
  phase: MetaPhase[],
  until: 'assignment' | 'end',
): CombatState {
  const data = cloneStateForBranch(state.data)
  const result = data[side]
  if (hits > 0) {
    result.hitPool = { base: hits, additional: 0, custom: [] }
    result._hitPoolShared = false
  }
  const branch = CombatState.fromData(data, state.params, state)
  branch._independentSide = side
  if (until === 'assignment') {
    branch.pushScript([{ kind: 'timing', timing: 'BEFORE_ASSIGN_HITS', phase }])
  } else {
    branch.pushScript([
      ...branch.getAssignHitsScript(phase),
      { kind: 'timing', timing: 'AFTER_ASSIGN_HITS_STEP', phase },
      { kind: 'timing', timing: 'CLEANUP_ROUND', phase },
    ])
  }
  const outcomes = branch.advance()
  if (outcomes.length !== 1 || outcomes[0].state !== branch)
    throw needsJointRoll
  return branch
}

/** Rejoin independently resolved snapshots on a fresh branch, keeping
 *  finite ability uses and their post-use invoke indexes together. */
export function combineSides(
  state: CombatState,
  round: CombatRound,
  attacker: ResolvedSide,
  defender: ResolvedSide,
  meta: MetaPhase,
): CombatState {
  const next = CombatState.fromData(
    {
      ...state.data,
      attacker: { ...attacker.source },
      defender: { ...defender.source },
    },
    state.params,
    state,
  )
  if (
    attacker.invokes !== next._invokes.attacker ||
    defender.invokes !== next._invokes.defender
  ) {
    next._invokes = { attacker: attacker.invokes, defender: defender.invokes }
  }
  if (round.remaining) next.pendingSteps = clonePendingSteps(round.remaining)
  else if (next.getNextPhase(meta) === 'COMPLETE') next.loadEndScript(meta)
  else {
    // The next operation is a round-start hash. A repaired fleet can
    // reach that point against many opponents. Share the canonical order
    // only on those branches, leaving end-of-combat reactions untouched.
    prepareNextRound(next.data.attacker, attacker)
    prepareNextRound(next.data.defender, defender)
  }
  return next
}

function prepareNextRound(data: SideStateData, result: ResolvedSide): void {
  if (!data._needsCanonicalize) return
  if (result.canonicalUnits) {
    data.unitState = result.canonicalUnits
    data._needsCanonicalize = undefined
  } else {
    canonicalizeUnitState(data, data._needsCanonicalize)
    result.canonicalUnits = data.unitState
  }
  data._unitStateShared = true
}
