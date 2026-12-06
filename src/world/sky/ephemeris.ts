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
  return { bodies, paths: orbitalPaths(bodies) }
}
let system: ReturnType<typeof celestialSystem> | undefined
let landed: string | undefined
export function enterCelestialSystem(bodies: readonly Body[], id: string) {
  system = celestialSystem(bodies)
  landed = id
}

/** Rotate a lobby vector into the observer's east, up, north frame with the
 * same meridian and axial tilt used for the sun. Galaxy measures incoming light. */
export function projectCelestials(model: ReturnType<typeof celestialSystem>, id: string, time: number, hour: number, latitude: number, azimuth: number) {
  const index = model.bodies.findIndex(b => b.id === id)
  const observer = model.paths[index]
  if (!observer) return []
  const position = observer.positionAt(time)
  const spin = spinForSolarHour(position, hour)
  const local = (incoming: Vec3) => sunDirection(planetSolarHour(incoming, spin), latitude, azimuth, undefined, solarDeclination(incoming))
  return model.paths.flatMap((path, i) => {
    if (path.parent !== index && observer.parent !== i) return []
    const at = path.positionAt(time)
    const ox = position[0] - at[0], oy = position[1] - at[1], oz = position[2] - at[2]
    const offset: Vec3 = [ox, oy, oz]
    const centerDistance = Math.sqrt(ox * ox + oy * oy + oz * oz)
    const direction = local(offset)
    // Move the eye from the planet centre onto the surface directly below the observer.
    direction[1] -= observer.radius / centerDistance
    const length = Math.sqrt(direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2])
    const invLength = 1 / length
    direction[0] *= invLength; direction[1] *= invLength; direction[2] *= invLength
    const orbitalRadius = Math.asin(Math.min(1, path.radius / (length * centerDistance)))
    const parent = observer.parent === i
    const radius = orbitalRadius * celestialScale.value * (parent ? PARENT_MAGNIFICATION : 1)
    const light = local(at)
    const phase = (1 - (direction[0] * light[0] + direction[1] * light[1] + direction[2] * light[2])) * 0.5
    return [{ id: model.bodies[i].id, direction, radius, orbitalRadius, parent, light, phase, color: model.bodies[i].color }]
  }).slice(0, MAX_CELESTIAL_BODIES)
}
export function spinForSolarHour(position: readonly [number, number, number], hour: number) {
  return (planetSolarHour(position, 0) - hour) * Math.PI / 12
}
export function surfaceSky(recipe: string, time: number, hour: number, latitude: number, azimuth: number, sun: Vec3) {
  system ??= celestialSystem(PLANETS.map(p => ({ ...(p.body ?? ORDINARY_BODY), id: p.id, color: p.swatch[0] })))
  const id = landed?.split('~')[0] === recipe ? landed : recipe
  const path = system.paths[system.bodies.findIndex(body => body.id === id)]
  sunDirection(hour, latitude, azimuth, sun, path ? solarDeclination(path.positionAt(time)) : 0)
  return projectCelestials(system, id, time, hour, latitude, azimuth)
}
