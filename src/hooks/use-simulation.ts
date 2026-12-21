import { useEffect, useRef, useState } from 'react'

import type { CombatOutcome } from '@/combat'
import { combatWorkerUrl } from '@/combat/combat.worker'
import type { SimulationInput } from '@/hooks/combat-setup'

// Bundled dev injects the page's HMR runtime into regular entries. Use Vite's
// worker pipeline there, but let production reuse the already-loaded module.
const workerUrl = import.meta.env.DEV
  ? (await import('@/combat/combat.worker.ts?worker&url')).default
  : combatWorkerUrl

const DEBOUNCE_MS = 0

export function useSimulation(input: SimulationInput | null): {
  outcomes: CombatOutcome[] | null
  isComputing: boolean
  retry?: () => void
} {
  const [state, setState] = useState<{
    outcomes: CombatOutcome[] | null
    forInput: SimulationInput | null
  }>({ outcomes: null, forInput: null })
  const workerRef = useRef<Worker | null>(null)
  const busyRef = useRef(false)
  const failed =
    input !== null && state.forInput === input && state.outcomes === null

  useEffect(() => {
    if (failed) return
    if (input === null) {
      workerRef.current?.terminate()
      workerRef.current = null
      busyRef.current = false
      return
    }

    const timer = setTimeout(() => {
      // Busy: kill the in-flight worker — sync simulate() can't be interrupted
      // any other way. Idle: reuse the existing worker and skip cold-start.
      if (busyRef.current && workerRef.current) {
        workerRef.current.terminate()
        workerRef.current = null
        busyRef.current = false
      }

      const worker =
        workerRef.current ?? new Worker(workerUrl, { type: 'module' })
      workerRef.current = worker
      const finish = (outcomes: CombatOutcome[] | null) => {
        if (workerRef.current !== worker) return
        console.timeEnd('useSimulation')
        busyRef.current = false
        if (outcomes === null) {
          worker.terminate()
          workerRef.current = null
        }
        setState({ outcomes, forInput: input })
      }
      worker.onmessage = (e: MessageEvent<CombatOutcome[]>) => finish(e.data)
      // A first visit can lose connectivity before the PWA caches the worker.
      worker.onerror = () => finish(null)

      console.time('useSimulation')
      busyRef.current = true
      worker.postMessage(input)
    }, DEBOUNCE_MS)

    return () => {
      clearTimeout(timer)
    }
  }, [input, failed])

  useEffect(
    () => () => {
      if (workerRef.current) {
        workerRef.current.terminate()
        workerRef.current = null
      }
    },
    [],
  )

  if (input === null) {
    return { outcomes: null, isComputing: false }
  }

  return {
    outcomes: state.outcomes,
    isComputing: state.forInput !== input,
    retry: failed
      ? () => setState({ outcomes: null, forInput: null })
      : undefined,
  }
}
