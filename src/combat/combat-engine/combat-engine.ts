import {
  combineSides,
  CombatRoundCache,
  type ResolvedSide,
} from '../combat-state/combat-round-cache'
import type { CombatState } from '../combat-state/combat-state'
import { getInitialMetaPhase, isCombatMeta } from '../combat-state/phase-utils'
import type { MetaPhase } from '../combat-state/types'
import type { CombatOutcome, CombatWinner } from '../types'
import { extractSurvivors } from './utils/extract-survivors'
import type { TerminalOutcome } from './utils/types'

interface ExpansionResult {
  // Parallel arrays in first-seen order. Each subtree stores only the
  // outcomes it reaches. Unit and surface data live in the terminal table.
  ids: number[]
  probabilities: number[]
  contiguous: boolean
  // Probability mass that should be absorbed by an ancestor as a self-loop
  // when that ancestor finalizes.
  deferred: Map<CachedRound, number>
}

/** The DFS stack and cycle edges refer to the same entry. Only the
 *  initial state lookup needs the (potentially large) string hash. */
interface CachedRound {
  inProgress: boolean
  result?: ExpansionResult
  repair?: ExpansionResult | null
}

type Expansion = ExpansionResult | { cycleTo: CachedRound }

/** Every deferred ancestor must still be on the stack to absorb its mass. */
function allDepsInProgress(result: ExpansionResult): boolean {
  for (const dep of result.deferred.keys()) {
    if (!dep.inProgress) return false
  }
  return true
}

/** The sparse id-to-position index is needed only while merging. Do not
 *  retain it in each cached result, especially across many planets. */
class OutcomeAccumulator {
  readonly result: ExpansionResult = {
    ids: [],
    probabilities: [],
    contiguous: true,
    deferred: new Map(),
  }
  private positions?: number[]

  addOutcomes(child: ExpansionResult, weight: number): void {
    if (child.ids.length === 0) return
    const { ids, probabilities } = this.result
    // In a typical fleet battle smaller fleets reach a contiguous subset
    // of the same survivors. Add that slice without looking up each id.
    if (this.result.contiguous && child.contiguous) {
      const offset = ids.length ? child.ids[0] - ids[0] : 0
      if (offset >= 0 && offset <= ids.length) {
        const overlap = Math.min(ids.length - offset, child.ids.length)
        for (let i = 0; i < overlap; i++)
          probabilities[offset + i] += child.probabilities[i] * weight
        for (let i = overlap; i < child.ids.length; i++) {
          ids.push(child.ids[i])
          probabilities.push(child.probabilities[i] * weight)
        }
        return
      }
    }
    // Gaps and out-of-order arrivals need the general index from here on.
    if (!this.positions) {
      this.result.contiguous = false
      this.positions = []
      for (let i = 0; i < ids.length; i++) this.positions[ids[i]] = i
    }
    for (let i = 0; i < child.ids.length; i++) {
      const id = child.ids[i]
      const probability = child.probabilities[i] * weight
      const position = this.positions[id]
      if (position === undefined) {
        this.positions[id] = ids.length
        ids.push(id)
        probabilities.push(probability)
      } else {
        probabilities[position] += probability
      }
    }
  }

  merge(child: Expansion, weight: number): void {
    const { deferred } = this.result
    if ('cycleTo' in child) {
      const key = child.cycleTo
      deferred.set(key, (deferred.get(key) ?? 0) + weight)
      return
    }
    this.addOutcomes(child, weight)
    if (child.deferred.size === 0) return
    for (const [k, p] of child.deferred) {
      deferred.set(k, (deferred.get(k) ?? 0) + p * weight)
    }
  }
}

interface EngineOptions {
  maxRounds?: number
  logStats?: boolean
}

const DEFAULT_MAX_ROUNDS = 1000

export class CombatEngine {
  private maxRounds: number
  private logStats: boolean

  constructor(options: EngineOptions = {}) {
    this.maxRounds = options.maxRounds ?? DEFAULT_MAX_ROUNDS
    this.logStats = options.logStats ?? false
  }

  simulate(initialState: CombatState): CombatOutcome[] {
    const rounds = new CombatRoundCache()
    const completed = new WeakMap<
      ResolvedSide,
      WeakMap<ResolvedSide, ExpansionResult>
    >()
    const subtreeCache = new Map<string, CachedRound>()
    // Intern terminal states once. Parents merge numeric ids hundreds of
    // times without comparing or copying the corresponding unit hashes.
    const terminals: TerminalOutcome[] = []
    const leaves = new Map<string, ExpansionResult>()
    const leafFor = (state: CombatState): ExpansionResult => {
      const key = state.getUnitsHash()
      let leaf = leaves.get(key)
      if (!leaf) {
        leaf = {
          ids: [terminals.length],
          probabilities: [1],
          contiguous: true,
          deferred: new Map(),
        }
        terminals.push(makeLeafOutcome(state))
        leaves.set(key, leaf)
      }
      return leaf
    }

    /**
     * Repair a cached entry whose deferred mass points at ancestors that have
     * since finalized.
     *
     * `deferred[k] = p` means "mass p re-enters ancestor k and continues from
     * there", so once k's own distribution is known,
     *
     *     value(v) = outcomes(v) + Sum_k deferred(v)[k] * value(k)
     *
     * resolves v without re-expanding its subtree. Many paths share the
     * same partially resolved dependency. Its repair can also be reused
     * while all its remaining ancestors are active. If that changes, start
     * again from the original entry to preserve the order of addition.
     * Only an unconditional result replaces the original entry.
     */
    const resolveEntry = (node: CachedRound): ExpansionResult | null => {
      const { result: entry, repair } = node
      if (!entry || repair === null) return null
      if (entry.deferred.size === 0 || allDepsInProgress(entry)) return entry
      if (repair && allDepsInProgress(repair)) return repair
      node.repair = null // Guard against recursion during this visit.

      const merged = new OutcomeAccumulator()
      merged.addOutcomes(entry, 1)
      const { deferred } = merged.result

      for (const [dep, mass] of entry.deferred) {
        // Still in flight: that ancestor will absorb the mass itself.
        const sub = dep.inProgress ? null : resolveEntry(dep)
        if (!sub) {
          deferred.set(dep, (deferred.get(dep) ?? 0) + mass)
          continue
        }
        // A partially resolved dependency can still owe mass further up.
        merged.merge(sub, mass)
      }

      const { result } = merged
      if (deferred.size === 0) {
        node.result = result
        node.repair = undefined
      } else if (allDepsInProgress(result)) {
        node.repair = result
      } else {
        node.repair = undefined
        return null
      }
      return result
    }

    let nodes = 1
    let finalNodes = 1

    const mode = initialState.combatMode
    const initialMeta: MetaPhase = getInitialMetaPhase(mode)

    const expandNode = (
      state: CombatState,
      round: number,
      incomingMeta: MetaPhase,
    ): Expansion => {
      let currentMeta = incomingMeta
      let active: CachedRound | undefined

      const enterCombatRound = (): Expansion | 'enter' => {
        round++
        const roundFlag = round <= 1 ? '1' : 'N'
        const key = `${roundFlag}|${state.getHash()}`

        let node = subtreeCache.get(key)
        if (!node) {
          node = { inProgress: false }
          subtreeCache.set(key, node)
        }

        const cached = node.result && resolveEntry(node)
        const cycle = node.inProgress
        if (active) active.inProgress = false
        if (cached) return cached
        if (cycle) return { cycleTo: node }

        active = node
        node.inProgress = true
        return 'enter'
      }

      const finalize = (result: Expansion): Expansion => {
        if (active) {
          // Self-absorb deferred mass routed back to this very node.
          // Equivalent to expanding the geometric self-loop at this level.
          if ('ids' in result) {
            const selfMass = result.deferred.get(active)
            if (selfMass !== undefined && selfMass < 1) {
              const scale = 1 / (1 - selfMass)
              for (let i = 0; i < result.probabilities.length; i++)
                result.probabilities[i] *= scale
              result.deferred.delete(active)
              if (result.deferred.size > 0) {
                // Other deferred entries are downstream of this absorption
                // and must scale with the same factor (they ride the same
                // probability mass).
                for (const [k, p] of result.deferred) {
                  result.deferred.set(k, p * scale)
                }
              }
            } else if (selfMass !== undefined) {
              // selfMass >= 1 — pathological; treat as a pure cycle.
              result.deferred.delete(active)
            }
            active.result = result
            active.repair = undefined
          }
          active.inProgress = false
          active = undefined
        }
        return result
      }

      if (!state.isFinished() && state.pendingSteps.length === 0) {
        if (state.data.winnerSide !== undefined) {
          state.loadEndScript(currentMeta)
        } else {
          if (isCombatMeta(currentMeta)) {
            const res = enterCombatRound()
            if (res !== 'enter') return finalize(res)
          }
          state.loadPhaseScript(currentMeta, round)
        }
      }

      while (true) {
        if (round > this.maxRounds) {
          console.warn(`Exceed ${this.maxRounds} rounds`)
        }
        // Multi-planet invasion: the next planet's combat continues this
        // node with its own rounds.
        const next = state.beginNextCombat()
        if (next !== undefined) {
          currentMeta = next
          round = 0
          continue
        }
        if (state.isFinished() || round > this.maxRounds) {
          finalNodes++
          return finalize(leafFor(state))
        }

        if (state.pendingSteps.length === 0) {
          const nextPhase = state.getNextPhase(currentMeta)
          if (nextPhase === 'COMPLETE') {
            state.loadEndScript(currentMeta)
            continue
          }
          currentMeta = nextPhase
          if (isCombatMeta(nextPhase)) {
            const res = enterCombatRound()
            if (res !== 'enter') return finalize(res)
          }
          state.loadPhaseScript(nextPhase, round)
          if (state.pendingSteps.length === 0) continue
        }

        // At the safety cutoff the scheduler can stop partway through a
        // script. Keep its ordinary step boundaries in that final round.
        const outcomes =
          round >= this.maxRounds ? state.advance() : state.advance(rounds)

        if (Array.isArray(outcomes)) {
          nodes += outcomes.length
          if (outcomes.length === 1 && outcomes[0].state === state) continue
        }

        const merged = new OutcomeAccumulator()
        if (Array.isArray(outcomes)) {
          for (const child of outcomes)
            merged.merge(
              expandNode(child.state, round, currentMeta),
              child.probability,
            )
        } else {
          // Cross the resolved sides in the same order as the dice kernel:
          // the attacker's roll (hits on the defender) is the outer loop.
          for (const d of outcomes.defender) {
            let row = completed.get(d.side)
            if (!row) completed.set(d.side, (row = new WeakMap()))
            for (const a of outcomes.attacker) {
              const probability = d.probability * a.probability
              if (probability === 0) continue
              nodes++
              let child: Expansion | undefined = row.get(a.side)
              if (!child) {
                const next = combineSides(
                  state,
                  outcomes,
                  a.side,
                  d.side,
                  currentMeta,
                )
                child = expandNode(next, round, currentMeta)
                if ('ids' in child && child.deferred.size === 0)
                  row.set(a.side, child)
              }
              merged.merge(child, probability)
            }
          }
        }

        return finalize(merged.result)
      }
    }

    if (initialState.isFinished()) {
      return extractOutcomes(
        leafFor(initialState),
        terminals,
        initialState.data.surfaces,
      )
    }
    const result = expandNode(initialState, 0, initialMeta)
    if ('cycleTo' in result) return []
    if (this.logStats) {
      console.log('Unique states =', subtreeCache.size)
      console.log('Unique nodes =', nodes)
      console.log('Final nodes =', finalNodes)
    }
    return extractOutcomes(result, terminals, initialState.data.surfaces)
  }
}

/** Build the leaf outcome for a finished (or maxRounds-aborted) state.
 *  `winnerSide` is normally derived when phase flow is exhausted, before the
 *  end script flips `isFinished`. The maxRounds escape hatch is the one path
 *  that reaches here without the end script, so fall back. */
function makeLeafOutcome(state: CombatState): TerminalOutcome {
  const { invasion } = state.data
  let winnerSide = state.data.winnerSide ?? 'draw'
  let planetWinners: Record<string, CombatWinner> | undefined
  if (invasion) {
    // Planets never reached (maxRounds escape hatch) count as draws.
    const results = invasion.planets.map(
      (_, i) =>
        invasion.results[i] ??
        (i === invasion.results.length ? winnerSide : 'draw'),
    )
    winnerSide = results.every(r => r === results[0]) ? results[0] : 'draw'
    planetWinners = Object.fromEntries(
      invasion.planets.map((planet, i) => [planet, results[i]]),
    )
  }
  return {
    attackerData: state.data.attacker,
    defenderData: state.data.defender,
    winnerSide,
    planetWinners,
  }
}

function extractOutcomes(
  result: ExpansionResult,
  terminals: TerminalOutcome[],
  surfaces: CombatState['data']['surfaces'],
): CombatOutcome[] {
  const results: CombatOutcome[] = []
  for (let i = 0; i < result.ids.length; i++) {
    const o = terminals[result.ids[i]]
    const attacker = extractSurvivors(o.attackerData, surfaces)
    const defender = extractSurvivors(o.defenderData, surfaces)

    results.push({
      attacker: attacker.aggregate,
      defender: defender.aggregate,
      attackerSurfaces: attacker.bySurface,
      defenderSurfaces: defender.bySurface,
      winner: o.winnerSide,
      ...(o.planetWinners && { planetWinners: o.planetWinners }),
      probability: result.probabilities[i],
    })
  }
  return results
}
