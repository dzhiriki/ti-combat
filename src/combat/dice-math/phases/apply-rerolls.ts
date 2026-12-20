import type { UnitType } from '@/types'

import { parseUnitLocator } from '../../utils/parse-unit-locator'
import type { HitsDist, RerollSide } from '../reroll-strategy'
import type { FlatSource, RerollTargetSpec, Source } from '../types'
import { binomial, hitProb } from '../utils/get-dice-distribution'

/** Per-source hits map carried through reroll passes. Sources missing from
 *  the record produced no dice. */
export type PerSourceHits = Record<Source, number>

/** Total hits across all sources in a per-source hits map. */
function totalHits(hits: PerSourceHits): number {
  let t = 0
  for (const s of Object.keys(hits)) t += hits[s]
  return t
}

/** Marginal `(hits, probability)` distribution over total hits, summed
 *  across a list of branches. Branches must carry a `hits` map and
 *  `probability`. */
function marginalize<B extends { hits: PerSourceHits; probability: number }>(
  branches: readonly B[],
): HitsDist {
  const totals = new Map<number, number>()
  for (const b of branches) {
    const t = totalHits(b.hits)
    totals.set(t, (totals.get(t) ?? 0) + b.probability)
  }
  return Array.from(totals.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([hits, probability]) => ({ hits, probability }))
}

/** Does a source match a REROLL spec's `units` filter? The filter may name
 *  variant keys (`MECH:Galvanized`) or base types (`MECH`) — same matching as
 *  ROLL_TRIGGER's source filter. */
function sourceMatches(
  source: Source,
  sourceMap: Record<Source, FlatSource>,
  units: UnitType[],
): boolean {
  const key = sourceMap[source]?.variant
  if (key === undefined) return false
  if (units.includes(key)) return true
  return units.includes(parseUnitLocator(key).baseType as UnitType)
}

/** Number of dice a spec would reroll on the sources it matches — used to
 *  gate scoped rerolls per branch (nothing to reroll ⇒ not fired, no use
 *  billed). */
function rerollableDice(
  hits: PerSourceHits,
  sourceMap: Record<Source, FlatSource>,
  spec: RerollTargetSpec,
): number {
  let count = 0
  for (const source of Object.keys(hits)) {
    if (spec.units && !sourceMatches(source, sourceMap, spec.units)) continue
    const info = sourceMap[source]
    const k = hits[source]
    const totalDice = info.unitCount * info.dicePerUnit
    count +=
      spec.target === 'ALL'
        ? totalDice
        : spec.target === 'MISSES'
          ? totalDice - k
          : k
  }
  return count
}

function choose(n: number, k: number): number {
  if (k < 0 || k > n) return 0
  let r = 1
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1)
  return r
}

/** Enumerate every ordered per-unit hit split `(h_1..h_N)` of `k` total hits
 *  across `N` units rolling `d` dice each. Dice are i.i.d., so conditioned on
 *  the total the assignment is uniform — each split's weight is the
 *  multivariate hypergeometric `Π C(d, h_i) / C(N·d, k)`. */
function enumerateUnitSplits(
  N: number,
  d: number,
  k: number,
): { units: number[]; weight: number }[] {
  const denom = choose(N * d, k)
  const out: { units: number[]; weight: number }[] = []
  const recurse = (
    unit: number,
    remaining: number,
    acc: number[],
    w: number,
  ) => {
    if (unit === N) {
      if (remaining === 0) out.push({ units: [...acc], weight: w / denom })
      return
    }
    const maxHere = Math.min(d, remaining)
    // Remaining units must be able to absorb what's left.
    const minHere = Math.max(0, remaining - (N - unit - 1) * d)
    for (let h = minHere; h <= maxHere; h++) {
      acc.push(h)
      recurse(unit + 1, remaining - h, acc, w * choose(d, h))
      acc.pop()
    }
  }
  recurse(0, k, [], 1)
  return out
}

/** Per-UNIT reroll (spec.perUnit + spec.units): expand each matched source's
 *  total hits into per-unit splits, spend 1 use per unit whose eligible dice
 *  count is ≥ the threshold (most-eligible-first, capped by the remaining
 *  budget), and reroll the spent units' eligible dice. Sources process
 *  sequentially sharing the budget. Returns every outcome with its
 *  probability factor and the uses consumed, or `null` when the spec cannot
 *  fire at all (no budget / no matched source). */
function perUnitRerollOutcomes(
  hits: PerSourceHits,
  sourceMap: Record<Source, FlatSource>,
  spec: RerollTargetSpec,
): { hits: PerSourceHits; factor: number; consumed: number }[] | null {
  const threshold = spec.perUnit!.threshold
  const budget = spec.limit ?? Infinity
  if (budget <= 0) return null
  const matched = Object.keys(hits).filter(s =>
    sourceMatches(s, sourceMap, spec.units!),
  )
  if (matched.length === 0) return null

  let outcomes: { hits: PerSourceHits; factor: number; consumed: number }[] = [
    { hits: { ...hits }, factor: 1, consumed: 0 },
  ]
  for (const source of matched) {
    const info = sourceMap[source]
    const k = hits[source]
    const d = info.dicePerUnit
    const p = hitProb(info.hitValue)
    const splits = enumerateUnitSplits(info.unitCount, d, k)
    const next: typeof outcomes = []
    for (const cur of outcomes) {
      const remaining = budget - cur.consumed
      for (const split of splits) {
        const perUnit = split.units.map(h => ({
          h,
          eligible:
            spec.target === 'ALL' ? d : spec.target === 'MISSES' ? d - h : h,
        }))
        const qualifying = perUnit
          .filter(u => u.eligible >= threshold)
          .sort((a, b) => b.eligible - a.eligible)
        const spent = qualifying.slice(
          0,
          Math.min(qualifying.length, remaining),
        )
        if (spent.length === 0) {
          next.push({
            hits: cur.hits,
            factor: cur.factor * split.weight,
            consumed: cur.consumed,
          })
          continue
        }
        const rerolledDice = spent.reduce((s, u) => s + u.eligible, 0)
        const keptHits =
          spec.target === 'MISSES' ? k : k - spent.reduce((s, u) => s + u.h, 0)
        const pmf = binomial(rerolledDice, p)
        for (let m = 0; m < pmf.length; m++) {
          const w = pmf[m]
          if (w === 0) continue
          next.push({
            hits: { ...cur.hits, [source]: keptHits + m },
            factor: cur.factor * split.weight * w,
            consumed: cur.consumed + spent.length,
          })
        }
      }
    }
    outcomes = next
  }
  return outcomes
}

/** Apply REROLL `target` semantics to a `PerSourceHits` map, returning
 *  every post-reroll outcome with its multiplicative probability factor.
 *  Per-source rerolls are independent, so the outcomes form the cross
 *  product of per-source rerolled PMFs. Sources outside the spec's
 *  `units` filter pass through untouched.
 *
 *  - `'ALL'`   — every die rerolled with a fresh face; keptHits = 0.
 *  - `'MISSES'`— only miss dice (`N - k`) are rerolled; the original `k`
 *                hits stay.
 *  - `'HITS'`  — only hit dice (`k`) are rerolled; the original misses
 *                (`N - k`) stay as misses (so keptHits = 0). */
function rerollHits(
  hits: PerSourceHits,
  sourceMap: Record<Source, FlatSource>,
  target: 'MISSES' | 'HITS' | 'ALL',
  units?: UnitType[],
): { hits: PerSourceHits; factor: number }[] {
  let perm: { hits: PerSourceHits; factor: number }[] = [
    { hits: {}, factor: 1 },
  ]
  for (const source of Object.keys(hits)) {
    const k = hits[source]
    if (units && !sourceMatches(source, sourceMap, units)) {
      for (const cur of perm) cur.hits[source] = k
      continue
    }
    const info = sourceMap[source]
    const totalDice = info.unitCount * info.dicePerUnit
    const p = hitProb(info.hitValue)
    const rerolledCount =
      target === 'ALL' ? totalDice : target === 'MISSES' ? totalDice - k : k
    const keptHits = target === 'MISSES' ? k : 0
    const pmf = binomial(rerolledCount, p)
    const next: { hits: PerSourceHits; factor: number }[] = []
    for (const cur of perm) {
      for (let m = 0; m < pmf.length; m++) {
        const w = pmf[m]
        if (w === 0) continue
        next.push({
          hits: { ...cur.hits, [source]: keptHits + m },
          factor: cur.factor * w,
        })
      }
    }
    perm = next
  }
  return perm
}

/** When a firing side's dice are routed to itself (e.g. Proxima's
 *  self-bombardment), what the player wants from the roll inverts —
 *  hits-on-self are bad, misses-on-self are good. Engine-level swap keeps
 *  reroll-authoring abilities (Agnlan Oln, Scramble Frequency, …)
 *  opponent-facing:
 *   - `target`: `'MISSES'` ↔ `'HITS'` (reroll bad rolls); `'ALL'` passes
 *     through unchanged.
 *   - `rerollIf`: negated. The author's "fire when the roll is bad
 *     (against the opponent)" reads as "fire when the roll is good
 *     (against the self)" — same intent, opposite branch. */
export function flipRerollSpecsForSelfTarget(
  specs: readonly RerollTargetSpec[],
): RerollTargetSpec[] {
  return specs.map(spec => {
    const target: RerollTargetSpec['target'] =
      spec.target === 'ALL'
        ? 'ALL'
        : spec.target === 'MISSES'
          ? 'HITS'
          : 'MISSES'
    const rerollIf = spec.rerollIf
      ? (side: RerollSide) => !spec.rerollIf!(side)
      : undefined
    return { ...spec, target, rerollIf }
  })
}

type Uses = Map<string, number>

interface RerollBranch {
  hits: PerSourceHits
  probability: number
  // Fast mode bills unconditional rerolls later, in markOneShotUses.
  usesDelta?: Uses
}

/** All branches with the same incoming bill can share a single new one
 *  for this spec. A per-unit reroll can spend several uses at once. */
function billingFor(spec: RerollTargetSpec) {
  const single = new WeakMap<Uses, Uses>()
  return <B extends RerollBranch>(base: B, consumed: number): B => {
    if (!base.usesDelta || !consumed || spec.consumeUseIf !== undefined)
      return base
    let usesDelta = consumed === 1 ? single.get(base.usesDelta) : undefined
    if (!usesDelta) {
      usesDelta = new Map(base.usesDelta)
      usesDelta.set(`${spec.ownerSide}|${spec.key}`, consumed)
      if (consumed === 1) single.set(base.usesDelta, usesDelta)
    }
    return { ...base, usesDelta }
  }
}

type Destination = { probability: number }

/** Each predicate sees the full marginal from the previous pass. Only
 *  intermediate passes need arrays: stream the last pass directly to the
 *  caller's accumulator, in the same order. The destination is determined
 *  by the post-reroll hits and billed uses. */
export function applyRerollSpecs<B extends RerollBranch>(
  branches: B[],
  sourceMap: Record<Source, FlatSource>,
  specs: readonly RerollTargetSpec[],
  destination: (base: B, hits: PerSourceHits) => Destination,
): void {
  const emit = (base: B, hits: PerSourceHits, probability: number) => {
    destination(base, hits).probability += probability
  }
  if (!specs.length) {
    for (const b of branches) emit(b, b.hits, b.probability)
    return
  }
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i]
    const bill = billingFor(spec)
    const { rerollIf } = spec
    const distribution = rerollIf ? marginalize(branches) : []
    const next: B[] = []
    const last = i === specs.length - 1
    const append: typeof emit = last
      ? emit
      : (base, hits, probability) => next.push({ ...base, hits, probability })

    // Rerolling every die ignores the original hit counts. Reuse that
    // distribution, including its immutable hit records. A following spec
    // can see the same record many times with different weights.
    const all = spec.target === 'ALL' && !spec.units
    let fullRoll: ReturnType<typeof rerollHits> | undefined
    const previous = specs[i - 1]
    const repeated =
      !all && previous?.target === 'ALL' && !previous.units
        ? new WeakMap<PerSourceHits, ReturnType<typeof rerollHits>>()
        : undefined
    // A whole-pool reroll can yield the same array thousands of times.
    // Look up all its destinations once per distinct bill, while still
    // multiplying and summing each probability in its original order.
    const targets =
      last && (all || repeated)
        ? new WeakMap<
            ReturnType<typeof rerollHits>,
            { uses?: Uses; rows: Destination[] }
          >()
        : undefined

    for (const branch of branches) {
      const { hits, probability } = branch
      if (rerollIf && !rerollIf({ total: totalHits(hits), distribution })) {
        append(branch, hits, probability)
        continue
      }
      if (spec.perUnit && spec.units) {
        const outcomes = perUnitRerollOutcomes(hits, sourceMap, spec)
        if (outcomes === null) {
          append(branch, hits, probability)
          continue
        }
        for (const o of outcomes) {
          append(bill(branch, o.consumed), o.hits, probability * o.factor)
        }
        continue
      }
      // A scoped reroll with nothing to reroll keeps its use.
      if (spec.units && rerollableDice(hits, sourceMap, spec) === 0) {
        append(branch, hits, probability)
        continue
      }
      let outcomes = fullRoll ?? repeated?.get(hits)
      if (!outcomes) {
        outcomes = rerollHits(hits, sourceMap, spec.target, spec.units)
        if (all) fullRoll = outcomes
        else repeated?.set(hits, outcomes)
      }
      const billed = bill(branch, 1)
      if (!targets) {
        for (const r of outcomes) append(billed, r.hits, probability * r.factor)
        continue
      }
      let cached = targets.get(outcomes)
      if (!cached || cached.uses !== billed.usesDelta) {
        cached = {
          uses: billed.usesDelta,
          rows: outcomes.map(o => destination(billed, o.hits)),
        }
        targets.set(outcomes, cached)
      }
      for (let j = 0; j < outcomes.length; j++)
        cached.rows[j].probability += probability * outcomes[j].factor
    }
    branches = next
  }
}
