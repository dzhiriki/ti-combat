import { expect, it } from 'vitest'

import { runPerUnitTypeMode } from '@/combat/dice-math/per-unit-type'
import { preSplit } from '@/combat/dice-math/pre-split'
import type {
  CollectedDice,
  RerollModifier,
  RerollTargetSpec,
} from '@/combat/dice-math/types'

function rerollAfterDefender(
  spec: Pick<RerollTargetSpec, 'target' | 'units' | 'rerollIf'>,
) {
  const dice: CollectedDice = {
    attacker: { FIGHTER: [[1, 6, 1]] },
    defender: {},
  }
  // A fair die. The defender forces a reroll on a hit, leaving a 1/4
  // chance of a hit. The attacker then gets its own reroll.
  const modifiers: RerollModifier[] = [
    {
      type: 'REROLL',
      target: [
        {
          key: 'CARD',
          ownerSide: 'defender',
          target: 'ALL',
          rerollIf: ({ total }) => total === 1,
        },
      ],
    },
    {
      type: 'REROLL',
      target: [
        {
          key: 'CARD',
          ownerSide: 'attacker',
          ...spec,
        },
      ],
    },
  ]
  const branches = runPerUnitTypeMode({
    dice,
    preSplit: preSplit(dice, modifiers),
    modifiers,
    meta: 'SPACE_COMBAT',
  })
  return branches.map(({ probability, pendingHitPool, usesDelta }) => [
    probability,
    pendingHitPool.defender.base,
    usesDelta.get('attacker|CARD') ?? 0,
    usesDelta.get('defender|CARD') ?? 0,
  ])
}

it('uses the preceding marginal and bills only eligible misses', () => {
  const results = rerollAfterDefender({
    target: 'MISSES',
    units: ['FIGHTER'],
    rerollIf: ({ distribution }) => distribution[0].probability === 0.75,
  })
  expect(results).toEqual([
    [0.25, 0, 1, 0],
    [0.25, 1, 1, 0],
    [0.125, 0, 1, 1],
    [0.125, 1, 1, 1],
    [0.25, 1, 0, 1],
  ])
})

it('keeps distinct payments when reusing a whole-pool reroll', () => {
  // The same two outcomes are reused for branches with and without a
  // defender payment. Only the attacker always spends a use.
  expect(rerollAfterDefender({ target: 'ALL' })).toEqual([
    [0.25, 0, 1, 0],
    [0.25, 1, 1, 0],
    [0.25, 0, 1, 1],
    [0.25, 1, 1, 1],
  ])
})
