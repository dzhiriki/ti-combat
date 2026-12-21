/** [hitValue, baseDice, bonusDice?] for a roll with a known hit value. */
export type DiceGroup = [number, number] | [number, number, number]

/** A bonus can be stored before a unit gains the corresponding roll. */
export type DiceSpec = DiceGroup | [undefined, 0, number]
