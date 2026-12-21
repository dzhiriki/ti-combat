import {
  type CombatSide,
  type DiceGroup,
  type SurfaceDefinition,
  type SurfaceId,
  type UnitAbility,
  type UnitBaseType,
  type UnitId,
  type UnitLocator,
} from '@/types'

import {
  AbilitiesEngine,
  type AbilityBranch,
  AbilityBranchInterrupt,
  type AbilityCandidate,
  cloneSideInvokes,
  cloneTracker,
  type DicePool,
  type InvokeCollections,
} from '../abilities-engine'
import { AbilityContext } from '../abilities-engine/api/ability-api'
import { returnCommittedFighters } from '../abilities-engine/api/commit-fighters'
import { extractDefaults } from '../abilities-engine/declare-param'
import type {
  AbilitiesOverride,
  Ability,
  RegisteredAbility,
} from '../abilities-engine/types'
import { CombatSideState } from '../combat-side-state/combat-side-state'
import type {
  DiceMathBranch,
  PendingEffect,
} from '../dice-math/branch-accumulator'
import { runDiceMath } from '../dice-math/run-dice-math'
import type {
  HitValueModifierDecl,
  RollTriggerDecl,
  SideDiceCollection,
} from '../dice-math/types'
import { marginalizeBaseHits } from '../dice-math/utils/marginalize-base-hits'
import { type LogEntry, Logger } from '../logger'
import { canonicalizeUnitState } from '../utils/canonicalize-unit-state'
import { sortUnitsByPriority } from '../utils/sort-units-by-priority'
import {
  hasPhaseCategories,
  participatesInCombat,
} from '../utils/unit-combat-properties'
import type { CombatRound, CombatRoundCache } from './combat-round-cache'
import { getNextPhaseInFlow, isCombatMeta } from './phase-utils'
import {
  collectPlanetUseLimits,
  enterPlanetUses,
  leavePlanetUses,
  planetUsesHash,
} from './planet-uses'
import type {
  CombatMode,
  CombatStateData,
  DiceRollContext,
  HitPool,
  HitSource,
  MetaPhase,
  PendingStep,
  PhaseStep,
  PhaseStepGroup,
  InvasionState,
  PhaseTransitionTarget,
  SideStateData,
  UnitAbilityMeta,
} from './types'
import { isDiceRollContext } from './types'

/** A state with its probability */
export interface StateWithProbability {
  state: CombatState
  probability: number
}

/** Innermost meta in a phase stack. Used for logger children, hit-value
 *  modifier scoping, and unit-ability config selection — they all key on the
 *  most deeply nested meta (e.g. 'AFB' when the stack is ['SPACE_COMBAT', 'AFB']). */
function innerMeta(phase: MetaPhase[]): MetaPhase {
  return phase[phase.length - 1]
}

/** True when the step runs inside SPACE_COMBAT / GROUND_COMBAT. Combat metas
 *  only ever root a loaded script, so checking the root is enough. */
function inCombatPhase(phase: MetaPhase[]): boolean {
  return phase.length > 0 && isCombatMeta(phase[0])
}

/** Rebuild a side's membership from native categories (for the current
 *  meta) and explicit instance grants, sorted by the mode's priority. */
function resyncSide(data: CombatStateData, side: CombatSide): void {
  const s = data[side]
  sortUnitsByPriority(
    s,
    CombatSideState.getPhasePriorityList(s, data.combatMode) ?? [],
    id =>
      participatesInCombat(
        s,
        id,
        data.combatMode,
        data.activeSurfaceId,
        data.meta,
      ),
  )
}

/** State-hash segment for a multi-planet invasion: the unit segments are
 *  relative to the active planet, so without the cursor two planets' states
 *  could collide. Empty for every other combat. */
function invasionHash(data: CombatStateData): string {
  const invasion = data.invasion
  if (invasion === undefined) return ''
  return `|${data.activeSurfaceId}:${invasion.results.join(',')}`
}

/** AFB-context AFTER_UNIT_ABILITY_ROLL abilities (e.g. RAID_FORMATION) need
 *  to read excess-hit counts; clamping would hide them. Gate per-side. */
function hasAfbAfterRollInvokes(
  invokes: InvokeCollections,
  side: CombatSide,
): boolean {
  return !!invokes[side].get('AFB')?.get('AFTER_UNIT_ABILITY_ROLL')?.length
}

/** Everything `CombatState.forSimulation` needs; built by `prepareSimulation`. */
export interface SimulationSetup {
  attacker: SideStateData
  defender: SideStateData
  combatMode: CombatMode
  surfaces: SurfaceDefinition[]
  activeSurfaceId: SurfaceId
  /** Multi-planet invasions only; `activeSurfaceId` is its first planet. */
  invasion?: InvasionState
  abilities: Record<CombatSide, RegisteredAbility[]>
  unitAbilityKeys: Record<CombatSide, ReadonlySet<string>>
  factionOwnedKeys: Record<CombatSide, ReadonlySet<string>>
  nextCode?: number
  collapseThreshold?: number
}

/** Main combat state class */
export class CombatState {
  data!: CombatStateData
  _logger?: Logger
  private _params!: AbilitiesEngine
  private _collapseThreshold?: number
  /** Set only on a private branch resolving one incoming hit count. */
  _independentSide?: CombatSide
  public _invokes!: InvokeCollections
  /** Per-side ownership flag for CoW of `_invokes`. Mutating one side
   *  (e.g. via `removeUnitInvokes`) only triggers a clone of THAT side's
   *  `SideInvokes`, leaving the opposite side's reference shared with the
   *  parent state. Avoids 7-bucket `cloneSideInvokes` allocations on the
   *  uninvolved side during DESTROY cleanup. */
  public _invokesOwned: { attacker: boolean; defender: boolean } = {
    attacker: true,
    defender: true,
  }
  public _allInvokes!: Record<CombatSide, AbilityCandidate[]>
  public _allInvokesOwned = true
  /** LIFO stack of steps for the current meta's phase script. `advance()`
   *  pops one step per call. Stored in reverse execution order so `.pop()`
   *  yields the next-to-execute step. Instance-level (not on `data`) because
   *  steps hold direct method references that can't go through structuredClone.
   *
   *  Entries are either standalone `PhaseStep`s or `PhaseStepGroup`s whose
   *  inner steps share a context (e.g. the destroyed-units map driving a
   *  DESTROY / WHEN_DESTROY / AFTER_DESTROY cascade). Inside a group, the
   *  innermost step at `steps.at(-1)` is the next to execute; when the
   *  group's steps drain, the group is removed and its context released. */
  public pendingSteps: PendingStep[] = []

  /** The timing step currently dispatching a `runAbilities` pass, or
   *  `undefined` outside a dispatch (PREPARE, tests, between steps). Derived
   *  from `pendingSteps` by walking from the top and returning the innermost
   *  timing step — skipping groups whose innermost pending step is a method
   *  (e.g. a freshly-pushed dice-roll group whose `_collectDice` hasn't run
   *  yet). Exposed so the abilities engine can read the phase stack and
   *  park-state slot without plumbing them through its public API. */
  get currentStep(): Extract<PhaseStep, { kind: 'timing' }> | undefined {
    for (let i = this.pendingSteps.length - 1; i >= 0; i--) {
      const entry = this.pendingSteps[i]
      const step = entry.kind === 'group' ? entry.steps.at(-1) : entry
      if (step?.kind === 'timing') return step
    }
    return undefined
  }

  get log(): LogEntry[] | undefined {
    return this._logger?.entries as LogEntry[] | undefined
  }

  ensureOwnInvokes(side?: CombatSide): void {
    if (side === undefined) {
      this.ensureOwnInvokes('attacker')
      this.ensureOwnInvokes('defender')
      return
    }
    if (!this._invokesOwned[side]) {
      const { attacker, defender } = this._invokes
      this._invokes = {
        attacker,
        defender,
        [side]: cloneSideInvokes(this._invokes[side]),
      }
      this._invokesOwned[side] = true
    } else this._invokes._hasDestroyAbilities = undefined
  }

  ensureOwnAllInvokes(): void {
    if (!this._allInvokesOwned) {
      this._allInvokes = {
        attacker: [...this._allInvokes.attacker],
        defender: [...this._allInvokes.defender],
      }
      this._allInvokesOwned = true
    }
  }

  get combatMode(): CombatMode {
    return this.data.combatMode
  }

  get params(): AbilitiesEngine {
    return this._params
  }

  /** Create CombatState for simulation */
  static forSimulation(setup: SimulationSetup): CombatState {
    const instance = Object.create(CombatState.prototype) as CombatState

    const baseData: CombatStateData = {
      attacker: withAllSideFields(setup.attacker),
      defender: withAllSideFields(setup.defender),
      combatMode: setup.combatMode,
      surfaces: setup.surfaces,
      activeSurfaceId: setup.activeSurfaceId,
      invasion: setup.invasion,
      planetUses: undefined,
      _nextCode: setup.nextCode,
    }

    instance.data = baseData
    instance._collapseThreshold = setup.collapseThreshold
    instance.pendingSteps = []
    // Materialize ability defaults into base config BEFORE building the engine,
    // so its invoke index sees every ability's full params.
    CombatState._ensureAbilityDefaults(baseData, setup.abilities)
    instance._params = AbilitiesEngine.fromConfig(
      instance,
      setup.abilities,
      setup.unitAbilityKeys,
      setup.factionOwnedKeys,
    )

    // PREPARE abilities mutate baseData in-place. Drain any timing triggers
    // they pushed (e.g. galvanizeUnit's WHEN_GALVANIZE) so they don't leak
    // into the simulation flow as bogus pending steps for the initial meta.
    instance._params.runAbilities('PREPARE')
    if (instance.pendingSteps.length > 0) instance.advance()

    // Per-planet use caps hold back the uses the first planet may not spend.
    baseData.planetUses = collectPlanetUseLimits(baseData)
    enterPlanetUses(baseData, 0)
    instance._refreshPlanetUseInvokes()

    // One-time sort: filter `units[]` to participating-only and order by
    // combat-mode priority rank. Never re-sorted during combat in iteration 1.
    resyncSide(baseData, 'attacker')
    resyncSide(baseData, 'defender')

    return instance
  }

  public static fromData(
    data: CombatStateData,
    params: AbilitiesEngine,
    source = params.combatState,
  ): CombatState {
    const instance = Object.create(CombatState.prototype) as CombatState
    instance.data = data
    instance.pendingSteps = []
    instance._params = params
    instance._invokes = source._invokes
    instance._collapseThreshold = source._collapseThreshold
    instance._invokesOwned = { attacker: false, defender: false }
    source._invokesOwned.attacker = false
    source._invokesOwned.defender = false
    instance._allInvokes = source._allInvokes
    instance._allInvokesOwned = false
    source._allInvokesOwned = false
    return instance
  }

  public static fromDataStandalone(
    data: CombatStateData,
    abilities?: Record<import('@/types').CombatSide, RegisteredAbility[]>,
    unitAbilityKeys?: Record<import('@/types').CombatSide, ReadonlySet<string>>,
    factionOwnedKeys?: Record<
      import('@/types').CombatSide,
      ReadonlySet<string>
    >,
  ): CombatState {
    const emptyKeys = {
      attacker: new Set<string>(),
      defender: new Set<string>(),
    }
    const registered = abilities ?? { attacker: [], defender: [] }
    const instance = Object.create(CombatState.prototype) as CombatState
    instance.data = data
    instance.pendingSteps = []
    // Materialize ability defaults into base config BEFORE building the engine,
    // so its invoke index sees every ability's full params.
    CombatState._ensureAbilityDefaults(data, registered)
    instance._params = AbilitiesEngine.wrap(
      instance,
      registered,
      unitAbilityKeys ?? emptyKeys,
      factionOwnedKeys ?? emptyKeys,
    )
    return instance
  }

  /** Materialize static ability defaults into each side's base `abilities`
   *  config for any ability the engine can dispatch (registered config
   *  abilities + abilities attached to units) that has no entry yet. Setup
   *  pipelines already do this for the faction's abilities; this guarantees
   *  the invariant for directly-constructed states (e.g. engine tests, units
   *  carrying ad-hoc abilities) so runtime reads never need registered
   *  defaults. Only fills absent keys — never overwrites existing config. */
  private static _ensureAbilityDefaults(
    data: CombatStateData,
    abilities: Record<import('@/types').CombatSide, RegisteredAbility[]>,
  ): void {
    for (const side of ['attacker', 'defender'] as const) {
      const cfg = data[side].abilities
      const fill = (ability: Ability) => {
        if (cfg[ability.key] === undefined) {
          cfg[ability.key] = { ...extractDefaults(ability) }
        }
      }
      for (const ability of abilities[side]) fill(ability)
      for (const { ability } of AbilitiesEngine.collectUnitAbilities(
        data,
        side,
      ))
        fill(ability)
    }
  }

  assignHits(phase: MetaPhase[]): void {
    this.pushScript([
      ...this.getAssignHitsScript(phase),
      {
        kind: 'method',
        fn: CombatState.prototype._endCombatPhaseIfSideMissing,
        phase,
      },
    ])
  }

  /** Queue a phase-end check after direct participation changes. Destruction
   *  cascades drain first so reactions can restore a force before the check. */
  queuePhaseEndCheck(phase: MetaPhase[]): void {
    if (this.data.winnerSide !== undefined || !inCombatPhase(phase)) return
    // Hit assignment already checks for survivors after both pools drain.
    // An earlier check can discard hits from a sacrificed or destroyed unit.
    if (this.data.attacker.hitPool || this.data.defender.hitPool) return
    const check: PhaseStep = {
      kind: 'method',
      fn: CombatState.prototype._endCombatPhaseIfSideMissing,
      phase,
    }
    const group = this.pendingSteps.at(-1)
    if (group?.kind === 'group') group.steps.unshift(check)
    else this.pendingSteps.push(check)
  }

  isFinished(): boolean {
    return this.data.isFinished === true
  }

  getAssignHitsScript(phase: MetaPhase[], standardRound = false): PhaseStep[] {
    return [
      {
        kind: 'timing',
        timing: 'BEFORE_ASSIGN_HITS',
        phase,
        standardRound,
      },
      {
        kind: 'method',
        fn: CombatState.prototype._flushPendingCanonicalize,
        phase,
      },
      {
        kind: 'method',
        fn: CombatState.prototype._applyHitAssignmentStep,
        phase,
      },
    ]
  }

  /** Apply any deferred state-canonicalization marks set by
   *  `modifyUnitState`. Runs once per side, just before hits resolve.
   *  Coalesces N marks per phase into at most one canonicalize pass. */
  // oxlint-disable-next-line no-unused-private-class-members -- queued via CombatState.prototype
  private _flushPendingCanonicalize(): void {
    const d = this.data
    const a = d.attacker._needsCanonicalize
    if (a) {
      canonicalizeUnitState(d.attacker, a)
    }
    const f = d.defender._needsCanonicalize
    if (f) {
      canonicalizeUnitState(d.defender, f)
    }
  }

  getUnitsHash(): string {
    const d = this.data
    return `${CombatSideState.getUnitsHash(d.attacker, d.activeSurfaceId)}|${CombatSideState.getUnitsHash(d.defender, d.activeSurfaceId)}${invasionHash(d)}`
  }

  getHash(): string {
    const d = this.data
    return `${CombatSideState.getHash(d.attacker, d.activeSurfaceId)}|${CombatSideState.getHash(d.defender, d.activeSurfaceId)}${invasionHash(d)}${planetUsesHash(d)}`
  }

  /**
   * Phase state machine driver: pops and executes steps from
   * `pendingSteps` until one of: (a) a step branches, (b) `pendingSteps`
   * drains, (c) the end script finishes, or (d) `stopAt` matches the next
   * step. Deterministic runs return `[{ state: this, probability: 1 }]`
   * — literally `this`, no allocation.
   *
   * The caller (combat-engine / test harness) owns phase flow — it must
   * explicitly `loadPhaseScript()` before calling `advance()` on an empty
   * stack, and must resolve transitions (via the flow arrays /
   * `transitionTarget`) between scripts.
   */
  public advance(rounds: CombatRoundCache): StateWithProbability[] | CombatRound
  public advance(
    enableLog?: boolean,
    stopAt?: (step: PhaseStep) => boolean,
  ): StateWithProbability[]
  public advance(
    mode: boolean | CombatRoundCache = false,
    stopAt?: (step: PhaseStep) => boolean,
  ): StateWithProbability[] | CombatRound {
    const rounds = typeof mode === 'boolean' ? undefined : mode
    if (mode === true && !this._logger) {
      this._logger = Logger.create()
    }

    // The engine is shared by all branches. Bind it once per advance,
    // including when the first step is a method rather than a timing.
    this._params.setCombatState(this, this._logger)
    while (this.pendingSteps.length > 0 && !this.isFinished()) {
      const top = this.pendingSteps.at(-1)!
      const step: PhaseStep = top.kind === 'group' ? top.steps.at(-1)! : top
      const groupData: unknown | undefined =
        top.kind === 'group' ? top.data : undefined

      if (stopAt?.(step)) {
        return [{ state: this, probability: 1 }]
      }

      if (step.kind === 'timing') {
        // A replacement Roll Dice step starts with the same round bonuses.
        // Per-roll modifiers can then append to its own list.
        if (
          step.timing === 'BEFORE_DICE_ROLL' &&
          this.data.roundBonuses &&
          !step.frame &&
          isDiceRollContext(groupData)
        ) {
          groupData.modifiers = this.data.roundBonuses.slice()
        }
        const data = step.data !== undefined ? step.data : groupData
        const branches = this._runTimingStep(step, data)
        if (branches !== undefined) return branches
        // Parked (pass wrote a frame back) — leave the step in place so the
        // next iteration re-peeks it. `stopAt` may match on the resume path.
        if (step.frame) {
          if (rounds && step.timing === 'AFTER_DICE_ROLL_STEP') {
            const restart = rounds.restart(this)
            if (restart) return restart
          }
          continue
        }
        this._popTopStep()
        continue
      }

      this._popTopStep()
      if (rounds && step.fn === CombatState.prototype._rollDice) {
        const branches = rounds.roll(this, step.phase, this._collapseThreshold)
        if (branches) return branches
      }
      const result = step.fn.call(this, step.phase, step.payload)
      if (result !== undefined) return result
    }

    return [{ state: this, probability: 1 }]
  }

  /** Pop the current pending step from the top of the stack. If the top is
   *  a group, pop its innermost step; when the group drains, remove it.
   *  No-op when the stack is empty — an ability handler may have cleared the
   *  current phase by explicitly transitioning out of combat. */
  private _popTopStep(): void {
    const top = this.pendingSteps[this.pendingSteps.length - 1]
    if (top === undefined) return
    if (top.kind === 'group') {
      top.steps.pop()
      if (top.steps.length === 0) this.pendingSteps.pop()
    } else {
      this.pendingSteps.pop()
    }
  }

  /** Return the `PhaseStep` that `advance()` will dispatch next, or
   *  `undefined` when the stack is empty. Groups are transparent to
   *  callers — the unwrapped inner step is returned. Used by the test
   *  harness and engine consumers that inspect what's about to run. */
  public peekStep(): PhaseStep | undefined {
    const top = this.pendingSteps.at(-1)
    if (!top) return undefined
    if (top.kind === 'group') return top.steps.at(-1)
    return top
  }

  /** `data` of the top-of-stack `PhaseStepGroup`, or `undefined` when
   *  the top entry is a standalone step (or the stack is empty). Exposed
   *  so API layers (e.g. `AbilityContext.getDicePool`) can reach the
   *  current script data without plumbing. */
  get currentGroupData(): unknown {
    const top = this.pendingSteps.at(-1)
    return top?.kind === 'group' ? top.data : undefined
  }

  /** Populate `pendingSteps` with the full script for the given meta.
   *  Called by combat-engine / the test harness when the stack is empty
   *  and combat is still ongoing. Stored in reverse execution order. */
  public loadPhaseScript(meta: MetaPhase, round: number): void {
    this.data.roundBonuses = undefined
    this._enterMeta(meta)
    const script = this.getPhaseScript(meta, round)
    // Reverse so pop() yields execution order.
    this.pendingSteps = script.slice().reverse()
  }

  /** Record the scheduler's meta. Phase-scoped categories change membership
   *  between metas, so their sides re-split and restriction targets resolve
   *  again. */
  private _enterMeta(meta: MetaPhase): void {
    const d = this.data
    if (d.meta === meta) return
    d.meta = meta
    const changing = (['attacker', 'defender'] as const).filter(side =>
      hasPhaseCategories(d[side]),
    )
    if (changing.length === 0) return
    d.attacker._resolvedRestrictions = undefined
    d.defender._resolvedRestrictions = undefined
    for (const side of changing) resyncSide(d, side)
  }

  /** One script per meta — defines the ordered steps a single round (or
   *  full traversal, for non-combat metas) will run through. Written in
   *  execution order for readability; `loadPhaseScript` reverses for the
   *  LIFO stack. When the script drains, the engine advances to the next
   *  meta. Round-selection for SPACE_COMBAT/GROUND_COMBAT uses the `round`
   *  argument — the caller (combat-engine / test harness) owns it. */
  public getPhaseScript(
    meta: MetaPhase,
    round: number,
    parentMeta?: MetaPhase[],
  ): PendingStep[] {
    const phase: MetaPhase[] = parentMeta ? [...parentMeta, meta] : [meta]
    switch (meta) {
      // Unit-ability steps end with `runUnitAbility`'s own participant
      // check; outside a combat phase that check never truncates the flow.
      case 'AFB':
        return [{ kind: 'timing', timing: 'AFB_STEP', phase }]

      case 'BOMBARDMENT': {
        const planets = this.data.invasion?.planets
        // A split bombardment moves between planets; commitment follows
        // on the first.
        return [
          { kind: 'timing', timing: 'BOMBARDMENT_STEP', phase },
          ...(planets
            ? [
                {
                  kind: 'method' as const,
                  fn: CombatState.prototype._activatePlanetStep,
                  phase,
                  payload: planets[0],
                },
              ]
            : []),
        ]
      }

      case 'SPACE_CANNON_OFFENSE':
        return [
          { kind: 'timing', timing: 'SPACE_CANNON_OFFENSE_STEP', phase },
          { kind: 'timing', timing: 'CLEANUP', phase },
        ]

      case 'SPACE_CANNON_DEFENSE': {
        const planets = this.data.invasion?.planets
        if (!planets)
          return [
            { kind: 'timing', timing: 'SPACE_CANNON_DEFENSE_STEP', phase },
          ]
        // Every planet's defense resolves before any ground combat, then the
        // first planet's combat starts.
        return [
          ...planets.map((planet): PhaseStep => ({
            kind: 'method',
            fn: CombatState.prototype._spaceCannonDefenseOn,
            phase,
            payload: planet,
          })),
          {
            kind: 'method',
            fn: CombatState.prototype._activatePlanetStep,
            phase,
            payload: planets[0],
          },
        ]
      }

      case 'SPACE_COMBAT':
      case 'GROUND_COMBAT': {
        return [
          {
            kind: 'timing',
            timing: round === 1 ? 'START_OF_COMBAT' : 'START_OF_COMBAT_ROUND',
            phase,
          },
          ...(meta === 'SPACE_COMBAT' && round === 1
            ? this.getPhaseScript('AFB', round, phase)
            : []),
          { kind: 'timing', timing: 'ANNOUNCE_RETREAT_STEP', phase },
          buildCombatDiceRollGroup({ phase }),
          ...this.getAssignHitsScript(phase, true),
          { kind: 'timing', timing: 'AFTER_ASSIGN_HITS_STEP', phase },
          {
            kind: 'method',
            fn: CombatState.prototype._endCombatPhaseIfSideMissing,
            phase,
          },
          { kind: 'timing', timing: 'RETREAT_STEP', phase },
          { kind: 'timing', timing: 'END_OF_COMBAT_ROUND', phase },
          { kind: 'timing', timing: 'AFTER_COMBAT_ROUND', phase },
          { kind: 'timing', timing: 'CLEANUP_ROUND', phase },
        ]
      }

      // COMMIT_UNITS abilities run first so Matriarch/Morphwing-style rules
      // make more units ground forces before the Commit Ground Forces driver
      // lands them.
      case 'COMMIT_UNITS':
        return [
          { kind: 'timing', timing: 'COMMIT_UNITS', phase },
          { kind: 'timing', timing: 'COMMIT_UNITS_STEP', phase },
        ]
    }
  }

  /** Execute a timing step — a single runAbilities call. Returns branches on
   *  ability-pass interrupt, otherwise `undefined`. `advance()` inspects
   *  `step.frame` afterwards to tell whether the pass parked. */
  private _runTimingStep(
    step: Extract<PhaseStep, { kind: 'timing' }>,
    data: unknown | undefined,
  ): StateWithProbability[] | undefined {
    try {
      this._params.runAbilities(
        step.timing,
        data as never,
        this._logger?.child(innerMeta(step.phase)),
        step,
      )
    } catch (e) {
      if (!(e instanceof AbilityBranchInterrupt)) throw e
      return this._branchesToStates(e.branches)
    }
    return undefined
  }

  // ===========================================================================
  // STEP METHODS (referenced by PhaseStep entries in getPhaseScript)
  // ===========================================================================

  /** Multi-planet Space Cannon Defense: fire from `planet` at the ground
   *  forces committed there; a planet without them gets no roll. */
  // oxlint-disable-next-line no-unused-private-class-members -- queued via CombatState.prototype
  private _spaceCannonDefenseOn(phase: MetaPhase[], planet: unknown): void {
    this._activatePlanet(planet as SurfaceId)
    if (!CombatSideState.hasParticipatingUnits(this.data.attacker)) return
    this.pushScript([
      { kind: 'timing', timing: 'SPACE_CANNON_DEFENSE_STEP', phase },
    ])
  }

  // oxlint-disable-next-line no-unused-private-class-members -- queued via CombatState.prototype
  private _activatePlanetStep(_phase: MetaPhase[], planet: unknown): void {
    this._activatePlanet(planet as SurfaceId)
  }

  /** Move the invasion to `planet`: participation and surface-scoped
   *  restrictions follow the active surface. */
  private _activatePlanet(planet: SurfaceId): void {
    const d = this.data
    if (d.activeSurfaceId === planet) return
    if (d.planetUses) {
      const planets = d.invasion!.planets
      leavePlanetUses(d, planets.indexOf(d.activeSurfaceId))
      enterPlanetUses(d, planets.indexOf(planet))
      this._refreshPlanetUseInvokes()
    }
    d.activeSurfaceId = planet
    d.attacker._resolvedRestrictions = undefined
    d.defender._resolvedRestrictions = undefined
    resyncSide(d, 'attacker')
    resyncSide(d, 'defender')
  }

  /** A planet switch rewrites capped abilities' live `uses`; an ability
   *  whose uses ran out had its invokes dropped from the index, so they come
   *  back with the uses held for the next planet. */
  private _refreshPlanetUseInvokes(): void {
    const limits = this.data.planetUses
    if (!limits) return
    this._params.setCombatState(this, this._logger)
    for (const { side, key } of limits)
      this._params.addAbilityInvokes(side, key, this.data)
  }

  /** Whether a finished planet combat is followed by another planet's. */
  public hasNextCombat(): boolean {
    const invasion = this.data.invasion
    return (
      invasion !== undefined &&
      invasion.results.length < invasion.planets.length
    )
  }

  /** Multi-planet invasions resolve one ground combat per planet. Once a
   *  planet's combat has finished, activate the next planet and reopen the
   *  flow after the shared steps. Returns the meta the scheduler resumes
   *  from as if its script had just drained, or undefined when no planet is
   *  left. Schedulers must restart their round count for the new combat. */
  public beginNextCombat(): MetaPhase | undefined {
    if (!this.isFinished() || !this.hasNextCombat()) return undefined
    const d = this.data
    d.isFinished = false
    d.winnerSide = undefined
    this._activatePlanet(d.invasion!.planets[d.invasion!.results.length])
    return 'SPACE_CANNON_DEFENSE'
  }

  /** Swap the two sides' pending hit pools. Queued inside a self-targeting
   *  unit-ability dice-roll group (Proxima self-bomb): the roll produces hits
   *  against the natural opponent so AFTER_UNIT_ABILITY_ROLL abilities (e.g.
   *  X-89) see them through their natural opponent; this then moves them to
   *  the firer so ASSIGN_HITS lands them on the firer's own units. Only one
   *  side has a populated pool at this point (single-firer step), so a plain
   *  reference swap is sufficient. */
  _swapHitPools(): void {
    const d = this.data
    const tmpPool = d.attacker.hitPool
    const tmpShared = d.attacker._hitPoolShared
    d.attacker.hitPool = d.defender.hitPool
    d.attacker._hitPoolShared = d.defender._hitPoolShared
    d.defender.hitPool = tmpPool
    d.defender._hitPoolShared = tmpShared
  }

  /** Stop the active combat phase once one side has no participants. This
   *  never decides the winner or jumps to an end sequence: after round
   *  cleanup drains, the ordinary next-phase decision applies. Top-level
   *  pre-combat phases are never truncated by participant state. */
  // oxlint-disable-next-line no-unused-private-class-members -- queued via CombatState.prototype
  private _endCombatPhaseIfSideMissing(phase: MetaPhase[]): void {
    if (this.data.winnerSide !== undefined || !inCombatPhase(phase)) return
    if (this._canStartCombatPhase()) return
    this.pendingSteps = []
    this._pushRoundCleanup(phase)
  }

  /** Replace the rest of a phase cut short with its round cleanup, followed
   *  by the in-place end-of-flow check. */
  private _pushRoundCleanup(phase: MetaPhase[]): void {
    this.pushScript([
      { kind: 'timing', timing: 'CLEANUP_ROUND', phase },
      {
        kind: 'method',
        fn: CombatState.prototype._loadEndScriptIfFlowExhausted,
        phase,
      },
    ])
  }

  /** Queued behind the CLEANUP_ROUND of a phase that ended early. Once
   *  cleanup has drained, take the scheduler's next-phase decision in place:
   *  when no phase follows, the end script runs in this same `advance()`
   *  instead of costing every finished combat a scheduler round trip. Any
   *  other outcome (cleanup restored a participant) leaves the empty stack to
   *  the scheduler. The phase root is the scheduler's current meta. */
  // oxlint-disable-next-line no-unused-private-class-members -- queued via CombatState.prototype
  private _loadEndScriptIfFlowExhausted(phase: MetaPhase[]): void {
    if (this.pendingSteps.length > 0 || phase.length === 0) return
    if (this.getNextPhase(phase[0]) === 'COMPLETE') this.loadEndScript(phase[0])
  }

  /** Return the phase that follows a drained script. A combat phase starts
   *  or repeats only while both sides can participate. */
  public getNextPhase(current: MetaPhase): PhaseTransitionTarget {
    if (this.data.winnerSide !== undefined) return 'COMPLETE'

    let next: PhaseTransitionTarget = isCombatMeta(current)
      ? current
      : getNextPhaseInFlow(current, this.data.combatMode)

    while (
      next !== 'COMPLETE' &&
      isCombatMeta(next) &&
      !this._canStartCombatPhase(next)
    ) {
      next = getNextPhaseInFlow(next, this.data.combatMode)
    }

    return next
  }

  /** Combat phases require participating forces on both sides before their
   *  script starts: those `meta` would have, phase-scoped categories
   *  included. START_OF_COMBAT effects cannot bootstrap that admission. */
  private _canStartCombatPhase(meta = this.data.meta): boolean {
    return (
      this._hasParticipants('attacker', meta) &&
      this._hasParticipants('defender', meta)
    )
  }

  /** The pools hold the current meta's participants; another meta is
   *  evaluated only for sides whose membership depends on it. */
  private _hasParticipants(
    side: CombatSide,
    meta: MetaPhase | undefined,
  ): boolean {
    const d = this.data
    const s = d[side]
    if (meta === d.meta || !hasPhaseCategories(s))
      return CombatSideState.hasParticipatingUnits(s)
    for (const id of s.participatingUnits + s.nonParticipatingUnits) {
      if (participatesInCombat(s, id, d.combatMode, d.activeSurfaceId, meta))
        return true
    }
    return false
  }

  /** Only a combat phase opens the end-of-combat window. A skipped combat
   *  still needs to return committed fighters and record the result. */
  public loadEndScript(current: MetaPhase): void {
    const phase = [current]
    const script: PhaseStep[] = []
    if (isCombatMeta(current)) {
      this.data.winnerSide ??= this._deriveWinner()
      script.push(
        { kind: 'timing', timing: 'END_OF_COMBAT', phase },
        { kind: 'timing', timing: 'CLEANUP', phase },
      )
    }
    script.push({ kind: 'method', fn: CombatState.prototype._finish, phase })
    this.pushScript(script)
  }

  private _deriveWinner(): CombatSide | 'draw' {
    const d = this.data
    const attackerOut = !CombatSideState.hasParticipatingUnits(d.attacker)
    const defenderOut = !CombatSideState.hasParticipatingUnits(d.defender)
    if (attackerOut && defenderOut) return 'draw'
    if (attackerOut) return 'defender'
    if (defenderOut) return 'attacker'
    return 'draw'
  }

  // oxlint-disable-next-line no-unused-private-class-members -- queued via CombatState.prototype
  private _finish(): void {
    const d = this.data
    for (const side of returnCommittedFighters(d))
      this.resyncParticipating(side)
    d.winnerSide = this._deriveWinner()
    if (d.invasion)
      d.invasion = {
        ...d.invasion,
        results: [...d.invasion.results, d.winnerSide],
      }
    d.isFinished = true
  }

  /** Rebuild membership from native categories and explicit instance grants. */
  public resyncParticipating(side: CombatSide): void {
    resyncSide(this.data, side)
  }

  /** Explicit transitions (retreats and similar effects) pin an outcome and
   *  leave the normal phase flow. They still run round cleanup before the
   *  engine reaches the ordinary end-of-combat boundary. */
  public forceOutcome(phase: MetaPhase[], winner: CombatSide | 'draw'): void {
    if (this.data.winnerSide !== undefined) return
    this.data.winnerSide = winner
    this.pendingSteps = []
    this._pushRoundCleanup(phase)
  }

  public pushScript(entity: PendingStep[]) {
    this.pendingSteps.push(...entity.reverse())
  }
  /** Apply pending hit pools deterministically. When destroyed units need
   *  tracking (logger attached or destroy-timing abilities registered), logs
   *  the destroyed context and pushes a destroy-cascade group onto
   *  `pendingSteps`. Otherwise returns early for speed.
   *
   *  Script-based cascade: the group carries the destroyed-units map as
   *  shared context. When called from an ability (via `assignHits`), the
   *  outer pass is parked by `tryResolveOne` on return and the cascade
   *  drains before the pass resumes. When called as a script step, the
   *  group runs before the rest of the remaining script. */
  // oxlint-disable-next-line no-unused-private-class-members -- queued via CombatState.prototype
  private _applyHitAssignmentStep(phase: MetaPhase[]): void {
    const trackDestroyed =
      !!this._logger || this._params.hasDestroyAbilities(this._invokes)

    const meta = innerMeta(phase)
    const data = this.data
    const attackerDestroyed = CombatSideState.assignHits(
      data.attacker,
      trackDestroyed,
    )
    const defenderDestroyed = CombatSideState.assignHits(
      data.defender,
      trackDestroyed,
    )

    if (!trackDestroyed) return

    const destroyedIds: UnitId[] = []
    for (const ids of Object.values(attackerDestroyed))
      for (const id of ids) destroyedIds.push(id)
    for (const ids of Object.values(defenderDestroyed))
      for (const id of ids) destroyedIds.push(id)

    this._logger?.child(meta).child('ASSIGN_HITS').log({
      attacker: attackerDestroyed,
      defender: defenderDestroyed,
    })

    if (destroyedIds.length > 0) {
      this.pendingSteps.push(buildDestroyGroup(destroyedIds, phase))
    }
  }

  /** Build the dice collection, hand it (along with all queued modifier
   *  declarations) to the math kernel, then dispatch the returned branches
   *  as `StateWithProbability[]`. This single method subsumes what used to
   *  be `_collectDice` + `_rollDice` — the old split existed because
   *  BEFORE_DICE_ROLL needed to mutate the collection; now BEFORE_DICE_ROLL
   *  only queues declarations, so collection-building can wait until roll
   *  time. Engine concerns here: read context, build the collection,
   *  compute targets / use snapshots, log `DICE_POOL`, fork branches.
   *  Effect callbacks (roll triggers, reroll effects) are dispatched per
   *  branch via a freshly-bound `AbilityContext`. */
  _rollDice(phase: MetaPhase[]): StateWithProbability[] | void {
    const ctx = this.currentGroupData
    if (!isDiceRollContext(ctx)) {
      throw new Error('_rollDice called outside a dice-roll group')
    }

    const data = this.data

    // Unit-ability hard-block: if every firing side is blocked from
    // running this hit-source's unit ability, drop the meta's script.
    // For partial blocks (some sides blocked, some not), modifiers
    // declared on a blocked side are dropped further below so config-
    // level decls (e.g. addDiceGroup at BEFORE_UNIT_ABILITY_ROLL) don't
    // sneak past the disable. Unit-attached abilities self-filter via
    // `isCallable` because their unit ability is restricted.
    const blockedSides: CombatSide[] = []
    if (ctx.isUnitAbility) {
      for (const side of ctx.firing) {
        if (
          CombatSideState.isAbilityBlocked(
            data,
            side,
            ctx.hitSource as UnitAbility,
          )
        ) {
          blockedSides.push(side)
        }
      }
      if (blockedSides.length === ctx.firing.length) {
        return
      }
    }

    // Build the per-side collection (custom dice take precedence). Stored
    // on ctx for the DICE_POOL log shape; mutated in place by the kernel.
    const diceCollection = {
      attacker: collectSideDice(
        data,
        'attacker',
        ctx,
        ctx.customDice?.attacker,
      ),
      defender: collectSideDice(
        data,
        'defender',
        ctx,
        ctx.customDice?.defender,
      ),
    }
    // Clear blocked sides' collections so config-level addDiceGroup
    // modifiers (filtered out below) can't slip in via the natural side.
    for (const side of blockedSides) diceCollection[side] = {}
    ctx.diceCollection = diceCollection

    const meta = innerMeta(phase)

    // BEFORE_UNIT_ABILITY_ROLL abilities (e.g. WAYLAY) may have just changed
    // their producing side's priority, so resolve it only now. The result is
    // keyed by the raw landing pool (the natural opponent); self-targeted
    // pools are swapped later with their priority intact.
    const unitAbilityPriority = ctx.isUnitAbility
      ? ({ attacker: [], defender: [] } as Record<CombatSide, UnitLocator[]>)
      : undefined
    if (unitAbilityPriority) {
      for (const firingSide of ctx.firing) {
        const rawLandingSide = CombatSideState.getOpponentSide(firingSide)
        const targetSide = ctx.selfTarget ? firingSide : rawLandingSide
        unitAbilityPriority[rawLandingSide] =
          CombatSideState.getUnitAbilityPriority(
            data[firingSide],
            data[targetSide],
            meta as UnitAbilityMeta,
            ctx.abilitiesOverride,
          )
      }
    }

    let modifiers: readonly import('../dice-math/types').ModifierDecl[] =
      ctx.modifiers ?? []
    // Drop modifiers attached to blocked sides — equivalent to the old
    // skipSides on BEFORE_UNIT_ABILITY_ROLL: config-level decls whose
    // owning side has the hit-source unit ability blocked are silently
    // discarded so they don't synthesize dice for a disabled phase.
    if (blockedSides.length > 0) {
      modifiers = modifiers.filter(m => !blockedSides.includes(m.side))
    }

    // Owner side determines where each ability's `uses` count lives.
    // For REROLL and CONDITIONAL_MODIFIER decls the ability owner can differ
    // from the affected side (e.g. Scramble Frequency on defender rerolling
    // attacker's dice; Heart of Ixth on attacker applying -1 to defender's
    // dice). Those decls carry an explicit `ownerSide`; all other decl types
    // treat `side` as the ability owner.
    //
    // Owner-bearing entries are keyed by `${ownerSide}|${abilityKey}` so two
    // sides owning the same ability key (e.g. both running SCRAMBLE_FREQUENCY)
    // don't collapse onto a single owner. Other decls keep the bare
    // `abilityKey`.
    const abilityOwnerByKey = new Map<string, CombatSide>()
    for (const d of modifiers) {
      if (d.type === 'REROLL' || d.type === 'CONDITIONAL_MODIFIER') {
        const key = `${d.ownerSide}|${d.abilityKey}`
        if (abilityOwnerByKey.has(key)) continue
        abilityOwnerByKey.set(key, d.ownerSide)
      } else {
        if (abilityOwnerByKey.has(d.abilityKey)) continue
        abilityOwnerByKey.set(d.abilityKey, d.side)
      }
    }

    const abilityUses = new Map<string, number>()
    for (const [key, ownerSide] of abilityOwnerByKey) {
      const sepIdx = key.indexOf('|')
      const abilityKey = sepIdx >= 0 ? key.slice(sepIdx + 1) : key
      abilityUses.set(key, this._resolveAbilityUses(ownerSide, abilityKey))
    }

    const skipAfbClampForTarget =
      meta === 'AFB'
        ? {
            attacker: hasAfbAfterRollInvokes(this._invokes, 'attacker'),
            defender: hasAfbAfterRollInvokes(this._invokes, 'defender'),
          }
        : undefined

    const { branches, isEmpty } = runDiceMath({
      diceCollection,
      modifiers,
      hitSource: ctx.hitSource,
      firing: ctx.firing,
      isUnitAbility: ctx.isUnitAbility,
      selfTarget: ctx.selfTarget,
      unitAbilityPriority,
      sideData: { attacker: data.attacker, defender: data.defender },
      abilityUses,
      meta,
      skipAfbClampForTarget,
      collapseThreshold: this._collapseThreshold,
    })

    if (isEmpty) {
      return
    }

    this._logger
      ?.child(meta)
      .child('DICE_POOL')
      .log({
        attacker: collectionToLogShape(diceCollection.attacker),
        defender: collectionToLogShape(diceCollection.defender),
        hitSource: ctx.hitSource,
      })

    return this._branchesFromMathKernel(
      branches,
      abilityOwnerByKey,
      abilityUses,
      phase,
      unitAbilityPriority,
    )
  }

  /** Resolve an ability's current `uses` value: live overlay → registered
   *  defaults → Infinity. */
  private _resolveAbilityUses(side: CombatSide, key: string): number {
    const merged = CombatSideState.getLiveParams(this.data[side], key)
    if (merged && typeof merged.uses === 'number') return merged.uses
    const ability = this._params.getAbilities(side).find(a => a.key === key)
    const defParams = ability?.params as { uses?: number } | undefined
    return typeof defParams?.uses === 'number' ? defParams.uses : Infinity
  }

  /** Convert `DiceMathBranch[]` from the math kernel into engine-visible
   *  `StateWithProbability[]`. Each branch:
   *   1. Clones state (CoW) from the base.
   *   2. Applies `usesDelta` to `liveAbilities` on owner sides.
   *   3. Appends the math kernel's new pools to each side's `hitPools`
   *      (CoW). At this point `hitPools` is otherwise empty — earlier
   *      `addHits` calls in the round triggered `_assignHits` inline via
   *      the `wasEmpty` path — so a Thundarian-style cancel simply
   *      clears `hitPools` instead of tracking a base index.
   *   5. Forks the logger and emits per-branch `DICE_ROLL` / `DICE_HITS`.
   *   6. Dispatches each `PendingEffect` via a freshly-bound `AbilityContext`. */
  private _branchesFromMathKernel(
    branches: DiceMathBranch[],
    abilityOwnerByKey: Map<string, CombatSide>,
    abilityUses: Map<string, number>,
    phase: MetaPhase[],
    unitAbilityPriority: Record<CombatSide, UnitLocator[]> | undefined,
  ): StateWithProbability[] {
    const metaPhase = innerMeta(phase)
    const ctx = this.currentGroupData as DiceRollContext
    // Only read at AFTER_DICE_ROLL_STEP, which combat-round rolls alone fire.
    if (!ctx.isUnitAbility) {
      ctx.hitDistribution = {
        attacker: marginalizeBaseHits(branches, 'attacker'),
        defender: marginalizeBaseHits(branches, 'defender'),
      }
    }
    const modifiers = ctx.modifiers ?? []

    const naturalById = new Map<string, RollTriggerDecl>()
    for (const d of modifiers) {
      if (d.type === 'ROLL_TRIGGER') {
        naturalById.set(`${d.side}:${d.slotId}`, d)
      }
    }

    const baseInvokes = this._invokes
    const baseAllInvokes = this._allInvokes
    const baseData = this.data
    const basePendingSteps = this.pendingSteps
    const baseLogger = this._logger

    const results: StateWithProbability[] = []
    for (const branch of branches) {
      if (branch.probability === 0) continue

      // COW-arm invokes (same pattern as the legacy rollDiceOutcomes path).
      this._invokes = baseInvokes
      this._invokesOwned = { attacker: false, defender: false }
      this._allInvokes = baseAllInvokes
      this._allInvokesOwned = false

      const branchData = cloneStateForBranch(baseData)

      // Apply usesDelta — decrement each ability's `uses` on its owner side.
      // Abilities with non-finite (Infinity) uses are skipped: they're
      // unlimited by design, so the per-branch use count is
      // a no-op for them. Without this guard, the fallback `currentUses=0`
      // would write `0 - 1 = -1` into liveAbilities and accidentally gate
      // future dispatches.
      for (const [usesKey, delta] of branch.usesDelta) {
        if (delta === 0) continue
        const ownerSide = abilityOwnerByKey.get(usesKey)
        if (ownerSide === undefined) continue
        const snapshotUses = abilityUses.get(usesKey)
        if (snapshotUses === undefined || !Number.isFinite(snapshotUses))
          continue
        // Decode the composite REROLL key back to the bare ability key
        // before writing `liveAbilities` (which is keyed by abilityKey).
        // Non-REROLL keys pass through unchanged.
        const sepIdx = usesKey.indexOf('|')
        const abilityKey = sepIdx >= 0 ? usesKey.slice(sepIdx + 1) : usesKey
        const sideData = branchData[ownerSide]
        sideData.liveAbilities = { ...sideData.liveAbilities }
        const liveEntry =
          (sideData.liveAbilities[abilityKey] as
            | Record<string, unknown>
            | undefined) ?? {}
        const currentUses =
          typeof liveEntry.uses === 'number' ? liveEntry.uses : snapshotUses
        sideData.liveAbilities[abilityKey] = {
          ...liveEntry,
          uses: currentUses - delta,
        }
      }

      // Merge the math kernel's pending pool into the side's existing
      // hitPool. CoW before mutating — sibling branches share the same
      // hitPool object reference until the first mutation on each branch.
      // Thundarian-style cancels clear `hitPool` entirely.
      for (const side of ['attacker', 'defender'] as const) {
        const pending = branch.pendingHitPool[side]
        if (pending.base === 0 && pending.custom.length === 0) continue
        // Per raw landing side; a self-target swap carries it to the firer.
        const targets = unitAbilityPriority?.[side]
        const sideData = branchData[side]
        if (sideData.hitPool === undefined) {
          // Assigned separately: a conditional spread in the literal would
          // take V8's slow object-literal path for every combat branch.
          const pool: HitPool = {
            base: pending.base,
            additional: 0,
            custom: pending.custom.map(c => ({ ...c })),
          }
          if (targets) pool.unitAbilityTargets = targets
          sideData.hitPool = pool
          sideData._hitPoolShared = false
        } else {
          if (sideData._hitPoolShared) {
            sideData.hitPool = {
              ...sideData.hitPool,
              custom: sideData.hitPool.custom.slice(),
            }
            sideData._hitPoolShared = false
          }
          const own = sideData.hitPool
          if (targets) own.unitAbilityTargets = targets
          own.base += pending.base
          for (const c of pending.custom) own.custom.push({ ...c })
        }
      }

      const branchLogger = baseLogger?.fork()
      branchLogger?.child(metaPhase).child('DICE_ROLL').log({
        attacker: branch.pendingHitPool.attacker,
        defender: branch.pendingHitPool.defender,
      })

      let hitsToAttacker = branch.pendingHitPool.attacker.base
      for (const c of branch.pendingHitPool.attacker.custom)
        hitsToAttacker += c.base
      let hitsToDefender = branch.pendingHitPool.defender.base
      for (const c of branch.pendingHitPool.defender.custom)
        hitsToDefender += c.base
      branchLogger?.child(metaPhase).child('DICE_HITS').log({
        attacker: hitsToAttacker,
        defender: hitsToDefender,
      })

      // Dispatch pending effects. Each effect needs an AbilityContext bound
      // to the branch state and ability identity. We temporarily point
      // this._params.combatState (=== `this`) at branch data so the ctx
      // reads branch state; restored after each effect.
      if (branch.pendingEffects.length > 0) {
        this.data = branchData
        this._logger = branchLogger
        for (const eff of branch.pendingEffects) {
          this._dispatchPendingEffect(eff, naturalById)
        }
        this.data = baseData
        this._logger = baseLogger
      }

      const branchState = CombatState.fromData(branchData, this._params)
      branchState._logger = branchLogger
      branchState.pendingSteps = clonePendingSteps(basePendingSteps)
      results.push({ state: branchState, probability: branch.probability })
    }

    this.pendingSteps = basePendingSteps
    this._invokes = baseInvokes
    // Sibling branches and the round cache may still reference these indexes.
    this._invokesOwned = { attacker: false, defender: false }
    this._allInvokes = baseAllInvokes
    this._allInvokesOwned = false
    this.data = baseData
    this._logger = baseLogger

    return results
  }

  /** Look up the declaration and invoke its `effect` callback (if any),
   *  bound to a fresh AbilityContext for the effect's `abilityKey` + `side`. */
  private _dispatchPendingEffect(
    eff: PendingEffect,
    naturalById: Map<string, RollTriggerDecl>,
  ): void {
    const key = `${eff.side}:${eff.slotId}`
    const ability = this._params
      .getAbilities(eff.side)
      .find(a => a.key === eff.abilityKey)
    const decl = naturalById.get(key)
    if (!decl?.effect) return
    const branchCtx = new AbilityContext(eff.side, this._params)
    if (ability) branchCtx.upgradeForCall(ability, this._logger)
    try {
      const payload = eff.payload as { count: number }
      decl.effect(payload.count, branchCtx)
    } finally {
      branchCtx.resetAfterCall()
    }
  }

  /** Convert engine-produced branches (each with its own data/invokes)
   *  into StateWithProbability entries for combat-engine. Each branch
   *  gets a per-branch copy of `pendingSteps`: either the branch's own
   *  continuation (for branches that pushed script state from inside a
   *  rollDice callback) or a clone of the current stack. Parked ability
   *  pass state travels with the cloned steps via `PhaseStep.frame`. */
  private _branchesToStates(branches: AbilityBranch[]): StateWithProbability[] {
    const remainder = this.pendingSteps
    return branches.map(b => {
      const state = CombatState.fromData(b.data, this._params)
      state._logger = b.logger
      state._invokes = b.invokes
      state._invokesOwned = { attacker: false, defender: false }
      state._allInvokes = b.allInvokes
      state._allInvokesOwned = false
      state.pendingSteps = clonePendingSteps(b.pendingSteps ?? remainder)
      return { state, probability: b.probability }
    })
  }

  /** Queue a full unit-ability step (DICE_ROLL + ASSIGN_HITS) as nested
   *  script entries. Called from `AbilityContext.resolveStep`: the outer
   *  ability is inside a script-driven pass, so after its `call` returns
   *  the engine parks the pass (pendingSteps grew) and `advance()`
   *  dispatches the pushed step(s) before the outer pass resumes.
   *
   *  The group carries firing-side restriction, optional custom dice,
   *  and an optional `selfTarget` flag (e.g. `target: 'OWN'` self-damage):
   *  hits are produced against the natural opponent, then `_swapHitPools`
   *  (queued inside the dice-roll group, after AFTER_UNIT_ABILITY_ROLL)
   *  moves them to the firer. Everything else (BEFORE/AFTER ASSIGN_HITS and
   *  the destroy cascade) flows through the standard phase script. */
  public runUnitAbility(config: {
    meta: UnitAbilityMeta
    firing: CombatSide[]
    outerPhase: MetaPhase[]
    customDice?: { attacker: SideDiceCollection; defender: SideDiceCollection }
    selfTarget?: boolean
    /** Defer the phase-end participant check to a later paired resolution or
     *  to the enclosing phase driver. */
    deferPhaseEndCheck?: boolean
    /** Planet to resolve against; activated before the roll. */
    surfaceId?: SurfaceId
    /** Only these units of the firing side roll. */
    sourceUnits?: readonly UnitId[]
    /** Ability params overrides scoped to this resolution. Stamped onto every
     *  timing step the resolution pushes; consumed by the ability loop. */
    abilitiesOverride?: Readonly<AbilitiesOverride>
  }): void {
    const { meta, firing, outerPhase, customDice, selfTarget } = config
    const innermostOuter = outerPhase[outerPhase.length - 1]
    const phase: MetaPhase[] =
      innermostOuter === meta ? [...outerPhase] : [...outerPhase, meta]
    const script: PendingStep[] = [
      ...(config.surfaceId
        ? [
            {
              kind: 'method' as const,
              fn: CombatState.prototype._activatePlanetStep,
              phase,
              payload: config.surfaceId,
            },
          ]
        : []),
      buildUnitAbilityDiceRollGroup({
        phase,
        firing,
        hitSource:
          meta === 'SPACE_CANNON_OFFENSE' || meta === 'SPACE_CANNON_DEFENSE'
            ? 'SPACE_CANNON'
            : meta,
        // Space Cannon Defense fires only from the planet being invaded.
        sourceSurfaceId:
          meta === 'SPACE_CANNON_DEFENSE'
            ? this.data.activeSurfaceId
            : undefined,
        sourceUnits: config.sourceUnits,
        customDice,
        selfTarget,
        abilitiesOverride: config.abilitiesOverride,
      }),
      ...this.getAssignHitsScript(phase),
    ]
    if (!config.deferPhaseEndCheck) {
      script.push({
        kind: 'method',
        fn: CombatState.prototype._endCombatPhaseIfSideMissing,
        phase,
      })
    }
    if (config.abilitiesOverride) {
      stampAbilitiesOverride(script, config.abilitiesOverride)
    }
    this.pushScript(script)
  }

  // ===========================================================================
  // COMBAT PHASE PROCESSING (shared by SPACE_COMBAT and GROUND_COMBAT)
  // ===========================================================================
}

/** Method step that runs AFTER the DESTROY cascade completes — prunes
 *  unit-source candidates for destroyed units from `_allInvokes` and refreshes
 *  emitted invokes so dead units' entries don't accumulate across rounds.
 *  The payload is a flat `UnitId[]` spanning both sides; `removeUnitInvokes`
 *  filters by `source.unitId`, so passing all ids to each side is safe. */
function cleanupDestroyedUnitInvokes(
  this: CombatState,
  _phase: MetaPhase[],
  payload: unknown,
): void {
  const ids = payload as import('@/types').UnitId[]
  if (ids.length === 0) return
  this.params.removeUnitInvokes('attacker', ids)
  this.params.removeUnitInvokes('defender', ids)
}

/** Set `abilitiesOverride` on every timing step in a freshly-built script
 *  (recursing into groups). Method steps run no abilities and are skipped. */
function stampAbilitiesOverride(
  script: PendingStep[],
  override: Readonly<AbilitiesOverride>,
): void {
  for (const entry of script) {
    if (entry.kind === 'group') {
      for (const s of entry.steps) {
        if (s.kind === 'timing') s.abilitiesOverride = override
      }
    } else if (entry.kind === 'timing') {
      entry.abilitiesOverride = override
    }
  }
}

/** Build a PhaseStepGroup that fires the DESTROY → WHEN_DESTROY →
 *  AFTER_DESTROY cascade once, sharing the destroyed-units flat list as the
 *  group's `data`. Steps are stored in reverse execution order so the
 *  group pops DESTROY first. A cleanup method step runs last (stored at
 *  index 0) to prune destroyed units' invoke entries. */
export function buildDestroyGroup(
  destroyedIds: import('@/types').UnitId[],
  phase: MetaPhase[],
): PhaseStepGroup {
  return {
    kind: 'group',
    data: destroyedIds,
    steps: [
      {
        kind: 'method',
        fn: cleanupDestroyedUnitInvokes,
        phase,
        payload: destroyedIds,
      },
      { kind: 'timing', timing: 'AFTER_DESTROY', phase },
      { kind: 'timing', timing: 'WHEN_DESTROY', phase },
      { kind: 'timing', timing: 'DESTROY', phase },
    ],
  }
}

/** Clone a pending-steps stack for branching. Groups get a new wrapper
 *  and a new inner `steps` array, and every timing step is shallow-
 *  copied (with `frame.tracker` deep-cloned) so sibling branches don't
 *  share mutable engine state. Method steps are immutable from the
 *  engine's perspective and can be shared by reference. */
export function clonePendingSteps(steps: PendingStep[]): PendingStep[] {
  return steps.map(s =>
    s.kind === 'group'
      ? {
          ...s,
          data: Array.isArray(s.data) ? [...s.data] : { ...(s.data as object) },
          steps: s.steps.map(cloneStep),
        }
      : cloneStep(s),
  )
}

function cloneStep(step: PhaseStep): PhaseStep {
  if (step.kind !== 'timing') return step
  // Always clone timing steps so sibling branches that share `pendingSteps`
  // can mutate `step.frame` (set by tryResolveOne pre-stamp) independently.
  // Sharing the step object was previously safe because branching only ever
  // produced one in-flight state at a time, but the per-group multiset path
  // creates 4+ sibling branches whose dice-roll group entries reference the
  // same inner steps via `s.steps.map(cloneStep)`. Without deep cloning, a
  // sibling's leaked `step.frame` makes runAbilities treat the next sibling
  // as a resume and skip `hasCallableInvoke`.
  if (!step.frame) return { ...step }

  return {
    ...step,
    frame: {
      ...step.frame,
      tracker: cloneTracker(step.frame.tracker),
      // Per-pass scratch state is mutated in place during the pass; deep-
      // clone so sibling branches don't share it.
      runState: step.frame.runState
        ? structuredClone(step.frame.runState)
        : undefined,
    },
  }
}

/** Build the dice-roll group that resolves a combat or unit-ability dice
 *  roll. Two builders share the LIFO skeleton but differ in which timings
 *  fire (BEFORE_DICE_ROLL vs BEFORE_UNIT_ABILITY_ROLL), the per-side run
 *  options (unit-ability rolls scope by firing side), and which inputs make
 *  sense (combat rolls have no `customDice` / `sourceSurfaceId` /
 *  `selfTarget`, and always fire on both sides at hitSource COMBAT).
 *
 *  Execution order: BEFORE → REROLL → _rollDice → AFTER → AFTER_STEP.
 *  BEFORE/REROLL only queue ModifierDecl entries on `ctx.modifiers`;
 *  `_rollDice` then builds the collection, applies all declarations
 *  (dice-shape mutations, hit-value mods, then the kernel-side REROLL /
 *  ROLL_TRIGGER / CUSTOM_ROLL / CONDITIONAL_MODIFIER /
 *  ADDITIONAL_HIT_POOL passes), and appends the resulting hit pools to
 *  each side's `hitPools`. AFTER is the imperative post-roll timing
 *  where `getPendingHits` / `addHits` work against the just-rolled hits;
 *  AFTER_STEP follows for engine-level wrap-up (e.g. Thundarian's
 *  cancel via `discardCurrentGroupScript`).
 *
 *  `PhaseStepGroup.steps` is consumed LIFO (`top.steps.pop()`), so the
 *  arrays below are stored in reverse execution order. */

/** Build a dice-roll group for SPACE_COMBAT / GROUND_COMBAT. Both sides
 *  always fire at hitSource COMBAT; the BEFORE/REROLL/AFTER timings
 *  run unrestricted (no `skipSides`). */
export function buildCombatDiceRollGroup(args: {
  phase: MetaPhase[]
}): PhaseStepGroup {
  const { phase } = args
  return {
    kind: 'group',
    data: {
      hitSource: 'COMBAT',
      firing: ['attacker', 'defender'],
      isUnitAbility: false,
    },
    steps: [
      { kind: 'timing', timing: 'AFTER_DICE_ROLL_STEP', phase },
      { kind: 'timing', timing: 'AFTER_DICE_ROLL', phase },
      { kind: 'method', fn: CombatState.prototype._rollDice, phase },
      { kind: 'timing', timing: 'REROLL_DICE_ROLL', phase },
      { kind: 'timing', timing: 'BEFORE_DICE_ROLL', phase },
    ],
  }
}

/** Build a dice-roll group for a unit-ability roll (SCO / AFB /
 *  BOMBARDMENT / SCD). BEFORE/AFTER timings scope to the firing sides
 *  via `buildUnitAbilityRunOptions`; `customDice` is forwarded for
 *  `ctx.resolveStep` overrides. When `selfTarget` is set, a `_swapHitPools`
 *  method runs after AFTER_UNIT_ABILITY_ROLL to move the produced hits from
 *  the natural opponent to the firer (Proxima self-bomb). See
 *  `buildCombatDiceRollGroup` for the LIFO ordering invariant and execution
 *  flow. */
export function buildUnitAbilityDiceRollGroup(args: {
  phase: MetaPhase[]
  firing: CombatSide[]
  hitSource: HitSource
  sourceSurfaceId?: SurfaceId
  sourceUnits?: readonly UnitId[]
  selfTarget?: boolean
  customDice?: { attacker: SideDiceCollection; defender: SideDiceCollection }
  abilitiesOverride?: Readonly<AbilitiesOverride>
}): PhaseStepGroup {
  const {
    phase,
    firing,
    hitSource,
    sourceSurfaceId,
    sourceUnits,
    selfTarget,
    customDice,
    abilitiesOverride,
  } = args
  return {
    kind: 'group',
    data: {
      hitSource,
      firing,
      selfTarget,
      customDice,
      sourceSurfaceId,
      sourceUnits,
      isUnitAbility: true,
      abilitiesOverride,
    },
    steps: [
      // Stored reverse of execution order. The swap (when self-targeting)
      // sits at the top so it runs LAST — after AFTER_UNIT_ABILITY_ROLL has
      // seen the hits in the natural opponent's pool (e.g. X-89 doubling).
      ...(selfTarget
        ? [
            {
              kind: 'method' as const,
              fn: CombatState.prototype._swapHitPools,
              phase,
            },
          ]
        : []),
      {
        kind: 'timing',
        timing: 'AFTER_UNIT_ABILITY_ROLL',
        phase,
      },
      { kind: 'method', fn: CombatState.prototype._rollDice, phase },
      { kind: 'timing', timing: 'REROLL_UNIT_ABILITY_ROLL', phase },
      {
        kind: 'timing',
        timing: 'BEFORE_UNIT_ABILITY_ROLL',
        phase,
      },
    ],
  }
}

/** Collect a side's dice into the kernel-native SideDiceCollection
 *  format. When `customDice` is provided (e.g. by `ctx.resolveStep` with
 *  explicit dice), it's used as-is with an empty unit index (custom
 *  entries don't correspond to real units). */
export function collectSideDice(
  state: CombatStateData,
  side: CombatSide,
  ctx: DiceRollContext,
  customCollection: SideDiceCollection | undefined,
): SideDiceCollection {
  if (!ctx.firing.includes(side)) return {}
  // Deep-clone the custom collection so the dice-math kernel (which
  // mutates entries in-place via `applyDiceShapeModifiers`) can't leak
  // changes back into the bomb group's stored `customDice`. The engine's
  // cycle handler re-expands states on cache miss — without this clone,
  // ADD_DICE_COUNT modifiers from a previous expansion stick around and
  // each re-expansion bumps the dice count again (3 → 4 → 5 → ...).
  if (customCollection) return cloneSideDiceCollection(customCollection)
  return CombatSideState.collectDice(
    state,
    side,
    ctx.hitSource,
    ctx.sourceSurfaceId,
    (ctx.modifiers ?? []).filter(
      (mod): mod is HitValueModifierDecl =>
        mod.type === 'HIT_VALUE' && mod.side === side && !!mod.unitId,
    ),
    ctx.sourceUnits,
  )
}

function cloneSideDiceCollection(
  collection: SideDiceCollection,
): SideDiceCollection {
  const out: SideDiceCollection = {}
  for (const variant of Object.keys(collection) as UnitBaseType[]) {
    const entries = collection[variant]
    if (!entries) continue
    out[variant] = entries.map(e => [...e] as [number, number, number])
  }
  return out
}

/** Reconstruct a `DicePool`-equivalent view from the in-flight
 *  `SideDiceCollection`. Emitted on the DICE_POOL log so test
 *  infrastructure (`t.dicePool()`, `toContainDice`) keeps working. Each
 *  log entry is `[hitValue, totalDpu]` repeated `unitCount` times so the
 *  per-die count stays visible to `.toHaveLength(N)` assertions. */
function collectionToLogShape(collection: SideDiceCollection): DicePool {
  const out: DicePool = {}
  for (const variant of Object.keys(collection) as UnitBaseType[]) {
    const entries = collection[variant]
    if (!entries) continue
    const slot: DiceGroup[] = []
    for (const [count, hitValue, dpu] of entries) {
      for (let i = 0; i < count; i++) slot.push([hitValue, dpu])
    }
    out[variant] = slot
  }
  return out
}

/** Branch clone — CoW for `hitPool` and `unitState`: the new side shares
 *  refs with base and both are flagged as shared. The first side to mutate
 *  either resource clones it via `ensureHitPoolOwned` / `ensureUnitStateOwned`
 *  in combat-side-state.ts. Branches that never write pay nothing.
 *  `units`/`unitType`/`unitStats` stay shared (all mutation paths write
 *  fresh refs). `abilities` (initial config) is shared; `liveAbilities`
 *  is shallow-copied for per-entry COW. */
export function cloneStateForBranch(base: CombatStateData): CombatStateData {
  base.attacker._hitPoolShared = true
  base.attacker._unitStateShared = true
  base.defender._hitPoolShared = true
  base.defender._unitStateShared = true
  return {
    ...base,
    attacker: { ...base.attacker },
    defender: { ...base.defender },
  }
}

/** Copy with every field present, so the root state and all its branch
 *  clones share one hidden class. Optional fields are otherwise added lazily
 *  in path-dependent order, and V8 only bulk-copies a spread (see
 *  `cloneStateForBranch`) when it sees few source shapes. The mapped type
 *  makes a new `SideStateData` field a compile error until it is listed. */
function withAllSideFields(s: SideStateData): SideStateData {
  const side: { [K in keyof Required<SideStateData>]: SideStateData[K] } = {
    faction: s.faction,

    unitSurface: s.unitSurface,
    participatingUnits: s.participatingUnits,
    nonParticipatingUnits: s.nonParticipatingUnits,
    unitType: s.unitType,
    unitState: s.unitState,
    unitGrants: s.unitGrants,
    unitStats: s.unitStats,
    optionMetadata: s.optionMetadata,
    hitPool: s.hitPool,
    unitAbilityRestrictions: s.unitAbilityRestrictions,
    abilities: s.abilities,
    liveAbilities: s.liveAbilities,
    _unitStateShared: s._unitStateShared,
    _needsCanonicalize: s._needsCanonicalize,
    _hitPoolShared: s._hitPoolShared,
    _metaHash: s._metaHash,

    _resolvedRestrictions: s._resolvedRestrictions,
  }
  return side
}
