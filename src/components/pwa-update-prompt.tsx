import { useEffect, useState } from 'preact/hooks'
import { useRegisterSW } from 'virtual:pwa-register/preact'

import { useToast } from '@/components/toast'

const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000

export function PwaUpdatePrompt() {
  const { toast } = useToast()
  const [firstVisit] = useState(() => !navigator.serviceWorker?.controller)
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      if (!registration) return
      // Long-lived tabs and installed apps rarely navigate.
      const checkForUpdate = () => {
        if (document.visibilityState !== 'visible' || !navigator.onLine) return
        registration.update().catch(() => {})
      }
      setInterval(checkForUpdate, UPDATE_CHECK_INTERVAL_MS)
      document.addEventListener('visibilitychange', checkForUpdate)
    },
  })

  useEffect(() => {
    if (!needRefresh) return
    toast('New version available', {
      persistent: true,
      action: { label: 'Reload', onClick: () => void updateServiceWorker() },
    })

    // Workbox only reloads pages that were controlled at registration.
    if (!firstVisit) return
    const reload = () => window.location.reload()
    navigator.serviceWorker.addEventListener('controllerchange', reload, {
      once: true,
    })
    return () =>
      navigator.serviceWorker.removeEventListener('controllerchange', reload)
  }, [firstVisit, needRefresh, toast, updateServiceWorker])

  return null
}
