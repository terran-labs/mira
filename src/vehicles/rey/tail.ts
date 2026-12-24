import * as T from 'three/webgpu'
import type { ReyPoseInput } from './ReyRig'
import { reyTailResponse } from './params'

const links = 5
const { clamp } = T.MathUtils
const rest = new T.CubicBezierCurve3(new T.Vector3(0, -.043, .115), new T.Vector3(0, -.27, .174),
  new T.Vector3(0, -.612, .285), new T.Vector3(0, -.565, .455))
const bind = Array.from({ length: links + 1 }, (_, i) => rest.getPoint(i / links))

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
      ;(this.bones[i - 1] ?? pelvis).add(bone)
      this.bones.push(bone)
      this.skin[i].makeTranslation(0, pelvis.position.y, 0)
    }
  }

  update(p: ReyPoseInput, deflection = 0, climbing = false) {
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
      const sway = this.sway[i].follow(climbing ? 0 : turn + (.035 + .085 * u) * Math.sin(this.phase - u * 3),
        frequency, dt, reset)
      // Gravity draws the end down at rest. Lift it clear of the deck and
      // trail it behind a gliding body. A landing briefly presses it down.
      const pitch = .086 - board * .17 - glide * .22 - fall * .10 + clamp(p.crouch || 0, 0, 1) * .08
      const lift = this.lift[i].follow(climbing ? 0 : pitch * (.65 + u), frequency, dt, reset)
      bone.rotation.set(lift, sway * u, sway * (1 - u) + (i === 0 ? deflection : 0))
      bone.updateMatrix()
      this.delta.subVectors(bind[i + 1], bind[i])
      if (i >= 2 && p.terrain && !climbing && !board && !p.swimming) {
        this.point.copy(this.delta).applyMatrix4(bone.matrix).applyMatrix4(this.world)
        if (p.terrain(this.point.x, this.point.z, this.pelvis.matrixWorld.elements[13], this.floor)) {
          const clearance = .006 + .065 * (1 - (i + 1) / links) ** 1.18
          const rise = this.floor.point.y + clearance - this.point.y
          if (rise > 0 && Number.isFinite(rise)) {
            this.point.y += rise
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
