import { Cross2Icon } from '@radix-ui/react-icons'
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useState,
} from 'react'

import styles from './toast.module.css'

interface ToastAction {
  label: string
  onClick: () => void
}

interface ToastOptions {
  action?: ToastAction
  /** Stays until the user acts on it or dismisses it, instead of 5s. */
  persistent?: boolean
}

interface Toast extends ToastOptions {
  id: number
  message: string
}

interface ToastContextValue {
  toast: (message: string, options?: ToastOptions) => void
}

const ToastContext = createContext<ToastContextValue | null>(null)

let nextId = 0

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])

  const dismiss = useCallback((id: number) => {
    setToasts(prev => prev.filter(t => t.id !== id))
  }, [])

  const toast = useCallback(
    (message: string, options: ToastOptions = {}) => {
      const id = nextId++
      setToasts(prev => [...prev, { id, message, ...options }])
      if (!options.persistent) {
        setTimeout(() => dismiss(id), 5000)
      }
    },
    [dismiss],
  )

  return (
    <ToastContext value={{ toast }}>
      {children}
      {toasts.length > 0 && (
        <div className={styles.container}>
          {toasts.map(t => (
            <div key={t.id} className={styles.toast}>
              <span className={styles.message}>{t.message}</span>
              {t.action && (
                <button
                  type="button"
                  className={styles.action}
                  onClick={() => {
                    dismiss(t.id)
                    t.action?.onClick()
                  }}
                >
                  {t.action.label}
                </button>
              )}
              {t.persistent && (
                <button
                  type="button"
                  className={styles.dismiss}
                  title="Dismiss"
                  aria-label="Dismiss"
                  onClick={() => dismiss(t.id)}
                >
                  <Cross2Icon />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </ToastContext>
  )
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext)
  if (!ctx) throw new Error('useToast must be used within ToastProvider')
  return ctx
}
