import { expect, it } from 'vitest'

import { cloneStateForBranch, CombatState } from '@/combat'
import { buildCombatState } from '@/hooks/combat-setup/build-combat-state'

const fleet = { DREADNOUGHT: 2, FIGHTER: 2 }

it('keeps sibling registrations isolated after identical unit losses', () => {
  const side = { faction: 'ARBOREC', units: fleet }
  const parent = buildCombatState({
    system: 'TI4',
    mode: 'SPACE',
    attacker: side,
    defender: side,
  })
  const fork = () =>
    CombatState.fromData(
      cloneStateForBranch(parent.data),
      parent.params,
      parent,
    )
  const first = fork()
  const second = fork()
  const entries = (state: CombatState) =>
    state._invokes.attacker
      .get('SPACE_COMBAT')!
      .get('BEFORE_ASSIGN_HITS')!
      .filter(entry => entry.ability.key === 'SUSTAIN_DAMAGE')
  const { source } = entries(parent)[0]
  if (source.type !== 'unit') throw new Error('Expected a unit source')
  for (const branch of [first, second]) {
    branch.params.setCombatState(branch)
    branch.params.removeUnitInvokes('attacker', [source.unitId])
  }
  first.params.setCombatState(first)
  first.params.addUnitInvokes('attacker', 'DREADNOUGHT', [source.unitId])
  expect(entries(first)).toHaveLength(2)
  expect(entries(second)).toHaveLength(1)
  expect(entries(parent)).toHaveLength(2)
})
