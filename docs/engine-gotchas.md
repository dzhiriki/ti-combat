# Engine Gotchas

Non-obvious invariants of the combat engine, dice-math kernel, and test
harness. Each of these was discovered the hard way while debugging; check
here before re-deriving behavior empirically. Keep entries short: the
gotcha, what to do instead, and a reference implementation.

Statically checkable invariants (invoke identity/dedup rules, uiConfig
shape, finite number-input defaults, select option values) are enforced by
`tests/ability-invariants.test.ts` — when adding a gotcha of that kind, add
a check there too.

## Ability engine

- **One invoke per (ability, timing).** A second invoke with the same timing
  on one ability is silently skipped. Compose extra work into the single
  invoke instead (see `src/data/tf/abilities/unit-upgrade/pds/hel-titan.ts`,
  which calls its stats invoke and restores ground participation in one PREPARE).

- **The engine must never import from `src/data`.** The data barrels
  (`src/data/main`, `src/data/tf`, `src/data`) evaluate every ability at
  load time, and abilities import `declareParam` etc. from `@/combat`. An
  engine module importing a data barrel closes a cycle where the `@/combat`
  barrel is still mid-evaluation and `declareParam` is `undefined` for the
  first ability that runs ("declareParam is not a function" on every test
  file). Helpers the engine needs (`enforceFleetPool`, `collectFreeCargo`)
  live in `src/combat/abilities-engine/api/` and are imported by the data
  side, never the reverse.

- **`resolveStep` side overrides are ability-relative.** Pass `OWN` /
  `OPPONENT` in `firing`; `resolveStep` maps them to attacker / defender from
  `ctx.side`. Passing absolute sides breaks steps dispatched by the defender
  (the attacker-disabled AFB path is the reference case).

- **Invoke dedup is by object identity.** Two abilities sharing the same
  invoke objects (e.g. a shallow-cloned ability with a new key) fire only
  once between them. When re-keying a clone, clone the invokes too:
  `invoke: original.invoke.map(inv => ({ ...inv }))`. The generic
  `cloneAbility` in `src/combat/abilities-engine/clone-ability.ts` does this;
  TF and Nekro both use it.

- **Registered abilities are copies of their definitions.** `RegisteredAbility`
  is `Ability & { slot }`, and `createGameData` builds registered entries by
  spreading the definition. Identity-based lookups (`Set<Ability>`, WeakMap
  caches) therefore never match a registered entry against the unit-definition
  object it came from — dedupe by `key` instead. Invoke objects are shared by
  the copy, so invoke-identity dedup is unaffected.

- **A unit-attached ability's `sort` and params come from the registered
  ability with its key.** `applyUnitSourceSort` looks the hook up with
  `abilityForKey`, never on the object in `ABILITIES`. Params are filled
  only for registered abilities and those units carry when the engine is
  built, so an ability attached later (at PREPARE) under a key nothing
  registered never fires. A card that attaches its text to units (TF
  Exotrireme) must therefore share the text's key and carry its `sort`.
  Nekro's unit-copy wrapper carries none, so its copies fire in pool order.

- **TF clones never share a key with their TI4 source.** Every `cloneAbility`
  call passes its own `TF_<NAME>` key, so a TF session addresses Altruistic
  Genome as `TF_ALTRUISTIC_GENOME`, not `TELLURIAN`. Anything
  keyed by the source's literal key breaks for the clone: declared subtypes
  are stamped with the declaring ability's key, so `cloneAbility` rewrites a
  self-referencing `excludeSubtypeSource`; in ability code prefer
  `ctx.this.key` over a literal (see Thundarian's restart log).

- **Unit-linked GENERAL abilities become always-on when no unit definition
  carries them.** `collectAbilityCandidates` runs a config ability
  unconditionally unless its key appears in the faction's unit-definition
  ability keys — so an ability meant to ride on units (e.g.
  `DISABLE_PLANETARY_SHIELD`) silently fires for factions whose unit defs
  never mention it. Gate such abilities with
  `isCallable: (_p, ctx) => ctx.unitSource !== undefined`.

- **`modifyUnitType` shallowly assigns native stats.** Supplying
  `UNIT_ABILITIES` replaces the whole map; it does not merge individual flags
  with the existing map. The same applies to `ABILITIES`. Fixed upgrade cards
  must list their complete unit-ability block (including `{}` when clearing
  it); relative modifiers must spread the current map when preserving it.
  `createStatsInvoke` deliberately preserves this behavior (see
  `tests/engine/create-stats-invoke.test.ts`).

- **Abilities attached to unit stats during PREPARE are too late for their
  own PREPARE invokes.** `modifyUnitType(..., { ABILITIES: [...] })` inside a
  PREPARE cannot add another PREPARE-timed ability for this combat. Do the
  work directly in the attaching ability's PREPARE instead (see the TF war
  sun upgrades stripping Planetary Shield 2RAM-style in
  `src/data/tf/abilities/unit-upgrade/war-sun/prototype-war-sun.ts`).

- **Finite `uses` bills and gates EVERY non-system invoke — including a
  card's PREPARE.** A stat-upgrade card with a finite-uses active ability
  (TF Exotrireme) must mark its PREPARE `system: true`, or the stat
  application burns a use at PREPARE and stops applying entirely once
  `uses` reaches 0. `createStatsInvoke` (`src/utils/create-stats-invoke.ts`)
  marks native stat applications as system invokes; custom PREPARE handlers
  must retain that flag (see TF Exotrireme and Hel-Titan).

- **System invokes skip dispatch-time `uses` gating.** Invokes on timings
  like `REROLL_DICE_ROLL` (whose billing is deferred to the kernel) fire
  even at `uses: 0` unless you add
  `isCallable: params => params.isEnabled && params.uses > 0` explicitly
  (see Bone Picked Clean, Munitions Reserves).

- **REROLL decls are billed in TWO places — `consumeUseIf` must be honored
  by both.** In per-unit-type mode `billingFor` in `apply-rerolls.ts` sets
  `usesDelta` on each fired branch. Then `markOneShotUses` skips any key
  already present. Copy `consumeUseIf` from `RerollDecl` to
  `RerollTargetSpec` so `billingFor` defers to that predicate.
  Otherwise Munitions Reserves pays both at START_OF_COMBAT_ROUND and
  during the reroll, exhausting two uses in a single round.

- **One external invoke poisons the rest on non-owner sides.** An ability
  with ANY `external: true` invoke dispatches ONLY its external invokes on a
  side that doesn't own it (the cross-faction filter inlined in
  `buildInvokes` / `addAbilityInvokes`, `abilities-engine.ts`). A wrapper
  ability that aggregates invokes from mixed sources (some agent-derived/
  external, some not) must mark ALL of them external, or the non-external
  ones silently never fire (see `wrapInvoke` in `tf-genome/clever-genome.ts`).

- **`invoke` may be a factory, but only for config abilities.**
  `Ability.invoke` can be `(params, ctx) => AbilityInvoke[]` instead of a
  static array — the engine calls `resolveInvokes` to resolve it when it
  builds a side's invoke index and again on every param change to that
  ability (`updateAbilityConfig` → `hasDynamicInvokes` in `ability-api.ts`),
  so the list can depend on the ability's own params (see
  `tests/engine/function-invoke.test.ts`). The no-unit external fallback in
  `collectAbilityCandidates` and the OTHER-slot construction in
  `create-game-data.ts` read `ability.invoke` without a side context and treat
  a factory as "no external invokes". Unit-sourced candidates must keep the
  array form (`tests/ability-invariants.test.ts` enforces it). Code that reads
  `ability.invoke` directly as an array (clone-for-rekey copies,
  PREPARE-invoke extraction for Singularity/Ssruu-style copiers) must guard
  with `hasStaticInvokes(ability)` first — see the guards in
  `nekro_virus/index.ts`, `nekro_virus/technological-singularity.ts`,
  `create-tf-singularity.ts`, `ssruu.ts`, `clever-genome.ts`, and the
  the generic `cloneAbility`.

- **Factory `invoke` is re-resolved on every param change** of that ability
  (`updateAbilityConfig`), not only on `isEnabled`/`uses` — `addAbilityInvokes`
  calls `removeInvokeEntries` and then repopulates that ability's entries,
  while a dispatch pass may still be iterating that side's invoke
  collections. Keep factories pure and cheap; never cache by params inside
  them. `tests/engine/function-invoke.test.ts` (the SWITCHER case) is the
  only coverage of this resolve-and-splice path today. Reconcile and the
  engine also don't resolve a factory identically: `reconcileAbilityOrder`
  (`reconcile.ts`) calls it with `sideConfig[key] ?? ability.params` — the
  UI config, no live overlay — while the engine (`abilities-engine.ts`)
  resolves it with the merged base+live params. The two agree before combat
  starts; a factory that branches on a live-overlay-only value would see
  different lists in the two places. `updateAbilityConfig` re-resolves the
  factory BEFORE it runs the ability's `onParamSet`, so a factory must not
  branch on a value that `onParamSet` derives; key it on the raw param the
  caller wrote (Ssruu keys on `agentKey`, Clever Genome on `genomeKey`).

- **Lazy dependencies resolve through lookup calls.** A factory receives a
  `LazyContext` containing only `getFactionKeys()`, `getFaction(key)`, and
  `getAbilities(slot)`.
  `resolveFactions` runs once and recursively initializes the requested faction
  or slot, including lazy dependencies in the same faction. Running initializers
  are consumed before invocation so reentrant lookups can finish other fields
  without restarting them. Dependencies must be acyclic. Runtime `GameData`
  reads only the completed roster and catalog. Nekro uses the context's faction
  keys and excludes itself from its copy sources.

- **Declaring changes moves an ability's PREPARE first.**
  `sortPreSortedBuckets` (`abilities-engine.ts`) runs the PREPARE invokes of
  abilities with `declareChanges` before the rest (Nekro unit copies,
  Miniaturization, Eidolon Maximum), so copied or transformed stats are in
  place before Capacity and Fleet Pool enforce. Don't give an ability
  `declareChanges` if its PREPARE must keep its registration position.

- **PREPARE can acquire a timing step mid-pass.** A scripted ability
  pass can reuse its dispatching step until it parks. A top-level call
  starts without one. Read `currentStep` again when selecting each next
  ability because an earlier call may have queued `WHEN_GALVANIZE`.

- **Copiers replay another ability's invokes as that ability.** Technological
  Singularity and TF Singularity run a gained ability's PREPARE inside
  `withRunningAbility`, so its `invokeChanges` and `ctx.this.key` restriction
  reasons resolve to the copy (a gained Fourth Moon's DESTROY removal then
  matches its PREPARE). `withRunningAbility` doesn't swap `SideApi`'s ability
  key: a one-argument `updateAbilityConfig` still writes the copier's config.

- **Config abilities resolve before unit-attached abilities within a timing
  pass.** A unit ability's PREPARE cannot pre-empt an ADVANCED phase driver's
  PREPARE — e.g. a flagship text zeroing `CAPACITY_COST` runs AFTER the
  capacity driver has already removed the excess units. Model such texts at
  the stats level instead (A Strangled Whisper is the `FREE_CARGO` stat on
  the flagship, consumed by the capacity driver itself, not an invoke).

- **TF unit-upgrade cards MUST register ahead of the base slots.**
  The TF `GameData` entry lists their slots before GENERAL/ADVANCED in its
  `abilities` record (key order is registration order): the cards'
  PREPARE applies the stat block (capacity, Fighter-II-style
  `FLEET_POOL_COST`) that the ADVANCED drivers' own PREPARE enforcement then
  reads — they are the TF analog of TI4's build-time UPGRADED stats. Re-appending them after `base` silently makes
  Capacity/Fleet Pool enforce against the un-upgraded stats (fighters
  removed despite a fleet-pool fallback). Panel display is unaffected —
  slots are grouped and ordered via the system's `SLOTS` config, not list
  order.

- **Never multiply a possibly-infinite stat by a unit count without checking
  the count first.** `Infinity * 0 = NaN` poisons every comparison
  downstream (`computeTotalCapacity` skips zero-count types for exactly this
  reason; a NaN total made capacity cleanup silently stop removing anything
  once the infinite carrier died).

- **`getAssignHitsTargets(n)` returns victims in pool order, most-protected
  first — the TAIL dies first.** The unit spared by cancelling one hit is
  `result[0]`, not `result[n-1]` (see Divinity's `savedByHitCancel`).

- **Out-of-band ability hits queue assignment and a combat-phase end check.**
  `CombatState.assignHits` drains hit assignment and its destruction cascade,
  then aborts the remaining combat phase if either side has no participants.
  Top-level pre-combat phases are not aborted by participant state.

- **Direct unit removal must park, drain destruction effects, then check the
  combat phase.** `destroyUnits` pushes its destruction cascade so
  `AFTER_DESTROY` abilities such as Brother Milor can restore or replace units
  before participant loss is evaluated. Parking must compare the actual next
  step (`peekStep`), not merely the next timing (`currentStep`).

- **Hit assignment checks for survivors after both hit pools drain.**
  While either pool exists, `queuePhaseEndCheck` must leave that check
  to the assignment script. An earlier check can discard the hit from
  sacrificing Yin's last ship or hits already produced by a unit destroyed
  by Direct Hit or Spark. See `tests/engine/pending-hits.test.ts`.

- **A blanket restriction stops being blanket once anything is immune to
  it.** `setUnitAbilityRestrictionImmunity(reason, unitType)` makes a
  target-less restriction resolve into the concrete unit types present
  minus the immune ones, so `isAbilityBlocked` (which only reports the
  `'ALL'` case) turns false for that side. Per-type dice collection still
  filters correctly; what slips through is the hard-block path that drops
  config-level `addDiceGroup` decls for a fully-blocked side (see
  `tests/engine/disabled-unit-ability-blocks-custom-dice.test.ts`). Only
  matters when a side fields both an immune unit and a config ability
  adding custom dice for a restricted unit ability.

- **`getAvailableAbilities` returns registration order, not config order.**
  The list feeds the engine, where order drives invoke resolution within a
  timing pass, so it walks the collected abilities (shared decks in
  `index.ts` order, then faction-owned ones) and asks the slot config only
  _whether_ each is visible. The panel iterates `GameData.slots` in display
  order and matches abilities by slot and owner; collected abilities carry
  no presentation or eligibility fields. Reordering the collection to match the config silently moves
  ADVANCED's phase drivers out of their registration position.

- **`getAvailableAbilities` feeds BOTH the panel and the engine.** Hiding a
  slot removes engine behavior, not just UI. The `ADVANCED` slot holds the
  phase drivers (AFB, Space Cannon, Bombardment, Retreat, Fleet Pool,
  Capacity) — never hide it, even for Twilight's Fall.

- **Participation follows categories; only ground combat is local.** Any
  ship (native, phase-scoped or granted) fights a space combat from any surface
  of the system; a ground force fights a ground combat only on the invaded
  planet (the attacker's are committed there). A type-wide `CATEGORIES` change
  therefore reaches mechs on planets too: an effect limited to some units
  (Z-Grav Eidolon is a ship only in the space area) grants the category to
  those units instead, like Alastor. `participatesInCombat`, the `placeUnits`
  split and `fightsOn` in `unit-options.ts` share the rule.

- **Winning and entering SPACE combat require participating units.** A combat
  phase starts only when both sides already have participants for it,
  phase-scoped categories of that phase included (Starlancer XI alone starts a
  space combat); a `START_OF_COMBAT` effect cannot bootstrap admission. Base
  Z-Grav Eidolon therefore does not transform when its side has no native ship.
  When flow is exhausted, a side whose remaining units are ferried ground forces
  or structures cannot win; Eidolon Maximum can because it participates
  natively, Starlancer XI cannot because it is a ship only during space combat.
  See `tests/engine/space-combat-winner-participation.test.ts`.

- **During PREPARE every unit is still a participant, and no meta is set.**
  `buildSideState` puts every unit in `participatingUnits`, and
  `forSimulation` splits out the non-participants after PREPARE, unless a
  PREPARE effect resyncs the side earlier (grants, placements, moves, category
  or subtype changes). Guards on `isParticipating` or `participating` queries
  see the whole force until then, and phase-scoped categories never apply.

## Reconcile and config

- **The session's game system cannot be inferred from its factions.** Neutral
  exists in both systems; TF Neutral vs Neutral still needs TF genomes and
  must not acquire TI4 mechanics. Pass `system` through setup, simulation input,
  and data lookups; serialize it as `g=TI4` or `g=TF`. Only URL validation infers
  it for legacy links without the field (first recognized non-neutral faction, otherwise
  TI4); explicit systems validate both factions against their own roster.
  The `combatTest` shorthand defaults to TI4; every TF test must set
  `system: 'TF'` explicitly. See
  `tests/game-system.test.ts` for URL and worker regression coverage.

- **`declareChanges` only shapes setup unless an invoke runs it.** Native
  `CATEGORIES` and `grantCategory` determine runtime participation;
  Hel-Titan and Starlancer XI inherit their categories from native stats,
  including when the first unit is placed after PREPARE. A stats invoke that
  changes `CATEGORIES` or `ALLOWED_SURFACES` (TF Hel-Titan) must expose the
  same effect as `declareChanges` (`declareChanges: statsInvoke.call`) or
  setup options and placement miss it.

- **`filter.withAbility` lists read the setup model's stats.** Setup runs no
  PREPARE, so a unit that gains an ability there is not offered unless a
  `declareChanges` attaches the ability too: TF Exotrireme declares its stat
  block, and The Faces of Janovet declares its copy. A switched-off ability's
  changes don't run there, so reconcile reruns the changes once per such
  ability with it switched on (and the rest of its exclusive group off) and
  stores the holders in `optionMetadata.abilityHolders`; otherwise its list
  would empty out and lose its order. The unit type whose `FACTION_<UNIT>`
  slot holds the ability counts too, as if upgraded (Exotrireme II lists
  dreadnoughts before the upgrade is toggled). `resolveUnitOptions` needs the
  declaring ability's key (`abilityKey`), which reconcile and
  `getUnitVariantsOptions` pass; without it the filter throws.

- **Setup runs changes against the fielded units plus declared ones.** The
  model (`optionMetadata.model`) holds both sides' fielded units; `placeUnits`
  in a change adds one unit per variant and surface (within unit limits, no
  Fleet Pool enforcement, nothing for an ability whose `context` is the other
  mode). The counts asked for go to `optionMetadata.placements`, from the
  last pass, unclamped: a reader caps them by reinforcements itself (Commit
  Ground Forces' split adds those in space). Changes run in registration
  order with no PREPARE run, in passes on a fresh model until a pass places
  nothing new, so a grant sees units declared by later abilities or the
  opponent; a change reading categories another change sets must still
  register later. Reconcile applies them before syncing, so a `declareParam`
  unit list they read has its stored value (user counts survive; synced
  entries may be missing). The setup's placement runs
  one side's changes without units or the opponent's abilities, so
  `ctx.abilities.opponent` may be empty. See
  `tests/engine/declare-changes.test.ts`.

- **The setup model shares the side state's unit ids.** Grants and options
  look units up by id in `optionMetadata.model` (`isUnitCategory(model, id)`),
  and rebuilding a side's units gives them new ids. Every setup mutation that
  rebuilds units must reconcile afterwards, including a param change of a
  `declareChanges` ability; otherwise split options come up empty (Commit
  Ground Forces after toggling Matriarch). See
  `tests/abilities/commit-ground-forces+matriarch.test.ts`.

- **Split params divide units per variant.** `planetOptions` counts each
  variant the setup model holds (Galvanized units come from Galvanized
  Units' `declareChanges`), reconcile balances each variant's counts, and
  `splitUnits` moves units by variant key. A count its variant can't fill
  (a subtype gained or lost after setup) takes leftover units of the same
  base type. See `tests/abilities/commit-ground-forces+pre-galvanized.test.ts`.

- **`declareParam` sourced params sync only at reconcile, and those values
  survive into the engine run.** Surface-scoped lists offer only the units the
  setup model holds, so an ability that places units mid-combat must declare
  them in `declareChanges`; otherwise the placed units get no priority,
  sustain, or repair entry (they take hits last and can't sustain). Reconcile
  keeps entries for units no longer offered, hidden, and `toSerializedConfig`
  drops them from links. A runtime source-list edit does not update dependent
  priorities. Use the reconciled priorities to order candidates, and scoped
  unit queries to determine runtime eligibility.

- **Ssruu and Clever Genome wrap copied invokes without switching the running
  ability.** Inside such an invoke `ctx.invokeChanges()` resolves the wrapper,
  so the wrappers declare changes that forward to the copied ability's, as
  that ability and with the wrapper's merged params. A wrapper that copies
  invokes must do the same, or a copied `ctx.invokeChanges()` throws (see
  `tests/abilities/ssruu+brother-milor.test.ts`).

- **Reconciled participating lists are wider than their controls.**
  Reconcile resolves list options with `allSurfaces` (every surface of the
  param's mode), while `getUnitVariantsOptions` shows only the fought ones:
  the active surface, or every planet of `CombatStateData.invasion`. In
  ground mode every planet is invaded and setup's active surface is the first
  planet in tab order (where commitment lands unless split), not the selected
  tab, which only picks the planet being
  edited. Ground participant choices are merged by type (`choosesByType`) and
  reconcile strips the surface from stored ground entries, first entry per
  variant winning, so this applies to space and system lists. UI
  edits that rebuild a list from the visible items must merge the hidden
  entries back (`keepHiddenEntries` in the abilities-panel list) or they
  silently delete other planets' settings. See
  `tests/surface-unit-settings.test.ts`.

- **A `null` param default means "nothing chosen" — reconcile never fills
  it.** Apollo's `heroUnit` relies on this; auto-selecting the first option
  would designate a hero the player never picked.

- **An empty `DeclaredSubtype.surfaces` hides the subtype everywhere.** Omit
  the field (`undefined`) for "any eligible surface"; pre-galvanized does so for
  unselected types so mid-combat Galvanized units stay selectable.

- **Phase-scoped categories follow the scheduler's meta.**
  `CombatStateData.meta` is set by `loadPhaseScript` (every top-level entry,
  engine and test harness); nested metas keep the combat's. On a meta change,
  sides with scoped entries re-split their pools and both restriction caches
  reset, and `getNextPhase` admits a combat phase by the participants it would
  have. Readers without a meta (setup option lists, the participating filter)
  pass their mode's combat meta (`getCombatMeta`); a new category reader must
  pass a phase too, or scoped entries never apply. `categoryHash` serializes
  scoped entries. Starlancer XI's special combat-end rules are deferred.

- **Capacity and Fleet Pool split Fighter-II-style cargo between them.**
  Units with BOTH `CAPACITY_COST` and `FLEET_POOL_COST` (Fighter II, the TF
  fighter cards) fill ship capacity first; only the excess is priced by the
  fleet-pool driver. Capacity enforcement therefore EXCLUDES them from its
  cost total — counting them would evict other cargo (infantry) for an
  overflow the fleet pool already handles — and the fleet-pool driver
  measures the excess against the ships' PRINTED capacity even when the
  Capacity enforcement toggle is off (the toggle governs removal of illegal
  cargo, not how much capacity the ships have).

- **The engine owns lost/cannotBeUsed for unit-sourced unit abilities.**
  `AbilitiesEngine.tryResolveOne` rejects a unit-sourced invoke whose
  `ability.key` is in `UNIT_ABILITIES` (SUSTAIN_DAMAGE, AFB, …) after
  `isCallable` when the source unit's ability is lost or cannotBeUsed,
  surface-scoped restrictions included. Their guards must not re-check it (see
  `sustain-damage.ts`); a re-keyed clone outside `UNIT_ABILITIES` must add
  the check itself. Pinned by
  `tests/engine/surface-scoped-sustain-restriction.test.ts`.

- **`matchesUnitList` caches by list identity.** `SideApi.matchesUnitList`
  compiles each `UnitList` object once (WeakMap), so `UnitList` params must
  be replaced, never mutated in place. A malformed `@` locator throws when
  the list is first compiled, even if an earlier entry would match.

- **Sustain Damage has per-mode allow-lists.** A unit sustains only if its
  variant is in `SUSTAIN_DAMAGE.spacePriority` / `groundPriority` (sourced
  from non-fighter ships / ground forces). A unit added to combat outside
  those lists silently cannot sustain in that mode.

- **Hit-assignment order: the FRONT of `UNIT_PRIORITY.*UnitPriority` takes
  hits first.** The default list is worth-ascending, so fighters sit FIRST
  and die first. Prepend to make a unit the default hit-soaker; append to
  protect it. (Verified empirically — an earlier version of this entry had
  it backwards. Same direction in phase-priority overrides: GLS's
  `fightersLast` moves fighters to the end to PROTECT them.)

## Combat engine

- **Participant loss ends the active combat phase; the scheduler owns what
  follows.** After destruction reactions drain, a combat-phase check discards
  remaining abilities and rolls, then the scheduler advances through the
  ordered flow. Because Bombardment is a pre-combat phase, wiping defenders
  there still allows commitment and Space Cannon Defense; losing the last unit
  during `GROUND_COMBAT` ends combat immediately because no phase follows.
  Before entering or repeating a combat phase, both sides must already have
  participants. When combat is skipped, `loadEndScript` runs only `_finish`
  to return committed fighters and record the result. Check the scheduler's
  current phase here because `data.meta` can still refer to the previous
  planet's combat. See `tests/engine/skipped-combat.test.ts`.
  After an early phase end or `forceOutcome`,
  `_loadEndScriptIfFlowExhausted` (queued behind `CLEANUP_ROUND`) applies
  the scheduler's own `getNextPhase` rule in place, so a finished combat
  does not cost an extra `advance()`; any non-COMPLETE result is left to the
  scheduler. It relies on `phase[0]` being the scheduler's current meta
  (phase stacks run outer to inner and only unit-ability metas nest), and
  any change to the scheduler's COMPLETE handling
  (`CombatEngine` / test harness) must be mirrored there. See `tests/abilities/claire-gibson.test.ts`,
  `tests/abilities/claire-gibson+indoctrination.test.ts`, and
  `tests/surfaces.test.ts`.

- **A multi-planet invasion chains one combat per planet.**
  `CombatStateData.invasion` (set only when `invasionPlanets` names two or
  more planets) runs one bombardment and commitment onto `planets[0]`,
  Space Cannon Defense on every planet (skipped where the attacker has no
  ground forces), then a ground combat per planet. Each planet's combat ends
  like any other (end script → `_finish`, which appends the winner to
  `invasion.results`) and sets `isFinished`; the schedulers (`CombatEngine`,
  the test harness) then call `beginNextCombat()` and restart their round
  count, so `START_OF_COMBAT` fires on each contested planet. COMPLETE
  handling is unchanged, so `_loadEndScriptIfFlowExhausted` needs no mirror. State,
  uses and unit stats carry over. `invasion` is shared by branch clones:
  replace it, never mutate it. Moving the active planet must resync both
  sides and drop `_resolvedRestrictions` (`_activatePlanet`), and the state
  hash appends the planet cursor only while `invasion` is set — the unit
  segments are relative to the active surface, so two planets' states would
  otherwise collide. Known gaps until per-planet selectors: Plasma Scoring,
  Custodia Vigilia and Geoform add dice to every planet's SCD roll. See
  `tests/engine/multi-planet-invasion.test.ts`.

- **Per-planet use caps rewrite live `uses` at every planet switch.**
  `CombatStateData.planetUses` (set only when an ability's `planetUses`
  config caps an invasion planet) holds each capped ability's allowance per
  planet. Entering a planet lowers its live `uses` to what the planet may
  spend and parks the rest in `reserved`; leaving bills the spent uses to the
  planet and restores the rest (`combat-state/planet-uses.ts`). So every
  reader of `uses` (dispatch gating, dice-math budgets) sees the planet's
  limit for free, but every planet switch must go through `_activatePlanet`,
  and the first planet is entered in `forSimulation` after PREPARE. An
  ability whose uses run out loses its invokes from the index
  (`addAbilityInvokes` after `decrementUses`), so restoring held-back uses
  must re-register them (`_refreshPlanetUseInvokes`); a live `uses` value
  alone doesn't make an ability fire again.
  `planetUses` is replaced on write and hashed only when set. See
  `tests/engine/planet-uses.test.ts`.

- **Commitment is an ability, not an engine step.** The `COMMIT_UNITS`
  script runs the `COMMIT_UNITS` timing (Matriarch/Morphwing grant fighters
  the ground-force category, G'hom Sek'kus places its units in space), then
  `COMMIT_UNITS_STEP`, where the ADVANCED `COMMIT_GROUND_FORCES` driver lands
  the attacker's ground forces in space by its split. A state built without
  the registered ADVANCED abilities commits nothing, so G'hom Sek'kus's units
  then stay in space. The units committed from elsewhere must not stay in
  space: setup caps the split's `@space` count at the units standing there,
  and the driver hands the newest ids (the units just placed) to the planets
  first, which relies on the split listing planets before space (reconcile
  keeps the options' order). See
  `tests/abilities/commit-ground-forces+ghom-sekkus.test.ts`. A split
  bombardment resolves once per planet (`resolveStep` with `surfaceId`/`units`) and the
  BOMBARDMENT script re-activates the first planet afterwards; Planetary
  Shield re-checks the active planet before every bombardment roll.

- **Committed fighters return one planet at a time.** `returnCommittedFighters`
  clears the ground-force grant for fighters on the active planet and those
  held back in space. Fighters on later planets need the grant to participate
  in their own combat. See `tests/engine/unit-participation.test.ts`.

- **"On this planet" effects must not be side-wide.** With several planets a
  blanket restriction or config change leaks into the other planets' combats.
  Restrict the units standing on the planet with a surface-scoped restriction
  (Moll Terminus passes the mech's planet, or the invaded planet when the
  attacker commits it from space). An effect about the planet being attacked
  rather than where units stand can't be surface-scoped: apply it at the
  planet's `START_OF_COMBAT` (context `GROUND_COMBAT`) when its source stands
  on the active planet, and undo it at `END_OF_COMBAT` (Annihilator, Shield
  Paling), or re-check it right before the effect applies (Planetary Shield,
  before each bombardment roll). The undo is a unit-sourced invoke, so it
  needs a surviving carrier.

- **The `[0.0.1]` assignHits fast path compares base types, not locators.**
  Surface-qualified tiers are equivalent only when they name one surface and
  every pooled unit stands on it (`fitsFighterFastPath`); Alastor pools span
  planets, so mixed lists must fall back to `pickTargetsForCustom`.

- **Side state objects must keep one hidden class.** `forSimulation`
  rebuilds each `SideStateData` with every field present
  (`withAllSideFields`), and `cloneStateForBranch` spreads it per branch.
  V8 only bulk-copies a spread when it sees few source shapes; lazily added
  optional fields (`_metaHash`, `hitPool`, …) arriving in path-dependent
  order made that spread and every side-data read megamorphic (~40% slower
  engine). A new `SideStateData` field is a compile error there until listed;
  never attach ad-hoc properties to side objects, and avoid conditional
  spreads (`...(x && { x })`) in per-branch literals.

- **Filtered invoke indexes can still be shared.** Branches spending the
  same last use or losing the same unit reuse the filtered side's index.
  Unchanged timing arrays can also belong to the parent. Call
  `ensureOwnInvokes(side)` before inserting or sorting. Replacing an array
  in `_allInvokes` leaves the opposite side shared.

- **The page and worker share a production entry.** Keep `combat.worker.ts`
  in Vite's `input` list: the page imports its `import.meta.url` and starts
  the same chunk as a module worker. Register `onmessage` only in the worker
  and keep the entry's imports free of DOM side effects. Bundled dev injects
  page-only HMR code, so `useSimulation` uses Vite's `?worker&url` there.
  Keep that import dynamic and dev-only: a static worker import can emit a
  second copy of the engine even if the constructor is never called.

- **Vite infers independent hit assignment.** `CombatRoundCache` can resolve
  a normal combat round once per side and incoming hit count. The build
  plugin checks the guard, effect and local helpers in static invokes.
  Keep `vite-plugins/analyze-invoke.ts` within the operations supported by
  `independent-hits.ts`. Use the same plugin in the app, simulation worker,
  Vitest and snapshots. Benchmarks load each revision's own config. Normal
  use billing follows the side's live params and invoke index. Keep
  cross-side effects, extra branches and changes to unit registration on
  the full script. When destruction or round-end reactions need both
  sides, rejoin the hit pools after `BEFORE_ASSIGN_HITS`. A canceled roll
  resumes at the dice group with its own cache entry so opening effects
  run only once. Compare `roundBonuses` when reusing that entry. The same
  fleets and remaining uses can occur both during Morale Boost and after
  it expires. When adding a post-roll step, update the checks in
  `combat-round-cache.ts` and compare against joint rolls in
  `tests/engine/combat-round-cache.test.ts`. Preserve the attacker's roll
  as the outer loop so probability addition and survivor order stay stable.

- **Surface membership is derived from the two packed unit pools and
  `unitSurface`.** Keep location metadata for destroyed IDs because reactions
  can inspect their former surface. Commitment scans the living pools; final
  survivor extraction groups living IDs by surface in one pass. Never mutate
  `unitSurface` in place because branches share it until a movement or
  placement clones it.

- **Restriction cascades follow the source side, not just the ability key.**
  Each restriction records `sourceSide` from the calling ability context.
  Disabling an ability invalidates only effects sourced by that side's copy;
  scanning both sides makes a defending War Sun cancel its own Planetary
  Shield's bombardment protection. Deduplication and cycle detection must also
  distinguish source sides. Removal stays reason-based across source sides:
  Quietus applies externally but cleans up from the flagship owner's side. See
  `tests/abilities/disable-planetary-shield+planetary-shield.test.ts` and
  `ability-api.test.ts`.

- **Surface-scoped restrictions resolve to the ids on that surface.**
  `buildResolvedForSide` expands an entry with a `surfaceId` into the unit
  ids standing there (no type keys, never `'ALL'`), so type-level queries
  such as DEPLOY's ignore it, and `moveUnits` must drop
  `_resolvedRestrictions`. Such an entry never disables its ability as a
  restriction source. Pinned by `ability-api.test.ts` and
  `tests/engine/surface-scoped-sustain-restriction.test.ts`.

- **State-hash caches are validated by reference.** `_metaHash` and the
  `categoryHashes` WeakMap assume every write replaces `unitType`,
  `unitSurface`, `unitStats` or `unitGrants`. A unit keeps its id when
  galvanized, so the hash also records which ids have subtypes. Otherwise a
  precombat win can merge with a win that triggered Phoenix Standard.
  The location part lists every id off the active surface. Destroyed units
  keep their last surface, so the list changes only when units are placed
  or moved. `getUnitsHash` writes ASCII
  `0`/`1` damage flags and `:`/`@`/`#`/`&` markers right after ids, so UnitIds
  must stay at or above 0x80, and surface ids and variant keys must not
  contain `!`, `,`, `=`, `@`, `#`, `&`, `;`, `|` or `+`.

- **A trigger can connect the two sides even when its handler only touches
  its own units.** The build collects literal `ctx.trigger` timings and
  requires a positive ownership check on the sustaining unit before
  marking a sustain reaction independent.
  Each queued event records the side that emitted it. The dispatcher skips
  opposing `independentHits` listeners before their guards run, even on
  the joint script. The round cache checks local handlers recursively.
  An unmarked listener on either side requires joint execution.
  The decision belongs to one phase and pair of invoke indexes. Keep those
  indexes shared after a roll so adding or removing a listener takes a
  private copy. See `tests/engine/independent-hits.test.ts`.

- **Unlimited-use repair is the only thing that makes the state graph
  cyclic.** Without it, combat state decreases monotonically (units are
  damaged or destroyed, never restored), so the graph is a DAG and
  `subtreeCache` hits every state exactly once. Duranium Armor
  (`uses: Infinity` + `isDamaged: false`) can return the state to an earlier
  one, creating multi-node SCCs. Limited-use repair (Emergency Repairs) is
  safe — the use count strictly decreases. Before adding an always-on repair
  ability, expect a state-space cost.

- **A cached entry with non-empty `deferred` is context-dependent.**
  `deferred[k] = p` means "mass p re-enters ancestor k", so the entry is only
  usable while every such k is still in `inProgress` to absorb it. Self-loops
  resolve locally in `finalize`; longer cycles defer to a distant ancestor,
  and when that ancestor finalizes the entry goes stale. Do not simply
  discard it — `resolveEntry` substitutes the dependency's own distribution
  via `value(v) = outcomes(v) + Σ deferred(v)[k] · value(k)`, which is exact
  and makes the entry unconditional when nothing is left owing.
  Several dependency paths can lead to the same partially repaired entry.
  Reuse that repair only while its remaining ancestors are in progress.
  Once an ancestor finishes, resolve from the original entry to preserve
  summation order. Only results with no deferred mass can go into the
  completed side-pair cache. Share the canonical order of a repaired
  fleet at the next round's hash. End-of-combat abilities still see
  damage on the original units.

- **"Substitutable" is broader than "unconditional" — this distinction is the
  whole ballgame.** A dependency that owes mass _only to ancestors still in
  flight_ can be folded into its caller as-is: doing so hands that debt to
  the same ancestors the mass was already headed for. Treating such a
  dependency as unresolvable (because it is not yet unconditional) rejected
  83% of repairs and left a 1.41x re-expansion per state. Honouring it takes
  expansions to exactly one per unique state — the optimum a full SCC solve
  would reach, without the linear algebra.

## Dice-math kernel

- **Treat reroll hit maps as immutable.** A whole-pool reroll shares the
  same maps across branches with different weights or billed uses. Each
  strategy sees the full marginal from the preceding pass. Stream the
  last pass into the accumulator in enumeration order.

- **All conditional ±1 flips resolve in ONE joint pass after the attacker ×
  defender cross-product.** Positive flips act on natural misses, negative
  on natural hits (disjoint pools); a die flipped once is never re-targeted.
  Never add a second sequential pass — it re-enumerates faces the first
  pass already resolved (the Heart of Ixth + Meddle 68%-vs-70% class of
  bug). Details in `docs/dice-math.md` §5c.

- **Reroll budgets are fungible within a pool; billing debits cards in
  sorted-key order.** A 2-use card may legally spend both uses on one die
  (Wrath of Kenara). Don't impose distinct-card constraints.

- **`abilityLog` does not capture dice-roll abilities.** Verify anything
  that feeds the kernel (rerolls, conditionals, roll triggers) via branch
  probabilities (`toHaveBranches`), not log entries.

## Test harness

- **Explicit test params for `declareParam` lists REPLACE the reconciled
  value.** `prepareSimulationConfig` snapshots user-supplied params before
  reconcile and restores them verbatim after, so a test passing
  `targets: [['FIGHTER', false]]` gets exactly that one-entry list — the
  other fielded types are NOT appended with their defaults. Always pass the
  COMPLETE list when overriding a synced list param in a test.

- **`advanceRound` hit specs are hits RECEIVED, not produced.**
  `advanceRound({ attacker: 2 })` picks the branch where the attacker's
  units take 2 hits. Same convention in `DICE_HITS` log entries.

- **Unit ids are non-printable characters.** `JSON.stringify` /
  assertion-diff dumps of `participatingUnits`, `unitType`, etc. render as
  empty strings and duplicate-looking keys. Probe with `.length`, or map
  ids through `unitType` to readable names.

- **`t.attacker.units` reads only pooled units.** A unit removed from both
  `participatingUnits` and `nonParticipatingUnits` vanishes from the side
  view even though stale `unitType` entries remain — absence from the view
  does not mean the unit was destroyed.

- **`console.log` is swallowed by the vitest config.** For one-off probes,
  assert `expect(payload).toEqual('SHOW')` and read the diff, or write a
  temporary `_probe.test.ts` (delete it afterwards).

- **Test files share one module cache per thread.** The npm test scripts run
  `--no-isolate`, so a module's top-level code runs once per thread, and a
  later file's `await import()` gets the cached module without rerunning it.
  Never test through import side effects, such as `combat.worker.ts` binding
  `self.onmessage` to a stubbed `self`; call `runSimulation` directly. Which
  files share a thread depends on the core count, so such tests pass locally
  and fail on CI; reproduce with `--maxWorkers=1`.

## UI config and data modules

- **Unit selector keys are not variant/stat keys.** Scoped `declareParam` lists
  store `UnitLocator` values containing both a variant and a surface (ground
  participant choices store plain variants; see above). Use scoped
  unit queries or `matchesUnitLocator` (also valid for destroyed-unit metadata),
  and use `parseUnitLocator` for both plain and qualified keys. Its `unitType`
  is the decoded variant; `baseType` and `subtypes` describe that variant, and
  `surfaceId` carries the optional location. Preserve the surface when adding a
  subtype with `locatorWithSubtype`. Setup participant
  options project commitment onto its destination; system options retain the
  original placement. See `tests/surface-unit-settings.test.ts`.

- **`select` uiConfig item values must be NON-EMPTY strings.** Store the
  param as a string union (`'1' | '2' | '3'`) and `Number()` it at the use
  site (see Bone Picked Clean's spend threshold). Radix Select throws on
  `value: ''` the moment the panel renders — use a sentinel like `'none'`
  for a "nothing selected" option (see TF Supercharge, Clever Genome).

- **`UnitList` entries are flat keys or tuples — match the existing shape
  when appending**, and remember `unwrapUnitListKeys` decides tuple-ness
  from the FIRST entry.

- **Inherit printed upgrade stats, not runtime unit stats.** TF Janovet reads
  the native stat blocks exposed by `createStatsInvoke` through the runtime
  `UNIT_UPGRADE_<TYPE>` lookups — one slot per unit type (`isStatsInvoke`
  narrows the tagged entries). Reading
  `getUnitStats` instead would also copy unrelated PREPARE modifiers. The
  copy includes the block's `ABILITIES` (the Exotrireme, Strike Wing Alpha
  and Linkship texts) and runs as `declareChanges`, so setup lists see the
  flagship carrying them. Cards never check for Janovet: a text that belongs
  to the upgraded unit rides in the stat block (see `faces-of-janovet.ts`).
