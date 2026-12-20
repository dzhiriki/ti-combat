import { describe, expect, it, vi } from 'vitest'

import { type Ability, type AbilityInvoke } from '@/combat'
import { buildCombatState } from '@/hooks/combat-setup/build-combat-state'

declare global {
  interface TimingContextMap {
    TEST_FIRST_REACTION: void
    TEST_SECOND_REACTION: void
  }
}

function battle(own: Ability['invoke'], other: Ability['invoke'] = []) {
  const side = (key: string) => ({
    faction: 'ARBOREC',
    units: { FIGHTER: 2 },
    abilities: { [key]: true },
  })
  const ability = (key: string, invoke: Ability['invoke']): Ability => ({
    key,
    name: key,
    params: { isEnabled: false, uses: Infinity },
    invoke,
  })
  return buildCombatState({
    system: 'TI4',
    mode: 'SPACE',
    attacker: side('FIRST'),
    defender: side('SECOND'),
    customAbilities: [ability('FIRST', own), ability('SECOND', other)],
  })
}

const relay = {
  timing: 'TEST_FIRST_REACTION',
  independentHits: true,
  triggers: ['TEST_SECOND_REACTION'],
  call: ctx => ctx.trigger('TEST_SECOND_REACTION', undefined),
} satisfies AbilityInvoke
const cancelOnAnyTrigger = {
  timing: 'TEST_SECOND_REACTION',
  call: ctx => ctx.api.own.reduceHits(1),
} satisfies AbilityInvoke
const cancel = { ...cancelOnAnyTrigger, independentHits: true }

describe('independent hit reactions', () => {
  it('uses the side that emitted each event when a reaction triggers another', () => {
    const attacker = vi.fn()
    const defender = vi.fn()
    const state = battle(
      [{ ...cancel, call: attacker }],
      [
        { ...relay, independentHits: false },
        { ...cancel, call: defender },
      ],
    )
    state.params.context('attacker').trigger('TEST_FIRST_REACTION')
    state.advance()
    expect(attacker).not.toHaveBeenCalled()
    expect(defender).toHaveBeenCalledOnce()

    // A pass without an emitter must not inherit the last trigger's side.
    state.params.runAbilities('TEST_SECOND_REACTION')
    expect(attacker).toHaveBeenCalledOnce()
    expect(defender).toHaveBeenCalledTimes(2)
  })
})
