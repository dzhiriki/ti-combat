import { Cross1Icon } from '@radix-ui/react-icons'
import { clsx } from 'clsx'
import { type ReactNode, useLayoutEffect, useRef } from 'react'

import styles from './dialog.module.css'

interface DialogProps {
  title: string
  side?: 'left' | 'right'
  className?: string
  children: ReactNode
  onClose: () => void
}

// Older browsers don't support closedby="any". Backdrop clicks target the
// dialog itself, as do clicks on its padding, so check the coordinates too.
function dismissBackdrop(event: React.MouseEvent<HTMLDialogElement>) {
  const dialog = event.currentTarget
  if (event.target !== dialog || 'closedBy' in HTMLDialogElement.prototype)
    return
  const { left, right, top, bottom } = dialog.getBoundingClientRect()
  if (
    event.clientX < left ||
    event.clientX > right ||
    event.clientY < top ||
    event.clientY > bottom
  )
    dialog.close()
}

export function Dialog({
  title,
  side,
  className,
  children,
  onClose,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null)

  useLayoutEffect(() => {
    ref.current?.showModal()
  }, [])

  async function handleClose(event: React.SyntheticEvent<HTMLDialogElement>) {
    // Keep the contents mounted until the native dialog leaves the top layer.
    const dialog = event.currentTarget
    await Promise.allSettled(
      dialog.getAnimations().map(animation => animation.finished),
    )
    if (dialog.isConnected && !dialog.open) onClose()
  }

  return (
    <dialog
      ref={ref}
      aria-label={title}
      closedby="any"
      className={clsx(
        styles.dialog,
        side ? styles[side] : styles.center,
        className,
      )}
      onClick={dismissBackdrop}
      onClose={handleClose}
    >
      {!side && (
        <>
          <button
            type="button"
            aria-label="Close"
            className={styles.close}
            onClick={() => ref.current?.close()}
          >
            <Cross1Icon />
          </button>
          <h2 className={styles.title}>{title}</h2>
        </>
      )}
      {children}
    </dialog>
  )
}
