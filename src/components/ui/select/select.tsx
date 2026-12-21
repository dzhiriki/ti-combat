import { clsx } from 'clsx'
import type { ReactNode } from 'react'

import styles from './select.module.css'

interface SelectProps {
  value: string
  onValueChange: (value: string) => void
  children: ReactNode
  className?: string
  'aria-label'?: string
}

export function Select({ className, onValueChange, ...props }: SelectProps) {
  return (
    <select
      {...props}
      className={clsx(styles.select, className)}
      onChange={event => onValueChange(event.currentTarget.value)}
    />
  )
}
