import type { DiceGroup, DiceSpec } from '@/types'

/** Keep the hit value and base count, even when the bonus arrives first. */
export function withBonusDice(
  dice: DiceSpec | null | undefined,
  bonus = 0,
): DiceSpec {
  return dice?.[0] === undefined
    ? [undefined, 0, bonus]
    : [dice[0], dice[1], bonus]
}

export function addBonusDie(dice: DiceSpec | null | undefined): DiceSpec {
  return withBonusDice(dice, (dice?.[2] ?? 0) + 1)
}

export function diceWithValue(
  dice: DiceSpec | undefined,
): DiceGroup | undefined {
  return dice?.[0] === undefined ? undefined : dice
}

/** Count bonus dice even when the base count is zero. */
export function diceForRoll(
  dice: DiceSpec | null | undefined,
): [hitValue: number, count: number] | null {
  if (dice?.[0] === undefined) return null
  const count = dice[1] + (dice[2] ?? 0)
  return count > 0 ? [dice[0], count] : null
}
