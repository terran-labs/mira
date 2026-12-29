/**
 * Ice under the water, for phones (#1019). A phone keeps no copy of the picture's depth, so its water
 * judges how much it hides by the sea bed. Over deep water it closed over ice half a metre down: a
 * slab showed a white top on black water, and a lead's drowned shelf was not there at all. The ice
 * itself is already drawn beneath. This tells the lead's water how far below its surface the ice in
 * the line of sight lies, and the water then clears over it as it does over a shore.
 *
 * Two kinds of ice:
 *  - the shelf inside a lead's edge, by the distance to that edge;
 *  - the slabs (floes/): the nearest SLABS of them, each its outline and the plane of its top.
 *
 * A slab's outline is a gauge: for a direction from its middle, one over the distance to its edge.
 * Along the diamond |x| + |z| = 1 that is a straight line between corners, so KNOTS samples and a mix
 * give it with no trigonometry and no loop over the sides. The slabs lie side by side in the four
 * components of each vec4. Check all four reaches together, then look into the nearest two that cover the water.
 *
 * It is read twice, where the line of sight passes the slab's top and where it passes its foot. Between
 * the two it runs into the wall, or it does not and the sea is as deep as it was.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, dot, float, ivec2, max, min, mix, select, smoothstep, step, vec2, vec4 } from 'three/tsl'
import { floeOutline } from './floes/shape'

export const SLABS = 4
/** Round the diamond; one more closes the ring. A multiple of 4, so its corners are knots. */
const KNOTS = 64
/** Vec4s this needs in the array it is given: middles x and z, reach; how each slab lies (its top, its two slopes); the gauge. */
export const SUNK_SIZE = 3 + SLABS + KNOTS + 1
const X = 0, Z = 1, REACH = 2, LIES = 3, GAUGE = LIES + SLABS
/** Metres past a slab's farthest corner at which its water is still looked into. */
const LOOK = 5
/**
 * The drawn wall under the water (floes/geometry.ts): how far its foot hangs under the top, metres, and where it
 * stands, as a share of the outline. Its blocks end at different depths, so the sight of it goes over the last FADE.
 */
const FOOT = 2.1, WALL = 0.986, FADE = 0.55
/**
 * A lead's shelf is snow white, drops SHELF_FALL metres per metre and starts SHELF_FROM metres inside the edge
 * (seaLeads.ts shelfDrop). Only a tongue stands on it. Where the shelf is the first thing met the water closes over it,
 * as it does along the rest of the edge: cleared for the tongue's wall behind, it showed a hard white wedge.
 */
const SHELF_FROM = 4, SHELF_FALL = 0.26
/** Slowest a line of sight nears the slab's plane, metres down per metre of it: level with the ice it would never arrive. */
const LEVEL = 0.02

const sides: Float32Array[] = []
/** A shape's sides as pairs (a, b): a point is on or outside the one where a x + b z reaches 1. */
function sidesOf(shape: number): Float32Array {
  const known = sides[shape]
  if (known) return known
  const o = floeOutline(shape), n = o.length / 2, out = new Float32Array(o.length)
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, ax = o[i * 2], az = o[i * 2 + 1], ex = o[j * 2] - ax, ez = o[j * 2 + 1] - az, by = ez * ax - ex * az
    out[i * 2] = ez / by; out[i * 2 + 1] = -ex / by
  }
  return sides[shape] = out
}

/** Slot `s` holds no slab. */
export function clearSlab(data: THREE.Vector4[], base: number, s: number): void {
  data[base + X].setComponent(s, 0); data[base + Z].setComponent(s, 0); data[base + REACH].setComponent(s, -1)
}

/**
 * Slot `s` holds the slab at (x, z) with radius `r`, turned by `yaw`: the middle of its top `top` metres over the
 * sea, rising by the two slopes. Cheap enough for every frame: a slab has about 34 sides.
 */
export function setSlab(data: THREE.Vector4[], base: number, s: number, shape: number, x: number, z: number, r: number, yaw: number, top: number, leanX: number, leanZ: number): void {
  data[base + X].setComponent(s, x); data[base + Z].setComponent(s, z); data[base + REACH].setComponent(s, (r + LOOK) * (r + LOOK))
  data[base + LIES + s].set(top, leanX, leanZ, 0)
  const side = sidesOf(shape), c = Math.cos(yaw), sn = Math.sin(yaw)
  for (let k = 0; k < KNOTS; k++) {
    const t = k * 4 / KNOTS
    const dx = t < 2 ? 1 - t : t - 3, dz = t < 1 ? t : t < 3 ? 2 - t : t - 4
    // Into the slab's own frame, as tilt.ts insideFloe turns a point.
    const lx = dx * c + dz * sn, lz = -dx * sn + dz * c
    let most = 0
    for (let i = 0; i < side.length; i += 2) most = Math.max(most, side[i] * lx + side[i + 1] * lz)
    data[base + GAUGE + k].setComponent(s, most / r)
  }
  data[base + GAUGE + KNOTS].setComponent(s, data[base + GAUGE].getComponent(s))
}

/**
 * How deep the shelf is taken to lie: this many metres, times the square of the metres inside a lead's edge. By its
 * true depth the water was clear for eight metres, and the side of a lead looked like more ice to drive on. The
 * shelf is as bright as the snow: a quarter of its light still looks two thirds white, so the water has to
 * close fast. The ice shows as a lip along the edge, and three metres out the water is water.
 */
export const LEAD_LIP = 1.7

type F = THREE.Node<'float'>
/**
 * Metres from the water's surface at `p` down to what the line of sight meets there: ice, or the sea bed,
 * `bed` metres down. `edge`: signed distance to the lead's edge (seaIce.ts). `eye`: unit vector to the
 * camera. `grazing`: the sine of the angle the line of sight goes down at.
 */
export const sunkIceDepth = (at: (index: number | THREE.Node<'int'>) => THREE.Node<'vec4'>, edge: F, p: THREE.Node<'vec2'>, eye: THREE.Node<'vec3'>, grazing: F, bed: F): F => Fn(() => {
  const into = edge.min(0)
  const seen = min(bed, into.mul(into).mul(LEAD_LIP)).toVar()
  const dx = p.x.sub(at(X)).toVar(), dz = p.y.sub(at(Z)).toVar()
  const past = dx.mul(dx).add(dz.mul(dz)).sub(at(REACH)).toVar()
  // Pick just one slot even on a tie. A mask with two ones would add the two centres and plane indices.
  const least = (d: THREE.Node<'vec4'>) => min(min(d.x, d.y), min(d.z, d.w))
  const pick = (d: THREE.Node<'vec4'>) => select(min(d.x, d.y).lessThanEqual(min(d.z, d.w)),
    select(d.x.lessThanEqual(d.y), vec4(1, 0, 0, 0), vec4(0, 1, 0, 0)),
    select(d.z.lessThanEqual(d.w), vec4(0, 0, 1, 0), vec4(0, 0, 0, 1))).toVar()
  const see = (it: THREE.Node<'vec4'>) => {
    const off = vec2(dot(dx, it), dot(dz, it)).toVar()
    const lies = at(dot(it, vec4(0, 1, 2, 3)).toInt().add(LIES)).toVar()
    const top = lies.x.add(dot(lies.yz, off)).toVar()
    const down = grazing.abs().toVar()
    // Two places on the line of sight, by how far along it they lie: at the slab's top, if that is under water, and its foot.
    const run = vec2(top.negate(), float(FOOT).sub(top)).max(0).div(down.sub(dot(lies.yz, eye.xz)).max(LEVEL)).toVar()
    const x = off.x.sub(eye.x.mul(run)).toVar(), z = off.y.sub(eye.z.mul(run)).toVar()
    const span = x.abs().add(z.abs()).max(1e-3).toVar()
    // From +x round by +z: `way` is 1 on the half where x falls as the turn grows, -1 on the other.
    const way = step(vec2(0), z).mul(2).sub(1).toVar()
    const turn = float(2).sub(way).sub(x.div(span).mul(way)).mul(KNOTS / 4).toVar()
    const knot = turn.floor().min(KNOTS - 1).toVar()
    const k = knot.toIVec2().add(ivec2(GAUGE)).toVar()
    const gauge = mix(vec2(dot(at(k.x), it), dot(at(k.y), it)), vec2(dot(at(k.x.add(1)), it), dot(at(k.y.add(1)), it)), turn.sub(knot)).mul(span).toVar()
    // Inside the outline at a sunk top it has met that. Otherwise it meets the wall between the two, if it is nearing it.
    const out = gauge.x.sub(select(top.lessThan(0), float(1), float(WALL))).max(0)
    const met = mix(run.x, run.y, out.div(gauge.x.sub(gauge.y).max(1e-4)).min(1)).mul(down).toVar()
    const foot = run.y.mul(down).toVar()
    const shelf = edge.negate().sub(SHELF_FROM).max(0).mul(SHELF_FALL)
    seen.assign(min(seen, mix(met, bed, max(smoothstep(foot.sub(FADE), foot, met), smoothstep(-FADE, 0, met.sub(shelf))))))
  }
  If(least(past).lessThan(0), () => {
    const first = pick(past)
    see(first)
    // A large slab's reach covers the tongue beside it even where the ray misses the slab.
    const rest = mix(past, vec4(0), first).toVar()
    If(least(rest).lessThan(0), () => { see(pick(rest)) })
  })
  return seen
})()

/** CPU twin of the slabs' part of `sunkIceDepth`, for tests: what is seen at (x, z) along (ex, ey, ez), the unit vector to the camera, over a sea bed `bed` metres down, `edge` from the lead's edge (below 0 in the water). */
export function slabDepthCpu(data: readonly THREE.Vector4[], base: number, x: number, z: number, ex: number, ey: number, ez: number, bed: number, edge = -Infinity): number {
  let first = -1, second = -1, least = 0, next = 0
  for (let i = 0; i < SLABS; i++) {
    const past = (x - data[base + X].getComponent(i)) ** 2 + (z - data[base + Z].getComponent(i)) ** 2 - data[base + REACH].getComponent(i)
    if (past < least) { next = least; second = first; least = past; first = i }
    else if (past < next) { next = past; second = i }
  }
  if (first < 0) return bed
  const depth = slotDepth(data, base, first, x, z, ex, ey, ez, bed, edge)
  return second < 0 ? depth : Math.min(depth, slotDepth(data, base, second, x, z, ex, ey, ez, bed, edge))
}

function slotDepth(data: readonly THREE.Vector4[], base: number, s: number, x: number, z: number, ex: number, ey: number, ez: number, bed: number, edge: number): number {
  const get = (k: number) => data[base + k].getComponent(s), lies = data[base + LIES + s]
  const ox = x - get(X), oz = z - get(Z), top = lies.x + lies.y * ox + lies.z * oz, down = Math.abs(ey)
  const inv = 1 / Math.max(LEVEL, down - lies.y * ex - lies.z * ez), first = Math.max(0, -top) * inv, last = Math.max(0, FOOT - top) * inv
  const gauge = (run: number) => {
    const px = ox - ex * run, pz = oz - ez * run, span = Math.max(1e-3, Math.abs(px) + Math.abs(pz)), way = pz >= 0 ? 1 : -1
    const turn = (2 - way - px / span * way) * KNOTS / 4, k = Math.min(KNOTS - 1, Math.floor(turn))
    return (get(GAUGE + k) * (1 - turn + k) + get(GAUGE + k + 1) * (turn - k)) * span
  }
  const a = gauge(first), b = gauge(last)
  const met = (first + (last - first) * Math.min(1, Math.max(0, a - (top < 0 ? 1 : WALL)) / Math.max(1e-4, a - b))) * down
  const f = Math.min(1, Math.max(0, (met - Math.min(last * down, Math.max(0, -edge - SHELF_FROM) * SHELF_FALL)) / FADE + 1)), fade = f * f * (3 - 2 * f)
  return Math.min(bed, met * (1 - fade) + bed * fade)
}
