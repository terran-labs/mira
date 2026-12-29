import { smoothstep } from '../noise'
import type { CavernPlacement } from './cavernShape'

// Two triangles per reflected light, out of the spring's water budget.
export const SPRING_MIRRORS = 60
export const POOL_RINGS = 6
export const POOL_SIDES = 32
// Map local metres to ring coordinates using the water mesh's first two axes.
export function poolDepthSampler(p: Float32Array, flow: Float32Array) {
  const z = 3 * (1 + POOL_SIDES / 4)
  const ax = p[3] - p[0], az = p[5] - p[2], bx = p[z] - p[0], bz = p[z + 2] - p[2]
  const scale = 1 / (ax * bz - az * bx)
  return (x: number, z: number) => {
    x -= p[0]
    z -= p[2]
    return mirrorDepth(flow, (x * bz - z * bx) * scale, (z * ax - x * az) * scale)
  }
}

// A retained hall can get its near mesh after the terrain has a new placement.
// Both keys share the measurements. Neither holds the other placement alive.
interface SpringSurface {
  depth?: ReturnType<typeof poolDepthSampler>
  floor?: Float32Array
}
export const springSurfaces = new WeakMap<CavernPlacement, SpringSurface>()
export function springSurface(c: CavernPlacement): SpringSurface {
  let surface = springSurfaces.get(c)
  if (!surface) springSurfaces.set(c, surface = {})
  return surface
}

// Invert the concentric mesh in springWater. Resolve the hit into its
// two neighbouring spokes, then interpolate signed depth on the same
// triangle as the water shader. No search through the collider per light.
const angle = 2 * Math.PI / POOL_SIDES
const invSin = 1 / Math.sin(angle)
function mirrorDepth(flow: Float32Array, x: number, z: number): number {
  // x and z are offsets from the mesh centre, in units of one ring.
  if (x*x + z*z > POOL_RINGS * POOL_RINGS) return 0
  const sector = Math.floor(Math.atan2(z, x) / angle)
  const a = sector * angle
  const right = Math.max(0, (z * Math.cos(a) - x * Math.sin(a)) * invSin)
  const left = Math.max(0, (x * Math.sin(a + angle) - z * Math.cos(a + angle)) * invSin)
  const radius = left + right
  if (radius >= POOL_RINGS) return 0
  const row = Math.floor(radius), f = radius - row
  const j = (sector + POOL_SIDES) % POOL_SIDES
  const i = 4 * (1 + row * POOL_SIDES + j) + 3
  const k = i + (j === POOL_SIDES - 1 ? 1 - POOL_SIDES : 1) * 4
  const inner = row ? flow[i - 4 * POOL_SIDES] : flow[3]
  // The diagonal runs from the left inner vertex to the right outer one.
  const outerRight = Math.min(f, right / (row + 1))
  const depth = inner * (1 - f) + flow[i] * (f - outerRight) + flow[k] * outerRight
  if (!row || outerRight < f) return depth
  const innerRight = Math.max(0, right - f * (row + 1)) / row
  return depth + (flow[k - 4 * POOL_SIDES] - inner) * innerRight
}

// Keep the pool centre fixed. Stretch the quiet run to the foot in deep
// side galleries, leaving the upper fan at the same scale on the wall.
export function fanReach(c: CavernPlacement, u: number) {
  const extra = Math.max(0, c.mineralPool!.radius / 0.64 - 13)
  return u - extra * smoothstep(0, 10 + extra, u)
}

// The area below the waterline is small. Keep just those upward faces
// instead of retaining a whole near mesh after a visit. The page receives
// the same array from the worker and from the fallback.
export function poolFloor(c: CavernPlacement, faces: Float32Array, x: number, z: number) {
  const surface = c.mineralPool!.surface
  x = Math.fround(x - c.centreX)
  z = Math.fround(z - c.centreZ)
  for (let i = 0; i < faces.length; i += 9) {
    const ax = faces[i], az = faces[i+2]
    const bx = faces[i+3], bz = faces[i+5], cx = faces[i+6], cz = faces[i+8]
    if (x < Math.min(ax, bx, cx) || x > Math.max(ax, bx, cx)
      || z < Math.min(az, bz, cz) || z > Math.max(az, bz, cz)) continue
    const det = (bx-ax)*(cz-az) - (cx-ax)*(bz-az)
    const b = ((x-ax)*(cz-az) - (z-az)*(cx-ax)) / det
    const d = ((z-az)*(bx-ax) - (x-ax)*(bz-az)) / det
    if (b >= -1e-6 && d >= -1e-6 && b+d <= 1.000001) {
      return faces[i+1]*(1-b-d) + faces[i+4]*b + faces[i+7]*d
    }
  }
  return undefined
}

function softMax(a: number, b: number) {
  return Math.max(a, b) + Math.max(0, 0.05 - Math.abs(a - b)) ** 2 / 0.2
}

/** u measures metres from the turnaround towards the wall, v follows the beds.
 * The quiet side of the pool extends under rock. The other side grows calcite.
 * Keep the whole turning circle shallow, including the approach from the fork. */
export function fanBed(c: CavernPlacement, u: number, v: number, clearance: number, grade: number): number {
  const tall = c.kind !== 'volcano-chamber'
  const side = tall ? -v : v
  const phase = (c.seed & 255) * 0.02454
  const distance = Math.hypot(u, side)
  u = fanReach(c, u)
  const r = Math.hypot(u - 3.4, (side - 0.4) * 1.12)
  const shore = r + 0.38 * Math.sin(v * 0.67 + phase) + 0.26 * Math.cos(u * 0.59 + v * 0.48)
  // Rounded intersections of the lane, the sloping bank and the deeper
  // side channel. Taking the steeper surface avoids adding the gradients.
  // A low shelf joins the side channel to the turning pool. Two tongues
  // of dry sand reach into the opposite bank without steepening the lane.
  const inlet = tall ? 2.85 * smoothstep(0, -5, u) * smoothstep(8, 1, Math.abs(side)) : 0
  const shelf = Math.max(smoothstep(0, 6, side) * 2.65, inlet)
  const spit = Math.exp(-((u - 1.1 + side * 0.35) ** 2) / 6) * smoothstep(0, -5, side)
  const bar = Math.exp(-((side - 1.8 + u * 0.38) ** 2) / 5) * smoothstep(1, -3, u)
  const ramp = (shore - 7.55 - shelf + 2.1 * spit + 1.75 * bar) * 0.052
  const shallows = -0.097 + 0.017 * Math.sin(0.59*u + phase) * Math.cos(0.52*side) - 0.009*shelf
  // In small turnarounds the wide shelf can reach the last floor cell.
  // Bring it above water before that cell climbs into the gallery wall.
  const toWall = c.mineralPool!.radius / 0.64 - distance
  const approach = softMax(ramp, (2.25 - toWall) * 0.064)
  const bank = softMax(shallows, -softMax(-grade, -approach))
  // Keep one whole floor cell beside the lane on the gentle grade. Otherwise
  // a triangle connecting the channel to the lane cuts across the turn.
  const channel = softMax(-0.56, softMax(0.38 - 0.26 * clearance, 0.71 - 0.2 * side))
  // A return of rock closes the near end of the deep channel. Two low
  // shoulders break the grazing silhouette where it meets the wall.
  const outer = softMax((r - 10.9) * 0.214, (3.35 - u) * 0.21)
  const wall = (0.7 - toWall) * 0.255
  const shoulder = softMax(3.15 - Math.hypot(u - 2.6, side - 10), 2.3 - Math.hypot(u - 7, side - 11.1))
  const shallowsEdge = softMax(bank, 0.061 * shoulder)
  const channelEdge = softMax(outer, 0.23 * shoulder)
  const bed = -softMax(-shallowsEdge, -softMax(channel, softMax(wall, channelEdge)))
  return terrace(c, u, side, clearance, bed)
}

// Overlapping deposits form the ledges. Their interiors dip below a thin
// calcite lip. Asking for the water instead returns only a retained basin.
// Distances are in the same fan coordinates as the fluted wall.
export function terrace(c: CavernPlacement, u: number, side: number, clearance: number, bed?: number): number {
  if (clearance <= 1.55 || u < 6 || u > 16 || Math.abs(side) > 8) return bed ?? 0
  const phase = (c.seed & 255) * 0.02454
  const x = side + 0.15 * Math.sin(2.2 * u + side + phase)
  const y = u + 0.12 * Math.cos(x * 2.5 + u) + 0.08 * Math.sin(x * 4.3 + phase)
  const edge = smoothstep(1.55, 2.25, clearance) * smoothstep(16, 14, u) * smoothstep(8, 6.4, Math.abs(side))
  let floor = bed ?? 0, water = 0
  function deposit(across: number, reach: number, width: number, length: number, tilt: number, level: number) {
    const d = x - across
    const a = d / width, b = (y - reach + d * tilt) / length
    const r = Math.hypot(a, b)
    if (r > 1.42) return
    // Let each fan lobe spread into its own scalloped bay. The upstream
    // side tucks under the next lobe, leaving a rounded downhill lip.
    const theta = Math.atan2(b, a)
    const radius = r * (1 + 0.085 * Math.sin(5 * theta + phase + across)
      + 0.048 * Math.cos(7 * theta + reach + phase))
    if (radius >= 1.22) return
    const fill = smoothstep(1.22, 0.93, radius) * edge
    const lip = smoothstep(0.6, 0.91, radius)
    const rise = level - 0.095 + lip * (0.13 + 0.02 * Math.sin(3.3 * d + phase))
    floor += fill * Math.max(0, rise - floor)
    if (fill > 0.99 && radius < 0.83) water = level
  }
  if (c.kind === 'volcano-chamber') {
    deposit(-1.8, 10.12, 2.21, 1.68, 0.24, 0.26)
    deposit(1.05, 11.03, 1.65, 1.39, -0.35, 0.43)
    deposit(-2.72, 11.72, 1.84, 1.43, -0.18, 0.84)
  } else {
    deposit(-1.93, 10.56, 2.05, 1.89, 0.31, 0.36)
    deposit(0.68, 11.36, 1.43, 1.28, -0.29, 0.25)
    deposit(-1.42, 11.89, 1.72, 1.4, -0.14, 0.88)
  }
  return bed === undefined ? water : floor
}
