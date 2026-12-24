import { RECIPE_IDS, type RecipeId } from './recipes'

export interface UniverseLifecycleDefaults {
  readonly seatsPerPlanet: number
  readonly growthFraction: number
  readonly creationCooldownMs: number
  readonly minimumLifetimeMs: number
  readonly minimumEmptyMs: number
  readonly reportFreshnessMs: number
}

// Server policy defaults. These are outside both the world and client parameter sets.
export const UNIVERSE_LIFECYCLE_DEFAULTS: UniverseLifecycleDefaults = Object.freeze({
  seatsPerPlanet: 12,
  growthFraction: 0.25,
  creationCooldownMs: 10_000,
  minimumLifetimeMs: 10 * 60_000,
  minimumEmptyMs: 5 * 60_000,
  reportFreshnessMs: 90_000,
})

export interface UniverseDrain {
  readonly attempt: number
  readonly requestedAt: number
  readonly afterSequence: number
}

export interface UniverseRoomReport {
  readonly generation: number
  readonly sequence: number
  readonly observedAt: number
  readonly connectedHumans: number
  readonly held: number
  /** The room's continuous interval with no connected humans or held places. */
  readonly emptySince: number | null
  /** Echo only after the room has closed admission for this drain and checked occupancy. */
  readonly drain?: UniverseDrain
}

export interface UniversePlanet {
  readonly id: string
  /** Increase on recreation of this ID. Room reports use this same generation. */
  readonly generation: number
  readonly biome: RecipeId
  readonly kind: 'anchor' | 'overflow'
  readonly createdAt: number
  /** Latest expiry of any allocator grant. Keep this watermark after expiry so the
   * continuous empty interval cannot include time a reservation protected the planet. */
  readonly lastReservationExpiresAt?: number
  readonly report?: UniverseRoomReport
  /** Persist the last drain attempt even when it is cancelled. */
  readonly lastDrainAttempt?: number
  readonly drain?: UniverseDrain
}

export interface UniverseSnapshot {
  readonly planets: readonly UniversePlanet[]
  /** Retain the latest creation time per biome even after a planet is removed. */
  readonly lastCreatedAt: Readonly<Partial<Record<RecipeId, number>>>
}

type PlanetTarget = Pick<UniversePlanet, 'id' | 'generation'>
export type UniverseAction =
  | { readonly type: 'create'; readonly biome: RecipeId; readonly kind: UniversePlanet['kind'] }
  | ({ readonly type: 'drain' | 'cancel-drain'; readonly drain: UniverseDrain } & PlanetTarget)
  | ({ readonly type: 'delete'; readonly drain: UniverseDrain; readonly confirmedSequence: number } & PlanetTarget)

const policy = UNIVERSE_LIFECYCLE_DEFAULTS
const growthThreshold = policy.seatsPerPlanet * policy.growthFraction

function isEmpty(report: UniverseRoomReport): boolean {
  return report.connectedHumans === 0 && report.held === 0
}

function validCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0
}

/** Reduce a room observation into the snapshot. Replays leave the original object intact. */
export function recordUniverseRoomReport(planet: UniversePlanet, report: UniverseRoomReport, now: number): UniversePlanet {
  if (!Number.isFinite(now)) return planet
  const previous = planet.report
  if (report.generation !== planet.generation || !validCount(report.sequence)
    || (previous && (report.sequence <= previous.sequence || report.observedAt < previous.observedAt))
    || !Number.isFinite(report.observedAt) || report.observedAt < planet.createdAt || report.observedAt > now
    || !validCount(report.connectedHumans) || !validCount(report.held)) return planet

  let emptySince = report.emptySince
  if (!isEmpty(report) || emptySince === null || !Number.isFinite(emptySince) || emptySince > report.observedAt) {
    emptySince = null
  } else {
    // The room observes the empty interval even if delivery skips intermediate reports.
    emptySince = Math.max(planet.createdAt, emptySince)
  }
  return { ...planet, report: { ...report, emptySince } }
}

function freshReport(planet: UniversePlanet, now: number): UniverseRoomReport | undefined {
  const report = planet.report
  if (report?.generation === planet.generation && report.observedAt >= planet.createdAt
    && report.observedAt <= now && now - report.observedAt < policy.reportFreshnessMs) return report
}

function retirementReady(planet: UniversePlanet, report: UniverseRoomReport, now: number): boolean {
  return isEmpty(report) && report.emptySince !== null
    && now - planet.createdAt >= policy.minimumLifetimeMs
    && now - Math.max(report.emptySince, planet.lastReservationExpiresAt ?? planet.createdAt) >= policy.minimumEmptyMs
}

const growthNeeded = Math.floor(growthThreshold) + 1

function needsSpare(planet: UniversePlanet, active: readonly UniversePlanet[], now: number): boolean {
  let otherCount = 0
  // A single join can cross the threshold on one planet. Unknown counts may already
  // be above it, so only fresh observations can prove the spare is unnecessary.
  let joinsToGrow = 0
  for (let i = 0; i < active.length; i++) {
    const other = active[i]
    if (other.id === planet.id || other.biome !== planet.biome) continue
    otherCount++
    const report = freshReport(other, now)
    if (report) {
      const rem = growthNeeded - report.connectedHumans
      if (rem > 0) joinsToGrow += rem
    }
  }
  return otherCount === 0 || joinsToGrow <= 1
}

function confirmsDrain(report: UniverseRoomReport, drain: UniverseDrain): boolean {
  return report.sequence > drain.afterSequence && report.observedAt >= drain.requestedAt
    && report.drain?.attempt === drain.attempt && report.drain.requestedAt === drain.requestedAt
    && report.drain.afterSequence === drain.afterSequence
}

/**
 * Return one action per evaluation. Apply it against the same snapshot before evaluating again.
 * A drain must close room admission until cancelled or deleted. The caller must reject actions
 * derived from a superseded snapshot and supply new observations before deleting.
 */
export function decideUniverseLifecycle(snapshot: UniverseSnapshot, now: number): UniverseAction | null {
  if (!Number.isFinite(now)) return null
  const { planets } = snapshot
  const anchorBiomes = new Set<RecipeId>()
  const active: UniversePlanet[] = []
  const overflow: UniversePlanet[] = []
  for (let i = 0; i < planets.length; i++) {
    const planet = planets[i]
    if (planet.kind === 'anchor') anchorBiomes.add(planet.biome)
    else overflow.push(planet)
    if (!planet.drain) active.push(planet)
  }
  for (let i = 0; i < RECIPE_IDS.length; i++) {
    const biome = RECIPE_IDS[i]
    if (!anchorBiomes.has(biome)) return { type: 'create', biome, kind: 'anchor' }
  }

  if (overflow.length > 1) {
    overflow.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  }

  for (let i = 0; i < overflow.length; i++) {
    const planet = overflow[i]
    const { id, generation, drain } = planet
    if (!drain) continue
    const report = freshReport(planet, now)
    const reservationWindowOpen = now - (planet.lastReservationExpiresAt ?? -Infinity) < policy.minimumEmptyMs
    if (reservationWindowOpen || needsSpare(planet, active, now) || (report && !retirementReady(planet, report, now))) {
      return { type: 'cancel-drain', id, generation, drain }
    }
    if (report && retirementReady(planet, report, now) && confirmsDrain(report, drain)) {
      return { type: 'delete', id, generation, drain, confirmedSequence: report.sequence }
    }
  }

  for (let i = 0; i < overflow.length; i++) {
    const planet = overflow[i]
    const { id, generation } = planet
    const report = freshReport(planet, now)
    if (!planet.drain && report && retirementReady(planet, report, now) && !needsSpare(planet, active, now)) {
      return {
        type: 'drain', id, generation,
        drain: { attempt: (planet.lastDrainAttempt ?? 0) + 1, requestedAt: now, afterSequence: report.sequence },
      }
    }
  }

  for (let b = 0; b < RECIPE_IDS.length; b++) {
    const biome = RECIPE_IDS[b]
    const rawLast = snapshot.lastCreatedAt[biome]
    let latestCreation = typeof rawLast === 'number' && Number.isFinite(rawLast) ? rawLast : -Infinity
    let count = 0
    let allOver = true
    for (let i = 0; i < planets.length; i++) {
      const planet = planets[i]
      if (planet.biome !== biome) continue
      count++
      if (planet.createdAt > latestCreation) latestCreation = planet.createdAt
      if (allOver && (planet.drain || (freshReport(planet, now)?.connectedHumans ?? 0) <= growthThreshold)) {
        allOver = false
      }
    }
    if (now - latestCreation < policy.creationCooldownMs) continue
    if (count > 0 && allOver) return { type: 'create', biome, kind: 'overflow' }
  }
  return null
}
