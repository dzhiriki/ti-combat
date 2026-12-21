import type { SimulationInput } from '@/hooks/combat-setup/types'

import { runSimulation } from './run-simulation'

// This entry also runs in the page, where it supplies its hashed module URL.
export const combatWorkerUrl = import.meta.url

if ('DedicatedWorkerGlobalScope' in globalThis) {
  self.onmessage = (e: MessageEvent<SimulationInput>) => {
    self.postMessage(runSimulation(e.data))
  }
}
