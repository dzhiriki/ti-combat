import { useEffect, useState } from 'react'

import { useToast } from '@/components/toast'

interface InstallPrompt extends Event {
  prompt(): Promise<unknown>
}

export function useAppInstall() {
  const { toast } = useToast()
  const browser = navigator as Navigator & { install?: () => Promise<unknown> }
  const standalone = window.matchMedia('(display-mode: standalone)').matches
  const [prompt, setPrompt] = useState<InstallPrompt | 'used' | null>(null)
  const [pending, setPending] = useState(false)

  useEffect(() => {
    if (standalone) return

    const onPrompt = (event: Event) => {
      event.preventDefault()
      setPrompt(event as InstallPrompt)
    }
    window.addEventListener('beforeinstallprompt', onPrompt)
    return () => window.removeEventListener('beforeinstallprompt', onPrompt)
  }, [standalone])

  if (standalone || (typeof browser.install !== 'function' && !prompt))
    return null

  const install = async () => {
    setPending(true)
    try {
      if (typeof browser.install === 'function') {
        await browser.install()
      } else if (prompt && prompt !== 'used') {
        // Each beforeinstallprompt event can only be used once.
        setPrompt('used')
        await prompt.prompt()
      }
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        toast('Could not start installation')
      }
    } finally {
      setPending(false)
    }
  }

  return { install, disabled: pending || prompt === 'used' }
}
