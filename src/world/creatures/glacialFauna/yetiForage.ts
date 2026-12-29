import { wrapDelta } from '../../../../shared/wrap'
import { glacialFissure } from '../../flora/glacialFissure'
import { glacialFieldPhases } from '../../terrain/glacialFields'
import type { CreaturePath } from '../plan'
import type { WorldPlant } from '../plantClearance'
import { coatRadius } from './yetiCrowd'

const PROBE_STRIDE = 12
type Point = { x: number; z: number }
export interface Meadow {
  plants: readonly WorldPlant[]
  seed: number
  clear?: (x: number, z: number, radius: number) => boolean
  ground: (x: number, z: number) => number
}

// Round the corners, then resample by distance so legOn and the feet
// agree on how far the body has walked even in the bend by the fire.
export function track(points: Point[], blocked: (p: Point) => boolean,
  passable: (x: number, z: number) => boolean, h: Point, turn: number): CreaturePath | undefined {
  for (let pass = 0; pass < 3; pass++) {
    const curve = [points[0]]
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i]
      for (const t of [.25, .75]) curve.push({ x: a.x + (b.x-a.x)*t, z: a.z + (b.z-a.z)*t })
    }
    curve.push(points[points.length - 1])
    points = curve
  }
  // A fine sample is at most 2.5 cm along the curve from each of
  // these vertices. Reject only certain hits before building the arrays.
  if (points.some(blocked)) return
  const distance = [0]
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i]
    distance.push(distance[i - 1] + Math.hypot(b.x-a.x, b.z-a.z))
  }
  const length = distance[distance.length - 1], n = 1 + Math.ceil(length / .05), ds = length / (n - 1)
  // Probe the exact same samples as the fine curve. A coarse miss
  // proves the trail is blocked. A pass still needs the full check.
  for (let i = 0, k = 1; i < n; i += PROBE_STRIDE) {
    const d = Math.min(length, i * ds)
    while (distance[k] < d) k++
    const a = points[k - 1], b = points[k], t = (d-distance[k-1])/(distance[k]-distance[k-1])
    if (!passable(a.x + (b.x-a.x)*t, a.z + (b.z-a.z)*t)) return
  }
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
    // Preserve the turns inside the surveyed camp. Outside, reject
    // bends tighter than this walker's turning circle.
    if (i >= 6 && (x[i]-h.x)**2 + (z[i]-h.z)**2 > 10**2 &&
      (hx[i]-hx[i-6])**2 + (hz[i]-hz[i-6])**2 > (6*ds/turn)**2) return
  }
  return { n, x, z, hx, hz, length, ds, u: new Float64Array(n) }
}

// The nearest point of every segment must clear the reserved disc.
// Checking only the samples would miss a grazing contact between them.
export function misses(path: Pick<CreaturePath, 'x' | 'z'> & { ds?: number }, p: Point, r: number) {
  const { x, z } = path
  // A block of sixteen segments cannot reach farther than sixteen
  // strides of the sampler. A deformed car detour has no such bound.
  const reach = r + 16 * (path.ds ?? Infinity)
  for (let k = 1; k < x.length; k++) {
    const ax = x[k-1] - p.x, az = z[k-1] - p.z
    if (ax*ax + az*az > reach*reach) { k += 15; continue }
    const dx = x[k]-x[k-1], dz = z[k]-z[k-1]
    const t = Math.max(0, Math.min(1, -(ax*dx + az*dz) / (dx*dx + dz*dz || 1)))
    if ((ax + dx*t)**2 + (az + dz*t)**2 < r*r) return false
  }
  return true
}

export function trailPart(path: CreaturePath, first: number, last: number): CreaturePath {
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
function splitTrail(path: CreaturePath, radius: number, chosen: Route[]) {
  const { x, z, n, ds } = path
  // Each candidate split shares the same tail. Test each half-metre
  // once, walking back from the goal until another trail is in reach.
  const first = Math.ceil(11/ds)
  let split = n
  for (let k = first + 10*Math.floor((n-1-first)/10); k >= first; k -= 10) {
    const last = Math.min(k + 10, n - 1), mid = (k + last) >> 1
    const p = { x: x[mid], z: z[mid] }
    const pad = (last-mid)*ds
    if (chosen.some(r => r.path !== path && !misses(r.path, p, radius + r.radius + pad))) break
    split = k
  }
  return split < n-21
    ? { back: trailPart(path, 0, split), forage: trailPart(path, split, n-1) }
    : { back: path, forage: undefined }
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
  // Walkers leaving by the same side see the same set of lookouts.
  // Only their spacing from earlier reservations changes.
  const viewsBySide = new Map<number, Goal[]>()
  function lookouts(gate: Point, dir: number) {
    let views = viewsBySide.get(dir)
    if (views) return views
    views = []
    const height = meadow.ground
    for (const length of [15, 10, 6]) for (let j = -5; j <= 5; j++) {
      const hx = Math.cos(dir + j*.235), hz = Math.sin(dir + j*.235)
      const x = gate.x + length*hx, z = gate.z + length*hz
      const score = height(x + 10*hx, z + 10*hz) - height(x,z) - .6*length
      views.push({ x, z, hx, hz, score })
    }
    viewsBySide.set(dir, views)
    return views
  }

  return function* choose(i: number, approach: Point[], turn: number, onGrid: (x: number, z: number) => boolean,
    safe: (path: CreaturePath) => boolean) {
    const radius = coatRadius(i)
    const gate = approach.at(-1)!, before = approach.at(-2)!
    const dir = Math.atan2(gate.z-before.z, gate.x-before.x)
    const obstacles = plants.map(p => ({ x: p.x, z: p.z, r: p.reach + radius }))
    for (const r of chosen) obstacles.push({ ...r.goal, r: r.radius + radius })
    function blocked(p: Point) {
      for (const q of obstacles) {
        if ((p.x-q.x)**2 + (p.z-q.z)**2 < (q.r-.026)**2) return true
      }
      return false
    }
    const passable = (x: number, z: number) => onGrid(x, z) && !glacialFissure(x, z, size, phases)
    if (!passable(approach[0].x, approach[0].z)) return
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
    function* destinations() {
      const rank = (a: Goal, b: Goal) => a.score - b.score
      yield* goals.sort(rank)
      // Try lookouts only after exhausting every reachable plant.
      const views = lookouts(gate, dir).map(p => {
        const spread = Math.min(10, ...chosen.map(r => Math.hypot(p.x-r.goal.x, p.z-r.goal.z)))
        return { ...p, score: p.score - spread }
      })
      yield* views.sort(rank)
    }
    for (const goal of destinations()) {
      yield
      const { x, z, hx, hz } = goal
      if (!passable(x, z) || plants.some(p => (p.x-x)**2 + (p.z-z)**2 < (p.reach+radius)**2) ||
        chosen.some(r => !misses(r.path, goal, radius + r.radius))) continue
      const dx = x-gate.x, dz = z-gate.z, d = Math.hypot(dx,dz)
      if (d < 3) continue
      const forward = dx*Math.cos(dir)+dz*Math.sin(dir)
      if (forward < -.2*d) continue
      // Ease away from the trodden path, bow round the patch and finish
      // facing the leaves. Try either side before giving up this goal.
      const offsets = [.14, -.14, .34, -.34, 0]
      // A tight turn lets the younger walkers double back behind the tents.
      if (turn < 1 && forward < .3*d) offsets.push(.52, -.52, .72, -.72)
      const bends = offsets.map(bend => {
        const x = gate.x + .45*dx - bend*dz, z = gate.z + .45*dz + bend*dx
        const free = chosen.every(r => misses(r.path, { x, z }, r.radius + radius + 1))
        return { x, z, free }
      })
      for (const mid of bends.sort((a, b) => Number(b.free) - Number(a.free))) {
        const lead = Math.min(3, d*.27)
        const near = { x: x-lead*hx, z: z-lead*hz }
        // On the far side, turn round the outside of the patch first.
        // Otherwise the final tangent makes a hairpin through the leaves.
        const route: Point[] = [mid]
        if (hx*dx + hz*dz < 0) {
          const sweep = Math.sign(dx*hz - dz*hx) * 5
          route.push({ x: near.x - hx*2 + hz*sweep, z: near.z - hz*2 - hx*sweep })
        }
        const path = track([...approach, ...route, near, goal], blocked, passable, h, turn)
        if (!path) continue
        yield
        if (!clear(path) || !safe(path)) continue
        chosen.push({ path, radius, goal })
        // Decide where to wait after every trail has been drawn. Friends
        // can share the beginning, but each needs the last stretch alone.
        return () => splitTrail(path, radius, chosen)
      }
    }

    function clear(path: CreaturePath) {
      if (obstacles.some(p => !misses(path, p, p.r))) return false
      const { x, z, ds } = path
      for (let k = 0; k < path.n; k++) {
        if (k % PROBE_STRIDE && !passable(x[k], z[k])) return false
        if ((k % 8 === 0 || k === path.n-1) && meadow.clear && !meadow.clear(x[k], z[k], radius + 4*ds)) return false
      }
      return true
    }
  }
}
