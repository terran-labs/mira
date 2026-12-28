import { orbitalPaths, planetSolarHour, solarDeclination, trojanPaths, type OrbitBody } from '../../ui/galaxy/Galaxy'
import { ORDINARY_BODY, PLANETS } from '../planets'
import { sunDirection, type Vec3 } from './skyMath'
import { parentDirection } from './parentSky'
import { defineParam } from '../../../shared/params'
import { lobbyResonantOrbits, skyNeighbourWorlds } from '../../../shared/previewParams'
import { planetDayLength, seasonOrbitTime, seasonsOn, SUMMER_DECLINATION, sunPath } from './dayCycle'

export const MAX_CELESTIAL_BODIES = 8
export const celestialScale = defineParam({ id: 'sky.celestialScale', label: 'Celestial disk scale',
  group: 'Sky', scope: 'client', default: 0.11, min: 0.025, max: 0.25, step: 0.005 })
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
  const spin = spinForSolarHour(position, hour)
  const scale = celestialScale.value
  const out: { id: string | undefined; direction: Vec3; radius: number; orbitalRadius: number; parent: boolean; kind?: CelestialKind; light: Vec3; phase: number; color: number; spin?: number }[] = []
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
    out.push({ id: bodyId, direction, radius, orbitalRadius, parent, kind, light, phase, color: model.bodies[i].color, spin: bodySpin })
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
    out.push({ id: `${model.bodies[index].id}:trojan${trojan.lead > 0 ? 'L4' : 'L5'}`, direction, radius, orbitalRadius: Math.asin(Math.min(1, trojan.radius / centerDistance)), parent: false, kind: 'trojan', light, phase, color: 0x9a938b, spin: (time * 0.015) % (Math.PI * 2) })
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
      out.push({ id: `${id}:moonlet${k + 1}`, direction, radius, orbitalRadius: radius / scale, parent: false, kind: 'moonlet', light, phase, color: 0xa9a7a2, spin: turn })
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
  return projectAt(system, index, position, time, hour, latitude, azimuth, orbitTime, longitude, everyWorld, neighbours)
}
