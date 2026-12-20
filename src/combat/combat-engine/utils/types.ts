import type { CombatSide } from '@/types'

import type { SideStateData } from '../../combat-state/types'
import type { CombatWinner } from '../../types'

/**
 * Terminal data for one distinct set of survivors.
 * Stores compact state references instead of extracted survivors —
 * extraction is deferred to extractOutcomes (once per unique outcome).
 *
 * `makeLeafOutcome` uses the actual winner when known and counts
 * unresolved combats at the round limit as draws.
 */
export interface TerminalOutcome {
  attackerData: SideStateData
  defenderData: SideStateData
  winnerSide: CombatSide | 'draw'
  /** Multi-planet invasions: each planet's winner by surface id;
   *  `winnerSide` is then the combined result. */
  planetWinners: Record<string, CombatWinner> | undefined
}
