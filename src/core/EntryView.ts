import * as T from 'three/webgpu'
import type { Vehicle } from '../vehicles/Vehicle'

const { smoothstep, lerp } = T.MathUtils
const side = new T.Vector3(-.72, .455, -.7).normalize()

/** Compose a short driver-side view over a live chase pose. Chase keeps
 * updating underneath, including the very first frame of any manual input. */
export class EntryView {
  private readonly aim = new T.Vector3()
  private readonly desired = new T.Vector3()
  private readonly previous = new T.Vector3()
  private readonly sample = new T.Vector3()
  private readonly original = new T.Vector3()
  private readonly turn = new T.Quaternion()
  private readonly matrix = new T.Matrix4()
  private readonly look = new T.Quaternion()
  private readonly up = new T.Vector3(0, 1, 0)
  private fov = 0
  private drawn = false
  private amount = 0
  private releasing = false
  private phase = 0

  constructor(readonly vehicle: Vehicle) {}

  readonly advance = (phase: number) => {
    if (phase >= 1) this.release()
    else if (!this.releasing) this.phase = phase
  }

  release(): void { this.releasing = true }

  restore(camera: T.PerspectiveCamera): void {
    if (!this.drawn) return
    camera.position.copy(this.original)
    camera.quaternion.copy(this.turn)
    camera.fov = this.fov
    camera.updateProjectionMatrix()
  }

  /** The near arc, including the way in, has to be clear. Otherwise keep
   * the ordinary view for this entire climb. */
  apply(camera: T.PerspectiveCamera, dt: number, blocked: (a: T.Vector3, b: T.Vector3) => boolean): boolean {
    const root = this.vehicle.object
    const portrait = camera.aspect < .8
    if (!this.releasing) {
      const lift = smoothstep(this.phase, .27, .65)
      const settle = smoothstep(this.phase, .68, .915)
      this.aim.set(-.59 + .2 * lift + .29 * settle,
        .24 + (portrait ? .56 : .71) * lift - (portrait ? .25 : .19) * settle, 0)
      root.localToWorld(this.aim)
      this.desired.copy(side).applyQuaternion(root.quaternion).multiplyScalar(portrait ? 4.06 : 3.57).add(this.aim)
      if (blocked(this.aim, this.desired)) this.release()
    }
    this.amount = T.MathUtils.clamp(this.amount + (this.releasing ? -dt / .24 : dt / .31), 0, 1)
    if (this.amount <= 0) return !this.releasing
    const w = smoothstep(this.amount, 0, 1)
    this.original.copy(camera.position)
    this.turn.copy(camera.quaternion)
    this.fov = camera.fov
    // Move round the car, never along a chord through its cabin.
    const from = this.original, to = this.desired, o = this.aim
    const start = Math.atan2(from.x - o.x, from.z - o.z)
    const delta = Math.atan2(to.x - o.x, to.z - o.z) - start
    const sweep = Math.atan2(Math.sin(delta), Math.cos(delta))
    const chaseRadius = Math.hypot(from.x - o.x, from.z - o.z)
    const radius = Math.hypot(to.x - o.x, to.z - o.z)
    const place = (point: T.Vector3, t: number) => {
      const angle = start + t * sweep, r = lerp(chaseRadius, radius, t)
      point.set(o.x + r * Math.sin(angle), lerp(from.y, to.y, t), o.z + r * Math.cos(angle))
    }
    if (!this.drawn) {
      this.previous.copy(from)
      for (let n = 1; n <= 8; n++) {
        place(this.sample, n / 8)
        if (blocked(this.previous, this.sample) || blocked(o, this.sample)) return false
        this.previous.copy(this.sample)
      }
    }
    place(camera.position, w)
    if (!this.releasing && (blocked(o, camera.position) || (this.drawn && blocked(this.previous, camera.position)))) {
      this.release()
      camera.position.copy(this.drawn ? this.previous : this.original)
      if (!this.drawn) return false
    }
    this.look.setFromRotationMatrix(this.matrix.lookAt(camera.position, o, this.up))
    camera.quaternion.slerp(this.look, smoothstep(w, 0, .4))
    camera.fov = lerp(this.fov, portrait ? 46 : 37, w)
    camera.updateProjectionMatrix()
    this.previous.copy(camera.position)
    this.drawn = true
    return true
  }
}
