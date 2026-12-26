import { wrapDelta } from '../../../../shared/wrap'
import { glacialFissure } from '../../flora/glacialFissure'
import { glacialFieldPhases } from '../../terrain/glacialFields'
import type { CreaturePath } from '../plan'
import type { WorldPlant } from '../plantClearance'
import { coatRadius } from './yetiCrowd'

type Point = { x: number; z: number }
export interface Meadow {
  plants: readonly WorldPlant[]
  seed: number
  clear?: (x: number, z: number, radius: number) => boolean
  ground: (x: number, z: number) => number
}

// Round the corners, then resample by distance so legOn and the feet
// agree on how far the body has walked even in the bend by the fire.
function track(points: Point[]): CreaturePath {
  for (let pass = 0; pass < 3; pass++) {
    const curve = [points[0]]
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i]
      for (const t of [.25, .75]) curve.push({ x: a.x + (b.x-a.x)*t, z: a.z + (b.z-a.z)*t })
    }
    curve.push(points[points.length - 1])
    points = curve
  }
  const distance = [0]
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i]
    distance.push(distance[i - 1] + Math.hypot(b.x-a.x, b.z-a.z))
  }
  const length = distance[distance.length - 1], n = 1 + Math.ceil(length / .05), ds = length / (n - 1)
  const x = new Float64Array(n), z = new Float64Array(n), hx = new Float64Array(n), hz = new Float64Array(n)
  for (let i = 0, k = 1; i < n; i++) {
    const d = Math.min(length, i * ds)
    while (distance[k] < d) k++
    const a = points[k - 1], b = points[k], t = (d-distance[k-1])/(distance[k]-distance[k-1])
    x[i] = a.x + (b.x-a.x)*t
    z[i] = a.z + (b.z-a.z)*t
  }
  for (let i = 0; i < n; i++) {
    const l = Math.max(0, i-2), r = Math.min(n-1, i+2)
    const dx = x[r]-x[l], dz = z[r]-z[l], d = Math.hypot(dx, dz)
    hx[i] = dx / d
    hz[i] = dz / d
  }
  return { n, x, z, hx, hz, length, ds, u: new Float64Array(n) }
}

// The nearest point of every segment must clear the reserved disc.
// Checking only the samples would miss a grazing contact between them.
export function misses(path: Pick<CreaturePath, 'x' | 'z'>, p: Point, r: number) {
  const { x, z } = path
  for (let k = 1; k < x.length; k++) {
    const ax = x[k-1] - p.x, az = z[k-1] - p.z, dx = x[k]-x[k-1], dz = z[k]-z[k-1]
    const t = Math.max(0, Math.min(1, -(ax*dx + az*dz) / (dx*dx + dz*dz || 1)))
    if ((ax + dx*t)**2 + (az + dz*t)**2 < r*r) return false
  }
  return true
}

function part(path: CreaturePath, first: number, last: number): CreaturePath {
  const { x, z, hx, hz, ds } = path
  const n = last - first + 1
  return { n, length: ds*(n-1), ds, u: new Float64Array(n),
    x: x.slice(first, last+1), z: z.slice(first, last+1),
    hx: hx.slice(first, last+1), hz: hz.slice(first, last+1) }
}

type Route = { path: CreaturePath; radius: number; goal: Point }
type Goal = Point & { hx: number; hz: number; score: number }

// Only the stretch from the seat to the wait is shared. Once past the
// wait, the walker can go back and forth independently of the clock.
function separate(a: CreaturePath, first: number, b: CreaturePath, gap: number) {
  // Cover each half metre of the private stretch with one padded disc.
  for (let k = first; k < a.n; k += 10) {
    const end = Math.min(k + 10, a.n - 1), mid = (k + end) >> 1
    if (!misses(b, { x: a.x[mid], z: a.z[mid] }, gap + (end - mid)*a.ds)) return false
  }
  return true
}

/** Choose a picking place on the near edge of a patch. Later walkers
 * can use another side of the same plant if both coats still fit. */
export function meadowTrails(h: Point, size: number, meadow: Meadow) {
  const phases = glacialFieldPhases(meadow.seed)
  const plants: WorldPlant[] = []
  for (const p of meadow.plants) {
    const dx = wrapDelta(h.x, p.x, size), dz = wrapDelta(h.z, p.z, size)
    if (dx*dx + dz*dz < 65**2) plants.push({ ...p, x: h.x + dx, z: h.z + dz })
  }
  const chosen: Route[] = []
  return (i: number, approach: Point[], turn: number, safe: (path: CreaturePath) => boolean) => {
    const radius = coatRadius(i)
    const gate = approach.at(-1)!, before = approach.at(-2)!
    const dir = Math.atan2(gate.z-before.z, gate.x-before.x)
    const goals: Goal[] = []
    for (const p of plants) {
      if (p.trunkRadius) continue
      const dx = p.x-gate.x, dz = p.z-gate.z, d = Math.hypot(dx, dz)
      if (d > 36 || d < p.reach + radius + 2) continue
      const angle = Math.atan2(dz, dx)
      for (const side of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6]) {
        const hx = Math.cos(angle + side * .36), hz = Math.sin(angle + side * .36)
        const reach = p.reach + radius + .07
        const x = p.x - hx*reach, z = p.z - hz*reach
        const score = Math.abs(d - 17) + Math.abs(side)*2
        goals.push({ x, z, hx, hz, score })
      }
    }
    // If no patch can be reached, favour a high shoulder looking down
    // over lower ground. Several distances let us stop before a fault.
    const height = meadow.ground
    const views: Goal[] = []
    for (const length of [15, 10, 6]) for (let j = -5; j <= 5; j++) {
      const hx = Math.cos(dir + j*.235), hz = Math.sin(dir + j*.235)
      const x = gate.x + length*hx, z = gate.z + length*hz
      // A second lookout beside the first one would keep both walkers
      // in the shared aisle almost to the end of their outings.
      const spread = Math.min(10, ...chosen.map(r => Math.hypot(x-r.goal.x, z-r.goal.z)))
      const score = height(x + 10*hx, z + 10*hz) - height(x,z) - .6*length - spread
      views.push({ x, z, hx, hz, score })
    }
    const rank = (a: Goal, b: Goal) => a.score - b.score
    for (const options of [goals.sort(rank), views.sort(rank)]) {
      let fallback: CreaturePath | undefined
      for (const goal of options) {
      const { x, z, hx, hz } = goal
      if (plants.some(p => (p.x-x)**2 + (p.z-z)**2 < (p.reach+radius)**2) ||
        chosen.some(r => !misses(r.path, goal, radius + r.radius))) continue
      const dx = x-gate.x, dz = z-gate.z, d = Math.hypot(dx,dz)
      if (d < 3 || dx*Math.cos(dir)+dz*Math.sin(dir) < -.2*d) continue
      // Ease away from the trodden path, bow round the patch and finish
      // facing the leaves. Try either side before giving up this goal.
      for (const bend of [.14, -.14, .34, -.34, 0]) {
        const mid = { x: gate.x + .45*dx - bend*dz, z: gate.z + .45*dz + bend*dx }
        const lead = Math.min(3, d*.27)
        const near = { x: x-lead*hx, z: z-lead*hz }
        // On the far side, turn round the outside of the patch first.
        // Otherwise the final tangent makes a hairpin through the leaves.
        const route = [mid]
        if (hx*dx + hz*dz < 0) {
          const sweep = Math.sign(dx*hz - dz*hx) * 5
          route.push({ x: near.x - hx*2 + hz*sweep, z: near.z - hz*2 - hx*sweep })
        }
        const path = track([...approach, ...route, near, goal])
        if (!clear(path) || !safe(path)) continue
        fallback ??= path
        if (chosen.every(r => separate(path, fork(path), r.path, r.radius+radius) &&
          separate(r.path, fork(r.path), path, r.radius+radius))) return reserve(path)
      }
      }
      if (fallback) return reserve(fallback)
    }

    function fork(p: CreaturePath) {
      return Math.min(p.n-1, Math.ceil(18/p.ds))
    }

    function reserve(path: CreaturePath) {
      const last = path.n-1
      chosen.push({ path, radius, goal: { x: path.x[last], z: path.z[last] } })
      // Choose the split after every route has been drawn.
      return () => {
        for (let split = Math.ceil(11/path.ds); split < last-20; split += 10) {
          if (chosen.every(r => r.path === path || separate(path, split, r.path, radius+r.radius)))
            return { back: part(path, 0, split), forage: part(path, split, last) }
        }
        return { back: path, forage: undefined }
      }
    }

    function clear(path: CreaturePath) {
      if (plants.some(p => !misses(path, p, p.reach + radius)) ||
        chosen.some(r => !misses(path, r.goal, r.radius + radius))) return false
      const { x, z, hx, hz, ds } = path
      for (let k = 0; k < path.n; k++) {
        if (glacialFissure(x[k], z[k], size, phases)) return false
        if (k % 8 === 0 && meadow.clear && !meadow.clear(x[k], z[k], radius + 4*ds)) return false
        // Preserve the turns inside the surveyed camp. Outside, reject
        // bends tighter than this walker's turning circle.
        if (k >= 6 && (x[k]-h.x)**2 + (z[k]-h.z)**2 > 10**2 &&
          (hx[k]-hx[k-6])**2 + (hz[k]-hz[k-6])**2 > (6*ds/turn)**2) return false
      }
      return true
    }
  }
}
