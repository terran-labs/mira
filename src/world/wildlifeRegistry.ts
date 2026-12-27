/**
 * Neutral zero-allocation registry of live native wildlife (#795), modelled on `disturbance.ts`.
 *
 * Any fauna system (sierraFauna, future worldFauna with otters/turtles/loons, SpaceCrabs, or
 * future planets) calls `registerWildlifeSource` on creation and unregisters on dispose.
 * Bots query this contract for steering, speed moderation, gear safety, and peaceful Explore
 * watching without importing any fauna module or hardcoding species names.
 */
import { nearestImage } from '../../shared/wrap'

/** Vertical tolerance (metres) for matching ground/shore wildlife against a vehicle or shot ray. */
export const WILDLIFE_VERTICAL_BAND = 10

/** Extra lateral clearance (metres) kept around every animal along a bot gear/grapple ray. */
export const WILDLIFE_GEAR_MARGIN = 4.5

/**
 * Default hard personal-space halo (metres, center-to-center) derived from body radius when a
 * minimal source only reports `(x, y, z, radius)`: >= 5.0 m for deer-sized animals, >= 3.0 m for
 * small fauna.
 */
export function defaultWildlifeBuffer(radius: number): number {
  return radius >= 0.52 ? 5.4 : 3.4
}

/** A family with one map mark can lend Search the same position.
 * Bots and cameras still receive every individual. */
export type FamilyMark = (x: number, z: number) => Readonly<{ x: number; y: number; z: number }> | undefined

export type WildlifeVisitor = (
  x: number,
  y: number,
  z: number,
  radius: number,
  /** Bot stand-off in metres. Undefined uses body size. Zero skips steering
   * and braking during an escort, while gear still clears the animal. */
  buffer: number | undefined,
  id: string | undefined,
  label: string | undefined,
  admirable: boolean | undefined,
  notices: number,
  familyMark?: FamilyMark,
  activity?: () => string,
) => void

/**
 * A fauna source invokes `visit(x, y, z, radius, ...)` for each live animal.
 *
 * `notices` is how near a waiting visitor has to be for this animal to take notice of them, metres:
 * the same number its own code greets, looks or walks over by. A family that notices visitors is then
 * company for whoever stopped beside it (`wildlifeCompanyAt`, #1194). One that takes no notice of
 * anybody, or hides from them as the beach crabs do, says 0. Every family has to say one or the other.
 * Simple sources may ignore the optional spatial hint arguments (`refX`, `refZ`, `queryRadius`,
 * `wrapSize`).
 */
export type WildlifeSource = (
  visit: WildlifeVisitor,
  refX?: number,
  refZ?: number,
  queryRadius?: number,
  wrapSize?: number,
) => void

const sources: WildlifeSource[] = []

/** Register a live native wildlife source. Returns an unsubscribe callback for dispose(). */
export function registerWildlifeSource(source: WildlifeSource): () => void {
  sources.push(source)
  let active = true
  return () => {
    if (!active) return
    active = false
    const idx = sources.indexOf(source)
    if (idx >= 0) sources.splice(idx, 1)
  }
}

/** Remove all registered wildlife sources (intended for tests and clean teardown). */
export function clearWildlifeSources(): void {
  sources.length = 0
}

/** Number of currently registered native wildlife sources. */
export function wildlifeSourceCount(): number {
  return sources.length
}

/** Visit every live native animal across all registered sources without allocating. */
export function forEachWildlife(visit: WildlifeVisitor): void {
  const n = sources.length
  for (let i = 0; i < n; i++) {
    sources[i](visit)
  }
}

// Scratch filter state for zero-allocation spatial queries across both minimal and spatial sources.
let nearRefX = 0
let nearRefZ = 0
let nearRadius = 0
let nearWrap: number | undefined
let nearVisitor: WildlifeVisitor | null = null

const filterNear: WildlifeVisitor = (x, y, z, radius, buffer, id, label, admirable, notices) => {
  if (!nearVisitor) return
  const wx = nearWrap ? nearestImage(x, nearRefX, nearWrap) : x
  const wz = nearWrap ? nearestImage(z, nearRefZ, nearWrap) : z
  const buf = buffer != null && buffer > 0 ? buffer : defaultWildlifeBuffer(radius)
  const maxR = nearRadius + buf
  const dx = wx - nearRefX
  const dz = wz - nearRefZ
  if (dx * dx + dz * dz <= maxR * maxR) {
    // Keep the full query margin for gear, but pass an explicit opt-out to steering.
    nearVisitor(x, y, z, radius, buffer === 0 ? 0 : buf, id, label, admirable, notices)
  }
}

/**
 * Visit every native animal within `queryRadius` metres (plus its buffer) of `(refX, refZ)`.
 * Zero allocations when callers pass a pre-bound visitor function.
 */
export function forEachWildlifeNear(
  refX: number,
  refZ: number,
  queryRadius: number,
  visit: WildlifeVisitor,
  wrapSize?: number,
): void {
  const n = sources.length
  if (n === 0 || !(queryRadius > 0)) return
  const prevX = nearRefX, prevZ = nearRefZ, prevR = nearRadius, prevW = nearWrap, prevV = nearVisitor
  nearRefX = refX; nearRefZ = refZ; nearRadius = queryRadius; nearWrap = wrapSize; nearVisitor = visit
  try {
    for (let i = 0; i < n; i++) {
      sources[i](filterNear, refX, refZ, queryRadius, wrapSize)
    }
  } finally {
    nearRefX = prevX; nearRefZ = prevZ; nearRadius = prevR; nearWrap = prevW; nearVisitor = prevV
  }
}

/**
 * Whether anybody who notices visitors has (x, z) within the distance they notice one from, across
 * the seam of a wrapping world too. It asks every animal where it is now, so a camp its family has
 * left is not company. For a question asked now and then (Daydream, once per idle limit), not per frame.
 */
export function wildlifeCompanyAt(x: number, z: number, wrapSize?: number): boolean {
  let company = false
  forEachWildlife((ax, _y, az, _radius, _buffer, _id, _label, _admirable, notices) => {
    if (company || !notices) return
    const dx = (wrapSize ? nearestImage(ax, x, wrapSize) : ax) - x
    const dz = (wrapSize ? nearestImage(az, z, wrapSize) : az) - z
    company = dx * dx + dz * dz < notices * notices
  })
  return company
}

// Reusable scratch state for zero-allocation line-of-fire wildlife checks.
let rayOx = 0
let rayOy = 0
let rayOz = 0
let rayDx = 0
let rayDy = 0
let rayDz = 0
let rayLen = 0
let rayEndX = 0
let rayEndY = 0
let rayEndZ = 0
let rayMargin = WILDLIFE_GEAR_MARGIN
let rayWrap: number | undefined
let rayClear = true

const visitRay: WildlifeVisitor = (x, y, z, radius, buffer) => {
  if (!rayClear) return
  const wx = rayWrap ? nearestImage(x, rayOx, rayWrap) : x
  const wz = rayWrap ? nearestImage(z, rayOz, rayWrap) : z
  const buf = buffer != null && buffer > 0 ? buffer : defaultWildlifeBuffer(radius)
  // Check proximity to the target endpoint (never fire at a target standing beside wildlife).
  const ex = wx - rayEndX
  const ey = y - rayEndY
  const ez = wz - rayEndZ
  const endR = buf + 2.5
  if (ey > -5 && ey < 6 && ex * ex + ez * ez <= endR * endR) {
    rayClear = false
    return
  }
  // Check proximity to the 3D shot segment [0, rayLen] from shooter to target.
  const px = wx - rayOx
  const py = y - rayOy
  const pz = wz - rayOz
  const along = px * rayDx + py * rayDy + pz * rayDz
  if (along < -radius - rayMargin || along > rayLen + radius + rayMargin) return
  const t = along < 0 ? 0 : along > rayLen ? rayLen : along
  const cx = px - rayDx * t
  const cy = py - rayDy * t
  const cz = pz - rayDz * t
  const keep = radius + rayMargin
  if (cx * cx + cy * cy + cz * cz <= keep * keep) {
    rayClear = false
  }
}

/**
 * Returns true when a shot or tether ray from `(ox, oy, oz)` along unit direction `(dx, dy, dz)`
 * of length `length` stays safely clear of every native animal (both along the beam and around
 * the target endpoint). Zero allocations.
 */
export function wildlifeClearanceRay(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  length: number,
  extraMargin = WILDLIFE_GEAR_MARGIN,
  wrapSize?: number,
): boolean {
  if (sources.length === 0 || !(length > 0)) return true
  rayOx = ox; rayOy = oy; rayOz = oz
  rayDx = dx; rayDy = dy; rayDz = dz
  rayLen = length
  rayEndX = ox + dx * length
  rayEndY = oy + dy * length
  rayEndZ = oz + dz * length
  rayMargin = extraMargin
  rayWrap = wrapSize
  rayClear = true
  const midX = ox + dx * (length * 0.5)
  const midZ = oz + dz * (length * 0.5)
  const queryR = length * 0.5 + 14 + extraMargin
  forEachWildlifeNear(midX, midZ, queryR, visitRay, wrapSize)
  return rayClear
}
