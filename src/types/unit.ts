import type { Ability, MetaPhase } from '@/combat'
import type { UnitCategory } from '@/constants/units'

import type { DiceSpec } from './die'
import type { Lazy } from './faction'
import type { SurfaceType } from './surface'

export type UnitVariantId = string & { readonly __brand: 'UnitVariantId' }

export type UnitBaseType =
  | 'FLAGSHIP'
  | 'WAR_SUN'
  | 'DREADNOUGHT'
  | 'CARRIER'
  | 'CRUISER'
  | 'DESTROYER'
  | 'FIGHTER'
  | 'MECH'
  | 'INFANTRY'
  | 'PDS'
  | 'SPACE_DOCK'
type UnitVariant = `${UnitBaseType}:${UnitVariantId}`
export type UnitType = UnitBaseType | UnitVariant

/** An ability selection identifies a variant at a location, never a stat key. */
export type SurfaceUnitKey = string & { readonly __brand: 'SurfaceUnitKey' }
/** Plain types remain supported for legacy settings and type-only choices. */
export type UnitLocator = UnitType | SurfaceUnitKey

// Unit abilities
interface UnitAbilities<Dice extends DiceSpec = DiceSpec> {
  SUSTAIN_DAMAGE?: boolean
  BOMBARDMENT?: Dice
  AFB?: Dice
  SPACE_CANNON?: Dice
  PLANETARY_SHIELD?: boolean
  PRODUCTION?: number
  DEPLOY?: Ability
}

export type UnitAbility = keyof UnitAbilities

/** A category held only while the scheduler's meta phase is one of `phase`
 *  (Starlancer XI is a ship during space combat). */
export interface PhaseCategory {
  category: UnitCategory
  phase: MetaPhase | readonly MetaPhase[]
}

export type CategoryEntry = UnitCategory | PhaseCategory

export interface UnitStats<Dice extends DiceSpec = DiceSpec> {
  /** Native categories inherited by every new instance. Omission uses the
   *  base unit type's categories. Temporary grants are stored per UnitId. */
  CATEGORIES?: readonly CategoryEntry[]
  UNIT_ABILITY_HIT_IMMUNE?: boolean
  NAME?: string
  DESCRIPTION?: string
  COST?: number | null
  COMBAT?: Dice | null
  MOVE?: number | null
  CAPACITY?: number | null
  CAPACITY_COST?: number | null
  /** Carried unit types that ride free of capacity while a unit with this
   *  stat is alive on the side (A Strangled Whisper: infantry and fighters
   *  don't count against capacity, but mechs still do). Checked against
   *  living units, so the exemption ends when the carrier dies. */
  FREE_CARGO?: readonly UnitBaseType[]
  FLEET_POOL_COST?: number
  /** Surfaces on which this unit may physically exist. When omitted the
   *  default follows its base category: ships in space, ground forces on
   *  either surface, and structures on planets. */
  ALLOWED_SURFACES?: readonly SurfaceType[]
  DIRECT_HIT_IMMUNE?: boolean
  UNIT_ABILITIES?: UnitAbilities<Dice>
  ABILITIES?: readonly Ability[]
}

export interface UnitDefinition {
  BASE: UnitStats
  UPGRADED?: Partial<UnitStats>
}

/** Authoring shape of a unit's stats: `ABILITIES` may be computed through the
 *  lazy context. Resolved to `UnitStats` by the system entry point. */
export type UnitStatsInput = Omit<UnitStats, 'ABILITIES'> & {
  ABILITIES?: Lazy<readonly Ability[]>
}

export interface UnitDefinitionInput {
  BASE: UnitStatsInput
  UPGRADED?: Partial<UnitStatsInput>
}

export interface UnitState {
  isDamaged?: boolean
  usedSustainThisRound?: boolean
}

export type Unit = UnitStats &
  UnitState & {
    subtypes?: string[]
  }

/** Branded unique identifier for a unit instance. A UnitId is a single
 *  UTF-16 code unit (char) above the ASCII range, so a collection of
 *  UnitIds can be stored as a plain string and used directly as a
 *  state-identity hash without per-call conversion. */
export type UnitId = string & { readonly __brand: 'UnitId' }

/** A packed list of UnitIds, stored as a string with one UTF-16 char
 *  per UnitId. Same runtime shape as `string`, but brand-distinct so a
 *  general string can't be passed where a unit-list is expected. Use
 *  `as UnitIdList` at construction sites (`arr.join('')`, slicing,
 *  concatenation) and iterate with `for (const c of list)` (each char
 *  is a UnitId — cast `as UnitId` when needed). */
export type UnitIdList = string & { readonly __brand: 'UnitIdList' }

/** Unified shape for ability list params that the `<List>` UI component edits.
 *  - `UnitList` (V = never)        → `[UnitLocator][]`        (order mode)
 *  - `UnitList<boolean>`           → `[UnitLocator, boolean][]` (checkbox mode)
 *  - `UnitList<number>`            → `[UnitLocator, number][]`  (number mode)
 *  Override the key type with the second generic for non-unit lists, e.g.
 *  `UnitList<boolean, MetaPhase>` or `UnitList<never, string>`. */
export type UnitList<V = never, K extends string = UnitLocator> = [V] extends [
  never,
]
  ? [K][]
  : [K, V][]
