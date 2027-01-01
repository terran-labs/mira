/**
 * Which way an arrival faces (#1104).
 *
 * The owner, 24 December 2026: "I just dropped into an alpine world that had me facing a pond
 * and then a sheer cliff face. It felt claustrophobic... ensures that the materialization site
 * is facing in the most interesting direction and that there's no large walls, cliffs, etc.
 * right in front of it. We want to welcome people into each world."
 *
 * Every world already had a designed bearing for its pad (spawn.ts: the lake, the central
 * mountain, the lane a pad sits on). None of those looked at what stands in the way. This reads
 * a ring of bearings from the pad and picks one:
 *
 * 1. A bearing is CLOSED when the skyline along it, out to a middle distance, stands above the
 *    eye line by more than a set angle. The skyline is the ground as the planet's bend draws it,
 *    and the structures the world data lists. A small pond does not open a bearing: the headwall
 *    behind it is still inside the middle distance.
 * 2. Water at the bumper is no view. A bearing that meets liquid within a few car lengths is
 *    passed over while any other open bearing exists.
 * 3. A low crest can pass both checks and still hide the country. Keep a view with a subject,
 *    but prefer open ground over a close, bare rise. The world chose its bearing for its lake or its
 *    mountain. Where it fails, the rest compete: nearness to the designed bearing, a long view,
 *    water seen across from a distance, a landmark and a road leading away each add to a
 *    bearing's score. A bearing only competes if its neighbours across the camera's view are
 *    open too. Distant hills may frame a valley if the full cone offers only a bare rise.
 *    On Rift a distant wall can frame the lane beside the buggy even at the shared base pad.
 * 4. Among those that compete, the one standing in the widest run of open bearings wins, and the
 *    score only settles which bearing of that run. A corridor between two rock faces is open by
 *    rule 1 and still hems the player in when a meadow twice as wide lies behind them (the
 *    coordinator's ruling of 24 December 2026, from the #1009 range on Alpine seed 7).
 *
 * An arrival beside a space base faces open country (the owner, 24 December 2026, #1119): any
 * bearing with a part of that base within the wall reach is closed however low the part is, so
 * the base stands to one side or behind, and whatever of it stands ahead keeps as well clear of
 * the line of sight as the landing allows, away from the edge of the frame. It must also be a way
 * to drive off, since the ground a landing levels is far smaller than a pad's.
 *
 * It is a pure function of the generated world, the pad and world-scoped settings the room
 * already shares: no clock, device, graphics level or drawn object. Two players on one pad get
 * the same answer. It only answers "which way does a fresh arrival face"; nothing here turns or
 * moves a vehicle, and a reload or a rebuild of the same world never asks it (core/worldEntry.ts).
 *
 * What it cannot see: rocks, outcrops and trees placed by the drawing systems. Those keep a
 * clearing of 36 m or more round the pad of their own accord (the `reserve(pad, ...)` calls in
 * the flora and rock layouts).
 */
import { defineParam, worldLavaAltitude } from '../../../shared/params'
import { wrapDelta } from '../../../shared/wrap'
import { CHASE_STAND } from '../../core/chaseStand'
import { spaceBaseSteerSolids, spaceBaseTop } from '../architecture/baseFootprint'
import { laneDrives, type Standing } from '../architecture/siteFootprint'
import { curveParam } from '../curveParam'
import { archPierPositions } from './archLayout'
import { FIRE_MAX_GRADE, FIRE_RUNOUT, FIRE_TURN_RADIUS } from './fireApron'
import type { TerrainData } from './generate'
import { lavaSurfaceAt } from './lava'
import { ARCHETYPE_MAX_HEIGHT } from './monumentLayout'
import { obsidianObstacles } from './obsidianBlades/obstacles'
import type { HeightSampler } from './sampler'
import { hasMarsOceans } from './settings'

const group = 'Arrival'
// On 15 of 250 pads, at least three quarters of the portrait view ended within 45 m of the chase camera.
export const arrivalShortView = defineParam({ id: 'arrival.shortView', label: 'Near crest from chase camera (m)', group, scope: 'world', default: 45, min: 0, max: 120, step: 5 })
/** Off: every arrival faces its designed bearing, as before #1104. */
export const arrivalWelcome = defineParam({ id: 'arrival.welcome', label: 'Face the open view on arrival', group, scope: 'world', default: true as boolean })
export const arrivalEyeHeight = defineParam({ id: 'arrival.eyeHeight', label: 'Eye line above the pad (m)', group, scope: 'world', default: 3, min: 1, max: 8, step: 0.25 })
export const arrivalWallReach = defineParam({ id: 'arrival.wallReach', label: 'Wall check: how far (m)', group, scope: 'world', default: 220, min: 40, max: 600, step: 10 })
export const arrivalWallAngle = defineParam({ id: 'arrival.wallAngle', label: 'Wall check: skyline above the eye (deg)', group, scope: 'world', default: 12, min: 3, max: 40, step: 0.5 })
export const arrivalWaterNear = defineParam({ id: 'arrival.waterNear', label: 'Water this near is no view (m)', group, scope: 'world', default: 45, min: 0, max: 150, step: 5 })
export const arrivalViewCone = defineParam({ id: 'arrival.viewCone', label: 'View that must be open, each side (deg)', group, scope: 'world', default: 22, min: 0, max: 60, step: 1 })
export const arrivalFarReach = defineParam({ id: 'arrival.farReach', label: 'Long view: how far counts (m)', group, scope: 'world', default: 600, min: 100, max: 1500, step: 25 })
export const arrivalBaseRoom = defineParam({ id: 'arrival.baseRoom', label: 'Clear of the base beside the line of sight (m)', group, scope: 'world', default: 25, min: 0, max: 80, step: 5 })
export const arrivalWeightDesigned = defineParam({ id: 'arrival.weightDesigned', label: 'Weight: the designed bearing', group, scope: 'world', default: 1, min: 0, max: 4, step: 0.05 })
export const arrivalWeightFar = defineParam({ id: 'arrival.weightFar', label: 'Weight: a long view', group, scope: 'world', default: 1, min: 0, max: 4, step: 0.05 })
export const arrivalWeightWater = defineParam({ id: 'arrival.weightWater', label: 'Weight: water seen across', group, scope: 'world', default: 0.6, min: 0, max: 4, step: 0.05 })
export const arrivalWeightLandmark = defineParam({ id: 'arrival.weightLandmark', label: 'Weight: a landmark in view', group, scope: 'world', default: 0.8, min: 0, max: 4, step: 0.05 })
export const arrivalWeightRoad = defineParam({ id: 'arrival.weightRoad', label: 'Weight: a road leading away', group, scope: 'world', default: 0.4, min: 0, max: 4, step: 0.05 })

const TUNABLES = [
  arrivalShortView,
  arrivalWelcome, arrivalEyeHeight, arrivalWallReach, arrivalWallAngle, arrivalWaterNear, arrivalViewCone, arrivalFarReach, arrivalBaseRoom,
  arrivalWeightDesigned, arrivalWeightFar, arrivalWeightWater, arrivalWeightLandmark, arrivalWeightRoad, worldLavaAltitude,
] as const

/** Bearings in the ring: 7.5 degrees apart. Bearing i is heading i * 2 pi / RING. */
export const ARRIVAL_RING = 48
const TAU = Math.PI * 2
const DEG = Math.PI / 180
/** The march starts beyond the vehicle's own nose. */
const MARCH_FROM = 6

export interface ArrivalBearing {
  /** Radians about +Y, 0 faces -Z: the game's heading. */
  heading: number
  /** Highest the skyline stands above the eye line within the wall reach, degrees. */
  wall: number
  closed: boolean
  /** Liquid within the near-water distance. */
  waterNear: boolean
  /** Wheels can drive off along it. Only asked of an arrival beside a base. */
  drives: boolean
  /** How near the base an arrival stands beside comes to this line of sight ahead, up to the room it is asked for (m). */
  clearance: number
  /** This bearing and its neighbours across the view cone are all open. */
  coneOpen: boolean
  /** How wide the unbroken run of open bearings this one stands in is, degrees. 0 when closed, 360 when nothing is closed. */
  openRun: number
  score: number
}

export interface ArrivalView {
  /** The heading an arrival faces. */
  heading: number
  /** The world's designed bearing for this pad, kept when welcome is off or every bearing is closed. */
  designed: number
  /** The designed bearing passes the safety and view checks. */
  kept: boolean
  /** The designed bearing is closed: what #1104 was filed about. */
  designedClosed: boolean
  /** The chosen bearing is closed. Only true together with `hemmed`. */
  closed: boolean
  /** Every bearing in the ring is closed: a fault in where the pad is, not in which way it faces. */
  hemmed: boolean
  /** 1 open cone, dry and a way to drive off, 2 open cone, dry if one is, 3 open bearing, 4 nothing open. */
  tier: 1 | 2 | 3 | 4
  ring: ArrivalBearing[]
}

interface Disc { x: number; z: number; radius: number; topY: number }

/** Structures the world data lists, as discs with a top: the heights the bots' obstacle list uses. */
function structureDiscs(data: TerrainData, besideBase: boolean): Disc[] {
  const out: Disc[] = obsidianObstacles(data.bladeClusters ?? [], data.fireShelves ?? [], data.lava?.rivers)
  const m = data.monument
  if (m) out.push({ x: m.x, z: m.z, radius: m.radius * 0.72, topY: m.y + (ARCHETYPE_MAX_HEIGHT[m.kind] ?? 45) * m.scale })
  for (const a of data.arches ?? []) {
    const topY = a.y + a.archHeight + a.crownThick
    for (const p of archPierPositions(a)) out.push({ x: p.x, z: p.z, radius: a.pierRadius, topY })
  }
  for (const a of data.architectures ?? []) out.push({ x: a.x, z: a.z, radius: a.radius * 0.72, topY: a.y + 22 })
  for (const b of data.spaceBases?.slice(besideBase ? 1 : 0) ?? []) out.push({ x: b.x, z: b.z, radius: b.footprintRadius, topY: spaceBaseTop(b) })
  return out
}

/** Things worth facing, with how much each counts. */
function landmarks(data: TerrainData, besideBase: boolean): { x: number; z: number; weight: number; water?: number }[] {
  const out: { x: number; z: number; weight: number; water?: number }[] = []
  const v = data.layout.volcano
  out.push({ x: v.x, z: v.z, weight: 1 })
  if (data.monument) out.push({ x: data.monument.x, z: data.monument.z, weight: 0.7 })
  for (const b of data.spaceBases?.slice(besideBase ? 1 : 0) ?? []) out.push({ x: b.x, z: b.z, weight: 0.7 })
  for (const l of data.inlandLakes ?? []) if (l.primary) out.push({ x: l.x, z: l.z, weight: 0.5, water: l.radius })
  return out
}

/** Smallest angle between two headings, radians. */
const turn = (a: number, b: number): number => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)))

// A wall just inside the picture from the pad can shift by several
// degrees from the chase camera. Share one curved ray profile across
// the candidate headings and measure each from its own camera position.
export function riftFraming(sampler: HeightSampler, x: number, z: number) {
  const { behind } = CHASE_STAND
  const bend = curveParam.value * Math.sqrt(Math.PI) / sampler.data.size
  const chaseEye = sampler.heightAt(x, z) + CHASE_STAND.up + behind * behind * bend
  const farReach = Math.max(arrivalFarReach.value, arrivalWallReach.value), wallAngle = arrivalWallAngle.value
  const radius = 0.5 / bend
  const rays: { d: number; c: number; s: number }[] = []
  for (let d = behind; d <= Math.min(400, farReach); d += Math.max(3, d * .04)) {
    rays.push({ d, c: Math.cos(d / radius), s: Math.sin(d / radius) })
  }
  return (heading: number, centreLimit = 7) => {
    const x0 = x + behind * Math.sin(heading), z0 = z + behind * Math.cos(heading)
    function crest(offset: number) {
      const a = heading + offset * DEG, u = -Math.sin(a), v = -Math.cos(a)
      let high = -Infinity
      for (const { d, c, s } of rays) {
        const y = sampler.heightAt(x0 + d * u, z0 + d * v)
        const slope = bend ? ((radius + y) * c - radius - chaseEye) / ((radius + y) * s) : (y - chaseEye) / d
        high = Math.max(high, slope)
      }
      return Math.atan(high) / DEG
    }
    // Keep the central ten degrees open. Require a continuous shoulder
    // across three rays in the same half of the narrowest picture.
    if (crest(0) >= centreLimit || Math.max(crest(-5), crest(5)) >= wallAngle) return 0
    let best = 0
    for (const side of [-1, 1]) {
      let a = crest(7 * side), b = crest(9 * side)
      for (let j = 11; j <= 15; j += 2) {
        const c = crest(j * side)
        best = Math.max(best, Math.min(a, b, c))
        a = b
        b = c
      }
    }
    // A little more height helps up to a point. Stop at a clear face
    // instead of looking for the tallest cliff in the world.
    return best >= 8 ? Math.min(best, 14) : 0
  }
}

/**
 * Read the ring round (x, z) and choose. `designed` is the world's own bearing for the pad.
 * `base` is every solid part of the base an arrival stands beside, if it does.
 * Not cached: `arrivalView` is the cached entry.
 */
export function readArrivalView(sampler: HeightSampler, x: number, z: number, designed: number, base?: readonly Standing[], sea = worldLavaAltitude.value, terrainHalfAngle?: number): ArrivalView {
  const data = sampler.data, size = data.size
  const eyeUp = arrivalEyeHeight.value, wallReach = arrivalWallReach.value, wallAngle = arrivalWallAngle.value
  const waterNear = arrivalWaterNear.value, farReach = Math.max(arrivalFarReach.value, wallReach)
  const cone = Math.round(arrivalViewCone.value * DEG / (TAU / ARRIVAL_RING)), baseRoom = arrivalBaseRoom.value
  const curve = curveParam.value
  // 1 / (2 R) for the radius the world is drawn at (world/curve.ts planetRadius): ground d metres off is drawn d * d * bend lower.
  const bend = curve > 0 && size > 0 ? curve * Math.sqrt(Math.PI) / size : 0
  const eye = sampler.heightAt(x, z) + eyeUp
  const discs = structureDiscs(data, !!base)
  const sights = landmarks(data, !!base)
  const ring: ArrivalBearing[] = []
  const far = new Float64Array(ARRIVAL_RING), across = new Float64Array(ARRIVAL_RING)
  const blockedSide = new Uint8Array(ARRIVAL_RING)
  const short = arrivalShortView.value
  const reach = new Float64Array(ARRIVAL_RING)
  const { behind, up } = CHASE_STAND
  const chaseEye = eye - eyeUp + up + behind * behind * bend

  for (let i = 0; i < ARRIVAL_RING; i++) {
    const heading = i * TAU / ARRIVAL_RING
    const dx = -Math.sin(heading), dz = -Math.cos(heading)
    let wall = -90, skyline = -90, wet = false, seen = 0, seenWater = 0, clear = farReach, blocked = false
    let horizon = -Infinity
    for (let d = MARCH_FROM; d <= farReach; d += Math.max(3, d * 0.06)) {
      const px = x + dx * d, pz = z + dz * d
      const ground = sampler.heightAt(px, pz)
      const liquid = lavaSurfaceAt(data.lava, px, pz, sea)
      const isWater = liquid > ground
      const top = (isWater ? liquid : ground) - d * d * bend
      const angle = Math.atan2(top - eye, d) / DEG
      // Last visible ground, even when the skyline never rises above level.
      const r = d + behind
      const slope = ((isWater ? liquid : ground) - chaseEye) / r - r * bend
      if (slope > horizon) { horizon = slope; reach[i] = r }
      if (isWater && d <= waterNear) wet = true
      if (d <= wallReach && angle > wall) {
        wall = angle
        if (d <= short && angle > wallAngle) blockedSide[i] = 1
      }
      // A long view ends where the land first rises above a shallow line from the eye.
      if (!blocked && angle > 3) { blocked = true; clear = d }
      // What the eye can see of the ground beyond the near water: anything on or above the skyline so far.
      if (d > waterNear && angle >= skyline - 0.01 && angle < 0) { seen++; if (isWater) seenWater++ }
      if (angle > skyline) skyline = angle
    }
    far[i] = clear / farReach
    across[i] = seen > 0 ? seenWater / Math.max(seen, 8) : 0
    const drives = !base || (laneDrives((u, v) => sampler.heightAt(u, v), { x, z }, -dx, -dz, waterNear)
      && (!data.fireRegions || fireExitUp(sampler, x, z, dx, dz, true) >= minFireUp))
    ring.push({ heading, wall, closed: false, waterNear: wet, drives, clearance: Infinity, coneOpen: false, openRun: 0, score: 0 })
  }

  // A canyon can frame the lane with high ground. Keep the full cone clear
  // of buildings even when the caller checks a narrower strip of terrain.
  const built = terrainHalfAngle === undefined ? null : new Uint8Array(ARRIVAL_RING)
  const landCone = terrainHalfAngle === undefined ? cone : Math.floor(terrainHalfAngle * DEG / (TAU / ARRIVAL_RING))
  // Structures: a disc raises the skyline of every bearing it stands across.
  const step = TAU / ARRIVAL_RING
  for (const disc of discs) {
    const ox = wrapDelta(x, disc.x, size), oz = wrapDelta(z, disc.z, size)
    const distance = Math.hypot(ox, oz)
    if (distance <= disc.radius || distance - disc.radius > wallReach) continue
    const edge = Math.max(1, distance - disc.radius)
    const angle = Math.atan2(disc.topY - distance * distance * bend - eye, edge) / DEG
    const towards = Math.atan2(-ox, -oz), half = Math.asin(Math.min(1, disc.radius / distance)) + step / 2
    for (let i = 0; i < ring.length; i++) {
      const b = ring[i]
      if (turn(b.heading, towards) > half) continue
      if (angle > b.wall) b.wall = angle
      if (built && angle > wallAngle) built[i] = 1
      if (angle > wallAngle) blockedSide[i] = 1
    }
  }

  for (const b of ring) b.closed = b.wall > wallAngle
  // The base an arrival stands beside: whatever its height, it is not open country. It has thousands of parts, and every brush stroke
  // asks again, so each bearing's direction is worked out once and not for every part (#1557).
  const dxs = ring.map((_, i) => -Math.sin(i * step)), dzs = ring.map((_, i) => -Math.cos(i * step))
  for (const p of base ?? []) {
    const ox = wrapDelta(x, p.x, size), oz = wrapDelta(z, p.z, size)
    if (Math.hypot(ox, oz) > wallReach) continue
    const sector = ((Math.round(Math.atan2(-ox, -oz) / step) % ARRIVAL_RING) + ARRIVAL_RING) % ARRIVAL_RING
    ring[sector].closed = true
    if (built) built[sector] = 1
    blockedSide[sector] = 1
    for (let i = 0; i < ARRIVAL_RING; i++) {
      const dx = dxs[i], dz = dzs[i]
      if (ox * dx + oz * dz > 0) ring[i].clearance = Math.min(ring[i].clearance, Math.abs(ox * dz - oz * dx))
    }
  }
  for (let i = 0; i < ARRIVAL_RING; i++) {
    let open = true
    for (let k = -cone; k <= cone && open; k++) {
      const sector = (i + k + ARRIVAL_RING) % ARRIVAL_RING
      open = built && Math.abs(k) > landCone ? !built[sector] : !ring[sector].closed
    }
    ring[i].coneOpen = open
  }
  // The width of each run of open bearings, written to every bearing in it.
  const firstClosed = ring.findIndex(b => b.closed)
  if (firstClosed < 0) for (const b of ring) b.openRun = 360
  else {
    for (let k = 1, start = -1; k <= ARRIVAL_RING; k++) {
      const i = (firstClosed + k) % ARRIVAL_RING
      if (!ring[i].closed) { if (start < 0) start = k; continue }
      if (start >= 0) for (let j = start; j < k; j++) ring[(firstClosed + j) % ARRIVAL_RING].openRun = (k - start) * 360 / ARRIVAL_RING
      start = -1
    }
  }

  const wDesigned = arrivalWeightDesigned.value, wFar = arrivalWeightFar.value, wWater = arrivalWeightWater.value
  const wLandmark = arrivalWeightLandmark.value, wRoad = arrivalWeightRoad.value
  // A landmark or the designed bearing counts fully dead ahead and not at all a sixth of a turn off.
  const ahead = (a: number, b: number) => Math.max(0, 1 - turn(a, b) / (60 * DEG))
  // A road leading away: one pass over the roads marks the bearing each nearby stretch lies on.
  const roads = new Uint8Array(ARRIVAL_RING)
  for (const r of data.roads) {
    for (let p = 0; p < r.points.length; p += 2) {
      const ox = wrapDelta(x, r.points[p].x, size), oz = wrapDelta(z, r.points[p].z, size)
      const d2 = ox * ox + oz * oz
      if (d2 < 40 * 40 || d2 > 160 * 160) continue
      roads[((Math.round(Math.atan2(-ox, -oz) / step) % ARRIVAL_RING) + ARRIVAL_RING) % ARRIVAL_RING] = 1
    }
  }
  for (let i = 0; i < ARRIVAL_RING; i++) {
    const b = ring[i]
    let landmark = 0
    for (const s of sights) {
      const ox = wrapDelta(x, s.x, size), oz = wrapDelta(z, s.z, size)
      // A lake whose shore is at the bumper is not a view of the lake.
      if (s.water !== undefined && Math.hypot(ox, oz) - s.water < waterNear) continue
      landmark = Math.max(landmark, s.weight * ahead(b.heading, Math.atan2(-ox, -oz)))
    }
    b.score = wDesigned * ahead(b.heading, designed) + wFar * far[i] + wWater * across[i] + wLandmark * landmark + wRoad * roads[i]
  }

  const nearest = ((Math.round(designed / step) % ARRIVAL_RING) + ARRIVAL_RING) % ARRIVAL_RING
  const designedClosed = ring[nearest].closed
  const pick = (ok: (b: ArrivalBearing, i: number) => boolean): number => {
    let best = -1
    // The wider open run first, then the score. Ties go to the lower index, so the answer never depends on the order of anything else.
    for (let i = 0; i < ARRIVAL_RING; i++) {
      const b = ring[i]
      if (!ok(b, i)) continue
      if (best < 0 || b.openRun > ring[best].openRun || (b.openRun === ring[best].openRun && b.score > ring[best].score + 1e-9)) best = i
    }
    return best
  }
  let tier: ArrivalView['tier'] = 1
  // The designed bearing stands wherever it is a welcome one: the world chose it for its lake or its mountain.
  const welcoming = (b: ArrivalBearing) => b.coneOpen && !b.waterNear && b.drives
  // The room asked for beside the line of sight, or a metre less than the clearest welcoming bearing has.
  const room = Math.min(baseRoom, Math.max(...ring.filter(welcoming).map(b => b.clearance)) - 1)
  const clear = (b: ArrivalBearing) => welcoming(b) && b.clearance >= room
  function subject(i: number): boolean {
    for (let k = -cone; k <= cone; k++) {
      const j = (i + k + ARRIVAL_RING) % ARRIVAL_RING
      if (across[j]) return true
    }
    const dx = dxs[i], dz = dzs[i]
    const visible = (u: number, v: number, height: number) => {
      const ox = wrapDelta(x, u, size) + behind * dx, oz = wrapDelta(z, v, size) + behind * dz
      const f = ox * dx + oz * dz
      if (f <= behind || Math.abs(ox * dz - oz * dx) > f * Math.tan(cone * step)) return false
      const r = Math.hypot(ox, oz), slope = (height - chaseEye) / r - r * bend
      for (let t = behind; t < r - 2; t += Math.max(3, t * .06)) {
        const y = sampler.heightAt(x - behind * dx + ox * t / r, z - behind * dz + oz * t / r)
        if (y > chaseEye + t * (slope + bend * t)) return false
      }
      return true
    }
    const peak = data.layout.volcano
    if (visible(peak.x, peak.z, sampler.heightAt(peak.x, peak.z))) return true
    for (const d of discs) if (visible(d.x, d.z, d.topY)) return true
    for (const road of data.roads) for (const p of road.points) {
      const r = Math.hypot(wrapDelta(x, p.x, size), wrapDelta(z, p.z, size))
      if (r >= 40 && r <= 160 && visible(p.x, p.z, sampler.heightAt(p.x, p.z) + .1)) return true
    }
    // Use the forest plan. A stand of trees counts, a single sapling does not.
    const trees = data.trees
    let seen = 0
    for (let j = 0; j < trees.length; j += 5) {
      const u = trees[j], v = trees[j + 2]
      if (wrapDelta(x, u, size) ** 2 + wrapDelta(z, v, size) ** 2 > wallReach ** 2) continue
      if (visible(u, v, trees[j + 1] + trees[j + 3] * 6) && ++seen >= 3) return true
    }
    return false
  }

  // Judge the original winner first, so a good view never turns for a higher score.
  // The central cone is the same for everyone, including a phone held upright.
  function depth(i: number) {
    const ends = []
    for (let k = -cone; k <= cone; k++) ends.push(reach[(i + k + ARRIVAL_RING) % ARRIVAL_RING])
    return ends.sort((a, b) => a - b)
  }
  // Ring rays fan out from the pad. Confirm a crest from the actual chase eye,
  // where even a few metres of parallax can reveal a view beside it. Check both
  // shapes at the standard 80 degree vertical lens, regardless of the visitor's device.
  function screenDepth(heading: number, portrait: boolean) {
    const x0 = x + behind * Math.sin(heading), z0 = z + behind * Math.cos(heading)
    const half = Math.tan(40 * DEG) * (portrait ? 390 / 844 : 16 / 9)
    const ends = []
    // Use the finer survey spacing for the one decision that can turn a good view.
    const n = portrait ? 16 : 8
    for (let column = -n; column <= n; column++) {
      const a = heading + Math.atan(column / n * half)
      const u = -Math.sin(a), v = -Math.cos(a)
      let high = -Infinity, end = 0
      for (let r = 2; r <= farReach; r += portrait ? Math.max(1, r * .018) : Math.max(2, r * .04)) {
        const y = sampler.heightAt(x0 + r * u, z0 + r * v)
        const slope = (y - chaseEye) / r - r * bend
        if (slope > high) { high = slope; end = r }
      }
      ends.push(end)
    }
    // Three quarters of the narrow view must end nearby. Preserve the median in widescreen.
    return ends.sort((a, b) => a - b)[portrait ? 24 : 8]
  }
  let kept = clear(ring[nearest])
  let chosen = kept ? nearest : pick(clear)
  const original = chosen < 0 || kept ? designed : ring[chosen].heading
  if (chosen >= 0 && depth(chosen)[Math.floor(1.5 * cone)] <= short && screenDepth(original, true) <= short && !subject(chosen)) {
    const before = screenDepth(original, false)
    // A valley framed by distant hills is a last choice. Keep the centre open and the
    // whole cone clear of buildings and close walls. Always keep a dry, drivable exit.
    const valleys = ring.map((b, i) => {
      if (b.waterNear || !b.drives || reach[i] <= short) return false
      const middle = depth(i)
      if (middle[Math.ceil(cone / 2)] <= short) return false
      for (let k = -cone; k <= cone; k++) {
        const j = (i + k + ARRIVAL_RING) % ARRIVAL_RING
        if (blockedSide[j] || (Math.abs(k) <= cone / 2 && ring[j].closed)) return false
      }
      b.score += wFar * (1 - short / middle[cone])
      return true
    })
    // Only trace widescreen rays for the best remaining candidate.
    while (valleys.includes(true)) {
      const wide = ring.some((b, i) => valleys[i] && b.coneOpen)
      const open = (b: ArrivalBearing, i: number) => valleys[i] && (!wide || b.coneOpen)
      const space = Math.min(baseRoom, Math.max(...ring.filter(open).map(b => b.clearance)) - 1)
      const better = pick((b, i) => open(b, i) && b.clearance >= space)
      if (screenDepth(ring[better].heading, false) < before) {
        valleys[better] = false
        continue
      }
      chosen = better
      kept = false
      if (!wide) tier = 3
      break
    }
  }

  if (chosen < 0 && base && data.fireRegions) {
    tier = 3
    chosen = pick(b => !b.closed && !b.waterNear && b.drives)
    // Where no bearing has room to spare, keep the gentlest open lane.
    // Use the actual bearing here. Even a few degrees can catch the road cut.
    if (chosen < 0) {
      let best = -1
      for (const [i, b] of ring.entries()) {
        if (b.closed || b.waterNear) continue
        const up = fireExitUp(sampler, x, z, dxs[i], dzs[i], false)
        if (up > best) { best = up; chosen = i }
      }
    }
  }
  if (chosen < 0) { tier = 2; chosen = pick(b => b.coneOpen && !b.waterNear) }
  if (chosen < 0) chosen = pick(b => b.coneOpen)
  if (chosen < 0) { tier = 3; chosen = pick(b => !b.closed) }
  const hemmed = chosen < 0
  if (hemmed) tier = 4

  // Where the designed bearing wins, keep it exactly: the pad sits as it always has.
  let heading = hemmed || (chosen === nearest && !(base && data.fireRegions && tier === 3)) ? designed : ring[chosen].heading

  // Face the first bowl through an open, dry route. Never turn the
  // starting grid into a wall or a base to advertise a raceway.
  const gate = data.mireCourse?.entrance
  const bowl = gate ?? data.mireCourse?.tracks[0]
  if (bowl && !hemmed) {
    const dx = wrapDelta(x, bowl.x, size), dz = wrapDelta(z, bowl.z, size)
    const solids = data.spaceBases?.[0] ? spaceBaseSteerSolids(data.spaceBases[0]) : []
    const obstructed = (u: number, v: number) => solids.some(p => {
      const a = wrapDelta(x, p.x, size), b = wrapDelta(z, p.z, size)
      const along = a*u + b*v
      return along > 0 && along < waterNear + p.r && Math.abs(a*v - b*u) < p.r + 2
    })
    // Give both stones room beside the car. Test the actual departure
    // lane on each side of the gate, keeping the original route as fallback.
    let best = 0
    if (gate) {
      const aligned = ring.findIndex((_, i) => gate.dx * dxs[i] + gate.dz * dzs[i] > .999)
      for (const side of [-1, 1]) {
        const bearing = ring[(aligned + side * 2 + ARRIVAL_RING) % ARRIVAL_RING]
        if (aligned < 0 || !bearing.drives || bearing.waterNear) continue
        // Twelve degrees on the pad is about eleven from the chase camera.
        const u = gate.dx * .9781476007338057 + side * gate.dz * .20791169081775934
        const v = gate.dz * .9781476007338057 - side * gate.dx * .20791169081775934
        if (obstructed(u, v)) continue
        if (!laneDrives((a,b) => sampler.heightAt(a,b), {x,z}, -u,-v, waterNear)) continue
        const score = 1 + Math.min(30, bearing.clearance) + (bearing.coneOpen ? 10 : 0)
        if (score <= best) continue
        heading = (ring[aligned].heading + side * 12 * DEG + TAU) % TAU
        kept = heading === designed
        tier = bearing.coneOpen ? 1 : 3
        best = score
      }
    }
    if (!best) for (const [i, b] of ring.entries()) {
      if (b.waterNear || !b.drives || b.clearance < Math.min(room, 5)) continue
      // A rise beyond the gate can close the skyline. Only the surveyed
      // line with two clear tips can take that bearing. Check solids below.
      if (b.closed && (!gate || gate.dx * dxs[i] + gate.dz * dzs[i] < .999)) continue
      const ahead = dx * dxs[i] + dz * dzs[i]
      if (ahead <= best) continue
      // Check the physical width of the way out. A building's centre
      // alone says little about the gap between two columns.
      if (obstructed(dxs[i], dzs[i])) continue
      heading = b.heading
      kept = heading === designed
      tier = b.coneOpen ? 1 : 3
      best = ahead
    }
  }

  // Room links and worlds without a canyon start use the shared pad.
  // The worker passes terrainHalfAngle when checking a canyon lane,
  // where riftLanding already ranks the walls and reserves the exit.
  if (!hemmed && base && terrainHalfAngle === undefined && hasMarsOceans(data.settings) && !data.shaped && !data.built?.length) {
    const framing = riftFraming(sampler, x, z)
    if (!framing(heading)) {
      let best = 0
      for (const [i, b] of ring.entries()) {
        if (b.closed || b.waterNear || !b.drives || b.clearance < baseRoom) continue
        // Keep the whole cone clear of buildings and nearby walls.
        let blocked = false
        for (let k = -cone; k <= cone; k++) {
          if (blockedSide[(i + k + ARRIVAL_RING) % ARRIVAL_RING]) { blocked = true; break }
        }
        if (blocked) continue
        const score = framing(b.heading)
        if (score <= best) continue
        // Keep the tested lane even when it shares a sector with the
        // designed bearing. A few degrees can put a wheel on a bank.
        heading = b.heading
        kept = heading === designed
        tier = b.coneOpen ? 1 : 3
        best = score
        if (best === 14) break
      }
    }
  }

  return { heading, designed, designedClosed, kept, closed: hemmed && designedClosed, hemmed, tier, ring }
}

/**
 * Whether a landing beside a base has a side worth facing: a view cone with no part of the base, no wall and no water
 * near, and a way to drive off. Asked while the ground is still being shaped, which every player's machine must shape
 * alike, so it reads the shipped settings and never a slider. It looks at ground, base and liquid only. A monument, an
 * arch or a cave can still close a bearing afterwards, when `readArrivalView` picks the way you face.
 */
export function opensOnCountry(
  height: (x: number, z: number) => number, wet: (x: number, z: number) => boolean,
  at: { x: number; z: number }, base: readonly Standing[], size: number,
): boolean {
  const step = TAU / ARRIVAL_RING, cone = Math.round(arrivalViewCone.def.default * DEG / step), reach = arrivalWallReach.def.default
  const bend = curveParam.def.default * Math.sqrt(Math.PI) / size
  const eye = height(at.x, at.z) + arrivalEyeHeight.def.default, steep = Math.tan(arrivalWallAngle.def.default * DEG)
  const shut = new Uint8Array(ARRIVAL_RING), index = (i: number) => (i % ARRIVAL_RING + ARRIVAL_RING) % ARRIVAL_RING
  for (const p of base) if (Math.hypot(p.x - at.x, p.z - at.z) <= reach) shut[index(Math.round(Math.atan2(at.x - p.x, at.z - p.z) / step))] = 1
  for (let i = 0; i < ARRIVAL_RING; i++) {
    const dx = -Math.sin(i * step), dz = -Math.cos(i * step)
    for (let d = MARCH_FROM; d <= reach && !shut[i]; d += Math.max(3, d * 0.06)) {
      if (height(at.x + dx * d, at.z + dz * d) - d * d * bend - eye > d * steep) shut[i] = 1
    }
  }
  return shut.some((_, i) => {
    for (let k = -cone; k <= cone; k++) if (shut[index(i + k)]) return false
    const dx = -Math.sin(i * step), dz = -Math.cos(i * step)
    for (let d = MARCH_FROM; d <= arrivalWaterNear.def.default; d += 3) if (wet(at.x + dx * d, at.z + dz * d)) return false
    return laneDrives(height, at, -dx, -dz, arrivalWaterNear.def.default)
  })
}

// A road cut can run right past the end of the apron. Keep the road
// intact and face a way out with room to turn either side of the buggy.
const minFireUp = 1 / Math.sqrt(1 + FIRE_MAX_GRADE * FIRE_MAX_GRADE) - 1e-6
function fireExitUp(s: HeightSampler, x: number, z: number, dx: number, dz: number, spare: boolean) {
  const up = { x: 0, y: 1, z: 0 }
  let lowest = 1
  // Half a sector of steering margin on each side of the 30 degree exit.
  for (let d = FIRE_TURN_RADIUS; d <= FIRE_RUNOUT; d += spare ? 2 : 1) {
    const width = spare ? d * .36 : Math.min(d * (2 - Math.sqrt(3)), Math.sqrt(FIRE_RUNOUT * FIRE_RUNOUT - d * d))
    for (let side = -width; side <= width; side++) {
      lowest = Math.min(lowest, s.normalAt(x + d * dx - side * dz, z + d * dz + side * dx, up).y)
      if (spare && lowest < minFireUp) return lowest
    }
  }
  return lowest
}

/** The ring's bearing nearest a heading. */
export function bearingAt(view: ArrivalView, heading: number): ArrivalBearing {
  const n = view.ring.length
  return view.ring[((Math.round(heading / (TAU / n)) % n) + n) % n]
}

/**
 * How high the ground's skyline stands along one heading from an eye at (x, eyeY, z), degrees
 * above the eye line, out to the wall reach: a question of a place and a direction, for a start
 * that is not on a pad (a `?meet=` start weighing what stands behind its animal). Above
 * `arrival.wallAngle` is what #1104 calls closed. Ground only, as the planet's bend draws it.
 */
export function skylineAlong(sampler: HeightSampler, x: number, eyeY: number, z: number, heading: number, from = MARCH_FROM): number {
  const size = sampler.data.size, reach = arrivalWallReach.value
  const curve = curveParam.value
  const bend = curve > 0 && size > 0 ? curve * Math.sqrt(Math.PI) / size : 0
  const dx = -Math.sin(heading), dz = -Math.cos(heading)
  let wall = -90
  for (let d = Math.max(1, from); d <= reach; d += Math.max(3, d * 0.06)) {
    const angle = Math.atan2(sampler.heightAt(x + dx * d, z + dz * d) - d * d * bend - eyeY, d) / DEG
    if (angle > wall) wall = angle
  }
  return wall
}

const cache = new WeakMap<TerrainData, Map<string, ArrivalView>>()

/** The arrival view for a pad at (x, z) whose designed bearing is `designed`, cached per world. `base` belongs to the world too. */
export function arrivalView(sampler: HeightSampler, x: number, z: number, designed: number, base?: readonly Standing[]): ArrivalView {
  let key = `${x},${z},${designed},${curveParam.value}`
  for (const p of TUNABLES) key += `,${p.value}`
  let views = cache.get(sampler.data)
  if (!views) cache.set(sampler.data, views = new Map())
  let view = views.get(key)
  if (!view) {
    // A slider being dragged makes a new key each step: keep only the latest few.
    if (views.size > 8) views.clear()
    views.set(key, view = readArrivalView(sampler, x, z, designed, base))
  }
  return view
}

/** The heading a fresh arrival faces at a pad: the designed bearing unless welcome is on and finds a better one. */
export function welcomeHeading(sampler: HeightSampler, x: number, z: number, designed: number): number {
  if (!arrivalWelcome.value || !Number.isFinite(designed)) return designed
  return arrivalView(sampler, x, z, designed).heading
}
