import { clsx } from 'clsx'

import { Select } from '@/components/ui/select'
import type { CombatSide, GameSystem } from '@/types'
import { GAME_SYSTEMS, getGameData } from '@/utils/get-game-data'

import styles from './faction-select.module.css'

// Sort and encode the SVG masks once per system. Neutral always goes last.
function factionEntries(system: GameSystem) {
  return Object.entries(getGameData(system).factions)
    .sort(([a, left], [b, right]) => {
      if (a === 'NEUTRAL') return 1
      if (b === 'NEUTRAL') return -1
      return left.name.localeCompare(right.name)
    })
    .map(([value, { name, icon }]) => ({
      value,
      name,
      iconStyle: icon
        ? {
            '--faction-icon': `url("data:image/svg+xml,${encodeURIComponent(icon)}")`,
          }
        : undefined,
    }))
}

const FACTION_ENTRIES_BY_SYSTEM = Object.fromEntries(
  GAME_SYSTEMS.map(system => [system, factionEntries(system)]),
)

interface FactionSelectProps {
  value: string
  system: GameSystem
  side: CombatSide
  onValueChange: (value: string) => void
}

export function FactionSelect({
  value,
  system,
  side,
  onValueChange,
}: FactionSelectProps) {
  const entries = FACTION_ENTRIES_BY_SYSTEM[system]
  const selected = entries.find(entry => entry.value === value)

  return (
    <div className={clsx(styles.wrapper, `theme-${side}`)}>
      <Select
        className={styles.trigger}
        aria-label={
          side === 'attacker' ? 'Attacker faction' : 'Defender faction'
        }
        value={value}
        onValueChange={onValueChange}
      >
        {entries.map(entry => (
          <option key={entry.value} value={entry.value} style={entry.iconStyle}>
            {entry.name}
          </option>
        ))}
      </Select>
      {selected?.iconStyle && (
        <span
          aria-hidden="true"
          className={styles.icon}
          style={selected.iconStyle}
        />
      )}
    </div>
  )
}
