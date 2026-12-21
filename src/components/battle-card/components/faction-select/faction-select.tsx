import { clsx } from 'clsx'

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type { Faction, GameSystem } from '@/types'
import { GAME_SYSTEMS } from '@/utils/get-game-data'
import { getGameData } from '@/utils/get-game-data'

import styles from './faction-select.module.css'

// Precompute the dropdown entries for each system so the list can be filtered
// to the active mode without re-sorting on every render. Neutral has base-game
// stats and is offered in every system, so it lands last in every bucket.
const FACTION_ENTRIES_BY_SYSTEM = Object.fromEntries(
  GAME_SYSTEMS.map(system => [
    system,
    Object.entries(getGameData(system).factions).sort((a, b) => {
      if (a[0] === 'NEUTRAL') return 1
      if (b[0] === 'NEUTRAL') return -1
      return a[1].name.localeCompare(b[1].name)
    }),
  ]),
) as Record<GameSystem, Array<[string, Faction]>>

interface FactionSelectProps {
  value: string
  system: GameSystem
  onValueChange: (value: string) => void
  className?: string
  align?: 'start' | 'center' | 'end'
}

export function FactionSelect({
  value,
  system,
  onValueChange,
  className,
  align,
}: FactionSelectProps) {
  const entries = FACTION_ENTRIES_BY_SYSTEM[system] ?? []
  return (
    <Select value={value} onValueChange={onValueChange}>
      <SelectTrigger className={clsx(styles.trigger, className)}>
        <SelectValue placeholder="Select faction" />
      </SelectTrigger>
      <SelectContent className={clsx(styles.content, className)} align={align}>
        {entries.map(([key, faction]) => (
          <SelectItem key={key} value={key} className={styles.item}>
            <span className={styles.itemContent}>
              {faction.icon ? (
                <span
                  className={styles.icon}
                  dangerouslySetInnerHTML={{ __html: faction.icon }}
                />
              ) : (
                <span className={styles.iconIndent} />
              )}
              <span className={styles.itemName}>{faction.name}</span>
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
