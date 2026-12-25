import * as T from 'three/webgpu'
import type { ReyPoseInput } from './ReyRig'
import type { ReyStopMotion } from './footGait'
import { reyTailResponse } from './params'

const links = 5
const acrossSeat = new T.Vector3(1, 0, 0)
// Coil from the root along the seat, then up the far side. Directions leave
// the bind lengths alone, including the much shorter last link.
const seated = [[0, -.04, 1], [.33, -.03, 1], [.47, .37, 1], [-.13, .9, .72], [-.58, .92, .04]]
  .map(([x, y, z]) => new T.Vector3(x, y, z).normalize())
const { clamp } = T.MathUtils
const rest = new T.CubicBezierCurve3(new T.Vector3(0, -.012, .058), new T.Vector3(0, -.27, .233),
  new T.Vector3(0, -.612, .285), new T.Vector3(0, -.565, .455))
const bind = Array.from({ length: links + 1 }, (_, i) => rest.getPoint(i / links))

/** The bind surface is the same for every rider. Only bone transforms change. */
export function tailSurface(rings: number, sides: number): T.Vector3[] {
  const surface: T.Vector3[] = []
  const across = new T.Vector3(1, 0, 0)
  for (let i = 0; i < rings; i++) {
    const t = i / rings
    const center = rest.getPoint(t)
    const up = rest.getTangent(t).cross(across)
    const radius = .065 * (1 - t) ** 1.18
    for (let j = 0; j < sides; j++) {
      const a = j * 2 * Math.PI / sides
      surface.push(center.clone().addScaledVector(across, radius * Math.cos(a)).addScaledVector(up, .89 * radius * Math.sin(a)))
    }
  }
  surface.push(rest.getPoint(1))
  return surface
}

/** Exact critical damping for a constant target over one render interval. */
class Spring {
  value = 0
  rate = 0
  follow(goal: number, omega: number, dt: number, reset: boolean) {
    if (reset) {
      this.value = goal
      this.rate = 0
    } else {
      const x = this.value - goal, d = this.rate + omega * x
      const decay = Math.exp(-omega * dt)
      this.value = goal + (x + dt * d) * decay
      this.rate = (this.rate - dt * omega * d) * decay
    }
    return this.value
  }
}

/** One chain lives across all detail switches. The cloth draw samples its
 * skin matrices on the CPU, the distant silhouette uses the same bones on GPU. */
export class ReyTail {
  readonly bones: T.Bone[] = []
  readonly skin = bind.slice(0, links).map(() => new T.Matrix4())
  private readonly sway = this.skin.map(() => new Spring())
  private readonly lift = this.skin.map(() => new Spring())
  private readonly floor = { point: new T.Vector3(), normal: new T.Vector3() }
  private readonly point = new T.Vector3()
  private readonly delta = new T.Vector3()
  private readonly parent = new T.Matrix4()
  private readonly world = new T.Matrix4()
  private readonly inverse = new T.Matrix4()
  private readonly neutral = new T.Matrix4()
  private readonly correction = new T.Quaternion()
  private readonly direction = new T.Vector3()
  private phase = 0

  constructor(private readonly pelvis: T.Bone) {
    for (let i = 0; i < links; i++) {
      const bone = new T.Bone()
      bone.name = 'rey-tail-' + i
      bone.position.copy(bind[i])
      if (i) bone.position.sub(bind[i - 1])
      const parent = this.bones[i - 1] ?? pelvis
      parent.add(bone)
      this.bones.push(bone)
      this.skin[i].makeTranslation(0, pelvis.position.y, 0)
    }
  }

  update(p: ReyPoseInput, deflection = 0, climbing = false, follow?: ReyStopMotion, coil = 0, flight = 0) {
    const dt = clamp(p.dt || 0, 0, .1), speed = clamp(p.speed || 0, 0, 30)
    const board = clamp(p.boardBlend || 0, 0, 1), glide = clamp(p.glideBlend || 0, 0, 1)
    const steer = clamp(p.steer || 0, -1, 1), fall = clamp(-(p.verticalSpeed || 0) / 9, 0, 1)
    const cross = clamp(p.lateralSpeed || 0, -10, 10)
    this.phase = (this.phase + dt * (2.2 + Math.min(7, speed * .36))) % (2 * Math.PI)
    const counter = this.pelvis.rotation.y - board * .98
    this.pelvis.updateWorldMatrix(true, false)
    this.parent.copy(this.pelvis.matrix)
    this.world.copy(this.pelvis.matrixWorld)
    const reset = climbing || !!p.reset
    for (let i = 0; i < links; i++) {
      const bone = this.bones[i]
      const u = i / links
      const frequency = (23 - 12 * u) * reyTailResponse.value
      const turn = -steer * (.055 + .086 * board) - .006 * cross - counter * .63
      // A reclined pelvis rolls the underside of the first ring into the
      // floor. Seat the root in the soft tissue above it, leaving link lengths intact.
      if (i === 0) bone.position.copy(bind[0]).applyAxisAngle(acrossSeat, -.29 * coil)
      const sway = this.sway[i].follow(climbing ? 0 : turn + (.035 + .085 * u) * Math.sin(this.phase - u * 3),
        frequency, dt, reset)
      // Gravity draws the end down at rest. Lift it clear of the deck and
      // trail it behind a gliding body. A landing briefly presses it down.
      const pitch = .042 - board * .17 - glide * .22 - fall * .10 + clamp(p.crouch || 0, 0, 1) * .08
      const lift = this.lift[i].follow(climbing ? 0 : pitch * (.65 + u), frequency, dt, reset)
      // Sweep around the outside of the catching thigh before the tip curls
      // forward. Rotating the links preserves their lengths and the floor solve.
      const carry = follow?.sample(.07 + u * .20) ?? 0
      const outside = follow ? follow.side * follow.forward + follow.across : 0
      bone.rotation.set(lift - flight * (.21 - .11 * u) + carry * (follow?.forward ?? 0) * (.045 + .32 * u),
        sway * u + carry * outside * .11,
        sway * (1 - u) + carry * outside * .21 * (1 - u) + (i === 0 ? deflection : 0))
      bone.updateMatrix()
      this.delta.subVectors(bind[i + 1], bind[i])
      if (coil > 0) {
        // The pelvis is already tilted. Solve in its moving frame so the
        // tail remains above the floor as Rey reclines. The tip arrives last.
        this.direction.copy(seated[i]).transformDirection(this.inverse.copy(this.parent).invert())
        this.correction.setFromUnitVectors(this.point.copy(this.delta).normalize(), this.direction)
        bone.quaternion.slerp(this.correction, T.MathUtils.smoothstep(coil, .42 * u, .66 + .34 * u))
        bone.updateMatrix()
      }
      if (i >= 2 && p.terrain && !climbing && !board && !p.swimming) {
        this.point.copy(this.delta).applyMatrix4(bone.matrix).applyMatrix4(this.world)
        if (p.terrain(this.point.x, this.point.z, this.pelvis.matrixWorld.elements[13], this.floor)) {
          const clearance = .006 + .065 * (1 - (i + 1) / links) ** 1.18
          const rise = this.floor.point.y + clearance - this.point.y
          if (rise > 0 && Number.isFinite(rise)) {
            // Rotate along the link's sphere, keeping its length. Simply
            // lifting the target then normalizing drives a low tip back under.
            const start = this.direction.copy(bone.position).applyMatrix4(this.world)
            const length = this.delta.length()
            const y = Math.min(length, this.point.y + rise - start.y)
            this.point.sub(start).setY(0).setLength(Math.sqrt(Math.max(0, length * length - y * y)))
            this.point.y = y
            this.point.add(start)
            this.point.applyMatrix4(this.inverse.copy(this.world).invert()).sub(bone.position)
            this.direction.copy(this.delta).applyQuaternion(bone.quaternion).normalize()
            if (this.point.lengthSq() > 1e-8) {
              this.correction.setFromUnitVectors(this.direction, this.point.normalize())
              bone.quaternion.premultiply(this.correction)
              bone.updateMatrix()
            }
          }
        }
      }
      this.parent.multiply(bone.matrix)
      this.world.multiply(bone.matrix)
      this.skin[i].multiplyMatrices(this.parent, this.neutral.makeTranslation(-bind[i].x, -bind[i].y, -bind[i].z))
    }
  }

  /** Blend neighbouring frames around each joint, including its rotation. */
  frame(t: number, out: T.Matrix4) {
    const f = clamp(t * links - .5, 0, links - 1)
    const lo = Math.floor(f), hi = Math.ceil(f)
    out.copy(this.skin[lo])
    if (hi !== lo) {
      const b = this.skin[hi].elements
      for (let i = 0; i < 16; i++) out.elements[i] += (b[i] - out.elements[i]) * (f - lo)
    }
    return out
  }
}
