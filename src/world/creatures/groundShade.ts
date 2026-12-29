/**
 * The soft shade under an animal standing on the ground (#863).
 *
 * The sun's shadow map cannot hold a paw: its texels are wider than the foot and the bias that keeps
 * it clean starts the shadow a hand's breadth away, so a small animal seemed to hover. A phone draws
 * no animal shadows at all. This is the darkness a body makes on the ground it stands on, whatever
 * the light: one soft disc per animal, stretched to the body's own plan, laid on the slope and gone
 * as the animal leaves the ground.
 *
 * One instanced draw holds a whole batch of animals. It hugs opaque ground, so it is drawn before
 * every other transparent thing and before the water on either side of it.
 */
import * as THREE from 'three/webgpu'
import { attribute, float, uniform, vec3, vertexColor } from 'three/tsl'
import { faunaShade } from '../../../shared/faunaParams'
import { retire } from '../../core/retire'
import { nightVisNode } from '../terrain/bioGlow'
import { skyAccessLight } from '../terrain/caves/skyAccessNodes'
import { keepsake } from './keepsakes'
import { scenery, type Ground } from './worldFauna/sculpt'

type N = any // TSL's arithmetic nodes are dynamically typed.

/** Below the lowest order anything beyond the water is given (acrossSurface.ts). */
export const GROUND_SHADE_ORDER = -40
/** Metres above the ground it lies on, with a depth offset on top. */
const LIFT = .012

/** How dark the ground gets right under a body that lies on it. */
const DARKEST = .42

/**
 * How much of its daylight colour painted shade keeps at this hour. It is painted, not lit: as bright at night as by day, it
 * was lighter than the rock it lay on, and every hoof stood in a faint orange glow (25 December 2026).
 */
export const shadeKeeps = () => 1 - .95 * Math.max(0, Math.min(1, skyAccessLight.night || 0))

/** What the shade under a hoof or a paw is drawn with, on a `shadeGeometry`. */
export function footShade(mobile: boolean): THREE.MeshBasicNodeMaterial {
  const material = scenery(new THREE.MeshBasicNodeMaterial({
    name: 'Foot shade', vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2,
  }), mobile)
  material.colorNode = vec3(uniform(shadeKeeps()).onFrameUpdate(shadeKeeps) as N)
  return material
}

/** What shade is painted with, linear: a warm near black. */
export const SHADE = [.037, .023, .013] as const

/** A unit disc, dark in the middle and clear at its edge: by default the falloff a deer's hoof wants. */
export function shadeGeometry(fall = (r: number) => .3*(1-r*r)**2) {
  const points: number[] = [], colors: number[] = [], indices: number[] = []
  const rings = 4, segments = 16
  for (let i = 0; i <= rings; i++) {
    const r = i/rings
    for (let j = 0; j < segments; j++) {
      const a = j*Math.PI*2/segments
      points.push(r*Math.cos(a),0,r*Math.sin(a))
      colors.push(...SHADE, fall(r))
      if (i) {
        const n = segments*i+j, next = segments*i+(j+1)%segments
        indices.push(n-segments,next,n,next,n-segments,next-segments)
      }
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(points,3))
  geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,4))
  geometry.setIndex(indices)
  return geometry
}

/** A body's plan in its own heading frame (+X forward, +Z right), before the root's scale, metres. */
export interface Footprint {
  /** Its middle. */
  x: number
  z: number
  /** The disc's half length and half width. */
  long: number
  wide: number
  /** Its lowest point above the root. */
  low: number
  /** How much of the sky the body hides from the ground under it: 1 lying on it, less up on long legs. */
  close: number
}

/**
 * The plan of a triangle soup, from how its skin is spread about its middle. The spread is weighted by
 * area, so a rack of antlers or a tail does not stretch the shade the way a bounding box would.
 * `at(vertex, out)` gives a vertex in the root's frame.
 *
 * Thin legs, a neck and a head draw that spread in, and a deer would hide its whole shade under itself. One
 * `onLegs` has at least the shade its trunk makes, which shows a hand's breadth to either side.
 */
export function footprintOf(index: ArrayLike<number>, at: (vertex: number, out: THREE.Vector3) => void, onLegs = false): Footprint {
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), u = new THREE.Vector3(), v = new THREE.Vector3()
  let area = 0, sx = 0, sy = 0, sz = 0, sxx = 0, syy = 0, szz = 0, low = Infinity
  for (let i = 0; i < index.length; i += 3) {
    at(index[i], a); at(index[i + 1], b); at(index[i + 2], c)
    low = Math.min(low, a.y, b.y, c.y)
    const w = u.subVectors(b, a).cross(v.subVectors(c, a)).length()
    const x = (a.x + b.x + c.x) / 3, y = (a.y + b.y + c.y) / 3, z = (a.z + b.z + c.z) / 3
    area += w; sx += w * x; sy += w * y; sz += w * z; sxx += w * x * x; syy += w * y * y; szz += w * z * z
  }
  if (!(area > 0)) return { x: 0, z: 0, long: 0, wide: 0, low: 0, close: 0 }
  const x = sx / area, y = sy / area, z = sz / area
  // An ellipse's edge lies at twice its spread; the rest is the soft rim that shows round the body.
  const reach = 2.6
  const spread = (sum: number, middle: number) => Math.sqrt(Math.max(0, sum / area - middle * middle))
  const long = reach * spread(sxx, x)
  let wide = reach * spread(szz, z)
  if (onLegs) {
    let skin = 0, across = 0
    for (let i = 0; i < index.length; i += 3) {
      at(index[i], a); at(index[i + 1], b); at(index[i + 2], c)
      // Its back and upper sides: an animal may be sculpted with its legs gathered under it.
      if (Math.abs((a.x + b.x + c.x) / 3 - x) > .2 * long || (a.y + b.y + c.y) / 3 < y) continue
      const w = u.subVectors(b, a).cross(v.subVectors(c, a)).length()
      skin += w; across += w * ((a.z + b.z + c.z) / 3 - z) ** 2
    }
    // A round trunk is as wide as its spread times the root of two.
    if (skin > 0) wide = Math.max(wide, 1.8 * Math.sqrt(2 * across / skin))
  }
  // The height of its underside, legs apart: most of the skin lies within one and a half spreads of the middle.
  const belly = Math.max(0, y - 1.5 * spread(syy, y) - low)
  return { x, z, long, wide, low, close: wide > 0 ? wide / Math.hypot(wide, belly) : 0 }
}

/**
 * How an animal on its feet stands: the tilt of the plane through them, in its own heading frame. Its root lies in
 * that plane. A `CreaturePose` is one; the animal leaves it in its root's `userData.stance`.
 */
export interface Stance { pitch: number; roll: number }

const hidden = new THREE.Matrix4().makeScale(0, 0, 0)
/** Places a shade has at least: one prepared before its animals have a plan must hold them all when they are planted (#1113). */
const ROOM = 32
/** What a slot was laid from: x, y, z, heading, scale, pitch, roll. */
const LAID = 7

export class GroundShade {
  readonly mesh: THREE.InstancedMesh
  private readonly dark: THREE.InstancedBufferAttribute
  private readonly matrix = new THREE.Matrix4()
  /** What each slot was last laid from. A standing animal costs no ground samples. */
  private readonly laid: Float64Array
  private shown = 0

  /** `veiled`: the shade goes as the night's own lights come up, as under the octopuses. */
  constructor(private plans: readonly (Footprint | undefined)[], private readonly ground: Ground, mobile: boolean, veiled = false, footprint?: THREE.BufferGeometry) {
    // The middle of the disc is hidden by the body itself. What is seen is the ground about its edge, three
    // quarters of the way out, so the shade is still a third as dark there.
    const geometry = footprint ?? shadeGeometry(r => DARKEST * (1 - r * r) ** 1.25), n = Math.max(1, Math.ceil(plans.length / ROOM)) * ROOM
    this.dark = new THREE.InstancedBufferAttribute(new Float32Array(n), 1).setUsage(THREE.StreamDrawUsage)
    geometry.setAttribute('aShade', this.dark)
    const material = keepsake(veiled ? 'veiled ground shade' : 'ground shade', () => {
      const made = scenery(new THREE.MeshBasicNodeMaterial({
        name: 'Animal ground shade', transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2,
      }), mobile)
      const strength: N = uniform(faunaShade.value).onFrameUpdate(() => faunaShade.value)
      // The shade is painted. Dim its colour with the snow at night, as for the polar bears.
      const light: N = uniform(shadeKeeps()).onFrameUpdate(shadeKeeps)
      const skin: N = vertexColor()
      made.colorNode = vec3(skin.rgb).mul(light)
      // In every shade, though only some are veiled, so that one shader draws them all.
      const night: N = float(1).sub((nightVisNode as N).mul(uniform(veiled ? 1 : 0)))
      made.opacityNode = float(skin.a).mul(attribute('aShade', 'float') as N).mul(strength).min(1).mul(night)
      return made
    })
    this.mesh = new THREE.InstancedMesh(geometry, material, n)
    this.mesh.count = Math.max(1, plans.length)
    this.mesh.name = 'Animal ground shade'
    this.mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
    for (let i = 0; i < n; i++) this.mesh.setMatrixAt(i, hidden)
    this.mesh.renderOrder = GROUND_SHADE_ORDER
    this.mesh.frustumCulled = false
    // The matrices are the world's already, as the animals' bones are (batch.ts).
    this.mesh.matrixAutoUpdate = this.mesh.matrixWorldAutoUpdate = false
    this.mesh.visible = false
    this.laid = new Float64Array(n * LAID).fill(NaN)
  }

  /** The plans of animals sculpted after the shade was made. */
  plant(plans: readonly (Footprint | undefined)[]): void {
    if (plans.length * LAID > this.laid.length) throw new RangeError(`No room for ${plans.length} shades`)
    this.plans = plans
    this.mesh.count = Math.max(1, plans.length)
  }

  begin(): void { this.shown = 0 }

  /** Lay slot `i` under `root`, whose parent has moved by (`ox`, `oz`), or take it up when `root` is hidden. */
  lay(i: number, root: THREE.Object3D, ox: number, oz: number): void {
    const plan = this.plans[i]
    if (!plan) return // scenery
    const p = root.position, s = root.scale.x, yaw = root.rotation.y
    const stance = root.userData.stance as Stance | undefined, pitch = stance?.pitch ?? 0, roll = stance?.roll ?? 0
    const x = p.x + ox, z = p.z + oz, k = i * LAID, laid = this.laid
    if (!root.visible || !(faunaShade.value > 0)) { this.set(i, 0); laid[k] = NaN; return }
    if (laid[k] === x && laid[k + 1] === p.y && laid[k + 2] === z && laid[k + 3] === yaw && laid[k + 4] === s
      && laid[k + 5] === pitch && laid[k + 6] === roll) {
      if (this.dark.array[i] > 0) this.shown++
      return
    }
    laid[k] = x; laid[k + 1] = p.y; laid[k + 2] = z; laid[k + 3] = yaw; laid[k + 4] = s; laid[k + 5] = pitch; laid[k + 6] = roll
    if (stance) { this.underFeet(i, plan, x, p.y, z, yaw, s, stance); return }
    // The spread of a reclining animal includes its flippers. Keep the darkest
    // part under the belly so a raised head casts no detached patch ahead.
    const belly = root.userData.bellyShade
    const cos = Math.cos(yaw), sin = Math.sin(yaw)
    const long = plan.long * s * (belly ? .62 : 1), wide = plan.wide * s * (belly ? .87 : 1)
    const cx = x + (plan.x * cos + plan.z * sin) * s, cz = z + (plan.z * cos - plan.x * sin) * s
    const under = this.ground(cx, cz), gap = p.y + plan.low * s - under, room = Math.max(long, wide)
    // Gone by the time the body is its own length up, and none for a swimmer under a sheet of ice.
    const dark = gap < -.5 * room ? 0 : plan.close * (1 - THREE.MathUtils.smoothstep(gap, .04, room))
    this.set(i, belly ? 1.95 * dark : dark)
    if (!(dark > 0)) return
    this.shown++
    const ax = cos * long, az = -sin * long, bx = sin * wide, bz = cos * wide
    const fore = this.ground(cx + ax, cz + az), aft = this.ground(cx - ax, cz - az)
    const right = this.ground(cx + bx, cz + bz), left = this.ground(cx - bx, cz - bz)
    // On a crest the middle is the high point, in a dip the rims are: never let either cut the disc.
    const y = Math.max(under, (fore + aft) / 2, (right + left) / 2) + LIFT
    this.mesh.setMatrixAt(i, this.matrix.set(
      ax, 0, bx, cx,
      (fore - aft) / 2, 1, (right - left) / 2, y,
      az, 0, bz, cz,
      0, 0, 0, 1,
    ))
    this.mesh.instanceMatrix.needsUpdate = true
  }

  /**
   * Under an animal on its feet: in the plane they stand on. The ground at the disc's rim says little about that
   * plane where the animal stands at a drop or beside a wall: laid on its rim, the disc would stand on end there.
   */
  private underFeet(i: number, plan: Footprint, x: number, y: number, z: number, yaw: number, s: number, { pitch, roll }: Stance): void {
    const cos = Math.cos(yaw), sin = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll)
    // A metre ahead along that plane, and a metre to the right.
    const ax = cp * cos + sp * sr * sin, ay = sp * cr, az = sp * sr * cos - cp * sin
    const bx = cr * sin, by = -sr, bz = cr * cos
    const cx = x + (plan.x * ax + plan.z * bx) * s, cy = y + (plan.x * ay + plan.z * by) * s, cz = z + (plan.x * az + plan.z * bz) * s
    const long = plan.long * s, wide = plan.wide * s
    // How far the ground stands above that plane: anywhere under the body, and along the middle of it.
    let rock = -Infinity, spine = -Infinity
    for (let u = -2; u <= 2; u++) for (let v = -1; v <= 1; v++) {
      const on = u * .35 * long, out = v * .5 * wide
      const over = this.ground(cx + on * ax + out * bx, cz + on * az + out * bz) - cy - on * ay - out * by
      rock = Math.max(rock, over)
      if (!v) spine = Math.max(spine, over)
    }
    // An animal carried off the ground leaves its shade there, and it fades like any other.
    const dark = plan.close * (1 - THREE.MathUtils.smoothstep(-spine, .04, Math.max(long, wide)))
    this.set(i, dark)
    if (!(dark > 0)) return
    this.shown++
    // Rock often stands up between the front feet and the back: it would come through the middle of the shade as a
    // bright bar, so the shade lies over it. Beside a wall it still stays well below the belly.
    const clear = Math.min(.02, .1 * wide), up = cy + Math.min(rock + clear, Math.max(spine + clear, Math.min(spine, 0) + .5 * wide))
    this.mesh.setMatrixAt(i, this.matrix.set(
      ax * long, 0, bx * wide, cx,
      ay * long, 1, by * wide, up,
      az * long, 0, bz * wide, cz,
      0, 0, 0, 1,
    ))
    this.mesh.instanceMatrix.needsUpdate = true
  }

  end(): void { this.mesh.visible = this.shown > 0 }

  private set(i: number, dark: number): void {
    if (this.dark.array[i] === dark) return
    if (!(dark > 0)) { this.mesh.setMatrixAt(i, hidden); this.mesh.instanceMatrix.needsUpdate = true }
    this.dark.array[i] = dark
    this.dark.needsUpdate = true
  }

  dispose(): void {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    ;(this.mesh.material as THREE.Material).dispose()
    retire(this.mesh)
  }
}
