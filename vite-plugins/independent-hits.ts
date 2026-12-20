import MagicString from 'magic-string'
import { type ESTree as AST, parseSync, type Plugin } from 'vite'

import {
  hitTimingPattern,
  independentTriggers,
  properties,
  type Scope,
} from './analyze-invoke.ts'

export function annotateIndependentHits(source: string, id: string) {
  const { program, errors } = parseSync(id, source)
  if (errors.length) return

  // Index the whole module first. A handler can call a helper declared
  // below the ability, but cannot borrow bindings from another module.
  const globals: Scope = new Map([
    ['undefined', 'data'],
    ['Math', 'Math'],
  ])
  const abilities: AST.ObjectExpression[] = []
  for (const statement of program.body) {
    const node =
      statement.type === 'ExportNamedDeclaration'
        ? statement.declaration
        : statement
    if (node?.type === 'FunctionDeclaration' && node.id)
      globals.set(node.id.name, node)
    if (node?.type === 'ImportDeclaration') {
      for (const specifier of node.specifiers) {
        globals.delete(specifier.local.name)
        if (
          node.source.value === '@/types' &&
          specifier.type === 'ImportSpecifier' &&
          specifier.imported.type === 'Identifier' &&
          specifier.imported.name === 'SPACE_SURFACE_ID'
        )
          globals.set(specifier.local.name, 'data')
      }
    }
    if (node?.type === 'ClassDeclaration' && node.id)
      globals.delete(node.id.name)
    if (node?.type !== 'VariableDeclaration') continue
    for (const { id, init } of node.declarations) {
      if (id.type !== 'Identifier') return
      globals.delete(id.name)
      if (node.kind !== 'const') continue
      const value =
        init?.type === 'TSSatisfiesExpression' ? init.expression : init
      if (value?.type === 'ObjectExpression') abilities.push(value)
      if (
        value?.type === 'ArrowFunctionExpression' ||
        value?.type === 'FunctionExpression'
      )
        globals.set(id.name, value)
    }
  }

  const output = new MagicString(source)
  for (const ability of abilities) {
    const fields = properties(ability)
    if (!fields?.has('key')) continue
    const invokes = fields.get('invoke')
    if (invokes?.type !== 'ArrayExpression') continue
    for (const invoke of invokes.elements) {
      if (invoke?.type !== 'ObjectExpression') continue
      const triggers = independentTriggers(invoke, globals)
      if (!triggers) continue
      const events = triggers.length
        ? `triggers: ${JSON.stringify(triggers)}, `
        : ''
      output.appendLeft(invoke.start + 1, events + 'independentHits: true, ')
    }
  }
  if (output.hasChanged())
    return { code: output.toString(), map: output.generateMap({ hires: true }) }
}

export function independentHits(): Plugin {
  return {
    name: 'independent-hits',
    enforce: 'pre',
    transform: {
      filter: { id: /\/src\/data\/.*\.tsx?$/, code: hitTimingPattern },
      handler: annotateIndependentHits,
    },
  }
}
