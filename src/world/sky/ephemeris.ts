import { orbitalPaths, planetSolarHour, solarDeclination, trojanPaths, type OrbitBody } from '../../ui/galaxy/Galaxy'
import { ORDINARY_BODY, PLANETS } from '../planets'
import { sunDirection, type Vec3 } from './skyMath'
import { SUN_DISC_COS } from './marsSky'
import { parentDirection } from './parentSky'
import { defineParam, params, skyConvergence, skyConvergenceStyle } from '../../../shared/params'
export { skyConvergence, skyConvergenceStyle }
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

export interface SkyCelestialBody {
  id: string | undefined
  direction: Vec3
  radius: number
  orbitalRadius: number
  parent: boolean
  kind?: CelestialKind
  light: Vec3
  phase: number
  color: number
  spin?: number
  inFrontOfSun?: boolean
  /** Optional procedural ice ring opacity in [0, 1] for ringed convergence worlds (#1671). 0/undefined draws no ring. */
  ringStrength?: number
}

function projectSystemBody(
  model: ReturnType<typeof celestialSystem>,
  index: number,
  i: number,
  position: readonly [number, number, number],
  sunDistance: number,
  spin: number,
  scale: number,
  time: number,
  latitude: number,
  azimuth: number,
  orbitTime: number,
  longitude?: number,
): SkyCelestialBody {
  const observer = model.paths[index]
  const path = model.paths[i]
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
  // Glacial (Sylnathea) is Mira's canonical ringed ice planet across lobby (#1678) and in-world skies (#1671).
  const ringStrength = bodyBase === 'ice' ? 0.90 : undefined
  return { id: bodyId, direction, radius, orbitalRadius, parent, kind, light, phase, color: model.bodies[i].color, spin: bodySpin, inFrontOfSun: centerDistance < sunDistance, ...(ringStrength !== undefined ? { ringStrength } : {}) }
}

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
): SkyCelestialBody[] {
  const observer = model.paths[index]
  const sunDistance = Math.hypot(position[0], position[1], position[2])
  const spin = spinForSolarHour(position, hour)
  const scale = celestialScale.value
  const out: SkyCelestialBody[] = []
  const related = everyWorld ? undefined : (wide ? model.proximate : undefined)?.[index] ?? model.neighbors?.[index]
  const count = related ? related.length : model.paths.length
  // The sky draws at most MAX_CELESTIAL_BODIES; a chart of every world (surfaceWorlds) is not capped.
  const most = everyWorld ? Infinity : MAX_CELESTIAL_BODIES
  for (let k = 0; k < count && out.length < most; k++) {
    const i = related ? related[k] : k
    const path = model.paths[i]
    if (everyWorld ? i === index : !related && path.parent !== index && observer.parent !== i) continue
    out.push(projectSystemBody(model, index, i, position, sunDistance, spin, scale, time, latitude, azimuth, orbitTime, longitude))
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
  if (!everyWorld && skyConvergence.value > 0) {
    prepareConvergenceBodies(system, index, position, time, hour, latitude, azimuth, orbitTime, longitude, bodies, skyConvergence.value, convergenceFraming)
    applyPlanetaryConvergence(bodies, sun, skyConvergence.value, convergenceFraming)
  }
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

// ---------------------------------------------------------------------------------------
// Organic asymmetric celestial convergence (#1616, #1671)
// ---------------------------------------------------------------------------------------

const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG_CONV = 180 / Math.PI

/** Named organic asymmetric convergence compositions (#1671). */
export type ConvergenceStyle = 'organic-triad' | 'ringed-conjunction' | 'glacial-moon-triad'

/** Ordered list matching sky.convergenceStyle parameter values (0, 1, 2). */
export const CONVERGENCE_STYLES: readonly ConvergenceStyle[] = [
  'organic-triad',
  'ringed-conjunction',
  'glacial-moon-triad',
] as const

/** Maximum participating bodies in an organic convergence composition (3 bodies, never a 5-planet straight line). */
export const CONVERGENCE_MAX_BODIES = 3
/** Default elevation (degrees above the horizon) of the convergence framing center. */
export const CONVERGENCE_DEFAULT_ELEVATION_DEG = 24
/** Default framing rotation (degrees) applied around the convergence center. */
export const CONVERGENCE_DEFAULT_TILT_DEG = 0
/** Default azimuth offset (degrees clockwise from the Sun's horizontal bearing) when unpinned. */
export const CONVERGENCE_SUN_AZIMUTH_OFFSET_DEG = 36
/** Minimum limb-to-limb angular clearance (radians, ~2.8 deg) enforced between any pair of bodies. */
const CONVERGENCE_MIN_LIMB_GAP_RAD = 0.049
/** Outer radius multiplier of procedural ice rings in AlienSkyMesh.ts (matches #1678/#1726 outer 2.68 + margin). */
const CONVERGENCE_RING_OUTER_FACTOR = 2.78

export function resolveConvergenceStyle(style?: ConvergenceStyle | number | null): ConvergenceStyle {
  if (typeof style === 'string') {
    if (style === 'ringed-conjunction' || style === 'glacial-moon-triad' || style === 'organic-triad') return style
  }
  const idx = typeof style === 'number' && Number.isFinite(style)
    ? Math.round(style)
    : Math.round(skyConvergenceStyle.value)
  return CONVERGENCE_STYLES[clampNum(idx, 0, CONVERGENCE_STYLES.length - 1)] ?? 'organic-triad'
}

interface OrganicConvergenceSlot {
  /** Horizontal azimuth offset from framing center (degrees, + = right/clockwise). */
  readonly dAzDeg: number
  /** Vertical elevation offset from framing center (degrees, + = higher in sky). */
  readonly dElevDeg: number
  /** Target apparent angular radius (radians) at default sky.celestialScale. */
  readonly radius: number
  /** Body role preferred for this slot. */
  readonly role: 'hero' | 'warm' | 'distant' | 'moonlet' | 'glacialMoon'
  /** Optional procedural ice ring opacity at full convergence (0 = no ring). */
  readonly ringStrength?: number
}

/**
 * Three distinct organic, asymmetric 3-body celestial compositions (#1671):
 * - Option A ('organic-triad', default): hero cool neighbour world + warm amber/ochre crescent
 *   companion + crisp cratered glacial moon high off-axis in a wide scalene triangle, paired on
 *   Glacial with Glacial's canonical overhead icy planetary ring arch (#1678).
 * - Option B ('ringed-conjunction'): intimate diagonal pair (hero ringed neighbour low-mid over
 *   the sea + warm amber/ochre crescent companion) balanced by a solitary high distant world.
 * - Option C ('glacial-moon-triad'): prominent cratered procedural Glacial Moon anchoring the sky,
 *   counterbalanced by 2 distant worlds at contrasting high and low-horizon altitudes.
 */
const ORGANIC_CONVERGENCE_LAYOUTS: Readonly<Record<ConvergenceStyle, readonly OrganicConvergenceSlot[]>> = {
  'organic-triad': [
    { dAzDeg: -9.5, dElevDeg: 9.0, radius: 0.054, role: 'hero' },
    { dAzDeg: 11.2, dElevDeg: -8.0, radius: 0.029, role: 'warm' },
    { dAzDeg: 3.5, dElevDeg: 16.5, radius: 0.020, role: 'glacialMoon' },
  ],
  'ringed-conjunction': [
    { dAzDeg: -6.8, dElevDeg: 1.0, radius: 0.048, role: 'hero' },
    { dAzDeg: 3.6, dElevDeg: -6.4, radius: 0.025, role: 'warm' },
    { dAzDeg: 12.5, dElevDeg: 16.8, radius: 0.0155, role: 'distant' },
  ],
  'glacial-moon-triad': [
    { dAzDeg: 6.5, dElevDeg: 5.5, radius: 0.064, role: 'glacialMoon' },
    { dAzDeg: -13.2, dElevDeg: 14.2, radius: 0.021, role: 'distant' },
    { dAzDeg: -5.8, dElevDeg: -9.6, radius: 0.016, role: 'warm' },
  ],
}

const WARM_WORLD_IDS = new Set(['ares', 'desert', 'badlands', 'volcanic', 'obsidian'])
const HERO_WORLD_IDS = new Set(['alpine', 'archipelago', 'ice'])

function isWarmWorldId(id: string | undefined): boolean {
  if (!id || id.includes(':')) return false
  return WARM_WORLD_IDS.has(id.split('~')[0])
}

function isHeroWorldId(id: string | undefined): boolean {
  if (!id || id.includes(':')) return false
  return HERO_WORLD_IDS.has(id.split('~')[0])
}

function isLunarBody(body: { id?: string; kind?: CelestialKind }): boolean {
  if (body.kind === 'moon' || body.kind === 'moonlet') return true
  const id = body.id
  return Boolean(id && (id.endsWith(':glacialMoon') || id.endsWith(':convergenceMoonlet')))
}

const PLANET_SIZE_BY_ID = new Map<string, number>()
for (let i = 0; i < PLANETS.length; i++) {
  PLANET_SIZE_BY_ID.set(PLANETS[i].id, PLANETS[i].body?.size ?? ORDINARY_BODY.size)
}

function bodyStaticSize(id: string | undefined): number {
  if (!id) return 1
  return PLANET_SIZE_BY_ID.get(id.split('~')[0]) ?? 1
}

function clampNum(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x
}

function smooth01(t: number): number {
  const c = clampNum(t, 0, 1)
  return c * c * (3 - 2 * c)
}

function slerpSkyDirection(from: Readonly<Vec3>, to: Readonly<Vec3>, t: number, out: Vec3): Vec3 {
  const fl = Math.hypot(from[0], from[1], from[2]) || 1
  const tl = Math.hypot(to[0], to[1], to[2]) || 1
  const fx = from[0] / fl, fy = from[1] / fl, fz = from[2] / fl
  const tx = to[0] / tl, ty = to[1] / tl, tz = to[2] / tl
  if (t <= 0) { out[0] = fx; out[1] = fy; out[2] = fz; return out }
  if (t >= 1) { out[0] = tx; out[1] = ty; out[2] = tz; return out }
  const dot = clampNum(fx * tx + fy * ty + fz * tz, -1, 1)
  if (dot > 0.999999) {
    out[0] = tx; out[1] = ty; out[2] = tz
    return out
  }
  if (dot < -0.9995) {
    // Antipodal fallback: rotate gracefully over the upper sky hemisphere rather than through nadir.
    let ax = -fz, ay = 0, az = fx
    let al = Math.hypot(ax, ay, az)
    if (al < 1e-4) { ax = 1; ay = 0; az = 0; al = 1 }
    ax /= al; az /= al
    let mx = fy * az - fz * ay, my = fz * ax - fx * az, mz = fx * ay - fy * ax
    if (my < 0) { mx = -mx; my = -my; mz = -mz }
    const ml = Math.hypot(mx, my, mz) || 1
    mx /= ml; my /= ml; mz /= ml
    const angle = Math.PI * t
    const ca = Math.cos(angle), sa = Math.sin(angle)
    out[0] = fx * ca + mx * sa
    out[1] = fy * ca + my * sa
    out[2] = fz * ca + mz * sa
    const ol = Math.hypot(out[0], out[1], out[2]) || 1
    out[0] /= ol; out[1] /= ol; out[2] /= ol
    return out
  }
  const omega = Math.acos(dot)
  const sinO = Math.sin(omega)
  const w0 = Math.sin((1 - t) * omega) / sinO
  const w1 = Math.sin(t * omega) / sinO
  const ox = fx * w0 + tx * w1, oy = fy * w0 + ty * w1, oz = fz * w0 + tz * w1
  const ol = Math.hypot(ox, oy, oz) || 1
  out[0] = ox / ol; out[1] = oy / ol; out[2] = oz / ol
  return out
}

export interface PlanetaryConvergenceOptions {
  /** Compass bearing (degrees, 0 = North/-Z, 90 = East/+X, 180 = South/+Z, 270 = West/-X). Null/undefined uses sun-relative dusk flank. */
  azimuthDeg?: number | null
  /** Composition center elevation above the horizon (degrees, default 24, clamped to [14, 58]). */
  elevationDeg?: number
  /** Optional 2D sky-plane rotation around the composition center (degrees, default 0, clamped to [-65, 65]). */
  tiltDeg?: number
  /** Angular spread multiplier (default 1, clamped to [0.65, 1.5]). */
  spanScale?: number
  /** Apparent body size multiplier during convergence (default 1, clamped to [0.5, 1.6]). */
  sizeScale?: number
  /** Side of the sky from which stellar phase lighting arrives (-1 left/dusk flank, +1 right flank; omitted follows the Sun). */
  lightSide?: number
  /** Named organic composition style override ('organic-triad' | 'ringed-conjunction' | 'glacial-moon-triad'). */
  style?: ConvergenceStyle
}

export interface PlanetaryConvergenceBodyInput {
  readonly id?: string
  readonly direction: Readonly<Vec3>
  readonly radius: number
  readonly kind?: CelestialKind
  readonly phase?: number
}

export interface PlanetaryConvergenceState {
  /** Number of celestial bodies currently visible above the elevation threshold. */
  visibleCount: number
  /** IDs of the visible celestial bodies. */
  bodyIds: string[]
  /** Unit mean sky direction of the visible planetary cluster ([0, 1, 0] if empty). */
  center: Vec3
  /** Maximum pairwise angular span (radians) across the visible cluster (0 if < 2 bodies). */
  span: number
  /** Minimum pairwise center-to-center angular separation (radians) among visible bodies (Infinity if < 2). */
  minSeparation: number
  /** Minimum limb-to-limb angular clearance `sep - (rA + rB)` (radians). Strictly > 0 means zero overlap. */
  minLimbGap: number
  /** Mean elevation above the horizon (radians) across visible bodies. */
  meanElevation: number
  /** Lowest elevation above the horizon (radians) across visible bodies. */
  minElevation: number
  /** Highest elevation above the horizon (radians) across visible bodies. */
  maxElevation: number
  /** RMS angular deviation (radians) from the best-fit great-circle plane through the visible bodies. */
  arcRMS: number
  /** Normalized convergence quality score in [0, 1] (higher = tighter, elevated, non-overlapping multi-planet arc). */
  score: number
}

export function createPlanetaryConvergenceState(): PlanetaryConvergenceState {
  return {
    visibleCount: 0,
    bodyIds: [],
    center: [0, 1, 0],
    span: 0,
    minSeparation: Infinity,
    minLimbGap: Infinity,
    meanElevation: 0,
    minElevation: 0,
    maxElevation: 0,
    arcRMS: 0,
    score: 0,
  }
}

/**
 * Pure geometric evaluator of a multi-planet celestial convergence (syzygy / sweeping arc).
 * Measures how many bodies stand above the horizon, their cluster span, minimum pairwise
 * center and limb separations, elevation bounds, and great-circle arc coherence.
 */
export function convergenceAlignment(
  bodies: readonly PlanetaryConvergenceBodyInput[],
  minElevationSin = 0.05,
  out: PlanetaryConvergenceState = createPlanetaryConvergenceState(),
): PlanetaryConvergenceState {
  out.visibleCount = 0
  out.bodyIds = []
  out.center = [0, 1, 0]
  out.span = 0
  out.minSeparation = Infinity
  out.minLimbGap = Infinity
  out.meanElevation = 0
  out.minElevation = 0
  out.maxElevation = 0
  out.arcRMS = 0
  out.score = 0
  if (!bodies.length) return out

  const vis: PlanetaryConvergenceBodyInput[] = []
  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i]
    if (!b || !(b.radius > 0)) continue
    const d = b.direction
    const len = Math.hypot(d[0], d[1], d[2])
    if (!(len > 1e-6) || !Number.isFinite(len)) continue
    const ny = d[1] / len
    if (ny >= minElevationSin) vis.push(b)
  }
  const n = vis.length
  out.visibleCount = n
  if (n === 0) return out

  let cx = 0, cy = 0, cz = 0
  let sumElev = 0, minElev = Infinity, maxElev = -Infinity
  for (let i = 0; i < n; i++) {
    const d = vis[i].direction
    const inv = 1 / Math.hypot(d[0], d[1], d[2])
    const ux = d[0] * inv, uy = d[1] * inv, uz = d[2] * inv
    cx += ux; cy += uy; cz += uz
    const elev = Math.asin(clampNum(uy, -1, 1))
    sumElev += elev
    if (elev < minElev) minElev = elev
    if (elev > maxElev) maxElev = elev
    out.bodyIds.push(vis[i].id ?? `body${i}`)
  }
  const cl = Math.hypot(cx, cy, cz)
  if (cl > 1e-6) out.center = [cx / cl, cy / cl, cz / cl]
  out.meanElevation = sumElev / n
  out.minElevation = minElev
  out.maxElevation = maxElev

  if (n === 1) {
    out.score = 0.1 * clampNum(out.meanElevation / (30 * DEG_TO_RAD), 0, 1)
    return out
  }

  let maxSep = 0, minSep = Infinity, minGap = Infinity
  let farthestA = 0, farthestB = 1
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const sep = angularSeparation(vis[i].direction, vis[j].direction)
      const gap = sep - (vis[i].radius + vis[j].radius)
      if (sep > maxSep) { maxSep = sep; farthestA = i; farthestB = j }
      if (sep < minSep) minSep = sep
      if (gap < minGap) minGap = gap
    }
  }
  out.span = maxSep
  out.minSeparation = minSep
  out.minLimbGap = minGap

  // Great-circle plane normal spanned by the two endpoints of the visible cluster.
  const da = vis[farthestA].direction, db = vis[farthestB].direction
  const nx = da[1] * db[2] - da[2] * db[1]
  const ny = da[2] * db[0] - da[0] * db[2]
  const nz = da[0] * db[1] - da[1] * db[0]
  const nl = Math.hypot(nx, ny, nz)
  if (nl > 1e-6) {
    const ux = nx / nl, uy = ny / nl, uz = nz / nl
    let sqSum = 0
    for (let i = 0; i < n; i++) {
      const d = vis[i].direction
      const inv = 1 / Math.hypot(d[0], d[1], d[2])
      const dev = Math.asin(clampNum((d[0] * ux + d[1] * uy + d[2] * uz) * inv, -1, 1))
      sqSum += dev * dev
    }
    out.arcRMS = Math.sqrt(sqSum / n)
  }

  // Score rewards 3..5 bodies visible well above the horizon, gathered tightly without overlap.
  const countFactor = clampNum((n - 1) / 4, 0, 1)
  const tightness = 1 - clampNum((maxSep - 0.35) / 1.85, 0, 1)
  const elevFactor = clampNum(minElev / (14 * DEG_TO_RAD), 0.15, 1)
  const nonOverlap = minGap > 0 ? 1 : 0.25
  const arcFactor = 1 - clampNum(out.arcRMS / (14 * DEG_TO_RAD), 0, 0.5)
  out.score = clampNum(countFactor * (0.45 * tightness + 0.35 * elevFactor + 0.20 * arcFactor) * nonOverlap, 0, 1)
  return out
}

/**
 * Prepare the exact set of participating worlds/moons for the active organic convergence
 * composition (#1671) when sky.convergence > 0:
 * - Curates diverse real neighbouring planets (and own parent/moon when present).
 * - Synthesizes a delicate glacial moonlet (Option A) or prominent cratered Glacial Moon
 *   (Option C) on worlds without a natural moon, easing smoothly from tiny radius at 0+.
 * - Smoothly fades out non-participating excess neighbours over (0, 0.30] and drops them
 *   once strength >= 0.30 so the sky holds only the curated asymmetric formation.
 * Never invoked when sky.convergence === 0.
 */
function prepareConvergenceBodies(
  model: ReturnType<typeof celestialSystem>,
  index: number,
  position: readonly [number, number, number],
  time: number,
  hour: number,
  latitude: number,
  azimuth: number,
  orbitTime: number,
  longitude: number,
  bodies: SkyCelestialBody[],
  strength: number,
  options: PlanetaryConvergenceOptions = {},
): void {
  const style = resolveConvergenceStyle(options.style)
  const layout = ORGANIC_CONVERGENCE_LAYOUTS[style]
  const needPlanets = layout.filter(s => s.role !== 'moonlet' && s.role !== 'glacialMoon').length
  const obs = model.paths[index]
  const home = obs.parent === undefined ? obs.orbit : model.paths[obs.parent].orbit
  const obsId = model.bodies[index].id ?? 'world'

  // Ensure we have enough real planet neighbours (including a warm companion if available).
  const existing = new Set<string>()
  for (let i = 0; i < bodies.length; i++) {
    const id = bodies[i].id
    if (id !== undefined) existing.add(id)
  }
  const hasWarm = bodies.some(b => !isLunarBody(b) && isWarmWorldId(b.id))
  const currentPlanetCount = bodies.filter(b => !isLunarBody(b)).length
  if (currentPlanetCount < needPlanets || !hasWarm) {
    const candidates: number[] = []
    for (let i = 0; i < model.paths.length; i++) {
      if (i === index || model.paths[i].parent !== undefined || obs.parent === i) continue
      const id = model.bodies[i].id
      if (id !== undefined && existing.has(id)) continue
      candidates.push(i)
    }
    candidates.sort((a, b) => Math.abs(model.paths[a].orbit - home) - Math.abs(model.paths[b].orbit - home) || a - b)
    const sunDistance = Math.hypot(position[0], position[1], position[2])
    const spin = spinForSolarHour(position, hour)
    const scale = celestialScale.value
    const entryScale = smooth01(strength / 0.30)
    // Pull in a warm companion first if missing, then nearest remaining neighbours up to needPlanets.
    let pulledPlanets = currentPlanetCount
    if (!hasWarm) {
      const warmIdx = candidates.findIndex(ci => isWarmWorldId(model.bodies[ci].id))
      if (warmIdx >= 0) {
        const ci = candidates.splice(warmIdx, 1)[0]
        const b = projectSystemBody(model, index, ci, position, sunDistance, spin, scale, time, latitude, azimuth, orbitTime, longitude)
        b.radius *= entryScale
        bodies.push(b)
        pulledPlanets++
      }
    }
    for (let k = 0; k < candidates.length && pulledPlanets < needPlanets; k++) {
      const b = projectSystemBody(model, index, candidates[k], position, sunDistance, spin, scale, time, latitude, azimuth, orbitTime, longitude)
      b.radius *= entryScale
      bodies.push(b)
      pulledPlanets++
    }
  }

  // Partition into real planet candidates vs natural moons/moonlets.
  const planets: SkyCelestialBody[] = []
  const moons: SkyCelestialBody[] = []
  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i]
    if (isLunarBody(b)) moons.push(b)
    else planets.push(b)
  }

  // Pick curated diverse planets: hero (parent or largest near non-warm), warm companion, then distant planet.
  const usedPlanets = new Set<SkyCelestialBody>()
  const pickHeroPlanet = (): SkyCelestialBody | undefined => {
    if (style === 'ringed-conjunction') {
      const glacial = planets.find(p => !usedPlanets.has(p) && p.id?.split('~')[0] === 'ice')
      if (glacial) { usedPlanets.add(glacial); return glacial }
    }
    const parent = planets.find(p => p.parent)
    if (parent) { usedPlanets.add(parent); return parent }
    const pool = planets.filter(p => !usedPlanets.has(p))
    if (!pool.length) return undefined
    let best = pool[0], bestScore = -Infinity
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i]
      // Prefer luminous Alpine/Archipelago worlds as the large hero so warm arid worlds contrast cleanly beside them.
      const heroBonus = isHeroWorldId(p.id) ? 1.2 : (isWarmWorldId(p.id) ? 0 : 0.4)
      const score = bodyStaticSize(p.id) + heroBonus - i * 0.05
      if (score > bestScore) { bestScore = score; best = p }
    }
    usedPlanets.add(best)
    return best
  }
  const pickWarmPlanet = (): SkyCelestialBody | undefined => {
    const warm = planets.find(p => !usedPlanets.has(p) && isWarmWorldId(p.id))
    if (warm) { usedPlanets.add(warm); return warm }
    const fallback = planets.find(p => !usedPlanets.has(p))
    if (fallback) usedPlanets.add(fallback)
    return fallback
  }
  const pickDistantPlanet = (): SkyCelestialBody | undefined => {
    const fallback = planets.find(p => !usedPlanets.has(p))
    if (fallback) usedPlanets.add(fallback)
    return fallback
  }

  const entryScale = smooth01(strength / 0.30)
  const makeSyntheticMoon = (suffix: ':convergenceMoonlet' | ':glacialMoon', kind: 'moonlet' | 'moon', baseRadius: number, color: number): SkyCelestialBody => {
    const refDir: Vec3 = planets[0] ? [...planets[0].direction] : [0, 0.4, -0.9165]
    const refLight: Vec3 = planets[0] ? [...planets[0].light] : [-0.7, -0.4, 0.59]
    const scale = celestialScale.value
    const r = baseRadius * (scale / celestialScale.def.default) * entryScale
    return {
      id: `${obsId}${suffix}`,
      direction: refDir,
      radius: r,
      orbitalRadius: r / Math.max(scale, 1e-4),
      parent: false,
      kind,
      light: refLight,
      phase: 0.45,
      color,
      spin: ((time * 0.004) + hash01(obsId + suffix, 71) * Math.PI * 2) % (Math.PI * 2),
      inFrontOfSun: true,
    }
  }

  const usedMoons = new Set<SkyCelestialBody>()
  const chosen: SkyCelestialBody[] = []
  for (let s = 0; s < layout.length; s++) {
    const role = layout[s].role
    let pick: SkyCelestialBody | undefined
    if (role === 'hero') pick = pickHeroPlanet()
    else if (role === 'warm') pick = pickWarmPlanet()
    else if (role === 'distant') pick = pickDistantPlanet()
    else if (role === 'moonlet') {
      pick = moons.find(m => !usedMoons.has(m))
      if (pick) usedMoons.add(pick)
      else pick = makeSyntheticMoon(':convergenceMoonlet', 'moonlet', 0.0135, 0xd0e4f2)
    } else if (role === 'glacialMoon') {
      pick = moons.find(m => !usedMoons.has(m) && m.kind === 'moon') ?? moons.find(m => !usedMoons.has(m))
      if (pick) usedMoons.add(pick)
      else pick = makeSyntheticMoon(':glacialMoon', 'moon', layout[s].radius, 0xd6e8f6)
    }
    if (pick) chosen.push(pick)
  }

  // Smoothly shrink non-participating excess bodies out over strength in (0, 0.30] (zero pop),
  // and drop them once fully faded at strength >= 0.30.
  const fadeOut = 1 - entryScale
  const extras: SkyCelestialBody[] = []
  if (fadeOut > 0.001) {
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i]
      if (!usedPlanets.has(b) && !usedMoons.has(b)) {
        b.radius *= fadeOut
        b.ringStrength = 0
        extras.push(b)
      }
    }
  }

  bodies.length = 0
  for (let i = 0; i < chosen.length; i++) bodies.push(chosen[i])
  for (let i = 0; i < extras.length; i++) bodies.push(extras[i])
}

/**
 * Smoothly arrange 3 to 4 celestial bodies into an organic, asymmetric non-collinear composition
 * above the horizon (`strength` in [0, 1]) according to `options.style` / `sky.convergenceStyle`.
 *
 * Strictly a no-op when `strength <= 0`. When `strength === 1`, worlds stand cleanly separated
 * across distinct altitudes and azimuths with varied apparent sizes, optional translucent ice
 * rings (`ringed-conjunction`), cratered glacial moon (`glacial-moon-triad`), and one coherent
 * oblique sun-consistent crescent-to-quarter lighting direction.
 */
export function applyPlanetaryConvergence<T extends {
  id?: string
  direction: Vec3
  radius: number
  kind?: CelestialKind
  light: Vec3
  phase: number
  inFrontOfSun?: boolean
  ringStrength?: number
}>(
  bodies: T[],
  sun: Readonly<Vec3>,
  strength: number,
  options: PlanetaryConvergenceOptions = {},
): PlanetaryConvergenceState {
  const raw = Number.isFinite(strength) ? clampNum(strength, 0, 1) : 0
  if (!(raw > 0) || !bodies.length) return convergenceAlignment(bodies)
  const ease = smooth01(raw)
  const style = resolveConvergenceStyle(options.style)
  const layout = ORGANIC_CONVERGENCE_LAYOUTS[style]
  const count = Math.min(bodies.length, layout.length)

  // Map incoming bodies cleanly to each role slot (preserving order if already curated by prepareConvergenceBodies).
  const assigned: number[] = new Array(count).fill(-1)
  const taken = new Array(bodies.length).fill(false)
  const assignFirst = (slotIdx: number, pred: (b: T) => boolean): boolean => {
    for (let i = 0; i < bodies.length; i++) {
      if (!taken[i] && pred(bodies[i])) {
        assigned[slotIdx] = i
        taken[i] = true
        return true
      }
    }
    return false
  }
  // Reserve lunar slots first when a lunar body is present in the array.
  for (let s = 0; s < count; s++) {
    if (layout[s].role === 'glacialMoon' || layout[s].role === 'moonlet') {
      assignFirst(s, b => isLunarBody(b))
    }
  }
  // Fill remaining slots by role preference: hero (parent or largest cool planet), warm, then any remaining.
  for (let s = 0; s < count; s++) {
    if (assigned[s] >= 0) continue
    const role = layout[s].role
    if (role === 'hero') {
      const wantGlacial = style === 'ringed-conjunction' && assignFirst(s, b => !isLunarBody(b) && b.id?.split('~')[0] === 'ice')
      if (!wantGlacial && !assignFirst(s, b => b.kind === 'parent')) {
        let bestIdx = -1, bestScore = -Infinity
        for (let i = 0; i < bodies.length; i++) {
          if (taken[i] || isLunarBody(bodies[i])) continue
          const sc = bodyStaticSize(bodies[i].id) + (isHeroWorldId(bodies[i].id) ? 1.2 : (isWarmWorldId(bodies[i].id) ? 0 : 0.4)) - i * 0.05
          if (sc > bestScore) { bestScore = sc; bestIdx = i }
        }
        if (bestIdx >= 0) { assigned[s] = bestIdx; taken[bestIdx] = true }
      }
    } else if (role === 'warm') {
      assignFirst(s, b => !isLunarBody(b) && isWarmWorldId(b.id))
    }
  }
  for (let s = 0; s < count; s++) {
    if (assigned[s] >= 0) continue
    assignFirst(s, () => true)
  }

  // Orthonormal horizon frame centered on the convergence bearing & elevation.
  const azRad = convergenceBearing(options, sun) * DEG_TO_RAD
  const elevCenterDeg = clampNum(
    Number.isFinite(options.elevationDeg) ? options.elevationDeg! : CONVERGENCE_DEFAULT_ELEVATION_DEG,
    14, 58,
  )
  const elevRad = elevCenterDeg * DEG_TO_RAD
  const tiltRad = clampNum(
    Number.isFinite(options.tiltDeg) ? options.tiltDeg! : CONVERGENCE_DEFAULT_TILT_DEG,
    -65, 65,
  ) * DEG_TO_RAD
  const spanScale = clampNum(Number.isFinite(options.spanScale) ? options.spanScale! : 1, 0.65, 1.5)
  const sizeScale = clampNum(Number.isFinite(options.sizeScale) ? options.sizeScale! : 1, 0.5, 1.6)
  const scaleRatio = celestialScale.value / celestialScale.def.default

  const ce = Math.cos(elevRad), se = Math.sin(elevRad)
  const fwdX = Math.sin(azRad), fwdZ = -Math.cos(azRad)
  const cx = fwdX * ce, cy = se, cz = fwdZ * ce
  const rx = Math.cos(azRad), ry = 0, rz = Math.sin(azRad)
  // U = R x C (skyward tangent orthogonal to R and C)
  const ux = ry * cz - rz * cy, uy = rz * cx - rx * cz, uz = rx * cy - ry * cx

  // One shared oblique stellar light vector arriving from below-and-beside the horizon (consistent
  // with the set/setting Sun): positive forward dot (~0.26) yields sculptural crescent-to-quarter
  // phases (0.29..0.52) varying naturally with each world's position across the sky!
  let side = -1
  if (options.lightSide !== undefined && Number.isFinite(options.lightSide) && options.lightSide !== 0) {
    side = options.lightSide > 0 ? 1 : -1
  } else {
    const sunRight = sun[0] * rx + sun[2] * rz
    if (Math.abs(sunRight) > 0.08) side = sunRight > 0 ? 1 : -1
  }
  const lx = cx * 0.26 + rx * (side * 0.78) - ux * 0.56
  const ly = cy * 0.26 + ry * (side * 0.78) - uy * 0.56
  const lz = cz * 0.26 + rz * (side * 0.78) - uz * 0.56
  const ll = Math.hypot(lx, ly, lz) || 1
  const targetLight: Vec3 = [lx / ll, ly / ll, lz / ll]

  const ct = Math.cos(tiltRad), st = Math.sin(tiltRad)
  const slotAzDeg: number[] = new Array(count)
  const slotElevDeg: number[] = new Array(count)
  const slotTargetR: number[] = new Array(count)
  const slotRing: number[] = new Array(count)
  const slotDirs: Vec3[] = new Array(count)

  // Keep boosted radii bounded while preserving giant natural parent planets (e.g. Alpine from Moon).
  const maxSafeRadius = count > 1 ? 0.072 * sizeScale : 0.14
  for (let s = 0; s < count; s++) {
    const body = bodies[assigned[s]]
    const slot = layout[s]
    const dx = slot.dAzDeg * spanScale
    const dy = slot.dElevDeg * spanScale
    const rotAz = dx * ct - dy * st
    const rotElev = dx * st + dy * ct
    slotAzDeg[s] = rotAz
    slotElevDeg[s] = clampNum(elevCenterDeg + rotElev, 11, 74)
    const desiredR = Math.min(maxSafeRadius, slot.radius * sizeScale * scaleRatio)
    slotTargetR[s] = body.kind === 'parent' ? Math.max(body.radius, desiredR) : desiredR
    const intrinsicRing = body.id?.split('~')[0] === 'ice' ? 0.90 : 0
    slotRing[s] = Math.max(intrinsicRing, (slot.ringStrength ?? 0) * ease)
    const bAz = azRad + slotAzDeg[s] * DEG_TO_RAD
    const bEl = slotElevDeg[s] * DEG_TO_RAD
    const cbe = Math.cos(bEl), sbe = Math.sin(bEl)
    slotDirs[s] = [Math.sin(bAz) * cbe, sbe, -Math.cos(bAz) * cbe]
  }

  // Pairwise limb-clearance relaxation (including outer ring reach on ringed-conjunction) so giant
  // parent worlds or custom sizeScale never crowd or overlap neighbours.
  for (let pass = 0; pass < 4; pass++) {
    let moved = false
    for (let i = 0; i < count; i++) {
      for (let j = i + 1; j < count; j++) {
        const effI = slotTargetR[i] * (slotRing[i] > 0.01 ? CONVERGENCE_RING_OUTER_FACTOR : 1)
        const effJ = slotTargetR[j] * (slotRing[j] > 0.01 ? CONVERGENCE_RING_OUTER_FACTOR : 1)
        const sep = angularSeparation(slotDirs[i], slotDirs[j])
        const needed = effI + effJ + CONVERGENCE_MIN_LIMB_GAP_RAD
        if (sep < needed) {
          const pushDeg = (needed - sep) * RAD_TO_DEG_CONV * 0.55
          let vx = slotAzDeg[j] - slotAzDeg[i]
          let vy = slotElevDeg[j] - slotElevDeg[i]
          const vl = Math.hypot(vx, vy)
          if (vl < 1e-4) { vx = 1; vy = 0.4 } else { vx /= vl; vy /= vl }
          slotAzDeg[j] += vx * pushDeg
          slotElevDeg[j] = clampNum(slotElevDeg[j] + vy * pushDeg, 11, 74)
          slotAzDeg[i] -= vx * pushDeg * 0.45
          slotElevDeg[i] = clampNum(slotElevDeg[i] - vy * pushDeg * 0.45, 11, 74)
          for (const k of [i, j]) {
            const bAz = azRad + slotAzDeg[k] * DEG_TO_RAD
            const bEl = slotElevDeg[k] * DEG_TO_RAD
            const cbe = Math.cos(bEl), sbe = Math.sin(bEl)
            slotDirs[k][0] = Math.sin(bAz) * cbe
            slotDirs[k][1] = sbe
            slotDirs[k][2] = -Math.cos(bAz) * cbe
          }
          moved = true
        }
      }
    }
    if (!moved) break
  }

  const blendedDir: Vec3 = [0, 1, 0]
  const blendedLight: Vec3 = [0, 1, 0]
  for (let s = 0; s < count; s++) {
    const body = bodies[assigned[s]]
    const targetDir = slotDirs[s]
    const targetR = slotTargetR[s]
    slerpSkyDirection(body.direction, targetDir, ease, blendedDir)
    slerpSkyDirection(body.light, targetLight, ease, blendedLight)
    body.direction[0] = blendedDir[0]; body.direction[1] = blendedDir[1]; body.direction[2] = blendedDir[2]
    body.light[0] = blendedLight[0]; body.light[1] = blendedLight[1]; body.light[2] = blendedLight[2]
    body.radius = body.radius + (targetR - body.radius) * ease
    body.phase = clampNum((1 - (blendedDir[0] * blendedLight[0] + blendedDir[1] * blendedLight[1] + blendedDir[2] * blendedLight[2])) * 0.5, 0, 1)
    body.ringStrength = slotRing[s]
  }

  return convergenceAlignment(bodies)
}

export interface PlanetaryConvergenceSearchOptions {
  /** Start time in seconds (default 0). */
  startTime?: number
  /** Search span in seconds (default 14400 = 4 hours of orbital motion). */
  duration?: number
  /** Coarse samples across `duration` (default 360). */
  steps?: number
  /** Local solar hour [0, 24) to evaluate the sky at (default 19.25, twilight/dusk). */
  hour?: number
  /** Observer latitude in degrees (default 50). */
  latitude?: number
  /** Solar azimuth in degrees (default 0). */
  azimuth?: number
  /** Observer longitude in radians (default 0). */
  longitude?: number
  /** Minimum sin(elevation) above the horizon for a body to count as visible (default 0.05). */
  minElevationSin?: number
}

export interface PlanetaryConvergenceMatch extends PlanetaryConvergenceState {
  /** Room/ephemeris time (seconds) of peak natural multi-planet convergence in the searched window. */
  time: number
  /** Local solar hour used for the evaluation. */
  hour: number
}

/**
 * Deterministic real-orbit planetary convergence finder: searches pure orbital ephemeris
 * (with `sky.convergence` and `sky.eclipsePreview` untouched) over `[startTime, startTime + duration]`
 * to locate the exact epoch where neighbouring worlds gather naturally above the horizon.
 */
export function findPlanetaryConvergence(
  recipe: string,
  options: PlanetaryConvergenceSearchOptions = {},
): PlanetaryConvergenceMatch {
  const startTime = Number.isFinite(options.startTime) ? options.startTime! : 0
  const hour = Number.isFinite(options.hour) ? options.hour! : 19.25
  const latitude = Number.isFinite(options.latitude) ? options.latitude! : 50
  const azimuth = Number.isFinite(options.azimuth) ? options.azimuth! : 0
  const longitude = Number.isFinite(options.longitude) ? options.longitude! : 0
  const minElevationSin = Number.isFinite(options.minElevationSin) ? options.minElevationSin! : 0.05
  const duration = Number.isFinite(options.duration) && options.duration! > 0 ? options.duration! : 14400
  const steps = Math.max(16, Math.round(options.steps ?? 360))
  const sunBuf: Vec3 = [0, 1, 0]
  const state = createPlanetaryConvergenceState()

  const evalScore = (t: number): number => {
    const bodies = surfaceBodiesPure(recipe, t, hour, latitude, azimuth, sunBuf, longitude)
    return convergenceAlignment(bodies, minElevationSin, state).score
  }

  let bestTime = startTime
  let bestScore = -1
  const dt = duration / steps
  for (let i = 0; i <= steps; i++) {
    const t = startTime + i * dt
    const s = evalScore(t)
    if (s > bestScore) { bestScore = s; bestTime = t }
  }

  // Golden-section refinement around the peak natural convergence sample.
  let lo = Math.max(startTime, bestTime - dt)
  let hi = Math.min(startTime + duration, bestTime + dt)
  const phi = (Math.sqrt(5) - 1) * 0.5
  let x1 = hi - phi * (hi - lo), x2 = lo + phi * (hi - lo)
  let f1 = evalScore(x1), f2 = evalScore(x2)
  for (let k = 0; k < 24; k++) {
    if (f1 > f2) {
      hi = x2; x2 = x1; f2 = f1; x1 = hi - phi * (hi - lo); f1 = evalScore(x1)
    } else {
      lo = x1; x1 = x2; f1 = f2; x2 = lo + phi * (hi - lo); f2 = evalScore(x2)
    }
  }
  const finalTime = f1 >= f2 ? x1 : x2
  const finalBodies = surfaceBodiesPure(recipe, finalTime, hour, latitude, azimuth, sunBuf, longitude)
  const finalState = convergenceAlignment(finalBodies, minElevationSin)
  return { ...finalState, time: finalTime, hour }
}

// ---------------------------------------------------------------------------------------
// Runtime / filming sky convergence controller & live telemetry (`window.__miraSky`)
// ---------------------------------------------------------------------------------------

export interface SkyBodyTelemetry {
  id: string | undefined
  kind: CelestialKind | undefined
  direction: Vec3
  radius: number
  elevationDeg: number
  azimuthDeg: number
  phase: number
}

export interface PlanetaryConvergenceLive extends PlanetaryConvergenceState {
  strength: number
  style: ConvergenceStyle
  minSeparationDeg: number
  minLimbGapDeg: number
  minElevationDeg: number
  maxElevationDeg: number
  framing: PlanetaryConvergenceOptions
}

const convergenceFraming: PlanetaryConvergenceOptions = {}
let convergenceFramingVersion = 0

/** Monotonic counter bumped whenever convergence framing overrides change, so Environment refreshes reflections cleanly. */
export function getConvergenceFramingVersion(): number {
  return convergenceFramingVersion
}

function convergenceBearing(options: PlanetaryConvergenceOptions, sun: Readonly<Vec3>): number {
  const az = options.azimuthDeg
  if (az != null && Number.isFinite(az)) return az
  const bearing = Math.hypot(sun[0], sun[2]) > 1e-4 ? Math.atan2(sun[0], -sun[2]) : 0
  return bearing * RAD_TO_DEG_CONV + CONVERGENCE_SUN_AZIMUTH_OFFSET_DEG
}

/** Use the same bearing for the ice arch and the three bodies, including
 * gatherings that follow the sun instead of a pinned filming direction. */
export function getConvergenceFramingAzimuth(sun: Readonly<Vec3>): number {
  return convergenceBearing(convergenceFraming, sun)
}

export const skyConvergenceLive: PlanetaryConvergenceLive = {
  ...createPlanetaryConvergenceState(),
  strength: 0,
  style: 'organic-triad',
  minSeparationDeg: Infinity,
  minLimbGapDeg: Infinity,
  minElevationDeg: 0,
  maxElevationDeg: 0,
  framing: convergenceFraming,
}

const telemetryPool: SkyBodyTelemetry[] = Array.from({ length: MAX_CELESTIAL_BODIES }, () => ({
  id: undefined,
  kind: undefined,
  direction: [0, 1, 0],
  radius: 0,
  elevationDeg: 0,
  azimuthDeg: 0,
  phase: 0,
}))
const liveBodyTelemetry: SkyBodyTelemetry[] = []

/** Update live convergence telemetry from Environment.ts once per frame (zero per-frame heap allocations). */
export function updateSkyConvergenceLive(bodies: readonly SkyCelestialBody[] | null): void {
  const strength = skyConvergence.value
  skyConvergenceLive.strength = strength
  skyConvergenceLive.style = resolveConvergenceStyle(convergenceFraming.style)
  liveBodyTelemetry.length = 0
  if (!bodies || !bodies.length) {
    convergenceAlignment([], 0.05, skyConvergenceLive)
    skyConvergenceLive.minSeparationDeg = Infinity
    skyConvergenceLive.minLimbGapDeg = Infinity
    skyConvergenceLive.minElevationDeg = 0
    skyConvergenceLive.maxElevationDeg = 0
    return
  }
  const n = Math.min(bodies.length, MAX_CELESTIAL_BODIES)
  for (let i = 0; i < n; i++) {
    const b = bodies[i], d = b.direction
    const len = Math.hypot(d[0], d[1], d[2]) || 1
    const nx = d[0] / len, ny = d[1] / len, nz = d[2] / len
    const azDeg = ((Math.atan2(nx, -nz) * RAD_TO_DEG_CONV) % 360 + 360) % 360
    const entry = telemetryPool[i]
    entry.id = b.id
    entry.kind = b.kind
    entry.direction[0] = nx; entry.direction[1] = ny; entry.direction[2] = nz
    entry.radius = b.radius
    entry.elevationDeg = Math.asin(clampNum(ny, -1, 1)) * RAD_TO_DEG_CONV
    entry.azimuthDeg = azDeg
    entry.phase = b.phase
    liveBodyTelemetry[i] = entry
  }
  convergenceAlignment(bodies, 0.05, skyConvergenceLive)
  skyConvergenceLive.minSeparationDeg = Number.isFinite(skyConvergenceLive.minSeparation)
    ? skyConvergenceLive.minSeparation * RAD_TO_DEG_CONV : Infinity
  skyConvergenceLive.minLimbGapDeg = Number.isFinite(skyConvergenceLive.minLimbGap)
    ? skyConvergenceLive.minLimbGap * RAD_TO_DEG_CONV : Infinity
  skyConvergenceLive.minElevationDeg = skyConvergenceLive.minElevation * RAD_TO_DEG_CONV
  skyConvergenceLive.maxElevationDeg = skyConvergenceLive.maxElevation * RAD_TO_DEG_CONV
}

/** Configure optional framing overrides for multi-planet convergence (azimuth, elevation, tilt, span, size, lightSide, style). */
export function setConvergenceFraming(options: PlanetaryConvergenceOptions | null): void {
  convergenceFramingVersion++
  if (!options) {
    delete convergenceFraming.azimuthDeg
    delete convergenceFraming.elevationDeg
    delete convergenceFraming.tiltDeg
    delete convergenceFraming.spanScale
    delete convergenceFraming.sizeScale
    delete convergenceFraming.lightSide
    delete convergenceFraming.style
    return
  }
  if ('azimuthDeg' in options) convergenceFraming.azimuthDeg = options.azimuthDeg
  if ('elevationDeg' in options) convergenceFraming.elevationDeg = options.elevationDeg
  if ('tiltDeg' in options) convergenceFraming.tiltDeg = options.tiltDeg
  if ('spanScale' in options) convergenceFraming.spanScale = options.spanScale
  if ('sizeScale' in options) convergenceFraming.sizeScale = options.sizeScale
  if ('lightSide' in options) convergenceFraming.lightSide = options.lightSide
  if ('style' in options) {
    if (options.style === undefined) delete convergenceFraming.style
    else convergenceFraming.style = options.style
  }
}

export function resetSkyConvergence(): void {
  setConvergenceFraming(null)
  params.set(skyConvergence.def.id, 0)
  params.set(skyConvergenceStyle.def.id, 0)
  updateSkyConvergenceLive(null)
}

export const miraSkyApi = {
  /** Dial multi-planet convergence smoothly in [0, 1] with optional framing/style overrides. */
  setConvergence(strength: number, options?: PlanetaryConvergenceOptions): PlanetaryConvergenceLive {
    if (options !== undefined) setConvergenceFraming(options)
    params.set(skyConvergence.def.id, strength)
    skyConvergenceLive.strength = skyConvergence.value
    skyConvergenceLive.style = resolveConvergenceStyle(convergenceFraming.style)
    return skyConvergenceLive
  },
  /** Select the active organic convergence composition ('organic-triad' | 'ringed-conjunction' | 'glacial-moon-triad' or 0 | 1 | 2). */
  setConvergenceStyle(style: ConvergenceStyle | number): ConvergenceStyle {
    const resolved = resolveConvergenceStyle(style)
    const idx = CONVERGENCE_STYLES.indexOf(resolved)
    if (idx >= 0) params.set(skyConvergenceStyle.def.id, idx)
    setConvergenceFraming({ style: resolved })
    skyConvergenceLive.style = resolved
    return resolved
  },
  /** Aim the convergence grand arc at a compass bearing (deg, 0=N/-Z, 90=E/+X), elevation (deg), and tilt (deg). Pass null alone to restore default framing. */
  aimConvergence(azimuthDeg: number | null, elevationDeg?: number, tiltDeg?: number): void {
    if (azimuthDeg === null && elevationDeg === undefined && tiltDeg === undefined) {
      setConvergenceFraming(null)
      return
    }
    const next: PlanetaryConvergenceOptions = { azimuthDeg }
    if (elevationDeg !== undefined) next.elevationDeg = elevationDeg
    if (tiltDeg !== undefined) next.tiltDeg = tiltDeg
    setConvergenceFraming(next)
  },
  /** Aim the convergence arc directly along a world-space forward direction `[x, y, z]`. Returns bearing in degrees. */
  aimConvergenceAlong(forward: readonly [number, number, number], elevationDeg?: number, tiltDeg?: number): number {
    const h = Math.hypot(forward[0], forward[2])
    const bearing = h > 1e-6 ? ((Math.atan2(forward[0], -forward[2]) * RAD_TO_DEG_CONV) % 360 + 360) % 360 : 0
    const next: PlanetaryConvergenceOptions = { azimuthDeg: bearing }
    if (elevationDeg !== undefined) next.elevationDeg = elevationDeg
    if (tiltDeg !== undefined) next.tiltDeg = tiltDeg
    setConvergenceFraming(next)
    return bearing
  },
  /** Reset sky.convergence to 0 and clear custom convergence framing overrides. */
  clearConvergence(): void {
    resetSkyConvergence()
  },
  /** Deterministic pure-orbit planetary convergence epoch finder. */
  findConvergence: findPlanetaryConvergence,
  /** Live per-frame convergence state snapshot. */
  get convergence(): PlanetaryConvergenceLive { return skyConvergenceLive },
  /** Live per-frame visible celestial body telemetry. */
  get bodies(): readonly SkyBodyTelemetry[] { return liveBodyTelemetry },
}

if (typeof window !== 'undefined') Object.assign(window, { __miraSky: miraSkyApi })
