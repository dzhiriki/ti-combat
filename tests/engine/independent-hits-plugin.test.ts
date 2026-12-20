import { describe, expect, it } from 'vitest'

import { hasStaticInvokes } from '@/combat'
import { getGameData } from '@/utils/get-game-data'

import { annotateIndependentHits } from '../../vite-plugins/independent-hits.ts'

function transform(entry: string, helpers = '') {
  return annotateIndependentHits(
    `${helpers}
    export const example: Ability = {
      key: 'EXAMPLE',
      invoke: [{ timing: 'BEFORE_ASSIGN_HITS', ${entry} }],
    }`,
    'example.ts',
  )?.code
}

describe('build-time independent hit analysis', () => {
  it('tracks context arguments, aliases and conditional triggers through local helpers', () => {
    const code = transform(
      `isCallable: (params, view) => pending(view.api.own) > params.threshold,
       call: (context, params) => {
         const { own: fleet } = context.api
         fleet.reduceHits(1)
         if (params.notify) notify(context)
         context.trigger('SECOND', undefined)
       }`,
      `function pending(side: SideApi) { return side.getPendingHits() }
       const notify = (c: Context) => {
         c.trigger('FIRST', undefined)
         c.trigger('SECOND', undefined)
       }`,
    )
    expect(code).toContain('independentHits: true')
    expect(code).toContain('triggers: ["FIRST","SECOND"]')
  })

  it('analyzes each static invoke separately, ignoring unrelated UI and factory code', () => {
    const source = `export const card = {
      key: 'CARD',
      uiConfig: ctx => ctx.api.opponent.getUnits(),
      invoke: [
        { timing: 'BEFORE_ASSIGN_HITS', call: ({api:{own}}) => own.reduceHits(1) },
        { timing: 'CLEANUP_ROUND', call: ctx => ctx.api.opponent.addHits(2) },
      ],
    } satisfies Ability
    const other = { key: 'OTHER', invoke: () => [
      { timing: 'BEFORE_ASSIGN_HITS', call: ctx => ctx.api.own.reduceHits(1) }
    ] }`
    const result = annotateIndependentHits(source, 'example.ts')
    expect(result?.code.match(/independentHits: true/g)).toHaveLength(1)
    expect(result?.map.mappings).toBeTruthy()
  })

  it.each([
    'isCallable: (_, c) => c.api.opponent.getPendingHits(), call: c => c.api.own.reduceHits(1)',
    'isCallable: (_, c) => c.api.own.reduceHits(1), call: c => c.api.own.reduceHits(1)',
    'call: c => { const api = c.api; api.opponent.addHits(2) }',
    'call: ({api: {opponent: own}}) => own.reduceHits(1)',
    'call: (ctx, params) => ctx.api[params.side].reduceHits(1)',
    'call: ctx => ctx.state.defender.hitPool',
    'call: ctx => ctx.api.own.destroyUnits(ctx.getUnit())',
    'call: ctx => ctx.rollDice([[5, 1]], () => {})',
    'call: ctx => ctx.api.own.updateAbilityConfig({uses: 1})',
    'call: ctx => ctx.api.own.updateAbilityConfig("OTHER", {flag: true})',
    'call: (ctx, params) => ctx.trigger(params.timing, undefined)',
    'call: ctx => ctx.api.own.participating.findUnitByPriority([], {predicate: () => ctx.api.opponent.hasUnit(1)})',
    'call: ctx => ctx.api.own.reduceHits(Math.random())',
    'call: ctx => ctx.api.own.reduceHits(counter++)',
    'call: ctx => { ctx.state[ctx.side].unitState[ctx.getUnit()].isDamaged = true }',
    'call: ctx => emit(ctx)',
    'call: ctx => ctx.api.own.reduceHits(1), ...overrides',
    'declaration: true, call: ctx => ctx.api.own.reduceHits(1)',
  ])('leaves an unsafe or unresolved invoke joint for %s', entry => {
    expect(transform(entry)).toBeUndefined()
  })

  it('rejects shadowed globals and checks default arguments conservatively', () => {
    expect(
      transform(
        'call: ctx => ctx.api.own.reduceHits(Math.min(2, 1))',
        'import Math from "./other"',
      ),
    ).toBeUndefined()
    expect(
      transform(
        'call: ctx => act(ctx)',
        'function act(c, n = c.api.opponent.getPendingHits()) { c.api.own.reduceHits(n) }',
      ),
    ).toBeUndefined()
  })

  it('rejects cross-side helpers, recursion and mutable state outside the handler', () => {
    const call = 'call: ctx => act(ctx)'
    for (const helper of [
      'function act(c) { c.api.opponent.addHits(1) }',
      'function act(c) { act(c) }',
      'let hits = 1; function act(c) { c.api.own.reduceHits(hits) }',
      'import { act } from "./another-module"',
    ]) {
      expect(transform(call, helper)).toBeUndefined()
    }
  })

  it('requires proof of unit ownership before filtering opposing sustain events', () => {
    const reaction = (condition: string) =>
      annotateIndependentHits(
        `const card = {key: 'CARD', invoke: [{
          timing: 'WHEN_SUSTAIN_DAMAGE_USE',
          isCallable: (p, ctx, unit) => ${condition},
          call: ctx => ctx.api.own.reduceHits(1),
        }]}`,
        'example.ts',
      )
    expect(reaction('ctx.api.own.hasUnit(unit) && p.enabled')?.code).toContain(
      'independentHits: true',
    )
    for (const condition of [
      'true',
      'ctx.api.own.hasUnit(p.other)',
      '!ctx.api.own.hasUnit(unit)',
      'ctx.api.own.hasUnit(unit) || p.enabled',
    ]) {
      expect(reaction(condition)).toBeUndefined()
    }
  })
})

it('generates metadata for shipped abilities in the actual Vite transform', () => {
  const invokes = (key: string, system: 'TF' | 'TI4' = 'TI4') => {
    const ability = getGameData(system).allAbilities.find(a => a.key === key)
    if (!ability || !hasStaticInvokes(ability)) throw new Error(key)
    return ability.invoke
  }
  for (const key of [
    'SUSTAIN_DAMAGE',
    'METALI_VOID_SHIELDING',
    'QUANTUM_MANIPULATOR',
  ]) {
    const [invoke] = invokes(key)
    expect(invoke.independentHits, key).toBe(true)
    expect(invoke.triggers, key).toEqual([
      'AFTER_SUSTAIN_DAMAGE_USE',
      'WHEN_SUSTAIN_DAMAGE_USE',
    ])
  }
  expect(invokes('DURANIUM_ARMOR').map(i => i.independentHits)).toEqual([
    true,
    true,
    true,
  ])
  for (const key of [
    'SHIELDS_HOLDING',
    'TELLURIAN',
    'NON_EUCLIDEAN_SHIELDING',
    'DYNAMO',
  ]) {
    expect(invokes(key)[0].independentHits, key).toBe(true)
  }
  expect(
    invokes('MUNITIONS_RESERVES').find(i => i.timing === 'CLEANUP_ROUND')
      ?.independentHits,
  ).toBe(true)
  expect(invokes('TF_HARDLIGHT', 'TF')[0].independentHits).toBe(true)
  for (const key of [
    'REFLECTIVE_SHIELDING',
    'DIRECT_HIT',
    'VALKYRIE_EXOSKELETON',
  ]) {
    expect(invokes(key)[0].independentHits, key).toBeUndefined()
  }
})
