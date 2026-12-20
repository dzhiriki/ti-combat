import type { UnitId } from '@/types'

import type { AbilityContext } from './api/ability-api'
import type { AbilityInvoke, AbilityTiming } from './types'

/** Only this signal requests a retry. Errors thrown by ability code must
 *  still reach the caller. */
export const needsJointRoll = Symbol('needs joint roll')

function reject(): never {
  throw needsJointRoll
}

// Keep ordinary property reads fast. Only a missing capability, including
// a new SideApi operation, reaches the proxy on the prototype chain.
const unsupported = new Proxy(Object.create(null), {
  get: reject,
  set: reject,
  has: reject,
})

function restricted<T extends object>(view: T): T {
  return Object.freeze(Object.setPrototypeOf(view, unsupported))
}

/** A branch shares nested params and unit state with its parent. Writes
 *  must use the copy-on-write methods, even when a later trigger aborts. */
const readOnlyViews = new WeakMap<object, object>()
const readOnlyHandler: ProxyHandler<object> = {
  get: (target, key) => readOnly(Reflect.get(target, key)),
  set: reject,
  deleteProperty: reject,
  defineProperty: reject,
  setPrototypeOf: reject,
  preventExtensions: reject,
}

export function readOnly<T>(value: T): T {
  if (typeof value !== 'object' || value === null) return value
  let view = readOnlyViews.get(value)
  if (!view) {
    view = new Proxy(value, readOnlyHandler)
    readOnlyViews.set(value, view)
  }
  return view as T
}

function createView(ctx: AbilityContext) {
  const own = ctx.api.own
  const units = own.participating
  const side = restricted({
    get unitState() {
      return readOnly(ctx.state[ctx.side].unitState)
    },
  })
  const state = restricted({
    get combatMode() {
      return ctx.state.combatMode
    },
    [ctx.side]: side,
  })
  const api = restricted({
    own: restricted({
      participating: restricted({
        getUnits: units.getUnits.bind(units),
        findUnitByPriority: units.findUnitByPriority.bind(units),
      }),
      getPendingHits: own.getPendingHits.bind(own),
      hasUnit: own.hasUnit.bind(own),
      isParticipating: own.isParticipating.bind(own),
      matchesUnitList: own.matchesUnitList.bind(own),
      canAssignHitToUnit: own.canAssignHitToUnit.bind(own),
      getUnitSurface: own.getUnitSurface.bind(own),
      getUnitBaseType: own.getUnitBaseType.bind(own),
      getUnitVariantKey: own.getUnitVariantKey.bind(own),
      isUnitAbilityLost: own.isUnitAbilityLost.bind(own),
      isUnitAbilityCannotBeUsed: own.isUnitAbilityCannotBeUsed.bind(own),
      isUnitAbilityDisabled: own.isUnitAbilityDisabled.bind(own),
      getUnitState: (id: UnitId) =>
        readOnly(ctx.state[ctx.side].unitState[id]) ?? {},
      getAbilityConfig: (key: keyof AbilityConfigMap) =>
        readOnly(own.getAbilityConfig(key)),
      reduceHits: own.reduceHits.bind(own),
      modifyUnitState: own.modifyUnitState.bind(own),
      resortUnits: own.resortUnits.bind(own),
      updateAbilityConfig(updates: Record<string, unknown>) {
        // Registration changes can make the precomputed graph obsolete.
        // Normal use billing is handled separately by the engine.
        if (
          typeof updates !== 'object' ||
          updates === null ||
          'isEnabled' in updates ||
          'uses' in updates ||
          Object.values(updates).some(value => typeof value === 'function')
        )
          reject()
        own.updateAbilityConfig(updates)
      },
    }),
  })
  let triggers: readonly AbilityTiming[] | undefined
  const view = restricted({
    state,
    api,
    side: ctx.side,
    utils: ctx.utils,
    logger: undefined,
    get meta() {
      return ctx.meta
    },
    get unitSource() {
      return ctx.unitSource
    },
    getUnit: ctx.getUnit.bind(ctx),
    trigger<T extends AbilityTiming>(timing: T, payload: TimingContextMap[T]) {
      if (!triggers?.includes(timing)) reject()
      ctx.trigger(timing, payload)
    },
  })
  return (invoke: AbilityInvoke) => {
    if (!invoke.independentHits) reject()
    triggers = invoke.triggers
    return view
  }
}

// AbilityContext is reused for every branch of one simulation. Queuing a
// trigger never re-enters the handler, so its declarations last for the call.
const views = new WeakMap<AbilityContext, ReturnType<typeof createView>>()

export function independentHitContext(
  ctx: AbilityContext,
  invoke: AbilityInvoke,
) {
  let bind = views.get(ctx)
  if (!bind) views.set(ctx, (bind = createView(ctx)))
  return bind(invoke)
}
