/**
 * Ice under the water, for phones (#1019). A phone keeps no copy of the picture's depth, so its water
 * judges how much it hides by the sea bed. Over deep water it closed over ice half a metre down: a
 * slab showed a white top on black water, and a lead's drowned shelf was not there at all. The ice
 * itself is already drawn beneath. This tells the lead's water how far below its surface the ice in
 * the line of sight lies, and the water then clears over it as it does over a shore.
 *
 * Two kinds of ice:
 *  - the shelf inside a lead's edge, which falls away at a steady grade (seaLeads.ts shelfDrop);
 *  - the slabs (floes/): the nearest SLABS of them, each its outline and the plane of its top.
 *
 * A slab's outline is a gauge: for a direction from its middle, one over the distance to its edge.
 * Along the diamond |x| + |z| = 1 that is a straight line between corners, so KNOTS samples and a mix
 * give it with no trigonometry and no loop over the sides. The slabs lie side by side in the four
 * components of each vec4, so they are all tried at once.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, dot, float, max, min, mix, select, smoothstep, step, uniform, vec2, vec4 } from 'three/tsl'
import { floeOutline } from './floes/shape'
import { FLOE_THICKNESS } from './floes/plan'

export const SLABS = 4
/** Round the diamond; one more closes the ring. A multiple of 4, so its corners are knots. */
const KNOTS = 64
/** Vec4s this needs in the array it is given: middles x and z, reach, height and the two slopes, then the gauge. */
export const SUNK_SIZE = 6 + KNOTS + 1
const X = 0, Z = 1, REACH = 2, TOP = 3, LEAN_X = 4, LEAN_Z = 5, GAUGE = 6
/** Metres past a slab's farthest corner at which its water is still looked into. */
const LOOK = 3
/** Depth of a slab's foot under its top, metres, where the sight of it ends, and over how much it goes. */
const FOOT = FLOE_THICKNESS, FOOT_FADE = 0.5
/** Deeper than any sea: no ice in the line of sight. */
const NONE = 1e4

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
  data[base + TOP].setComponent(s, 0); data[base + LEAN_X].setComponent(s, 0); data[base + LEAN_Z].setComponent(s, 0)
}

/**
 * Slot `s` holds the slab at (x, z) with radius `r`, turned by `yaw`: the middle of its top `top` metres over the
 * sea, rising by the two slopes. Cheap enough for every frame: a slab has about 34 sides.
 */
export function setSlab(data: THREE.Vector4[], base: number, s: number, shape: number, x: number, z: number, r: number, yaw: number, top: number, leanX: number, leanZ: number): void {
  data[base + X].setComponent(s, x); data[base + Z].setComponent(s, z); data[base + REACH].setComponent(s, (r + LOOK) * (r + LOOK))
  data[base + TOP].setComponent(s, top); data[base + LEAN_X].setComponent(s, leanX); data[base + LEAN_Z].setComponent(s, leanZ)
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

/** The shelf: metres its top falls per metre inside the edge, and how far in it starts. */
const shelfGrade = uniform(0.26), shelfStart = uniform(2)
export function setSunkShelf(grade: number, start: number): void { shelfGrade.value = grade; shelfStart.value = start }

type F = THREE.Node<'float'>
/**
 * Metres from the water's surface at `p` down to the ice that the line of sight meets there, NONE
 * without any. `edge`: signed distance to the lead's edge (seaIce.ts). `eye`: unit vector to the
 * camera. `grazing`: the sine of the angle the line of sight goes down at.
 */
export const sunkIceDepth = (at: (index: number | THREE.Node<'int'>) => THREE.Node<'vec4'>, edge: F, p: THREE.Node<'vec2'>, eye: THREE.Node<'vec3'>, grazing: F): F => Fn(() => {
  const ice = edge.negate().sub(shelfStart).max(0).mul(shelfGrade).toVar()
  const dx = p.x.sub(at(X)).toVar(), dz = p.y.sub(at(Z)).toVar()
  const past = dx.mul(dx).add(dz.mul(dz)).sub(at(REACH)).toVar()
  const least = min(min(past.x, past.y), min(past.z, past.w)).toVar()
  If(least.lessThan(0), () => {
    // One of the four, as a 1 among 0s.
    const it = step(past, vec4(least)).toVar()
    const off = vec2(dot(dx, it), dot(dz, it)).toVar()
    const span = off.x.abs().add(off.y.abs()).max(1e-3).toVar()
    // From +x round by +z: `way` is 1 on the half where x falls as the turn grows, -1 on the other.
    const way = select(off.y.greaterThanEqual(0), float(1), float(-1)).toVar()
    const turn = float(2).sub(way).sub(off.x.div(span).mul(way)).mul(KNOTS / 4).toVar()
    const knot = turn.floor().min(KNOTS - 1).toVar()
    const k = knot.toInt().toVar()
    // Between two knots the gauge is a plane, c (|x| + |z|) - way m x: its slope is the way the wall faces.
    const from = dot(at(k.add(GAUGE)), it).toVar(), m = dot(at(k.add(GAUGE + 1)), it).sub(from).mul(KNOTS / 4).toVar()
    const c = from.add(m.mul(float(2).sub(way).sub(knot.div(KNOTS / 4)))).toVar()
    const gauge = c.mul(span).sub(way.mul(m).mul(off.x)).toVar()
    const facing = vec2(c.mul(select(off.x.lessThan(0), float(-1), float(1))).sub(way.mul(m)), c.mul(way))
    // Over the slab the ice is its top; outside, the wall the line of sight runs into, if it goes that way.
    const rise = vec2(dot(at(LEAN_X), it), dot(at(LEAN_Z), it))
    const top = dot(at(TOP), it).add(dot(rise, off.div(gauge.max(1)))).toVar()
    const down = gauge.sub(1).max(0).mul(grazing.abs()).div(max(dot(facing, eye.xz), 1e-5)).toVar()
    const wall = mix(down, float(NONE), smoothstep(FOOT - FOOT_FADE, FOOT, down.add(top)))
    ice.assign(min(ice, select(gauge.lessThan(1), top.negate().max(0), wall)))
  })
  return ice
})()

/** CPU twin of the slabs' part of `sunkIceDepth`, for tests: the slab's depth at (x, z) seen along (ex, ey, ez), the unit vector to the camera. */
export function slabDepthCpu(data: readonly THREE.Vector4[], base: number, x: number, z: number, ex: number, ey: number, ez: number): number {
  let s = -1, least = 0
  for (let i = 0; i < SLABS; i++) {
    const past = (x - data[base + X].getComponent(i)) ** 2 + (z - data[base + Z].getComponent(i)) ** 2 - data[base + REACH].getComponent(i)
    if (past < least) { least = past; s = i }
  }
  if (s < 0) return NONE
  const get = (k: number) => data[base + k].getComponent(s)
  const ox = x - get(X), oz = z - get(Z), span = Math.max(1e-3, Math.abs(ox) + Math.abs(oz)), way = oz >= 0 ? 1 : -1
  const k = Math.min(KNOTS - 1, Math.floor((2 - way - ox / span * way) * KNOTS / 4))
  const from = get(GAUGE + k), m = (get(GAUGE + k + 1) - from) * KNOTS / 4, c = from + m * (2 - way - k * 4 / KNOTS)
  const gauge = c * span - way * m * ox, over = Math.max(1, gauge)
  const top = get(TOP) + (get(LEAN_X) * ox + get(LEAN_Z) * oz) / over
  if (gauge < 1) return Math.max(0, -top)
  const down = (gauge - 1) * Math.abs(ey) / Math.max(1e-5, (c * (ox < 0 ? -1 : 1) - way * m) * ex + c * way * ez)
  const f = Math.min(1, Math.max(0, (down + top - FOOT + FOOT_FADE) / FOOT_FADE)), fade = f * f * (3 - 2 * f)
  return down * (1 - fade) + NONE * fade
}
