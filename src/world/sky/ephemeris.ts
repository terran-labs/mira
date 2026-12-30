import { orbitalPaths, planetSolarHour, solarDeclination, trojanPaths, type OrbitBody } from '../../ui/galaxy/Galaxy'
import { ORDINARY_BODY, PLANETS } from '../planets'
import { sunDirection, type Vec3 } from './skyMath'
import { SUN_DISC_COS } from './marsSky'
import { parentDirection } from './parentSky'
import { defineParam } from '../../../shared/params'
import { lobbyResonantOrbits, skyNeighbourWorlds } from '../../../shared/previewParams'
import { planetDayLength, seasonOrbitTime, seasonsOn, SUMMER_DECLINATION, sunPath } from './dayCycle'

export const MAX_CELESTIAL_BODIES = 8
export const celestialScale = defineParam({ id: 'sky.celestialScale', label: 'Celestial disk scale',
  group: 'Sky', scope: 'client', default: 0.11, min: 0.025, max: 0.25, step: 0.005 })
/**
 * Deterministic solar-eclipse transit preview (issue #1596): 0 is OFF (normal ephemeris, default).
 * Values in (0, 1] guide the world's primary occulting body along a geometric transit chord
 * across the live Sun: ~0.29 partial (~50%), 0.50 centered totality, ~0.55 diamond ring, 1.0 clear.
 */
export const skyEclipsePreview = defineParam({
  id: 'sky.eclipsePreview',
  label: 'Solar eclipse transit preview (0 off, 0.5 totality)',
  group: 'Sky',
  scope: 'client',
  default: 0,
  min: 0,
  max: 1,
  step: 0.001,
})
/** Drawn angular radius of the default Sun disc in AlienSkyMesh.ts (radians). */
export const SUN_ANGULAR_RADIUS = Math.acos(SUN_DISC_COS)
/** Minimum occulter radius multiplier over the Sun disc during sky.eclipsePreview transits so totality covers the disc cleanly. */
export const ECLIPSE_PREVIEW_MIN_RATIO = 1.18
/** Half-span of the preview transit chord in multiples of (sunRadius + bodyRadius). */
export const ECLIPSE_PREVIEW_SPAN_FACTOR = 1.25

/** Drawn angular radius of the Sun disc from AlienSkyMesh's sunDisc.x cosine (radians). */
export function sunAngularRadius(sunDiscCos: number = SUN_DISC_COS): number {
  if (!Number.isFinite(sunDiscCos)) return SUN_ANGULAR_RADIUS
  return Math.acos(Math.min(1, Math.max(-1, sunDiscCos)))
}

/** Numerically stable angular separation (radians) between two 3D sky directions. */
export function angularSeparation(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const al = Math.hypot(a[0], a[1], a[2]), bl = Math.hypot(b[0], b[1], b[2])
  if (!(al > 1e-12) || !(bl > 1e-12) || !Number.isFinite(al + bl)) return Math.PI
  const invA = 1 / al, invB = 1 / bl
  const dx = a[0] * invA - b[0] * invB
  const dy = a[1] * invA - b[1] * invB
  const dz = a[2] * invA - b[2] * invB
  const chord = Math.sqrt(dx * dx + dy * dy + dz * dz)
  return 2 * Math.asin(Math.min(1, chord * 0.5))
}

/**
 * Exact geometric circle-circle solar occultation fraction in [0, 1]: area of intersection of
 * the Sun disc (angular radius `rSun`) and an occulting body disc (`rBody`) separated by
 * `separation` radians, divided by the Sun disc area (pi * rSun^2).
 *
 * Returns exact 0 on miss/tangency, exact 1 on total cover (d <= rBody - rSun),
 * exact (rBody / rSun)^2 on annular/interior transit (d <= rSun - rBody), and exact
 * lens overlap for partial eclipses.
 */
export function circleCircleOverlapFraction(separation: number, rSun: number, rBody: number): number {
  if (!(rSun > 0) || !(rBody > 0) || !Number.isFinite(separation + rSun + rBody)) return 0
  const d = Math.max(0, separation)
  if (d >= rSun + rBody) return 0
  if (d <= rBody - rSun) return 1
  if (d <= rSun - rBody) return Math.min(1, (rBody * rBody) / (rSun * rSun))
  const r1Sq = rSun * rSun
  const r2Sq = rBody * rBody
  const dSq = d * d
  const c1 = Math.min(1, Math.max(-1, (dSq + r1Sq - r2Sq) / (2 * d * rSun)))
  const c2 = Math.min(1, Math.max(-1, (dSq + r2Sq - r1Sq) / (2 * d * rBody)))
  const lens = Math.max(0, (-d + rSun + rBody) * (d + rSun - rBody) * (d - rSun + rBody) * (d + rSun + rBody))
  const area = r1Sq * Math.acos(c1) + r2Sq * Math.acos(c2) - 0.5 * Math.sqrt(lens)
  return Math.min(1, Math.max(0, area / (Math.PI * r1Sq)))
}

export interface EclipseBodyInput {
  readonly id?: string
  readonly direction: Readonly<Vec3>
  readonly radius: number
  readonly kind?: CelestialKind
  readonly phase?: number
  readonly inFrontOfSun?: boolean
}

export interface SolarEclipseState {
  /** Peak geometric occultation fraction in [0, 1]. Strictly 0 when no body overlaps the Sun. */
  fraction: number
  /** Drawn angular radius (radians) of the primary occulting body, or 0 when fraction === 0. */
  occulterRadius: number
  /** Angular center-to-center separation (radians) between the Sun and primary occulter. */
  separation: number
  /** Sun angular radius (radians) used for the overlap computation. */
  sunRadius: number
  /** True when the primary occulter completely covers the Sun disc. */
  total: boolean
  /** True when the primary occulter lies completely inside the Sun disc (annular/transit). */
  annular: boolean
  /** ID of the primary occulting body, if any. */
  bodyId?: string
  /** Kind of the primary occulting body, if any. */
  kind?: CelestialKind
}

export function createSolarEclipseState(): SolarEclipseState {
  return {
    fraction: 0,
    occulterRadius: 0,
    separation: Infinity,
    sunRadius: SUN_ANGULAR_RADIUS,
    total: false,
    annular: false,
    bodyId: undefined,
    kind: undefined,
  }
}

/**
 * Compute exact geometric solar occultation from the drawn Sun direction, drawn Sun angular
 * radius, and the sky's celestial bodies. Bodies behind the Sun (superior conjunction:
 * `inFrontOfSun === false`, or illuminated full-face `phase > 0.5` when flag is omitted)
 * are ignored so they never trigger false eclipses.
 */
export function solarOccultation(
  sun: Readonly<Vec3>,
  bodies: readonly EclipseBodyInput[],
  sunRadius: number = SUN_ANGULAR_RADIUS,
  out: SolarEclipseState = createSolarEclipseState(),
): SolarEclipseState {
  const rSun = Number.isFinite(sunRadius) && sunRadius > 0 ? sunRadius : SUN_ANGULAR_RADIUS
  out.fraction = 0
  out.occulterRadius = 0
  out.separation = Infinity
  out.sunRadius = rSun
  out.total = false
  out.annular = false
  out.bodyId = undefined
  out.kind = undefined
  if (!bodies.length) return out

  for (let i = 0; i < bodies.length; i++) {
    const body = bodies[i]
    if (!body || !(body.radius > 0)) continue
    if (body.inFrontOfSun === false) continue
    if (body.inFrontOfSun === undefined && body.phase !== undefined && body.phase > 0.5) continue
    const d = angularSeparation(sun, body.direction)
    if (d >= rSun + body.radius) continue
    const frac = circleCircleOverlapFraction(d, rSun, body.radius)
    if (frac > out.fraction || (frac === out.fraction && frac > 0 && d < out.separation)) {
      out.fraction = frac
      out.occulterRadius = body.radius
      out.separation = d
      out.total = d <= body.radius - rSun
      out.annular = body.radius < rSun && d <= rSun - body.radius
      out.bodyId = body.id
      out.kind = body.kind
    }
  }
  return out
}
/** Keep the parent prominent from its moon, per the art guide. Each disk
 * still follows its own angular size as the surface observer moves. */
const PARENT_MAGNIFICATION = 1.9
/**
 * Orbital Sky Phase 2 (issue 387, sky.neighbourWorlds). A world also sees the planets on the
 * lanes next to its own, nearest lanes first. A world's sky holds only real bodies: the Sun, its
 * own moon or parent, its neighbours, and the small moons its recipe declares (#284: no world
 * gains a moon it does not have). The lobby's orbits are a miniature, so a neighbour's true disc
 * would be a point: it is enlarged, and held between a least and a most, so each reads as a
 * small lit disc with a phase and never rivals a moon.
 */
export const NEIGHBOUR_WORLDS_MOST = 4
export const NEIGHBOUR_MAGNIFICATION = 2.6
/** A neighbour planet's drawn radius, radians at sky.celestialScale's default: least and most. */
export const NEIGHBOUR_RADIUS = [0.0045, 0.02] as const
/** A small moon's drawn radius, radians at the default scale: the first and the second. */
export const MOONLET_RADIUS = [0.021, 0.012] as const
/** What a body in the sky is: a world's own moon, the planet it circles, a neighbour planet, or a small moon with no world of its own. */
/** A Trojan companion's drawn radius, radians at the default scale: the one ahead and the one behind. Smaller than any moon. */
export const TROJAN_RADIUS = [0.0085, 0.0068] as const
export type CelestialKind = 'moon' | 'parent' | 'neighbour' | 'moonlet' | 'trojan'
const hash01 = (text: string, salt: number) => {
  let h = 2166136261 ^ salt
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  h ^= h >>> 15; h = Math.imul(h, 2246822519); h ^= h >>> 13
  return (h >>> 0) / 4294967296
}
/** A recipe's own count of small moons, where it states one (PlanetBody.moonlets). */
const statedMoonlets = (id: string): number | undefined => PLANETS.find(p => p.id === id)?.body?.moonlets
/**
 * How many small moons a world has: exactly the count its recipe declares, none otherwise. The
 * owner, 16 December 2026 (#284): the only bodies in a sky are the other planets, moons and the
 * Sun in their correct positions, so a world never gains a moon its recipe does not declare.
 */
export const moonletCount = (id: string) => Math.min(statedMoonlets(id) ?? 0, CAPTURED_MOONLETS.length)
/**
 * Captured moonlets (a recipe that states its count, issue 449): close and quick. The inner one
 * circles in under a third of the world's day at 2.8 radii, so it crosses the sky more than once
 * a day; the outer takes a day and a quarter at 6.9 radii and hangs for days. In world days and radii.
 */
export const CAPTURED_MOONLETS: readonly { month: number; reach: number }[] = [{ month: 0.32, reach: 2.8 }, { month: 1.26, reach: 6.9 }]
type Body = OrbitBody & { color: number }
export function celestialSystem(bodies: readonly Body[]) {
  const paths = orbitalPaths(bodies)
  const indexById = new Map<string, number>()
  for (let i = 0; i < bodies.length; i++) {
    const id = bodies[i].id
    if (id !== undefined && !indexById.has(id)) indexById.set(id, i)
  }
  const neighbors: number[][] = new Array(paths.length)
  for (let idx = 0; idx < paths.length; idx++) {
    const obs = paths[idx], list: number[] = []
    for (let i = 0; i < paths.length && list.length < MAX_CELESTIAL_BODIES; i++) {
      if (paths[i].parent === idx || obs.parent === i) list.push(i)
    }
    neighbors[idx] = list
  }
  // With sky.neighbourWorlds: the same, then the planets on the nearest lanes. A moon looks out
  // from its planet's lane. Never the observer itself, and never a moon of another world.
  const proximate: number[][] = new Array(paths.length)
  for (let idx = 0; idx < paths.length; idx++) {
    const list = neighbors[idx].slice(), obs = paths[idx]
    const home = obs.parent === undefined ? obs.orbit : paths[obs.parent].orbit
    const others: number[] = []
    for (let i = 0; i < paths.length; i++) if (i !== idx && paths[i].parent === undefined && obs.parent !== i) others.push(i)
    others.sort((a, b) => Math.abs(paths[a].orbit - home) - Math.abs(paths[b].orbit - home) || a - b)
    for (let k = 0; k < others.length && k < NEIGHBOUR_WORLDS_MOST && list.length < MAX_CELESTIAL_BODIES; k++) list.push(others[k])
    proximate[idx] = list
  }
  // Trojan companions (issue 421, lobby.resonantOrbits): a planet sees its own two, 60 degrees either side of the Sun.
  return { bodies, paths, indexById, neighbors, proximate, trojans: trojanPaths(bodies), resonant: lobbyResonantOrbits.value }
}
let system: ReturnType<typeof celestialSystem> | undefined
let systemBodies: readonly Body[] | undefined
let landed: string | undefined
let landedPrefix: string | undefined
export function enterCelestialSystem(bodies: readonly Body[], id: string) {
  system = celestialSystem(bodies)
  systemBodies = bodies
  landed = id
  landedPrefix = id.split('~')[0]
}

const _offset: Vec3 = [0, 0, 0]

function projectAt(
  model: ReturnType<typeof celestialSystem>,
  index: number,
  position: readonly [number, number, number],
  time: number,
  hour: number,
  latitude: number,
  azimuth: number,
  orbitTime = time,
  /** The observer's longitude, radians: given, a moon's planet stands still in its sky (parentSky.ts). */
  longitude?: number,
  /** Every other planet and moon, drawn by the sky or not (surfaceWorlds). */
  everyWorld = false,
  /** Whether that world's sky has its neighbour planets: this world's own setting, or another's for a view of it from here (the arch). */
  wide = skyNeighbourWorlds.value > 0,
) {
  const observer = model.paths[index]
  const sunDistance = Math.hypot(position[0], position[1], position[2])
  const spin = spinForSolarHour(position, hour)
  const scale = celestialScale.value
  const out: { id: string | undefined; direction: Vec3; radius: number; orbitalRadius: number; parent: boolean; kind?: CelestialKind; light: Vec3; phase: number; color: number; spin?: number; inFrontOfSun?: boolean }[] = []
  const related = everyWorld ? undefined : (wide ? model.proximate : undefined)?.[index] ?? model.neighbors?.[index]
  const count = related ? related.length : model.paths.length
  // The sky draws at most MAX_CELESTIAL_BODIES; a chart of every world (surfaceWorlds) is not capped.
  const most = everyWorld ? Infinity : MAX_CELESTIAL_BODIES
  for (let k = 0; k < count && out.length < most; k++) {
    const i = related ? related[k] : k
    const path = model.paths[i]
    if (everyWorld ? i === index : !related && path.parent !== index && observer.parent !== i) continue
    const at = path.positionAt(time, orbitTime)
    const ox = position[0] - at[0], oy = position[1] - at[1], oz = position[2] - at[2]
    _offset[0] = ox; _offset[1] = oy; _offset[2] = oz
    const centerDistance = Math.sqrt(ox * ox + oy * oy + oz * oz)
    const direction = longitude !== undefined && observer.parent === i
      ? parentDirection(longitude, latitude, azimuth)
      : sunDirection(planetSolarHour(_offset, spin), latitude, azimuth, undefined, solarDeclination(_offset))
    // Move the eye from the planet centre onto the surface directly below the observer.
    direction[1] -= observer.radius / centerDistance
    const length = Math.sqrt(direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2])
    const invLength = 1 / length
    direction[0] *= invLength; direction[1] *= invLength; direction[2] *= invLength
    const orbitalRadius = Math.asin(Math.min(1, path.radius / (length * centerDistance)))
    const parent = observer.parent === i
    const own = parent || path.parent === index
    const kind: CelestialKind = parent ? 'parent' : own ? 'moon' : 'neighbour'
    const least = NEIGHBOUR_RADIUS[0] * scale / celestialScale.def.default, most = NEIGHBOUR_RADIUS[1] * scale / celestialScale.def.default
    const radius = own ? orbitalRadius * scale * (parent ? PARENT_MAGNIFICATION : 1) : Math.min(most, Math.max(least, orbitalRadius * scale * NEIGHBOUR_MAGNIFICATION))
    const light = sunDirection(planetSolarHour(at, spin), latitude, azimuth, undefined, solarDeclination(at))
    const phase = (1 - (direction[0] * light[0] + direction[1] * light[1] + direction[2] * light[2])) * 0.5
    const bodyId = model.bodies[i].id
    const bodyBase = bodyId ? bodyId.split('~')[0] : 'moon'
    const bodyDay = Math.max(30, planetDayLength(bodyBase))
    const bodySpin = ((time % bodyDay) / bodyDay) * Math.PI * 2 + hash01(bodyBase, 53) * Math.PI * 2
    out.push({ id: bodyId, direction, radius, orbitalRadius, parent, kind, light, phase, color: model.bodies[i].color, spin: bodySpin, inFrontOfSun: centerDistance < sunDistance })
  }
  // Its Trojan companions: on its own orbit a sixth of a turn ahead and behind, so each stands
  // 60 degrees from the Sun in its sky, lit from the side. They are where the lobby draws them.
  for (const trojan of model.trojans ?? []) {
    if (trojan.parent !== index || out.length >= most) continue
    const at = trojan.positionAt(time)
    const ox = position[0] - at[0], oy = position[1] - at[1], oz = position[2] - at[2]
    _offset[0] = ox; _offset[1] = oy; _offset[2] = oz
    const centerDistance = Math.sqrt(ox * ox + oy * oy + oz * oz)
    const direction = sunDirection(planetSolarHour(_offset, spin), latitude, azimuth, undefined, solarDeclination(_offset))
    direction[1] -= observer.radius / centerDistance
    const invLength = 1 / Math.sqrt(direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2])
    direction[0] *= invLength; direction[1] *= invLength; direction[2] *= invLength
    const radius = TROJAN_RADIUS[trojan.lead > 0 ? 0 : 1] * scale / celestialScale.def.default
    const light = sunDirection(planetSolarHour(at, spin), latitude, azimuth, undefined, solarDeclination(at))
    const phase = (1 - (direction[0] * light[0] + direction[1] * light[1] + direction[2] * light[2])) * 0.5
    out.push({ id: `${model.bodies[index].id}:trojan${trojan.lead > 0 ? 'L4' : 'L5'}`, direction, radius, orbitalRadius: Math.asin(Math.min(1, trojan.radius / centerDistance)), parent: false, kind: 'trojan', light, phase, color: 0x9a938b, spin: (time * 0.015) % (Math.PI * 2), inFrontOfSun: centerDistance < sunDistance })
  }
  // Declared small moons (a recipe's moonlets, Ares's two captured moons): they circle the world
  // in the lobby's own space, so their place and phase follow the same sun as everything else.
  const id = model.bodies[index].id
  if (wide && id !== undefined && observer.parent === undefined && !model.paths.some(p => p.parent === index)) {
    const base = id.split('~')[0], day = planetDayLength(base)
    for (let k = 0, n = moonletCount(base); k < n && out.length < most; k++) {
      // Close and quick, both running the way the world turns, tilted off its equator.
      const captured = CAPTURED_MOONLETS[k]
      const month = day * captured.month
      const turn = hash01(base, 23 + k) * Math.PI * 2 + (time % month) * 2 * Math.PI / month
      const tilt = (0.12 + 0.3 * hash01(base, 31 + k)) * (hash01(base, 37 + k) > 0.5 ? 1 : -1)
      const reach = observer.radius * captured.reach
      const at: [number, number, number] = [position[0] + Math.cos(turn) * reach, position[1] + Math.sin(turn) * Math.sin(tilt) * reach, position[2] + Math.sin(turn) * Math.cos(tilt) * reach]
      const ox = position[0] - at[0], oy = position[1] - at[1], oz = position[2] - at[2]
      _offset[0] = ox; _offset[1] = oy; _offset[2] = oz
      const centerDistance = Math.sqrt(ox * ox + oy * oy + oz * oz)
      const direction = sunDirection(planetSolarHour(_offset, spin), latitude, azimuth, undefined, solarDeclination(_offset))
      direction[1] -= observer.radius / centerDistance
      const invLength = 1 / Math.sqrt(direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2])
      direction[0] *= invLength; direction[1] *= invLength; direction[2] *= invLength
      const radius = MOONLET_RADIUS[k % MOONLET_RADIUS.length] * (0.85 + 0.3 * hash01(base, 41 + k)) * scale / celestialScale.def.default
      const light = sunDirection(planetSolarHour(at, spin), latitude, azimuth, undefined, solarDeclination(at))
      const phase = (1 - (direction[0] * light[0] + direction[1] * light[1] + direction[2] * light[2])) * 0.5
      out.push({ id: `${id}:moonlet${k + 1}`, direction, radius, orbitalRadius: radius / scale, parent: false, kind: 'moonlet', light, phase, color: 0xa9a7a2, spin: turn, inFrontOfSun: centerDistance < sunDistance })
    }
  }
  return out
}

/** Rotate a lobby vector into the observer's east, up, north frame with the
 * same meridian and axial tilt used for the sun. Galaxy measures incoming light. */
export function projectCelestials(model: ReturnType<typeof celestialSystem>, id: string, time: number, hour: number, latitude: number, azimuth: number) {
  const index = model.indexById?.get(id) ?? model.bodies.findIndex(b => b.id === id)
  const observer = model.paths[index]
  if (!observer) return []
  return projectAt(model, index, observer.positionAt(time), time, hour, latitude, azimuth)
}
export function spinForSolarHour(position: readonly [number, number, number], hour: number) {
  return (planetSolarHour(position, 0) - hour) * Math.PI / 12
}
/** The sky over one spot: `hour` is its local solar hour, `longitude` (radians) where it is on the world. */
export function surfaceSky(recipe: string, time: number, hour: number, latitude: number, azimuth: number, sun: Vec3, longitude = 0, neighbours = skyNeighbourWorlds.value > 0) {
  return surfaceBodies(recipe, time, hour, latitude, azimuth, sun, longitude, false, neighbours)
}
/**
 * Every other planet and moon of the system as it stands over a world's surface, whether the sky
 * draws it or not, with the same Trojans and small moons surfaceSky gives (#1089: the whales'
 * sky floor charts worlds no eye sees). Same clock, season and frame as surfaceSky, so a body
 * both return has the same direction in both; `radius` is only meaningful for bodies the sky draws.
 */
export function surfaceWorlds(recipe: string, time: number, hour: number, latitude: number, azimuth: number, sun: Vec3, longitude = 0) {
  return surfaceBodies(recipe, time, hour, latitude, azimuth, sun, longitude, true)
}
function surfaceBodies(recipe: string, time: number, hour: number, latitude: number, azimuth: number, sun: Vec3, longitude: number, everyWorld: boolean, neighbours = skyNeighbourWorlds.value > 0) {
  // The chain moves the planets: a system made under the other setting is made again.
  if (system && system.resonant !== lobbyResonantOrbits.value) system = celestialSystem(systemBodies ?? system.bodies)
  system ??= celestialSystem(PLANETS.map(p => ({ ...(p.body ?? ORDINARY_BODY), id: p.id, color: p.swatch[0] })))
  const id = landedPrefix === recipe && landed ? landed : recipe
  const index = system.indexById.get(id) ?? -1
  const path = index >= 0 ? system.paths[index] : undefined
  if (!path) {
    sunDirection(hour, latitude, azimuth, sun, seasonsOn() ? 0 : SUMMER_DECLINATION)
    return []
  }
  // The planets stand where the world's season puts them (dayCycle.ts, seasonOrbitTime: mild
  // summer +17° declination with seasons off, #1335); the moons' months run on the room clock.
  // A moon's season is its planet's: its own month would rock the sun by the parallax of its orbit.
  const seasonal = sunPath(system.paths, path)
  const orbitTime = seasonOrbitTime(time, seasonal, recipe)
  const position = path.positionAt(time, orbitTime)
  sunDirection(hour, latitude, azimuth, sun, seasonsOn() ? solarDeclination(seasonal.positionAt(orbitTime)) : SUMMER_DECLINATION)
  const bodies = projectAt(system, index, position, time, hour, latitude, azimuth, orbitTime, longitude, everyWorld, neighbours)
  if (!everyWorld && skyEclipsePreview.value > 0) {
    applyEclipsePreview(bodies, sun, skyEclipsePreview.value)
  }
  return bodies
}

/**
 * Deterministic preview alignment: moves the world's primary occulting body (preferring parent,
 * then moon, then moonlet, then largest neighbour) onto a geometric transit chord across `sun`.
 * Phase in (0, 1]: 0.50 is exact centered totality, ~0.29 / ~0.71 is ~50% partial, ~0.45 / ~0.55
 * is diamond-ring emergence, and 1.0 clears fourth contact. No-op when phase <= 0 or bodies empty.
 */
export function applyEclipsePreview<T extends { direction: Vec3; radius: number; kind?: CelestialKind; light: Vec3; phase: number; inFrontOfSun?: boolean }>(
  bodies: T[],
  sun: Readonly<Vec3>,
  previewPhase: number,
  sunRadius: number = SUN_ANGULAR_RADIUS,
): T | undefined {
  if (!(previewPhase > 0) || !Number.isFinite(previewPhase) || !bodies.length) return undefined
  const rank = (k?: CelestialKind) => k === 'parent' ? 4 : k === 'moon' ? 3 : k === 'moonlet' ? 2 : k === 'neighbour' ? 1 : 0
  let best = -1, bestRank = -1, bestRadius = -1
  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i], r = rank(b.kind)
    if (r > bestRank || (r === bestRank && b.radius > bestRadius)) {
      best = i; bestRank = r; bestRadius = b.radius
    }
  }
  if (best < 0) return undefined
  const body = bodies[best]
  const rSun = Number.isFinite(sunRadius) && sunRadius > 0 ? sunRadius : SUN_ANGULAR_RADIUS
  const rBody = Math.max(body.radius, rSun * ECLIPSE_PREVIEW_MIN_RATIO)
  const span = (rSun + rBody) * ECLIPSE_PREVIEW_SPAN_FACTOR
  const s = (Math.min(1, Math.max(0, previewPhase)) - 0.5) * 2
  const angle = s * span
  // Build an orthonormal transit tangent across the sky, tilted gently along an inclined ecliptic.
  const sl = Math.hypot(sun[0], sun[1], sun[2]) || 1
  const sx = sun[0] / sl, sy = sun[1] / sl, sz = sun[2] / sl
  const useX = Math.abs(sy) > 0.95
  let rx = useX ? 0 : sz, ry = useX ? -sz : 0, rz = useX ? sy : -sx
  const rl = Math.hypot(rx, ry, rz) || 1
  rx /= rl; ry /= rl; rz /= rl
  const ux = sy * rz - sz * ry, uy = sz * rx - sx * rz, uz = sx * ry - sy * rx
  const tilt = 0.31 // ~18 deg ecliptic chord tilt
  const ct = Math.cos(tilt), st = Math.sin(tilt)
  const tx = rx * ct + ux * st, ty = ry * ct + uy * st, tz = rz * ct + uz * st
  const ca = Math.cos(angle), sa = Math.sin(angle)
  let dx = sx * ca + tx * sa, dy = sy * ca + ty * sa, dz = sz * ca + tz * sa
  const dl = Math.hypot(dx, dy, dz) || 1
  dx /= dl; dy /= dl; dz /= dl
  body.direction[0] = dx; body.direction[1] = dy; body.direction[2] = dz
  body.radius = rBody
  body.light[0] = sx; body.light[1] = sy; body.light[2] = sz
  body.phase = 0
  body.inFrontOfSun = true
  return body
}

/**
 * Solve the exact `sky.eclipsePreview` value in (0, 1] that yields `targetFraction` in [0, 1]
 * solar occultation for a preview transit with radii `(sunRadius, bodyRadius)`.
 * `egress = false` returns the ingress phase in (0, 0.5]; `egress = true` returns the symmetric
 * egress phase in [0.5, 1).
 */
export function eclipsePreviewPhaseForFraction(
  targetFraction: number,
  sunRadius: number = SUN_ANGULAR_RADIUS,
  bodyRadius: number = sunRadius * ECLIPSE_PREVIEW_MIN_RATIO,
  egress = false,
): number {
  const rSun = Number.isFinite(sunRadius) && sunRadius > 0 ? sunRadius : SUN_ANGULAR_RADIUS
  const rBody = Math.max(Number.isFinite(bodyRadius) ? bodyRadius : 0, rSun * ECLIPSE_PREVIEW_MIN_RATIO)
  const target = Math.min(1, Math.max(0, Number.isFinite(targetFraction) ? targetFraction : 0))
  if (target >= 1) return 0.5
  const span = (rSun + rBody) * ECLIPSE_PREVIEW_SPAN_FACTOR
  if (target <= 0) return egress ? 1 : 0.001
  let lo = Math.max(0, rBody - rSun), hi = rSun + rBody
  for (let k = 0; k < 48; k++) {
    const mid = (lo + hi) * 0.5
    if (circleCircleOverlapFraction(mid, rSun, rBody) > target) lo = mid
    else hi = mid
  }
  const d = (lo + hi) * 0.5
  const halfOffset = Math.min(0.499, (d / span) * 0.5)
  return egress ? 0.5 + halfOffset : 0.5 - halfOffset
}

export interface SolarTransitOptions {
  /** Start time in seconds (default 0). */
  startTime?: number
  /** Search span in seconds (default: one orbital/lunar cycle for the recipe). */
  duration?: number
  /** Coarse samples across `duration` (default 360). */
  steps?: number
  /** Local solar hour [0, 24) to evaluate the sky at (default 14). */
  hour?: number
  /** Observer latitude in degrees (default 50). */
  latitude?: number
  /** Solar azimuth in degrees (default 0). */
  azimuth?: number
  /** Observer longitude in radians (default 0). */
  longitude?: number
  /** Sun angular radius in radians (default SUN_ANGULAR_RADIUS). */
  sunRadius?: number
}

export interface SolarTransitMatch extends SolarEclipseState {
  /** Room/ephemeris time (seconds) of deepest solar alignment within the searched window. */
  time: number
  /** Local solar hour used for the evaluation. */
  hour: number
}

/**
 * Deterministic real-orbit transit finder: searches `surfaceSky` over `[startTime, startTime + duration]`
 * with `sky.eclipsePreview` untouched (pure orbital mechanics) to find the exact time of deepest
 * solar alignment (minimum Sun-body angular separation / maximum occultation fraction) for a world.
 */
export function findSolarTransit(recipe: string, options: SolarTransitOptions = {}): SolarTransitMatch {
  const startTime = Number.isFinite(options.startTime) ? options.startTime! : 0
  const hour = Number.isFinite(options.hour) ? options.hour! : 14
  const latitude = Number.isFinite(options.latitude) ? options.latitude! : 50
  const azimuth = Number.isFinite(options.azimuth) ? options.azimuth! : 0
  const longitude = Number.isFinite(options.longitude) ? options.longitude! : 0
  const sunRadius = Number.isFinite(options.sunRadius) && options.sunRadius! > 0 ? options.sunRadius! : SUN_ANGULAR_RADIUS
  const defaultSpan = Math.max(planetDayLength(recipe) * 2, 1800)
  const duration = Number.isFinite(options.duration) && options.duration! > 0 ? options.duration! : defaultSpan
  const steps = Math.max(16, Math.round(options.steps ?? 360))
  const sunBuf: Vec3 = [0, 1, 0]
  const state = createSolarEclipseState()

  const evalAt = (t: number) => {
    const savedPreview = skyEclipsePreview.value
    // Evaluate pure orbital ephemeris without mutating persistent preview state.
    if (savedPreview !== 0) {
      const bodies = surfaceBodiesPure(recipe, t, hour, latitude, azimuth, sunBuf, longitude)
      return scoreBodies(sunBuf, bodies, sunRadius, state)
    }
    const bodies = surfaceSky(recipe, t, hour, latitude, azimuth, sunBuf, longitude)
    return scoreBodies(sunBuf, bodies, sunRadius, state)
  }

  let bestTime = startTime
  let bestScore = Infinity
  const dt = duration / steps
  for (let i = 0; i <= steps; i++) {
    const t = startTime + i * dt
    const score = evalAt(t)
    if (score < bestScore) { bestScore = score; bestTime = t }
  }
  // Golden-section refinement around the best coarse sample.
  let lo = Math.max(startTime, bestTime - dt)
  let hi = Math.min(startTime + duration, bestTime + dt)
  const phi = (Math.sqrt(5) - 1) * 0.5
  let x1 = hi - phi * (hi - lo), x2 = lo + phi * (hi - lo)
  let f1 = evalAt(x1), f2 = evalAt(x2)
  for (let k = 0; k < 28; k++) {
    if (f1 < f2) {
      hi = x2; x2 = x1; f2 = f1; x1 = hi - phi * (hi - lo); f1 = evalAt(x1)
    } else {
      lo = x1; x1 = x2; f1 = f2; x2 = lo + phi * (hi - lo); f2 = evalAt(x2)
    }
  }
  const finalTime = f1 < f2 ? x1 : x2
  const finalBodies = surfaceBodiesPure(recipe, finalTime, hour, latitude, azimuth, sunBuf, longitude)
  solarOccultation(sunBuf, finalBodies, sunRadius, state)
  // If no body actually overlapped, record the closest in-front body separation for diagnostics.
  if (state.fraction === 0) {
    let minSep = Infinity
    for (let i = 0; i < finalBodies.length; i++) {
      const b = finalBodies[i]
      if (b.inFrontOfSun === false) continue
      const d = angularSeparation(sunBuf, b.direction)
      if (d < minSep) {
        minSep = d
        state.separation = d
        state.occulterRadius = b.radius
        state.bodyId = b.id
        state.kind = b.kind
      }
    }
  }
  return { ...state, time: finalTime, hour }
}

function surfaceBodiesPure(recipe: string, time: number, hour: number, latitude: number, azimuth: number, sun: Vec3, longitude: number) {
  if (system && system.resonant !== lobbyResonantOrbits.value) system = celestialSystem(systemBodies ?? system.bodies)
  system ??= celestialSystem(PLANETS.map(p => ({ ...(p.body ?? ORDINARY_BODY), id: p.id, color: p.swatch[0] })))
  const id = landedPrefix === recipe && landed ? landed : recipe
  const index = system.indexById.get(id) ?? -1
  const path = index >= 0 ? system.paths[index] : undefined
  if (!path) {
    sunDirection(hour, latitude, azimuth, sun, seasonsOn() ? 0 : SUMMER_DECLINATION)
    return []
  }
  const seasonal = sunPath(system.paths, path)
  const orbitTime = seasonOrbitTime(time, seasonal, recipe)
  const position = path.positionAt(time, orbitTime)
  sunDirection(hour, latitude, azimuth, sun, seasonsOn() ? solarDeclination(seasonal.positionAt(orbitTime)) : SUMMER_DECLINATION)
  return projectAt(system, index, position, time, hour, latitude, azimuth, orbitTime, longitude, false, skyNeighbourWorlds.value > 0)
}

function scoreBodies(sun: Readonly<Vec3>, bodies: readonly EclipseBodyInput[], sunRadius: number, state: SolarEclipseState): number {
  solarOccultation(sun, bodies, sunRadius, state)
  if (state.fraction > 0) return -state.fraction
  let minGap = Infinity
  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i]
    if (!b || b.inFrontOfSun === false) continue
    const gap = angularSeparation(sun, b.direction) - (sunRadius + b.radius)
    if (gap < minGap) minGap = gap
  }
  return minGap
}
