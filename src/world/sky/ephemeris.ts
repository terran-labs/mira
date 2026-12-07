import { orbitalPaths, planetSolarHour, solarDeclination, type OrbitBody } from '../../ui/galaxy/Galaxy'
import { ORDINARY_BODY, PLANETS } from '../planets'
import { sunDirection, type Vec3 } from './skyMath'
import { defineParam } from '../../../shared/params'

export const MAX_CELESTIAL_BODIES = 8
export const celestialScale = defineParam({ id: 'sky.celestialScale', label: 'Celestial disk scale',
  group: 'Sky', scope: 'client', default: 0.11, min: 0.025, max: 0.25, step: 0.005 })
/** Keep the parent prominent from its moon, per the art guide. Each disk
 * still follows its own angular size as the surface observer moves. */
const PARENT_MAGNIFICATION = 1.9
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
  return { bodies, paths, indexById, neighbors }
}
let system: ReturnType<typeof celestialSystem> | undefined
let landed: string | undefined
let landedPrefix: string | undefined
export function enterCelestialSystem(bodies: readonly Body[], id: string) {
  system = celestialSystem(bodies)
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
) {
  const observer = model.paths[index]
  const spin = spinForSolarHour(position, hour)
  const scale = celestialScale.value
  const out: { id: string | undefined; direction: Vec3; radius: number; orbitalRadius: number; parent: boolean; light: Vec3; phase: number; color: number }[] = []
  const related = model.neighbors?.[index]
  const count = related ? related.length : model.paths.length
  for (let k = 0; k < count && out.length < MAX_CELESTIAL_BODIES; k++) {
    const i = related ? related[k] : k
    const path = model.paths[i]
    if (!related && path.parent !== index && observer.parent !== i) continue
    const at = path.positionAt(time)
    const ox = position[0] - at[0], oy = position[1] - at[1], oz = position[2] - at[2]
    _offset[0] = ox; _offset[1] = oy; _offset[2] = oz
    const centerDistance = Math.sqrt(ox * ox + oy * oy + oz * oz)
    const direction = sunDirection(planetSolarHour(_offset, spin), latitude, azimuth, undefined, solarDeclination(_offset))
    // Move the eye from the planet centre onto the surface directly below the observer.
    direction[1] -= observer.radius / centerDistance
    const length = Math.sqrt(direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2])
    const invLength = 1 / length
    direction[0] *= invLength; direction[1] *= invLength; direction[2] *= invLength
    const orbitalRadius = Math.asin(Math.min(1, path.radius / (length * centerDistance)))
    const parent = observer.parent === i
    const radius = orbitalRadius * scale * (parent ? PARENT_MAGNIFICATION : 1)
    const light = sunDirection(planetSolarHour(at, spin), latitude, azimuth, undefined, solarDeclination(at))
    const phase = (1 - (direction[0] * light[0] + direction[1] * light[1] + direction[2] * light[2])) * 0.5
    out.push({ id: model.bodies[i].id, direction, radius, orbitalRadius, parent, light, phase, color: model.bodies[i].color })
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
export function surfaceSky(recipe: string, time: number, hour: number, latitude: number, azimuth: number, sun: Vec3) {
  system ??= celestialSystem(PLANETS.map(p => ({ ...(p.body ?? ORDINARY_BODY), id: p.id, color: p.swatch[0] })))
  const id = landedPrefix === recipe && landed ? landed : recipe
  const index = system.indexById.get(id) ?? -1
  const path = index >= 0 ? system.paths[index] : undefined
  if (!path) {
    sunDirection(hour, latitude, azimuth, sun, 0)
    return []
  }
  const position = path.positionAt(time)
  sunDirection(hour, latitude, azimuth, sun, solarDeclination(position))
  return projectAt(system, index, position, time, hour, latitude, azimuth)
}
