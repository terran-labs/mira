
import { Quaternion, Vector3 } from 'three/webgpu'
import { REY_REST_HEIGHT, reyGaitLift, reyGaitStep } from './params'

export interface ReyGroundContact {
  readonly point: Vector3
  readonly normal: Vector3
}

export type ReyTerrainProbe = (x: number, z: number, referenceY: number, out: ReyGroundContact) => boolean

const contact = (): ReyGroundContact => ({ point: new Vector3(), normal: new Vector3(0, 1, 0) })
const smooth = (u: number) => u * u * (3 - 2 * u)

class Foot {
  readonly sole = contact()
  readonly takeoff = contact()
  readonly landing = contact()
  readonly facing = new Vector3(0, 0, -1)
  readonly takeoffFacing = new Vector3()
  constructor(readonly side: -1 | 1) {}
}

/** One swing at a time. The support contact stays in world coordinates until toe-off. */
export class ReyFootGait {
  readonly left = new Foot(-1)
  readonly right = new Foot(1)
  phase = 0
  private swing: Foot | undefined
  private next = this.left
  private swingProgress = 0
  private pendingTravel = 0
  private ready = false
  private readonly previous = new Vector3()
  private readonly previousForward = new Vector3()
  private readonly forward = new Vector3()
  private readonly direction = new Vector3()
  private readonly scratch = new Vector3()
  private readonly terrainScratch = contact()

  reset(): void {
    this.ready = false
    this.swing = undefined
    this.pendingTravel = 0
  }

  private place(foot: Foot, root: Vector3, rotation: Quaternion, lead: number, out: ReyGroundContact, probe?: ReyTerrainProbe): void {
    this.scratch.set(foot.side * 0.145, 0, -0.039).applyQuaternion(rotation)
    const x = root.x + this.scratch.x + this.direction.x * lead
    const z = root.z + this.scratch.z + this.direction.z * lead
    if (probe?.(x, z, root.y, out)) return
    out.point.set(x, root.y - REY_REST_HEIGHT, z)
    out.normal.set(0, 1, 0)
  }

  update(dt: number, root: Vector3, rotation: Quaternion, probe?: ReyTerrainProbe): void {
    this.forward.set(0, 0, -1).applyQuaternion(rotation)
    this.forward.y = 0
    this.forward.normalize()
    this.direction.subVectors(root, this.previous)
    this.direction.y = 0
    const translation = this.direction.length()
    if (!this.ready || translation > 1.5 || Math.abs(root.y - this.previous.y) > 0.65) {
      this.reset()
      this.place(this.left, root, rotation, 0, this.left.sole, probe)
      this.place(this.right, root, rotation, 0, this.right.sole, probe)
      this.left.facing.copy(this.forward)
      this.right.facing.copy(this.forward)
      this.ready = true
      this.previous.copy(root)
      this.previousForward.copy(this.forward)
      return
    }

    this.direction.normalize()
    const pivot = this.forward.distanceTo(this.previousForward) * 0.22
    const travel = translation + pivot
    this.previous.copy(root)
    this.previousForward.copy(this.forward)
    this.pendingTravel += travel

    if (!this.swing) {
      const foot = this.next
      if (this.pendingTravel < 0.055) return
      this.swing = foot
      this.swingProgress = 0
      foot.takeoff.point.copy(foot.sole.point)
      foot.takeoff.normal.copy(foot.sole.normal)
      foot.takeoffFacing.copy(foot.facing)
    }

    const foot = this.swing
    const step = reyGaitStep.value
    const moving = travel > dt * 0.22
    this.swingProgress = Math.min(1, this.swingProgress + (moving ? this.pendingTravel / step : dt * 6))
    this.pendingTravel = 0
    const u = this.swingProgress
    // Track the anticipated landing while in swing. Its world coordinates freeze at touchdown.
    this.place(foot, root, rotation, moving ? step * 0.44 : 0, foot.landing, probe)
    foot.sole.point.lerpVectors(foot.takeoff.point, foot.landing.point, smooth(u))
    foot.sole.normal.lerpVectors(foot.takeoff.normal, foot.landing.normal, smooth(u)).normalize()
    foot.facing.lerpVectors(foot.takeoffFacing, this.forward, smooth(u)).normalize()
    if (foot.facing.lengthSq() < 1e-5) foot.facing.copy(this.forward)
    const lift = reyGaitLift.value * Math.sin(Math.PI * u)
    const point = foot.sole.point
    if (u < 1 && probe?.(point.x, point.z, root.y, this.terrainScratch)) {
      point.y = Math.max(point.y, this.terrainScratch.point.y)
    }
    point.y += lift
    this.phase = (foot.side === -1 ? 0 : Math.PI) + Math.PI * u
    if (u >= 1) {
      this.swing = undefined
      this.next = foot === this.left ? this.right : this.left
    }
  }
}
