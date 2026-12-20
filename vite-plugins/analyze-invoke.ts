import type { ESTree as AST } from 'vite'

import type { independentHitContext } from '../src/combat/abilities-engine/independent-hits.ts'
import type { AbilityTiming } from '../src/combat/abilities-engine/types.ts'

type Handler = AST.ArrowFunctionExpression | AST.Function
type Value = 'data' | 'ctx' | 'ctx.api' | 'ctx.api.own'
export type Scope = Map<string, Value | 'Math' | Handler>
type Own = ReturnType<typeof independentHitContext>['api']['own']

// Limit parsing to modules that mention a candidate timing. The AST still
// has to establish the actual timing and ownership of each handler.
const scheduled = new Set<string>([
  'BEFORE_ASSIGN_HITS',
  'AFTER_ASSIGN_HITS_STEP',
  'CLEANUP_ROUND',
] satisfies AbilityTiming[])
const sustain = new Set<string>([
  'WHEN_SUSTAIN_DAMAGE_USE',
  'AFTER_SUSTAIN_DAMAGE_USE',
] satisfies AbilityTiming[])
export const hitTimingPattern = new RegExp([...scheduled, ...sustain].join('|'))

// Keep the analysis within the capabilities of the restricted runtime view.
// Even an own-side method can branch, destroy units or register new handlers.
const reads = new Set<string>([
  'getPendingHits',
  'hasUnit',
  'isParticipating',
  'matchesUnitList',
  'canAssignHitToUnit',
  'getUnitSurface',
  'getUnitBaseType',
  'getUnitVariantKey',
  'isUnitAbilityLost',
  'isUnitAbilityCannotBeUsed',
  'isUnitAbilityDisabled',
  'getUnitState',
  'getAbilityConfig',
] satisfies (keyof Own)[])
const writes = new Set<string>([
  'reduceHits',
  'modifyUnitState',
  'resortUnits',
] satisfies (keyof Own)[])
const otherReads = new Set([
  'ctx.getUnit',
  'ctx.utils.getFlat',
  'ctx.api.own.participating.getUnits',
  'Math.min',
  'Math.max',
])

export function properties(object: AST.ObjectExpression) {
  const fields = new Map<string, AST.Expression>()
  for (const prop of object.properties) {
    if (prop.type !== 'Property' || prop.computed || prop.kind !== 'init')
      return
    const name =
      prop.key.type === 'Identifier' ? prop.key.name : literal(prop.key)
    if (!name || name === '__proto__' || fields.has(name)) return
    fields.set(name, prop.value)
  }
  return fields
}

function literal(node?: AST.Node) {
  if (node?.type === 'Literal' && typeof node.value === 'string')
    return node.value
}

function handler(
  node: AST.Node | undefined,
  scope: Scope,
): Handler | undefined {
  if (
    node?.type === 'ArrowFunctionExpression' ||
    node?.type === 'FunctionExpression'
  )
    return node
  if (node?.type !== 'Identifier') return
  const fn = scope.get(node.name)
  if (typeof fn === 'object') return fn
}

// Normalize paths from actual parameter bindings, irrespective of their names.
// Never resolve dynamic API keys. The one allowed state index is ctx.side.
function path(node: AST.Node, scope: Scope): string | undefined {
  if (node.type === 'Identifier') {
    const binding = scope.get(node.name)
    if (typeof binding === 'string' && binding !== 'data') return binding
  }
  if (node.type !== 'MemberExpression') return
  const base = path(node.object, scope)
  if (!base) return
  if (!node.computed && node.property.type === 'Identifier')
    return base + '.' + node.property.name
  if (
    node.computed &&
    base === 'ctx.state' &&
    path(node.property, scope) === 'ctx.side'
  )
    return 'ctx.state[side]'
}

// Data may flow through locals. A context or API reference must retain its
// identity so that using an alias can't bypass the method checks.
function bind(scope: Scope, target: AST.ParamPattern, value: Value): boolean {
  if (target.type === 'Identifier') {
    scope.set(target.name, value)
    return true
  }
  if (target.type === 'ArrayPattern' && value === 'data') {
    return target.elements.every(item => !item || bind(scope, item, 'data'))
  }
  if (target.type !== 'ObjectPattern') return false
  return target.properties.every(prop => {
    if (
      prop.type !== 'Property' ||
      prop.computed ||
      prop.key.type !== 'Identifier'
    )
      return false
    if (value === 'data') return bind(scope, prop.value, 'data')
    if (value === 'ctx' && prop.key.name === 'api')
      return bind(scope, prop.value, 'ctx.api')
    if (value === 'ctx.api' && prop.key.name === 'own')
      return bind(scope, prop.value, 'ctx.api.own')
    return false
  })
}

// A sustain event is observable by both sides. Local writes alone don't prove
// independence. Require the guard to reject the opponent's unit up front.
function checksOwnership(guard: Handler | undefined) {
  const ctx = guard?.params[1]
  const unit = guard?.params[2]
  if (!guard?.body || ctx?.type !== 'Identifier' || unit?.type !== 'Identifier')
    return false
  let test = guard.body
  if (test.type === 'BlockStatement') {
    const first = test.body[0]
    if (first?.type !== 'ReturnStatement' || !first.argument) return false
    test = first.argument
  }
  while (test.type === 'LogicalExpression' && test.operator === '&&')
    test = test.left
  return (
    test.type === 'CallExpression' &&
    path(test.callee, new Map([[ctx.name, 'ctx']])) === 'ctx.api.own.hasUnit' &&
    test.arguments[0]?.type === 'Identifier' &&
    test.arguments[0].name === unit.name
  )
}

/** Prove a small subset of the ability language. Unknown syntax, free
 *  variables and calls outside this module all keep the joint path. */
function analyze(fn: Handler, globals: Scope, triggers?: Set<string>) {
  const active = new Set<Handler>()

  function visitFunction(fn: Handler, args: Value[], outer: Scope): boolean {
    if (!fn.body || fn.async || fn.generator || active.has(fn)) return false
    const scope = new Map(outer)
    if (fn.id) scope.set(fn.id.name, fn)
    for (const [index, param] of fn.params.entries()) {
      if (!bind(scope, param, args[index] ?? 'data')) return false
    }
    active.add(fn)
    const safe = visit(fn.body, scope)
    active.delete(fn)
    return safe
  }

  function binding(value: AST.Node, scope: Scope): Value | undefined {
    const name = path(value, scope)
    if (name === 'ctx' || name === 'ctx.api' || name === 'ctx.api.own')
      return name
    return visit(value, scope) ? 'data' : undefined
  }

  function call(node: AST.CallExpression, scope: Scope): boolean {
    const args = node.arguments
    const helper =
      node.callee.type === 'Identifier' && handler(node.callee, scope)
    if (helper) {
      const bindings: Value[] = []
      for (const arg of args) {
        const value = binding(arg, scope)
        if (!value) return false
        bindings.push(value)
      }
      // A module-level helper closes over module bindings, never the caller.
      return visitFunction(helper, bindings, globals)
    }
    const name = path(node.callee, scope)
    if (name === 'ctx.api.own.participating.findUnitByPriority') {
      if (args.length === 1) return visit(args[0], scope)
      if (args.length !== 2) return false
      const options = args[1]
      if (!visit(args[0], scope) || options.type !== 'ObjectExpression')
        return false
      const fields = properties(options)
      return (
        !!fields &&
        [...fields].every(([key, value]) =>
          key === 'predicate'
            ? value.type === 'ArrowFunctionExpression' &&
              visitFunction(value, [], scope)
            : visit(value, scope),
        )
      )
    }
    if (!name || !args.every(arg => visit(arg, scope))) return false
    if (otherReads.has(name)) return true
    if (name === 'ctx.trigger') {
      const timing = literal(args[0])
      if (!triggers || !timing) return false
      triggers.add(timing)
      return true
    }
    if (name === 'ctx.logger.log') return !!triggers
    if (!name.startsWith('ctx.api.own.')) return false
    const method = name.slice('ctx.api.own.'.length)
    if (reads.has(method)) return true
    if (!triggers) return false
    if (method === 'updateAbilityConfig') {
      const updates = args[0]
      if (args.length !== 1 || updates?.type !== 'ObjectExpression')
        return false
      const fields = properties(updates)
      return !!fields && !fields.has('uses') && !fields.has('isEnabled')
    }
    return writes.has(method)
  }

  function visit(node: AST.Node, scope: Scope): boolean {
    switch (node.type) {
      case 'Literal':
      case 'ContinueStatement':
      case 'BreakStatement':
        return true
      case 'Identifier':
        return scope.get(node.name) === 'data'
      case 'MemberExpression': {
        const name = path(node, scope)
        if (name)
          return (
            name === 'ctx.side' ||
            name === 'ctx.state.combatMode' ||
            name === 'ctx.state[side].unitState' ||
            name === 'ctx.unitSource'
          )
        return (
          visit(node.object, scope) &&
          (!node.computed || visit(node.property, scope))
        )
      }
      case 'CallExpression':
        return call(node, scope)
      case 'ArrayExpression':
        return node.elements.every(e => e === null || visit(e, scope))
      case 'ObjectExpression': {
        const fields = properties(node)
        return (
          !!fields && [...fields.values()].every(value => visit(value, scope))
        )
      }
      case 'UnaryExpression':
        return node.operator !== 'delete' && visit(node.argument, scope)
      case 'BinaryExpression':
      case 'LogicalExpression':
        return visit(node.left, scope) && visit(node.right, scope)
      case 'ConditionalExpression':
      case 'IfStatement':
        return (
          visit(node.test, scope) &&
          visit(node.consequent, scope) &&
          (!node.alternate || visit(node.alternate, scope))
        )
      case 'ExpressionStatement':
      case 'ChainExpression':
      case 'TSAsExpression':
      case 'TSNonNullExpression':
      case 'ParenthesizedExpression':
        return visit(node.expression, scope)
      case 'ReturnStatement':
        return !node.argument || visit(node.argument, scope)
      case 'BlockStatement': {
        const inner = new Map(scope)
        return node.body.every(statement => visit(statement, inner))
      }
      case 'VariableDeclaration':
        return (
          node.kind === 'const' &&
          node.declarations.every(({ id, init }) => {
            if (!init) return false
            const value = binding(init, scope)
            return !!value && bind(scope, id, value)
          })
        )
      case 'ForInStatement':
      case 'ForOfStatement': {
        if (
          node.left.type !== 'VariableDeclaration' ||
          node.left.kind !== 'const' ||
          !visit(node.right, scope)
        )
          return false
        const pattern = node.left.declarations[0].id
        const inner = new Map(scope)
        return bind(inner, pattern, 'data') && visit(node.body, inner)
      }
      default:
        return false
    }
  }

  return visitFunction(fn, triggers ? ['ctx'] : ['data', 'ctx'], globals)
}

/** An empty list means the invoke can run locally and emits no events.
 *  An unknown dependency anywhere in the guard or effect returns undefined. */
export function independentTriggers(
  invoke: AST.ObjectExpression,
  globals: Scope,
) {
  const fields = properties(invoke)
  if (
    !fields ||
    fields.has('declaration') ||
    fields.has('independentHits') ||
    fields.has('triggers')
  )
    return
  const guard = handler(fields.get('isCallable'), globals)
  const effect = handler(fields.get('call'), globals)
  if (!effect || (fields.has('isCallable') && !guard)) return
  const timing = literal(fields.get('timing'))
  if (!timing) return
  if (sustain.has(timing)) {
    if (!checksOwnership(guard)) return
  } else if (!scheduled.has(timing)) return
  const triggers = new Set<string>()
  if (guard && !analyze(guard, globals)) return
  if (analyze(effect, globals, triggers)) return [...triggers]
}
