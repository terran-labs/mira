/** The active slot owns all motion. Only the outgoing shell and the boarding skeleton are scenery. */
import * as T from 'three/webgpu'
import { RAPIER } from '../../core/physics'
import type { Terrain } from '../../world/Terrain'
import type { Vehicle } from '../Vehicle'
import type { Materialize } from '../effects/Materialize'
import type { Omega } from '../omega/Omega'
import { OMEGA_SEAT } from '../omega/omegaBody'
import { ROOF_BAY_Z } from '../omega/omegaGlb'
import type { PlayerSwapPose } from '../swap'
import type { Rey } from './Rey'

const { smoothstep: ease, lerp } = T.MathUtils
export const MOVING_SPEED = 2
export const ROOF_SPEED = 14
const OPEN = .24, DISSOLVE = .52, ROLL = .64
const ROOF_RISE = 3.65, ROOF_CLEAR = .29
const TAU = Math.PI * 2
type Move = 'door' | 'roof' | 'vault'
type Effect = Pick<Materialize, 'begin' | 'depart' | 'cancel'>

export function movingSpeed(pose: PlayerSwapPose): boolean {
  return Math.hypot(pose.linvel.x, pose.linvel.z) >= MOVING_SPEED
}

/** Sweep headroom along the takeoff and ascent, including the run while the glass folds. */
export function movingMove(world: RAPIER.World, terrain: Terrain, pose: PlayerSwapPose,
  rey: Rey, omega: Omega, entering: boolean): Move | null {
  const source = entering ? rey : omega
  const { position: p, linvel: v, rotation: q } = pose
  if (!movingSpeed(pose) || !source.isLocal || source.zorbed || source.lifting || source.body.isKinematic()
    || !omega.craft.sculpted || omega.craft.level !== 0 || omega.underwaterSeal
    || (entering && rey.isGliding) || !Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z + q.x + q.y + q.z + q.w)
    || 1 - 2 * (q.x ** 2 + q.z ** 2) < .83
    || (terrain.liquidHeightAt?.(p.x, p.z, p.y) ?? -Infinity) > p.y - .55) return null

  if (!entering && Math.hypot(v.x, v.z) < ROOF_SPEED) return 'door'
  const g = Math.max(.5, -world.gravity.y)
  const rise = entering ? 1.9 : ROOF_RISE
  const time = OPEN + Math.sqrt(2 * rise / g)
  const top = rise + 1.25 + Math.max(0, v.y) * time
  const origin = new T.Vector3(p.x, p.y + top / 2, p.z)
  const sweep = new T.Vector3(v.x, 0, v.z)
  const space = new RAPIER.Cuboid(.72, top / 2, .72)
  if (world.castShape(origin, new T.Quaternion(), sweep, space, 0, time, true,
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, source.body,
    c => c.parent()?.handle !== (entering ? omega : rey).body.handle)) return entering ? null : 'door'
  return entering ? 'vault' : 'roof'
}

export class MovingOmegaTransfer {
  readonly entering: boolean
  readonly active: Vehicle
  readonly impulse = new T.Vector3()
  private readonly velocity = new T.Vector3()
  private readonly root = new T.Vector3()
  private readonly facing = new T.Quaternion()
  private readonly startAngles: T.Quaternion[]
  private readonly hips = new T.Vector3()
  private readonly target = new T.Quaternion()
  private readonly angles = new T.Euler()
  private readonly roofAtStart: number
  private time = 0
  private launched = false
  private touchdown = -1
  private departing = false
  private closed = false
  private boarded = false

  constructor(scene: T.Scene, readonly move: Move, private rey: Rey, private omega: Omega,
    private effect: Effect | undefined, pose: PlayerSwapPose) {
    const rig = rey.rig
    this.entering = move === 'vault'
    this.active = this.entering ? omega : rey
    this.velocity.copy(pose.linvel)
    this.roofAtStart = omega.roofOpen
    this.root.copy(rig.object.position)
    this.facing.copy(rig.object.quaternion)
    this.hips.copy(rig.pelvis.position)
    this.startAngles = this.entering ? rig.transferJoints.map(j => j.quaternion.clone()) : []
    rig.setDetail(0)
    rig.head.visible = rig.pelvis.visible = true
    rey.object.userData.transferring = true
    omega.craft.setTransferDriverHidden(true)
    if (this.entering) {
      // Keep the rider outside the materialization scan. The chassis is already driving.
      scene.add(rig.object)
      this.vault(0)
      void effect?.begin(omega, { swap: 'moving', holdSeconds: .78 })
    } else {
      scene.add(omega.object)
      omega.object.position.copy(pose.position)
      omega.object.quaternion.copy(pose.rotation)
      rey.beginMovingExit(this)
      this.layer()
    }
  }

  /** Called once per physics tick. A carried accelerator is not a request to abort. */
  step(dt: number, gravity: number, grounded: boolean, v: RAPIER.Vector, controls: Vehicle['input']): boolean {
    const { input } = this.rey
    if (this.closed || input.zorb || input.brakes || input.fire || input.z > .25 || Math.abs(input.x) > .4
      || Math.abs(input.w) > .4 || input.special !== this.boarded) {
      this.cancel()
      return false
    }
    // The same launch height takes longer on low-gravity worlds. Scale only
    // the climb through the aperture, leaving the spin and scan in real time.
    const rising = this.move === 'roof' && this.launched && this.time < OPEN + ROOF_CLEAR
    this.time += dt * (rising ? Math.min(1, Math.sqrt(gravity / 9.81)) : 1)
    const air = this.time - OPEN
    this.impulse.set(0, 0, 0)
    if (air < 0 && grounded) {
      // Carry the weight through the seat until the feet push off. This keeps
      // floor friction from braking the capsule while the panels are moving.
      this.impulse.y = gravity * dt
    } else if (air >= 0 && !this.launched) {
      this.launched = true
      if (this.move === 'door') {
        this.impulse.set(-6.4, 0, 0).applyQuaternion(this.omega.object.quaternion)
        this.impulse.y = Math.sqrt(2 * gravity * .31)
      } else this.impulse.y = Math.sqrt(2 * gravity * ROOF_RISE)
    } else if (air > .18 && grounded && v.y <= .5 && this.touchdown < 0) this.touchdown = this.time

    if (this.move === 'roof') {
      if (!this.boarded && air >= .46) {
        this.boarded = input.special = controls.special = true
      }
      // Offset only passive damping, never replace velocity lost to a collision.
      const drag = this.rey.body.linearDamping() * dt
      this.impulse.x = v.x * drag
      this.impulse.z = v.z * drag
      return !this.boarded
    }
    if (this.touchdown >= 0) {
      const gain = Math.min(1, dt * lerp(2, 10, ease(this.time - this.touchdown, 0, ROLL)))
      this.impulse.set(-gain * v.x, 0, -gain * v.z)
    }
    return true
  }

  /** Blend into the live gait before skinning. The camera and collider never somersault. */
  readonly layer = (): void => {
    const rig = this.rey.rig
    const air = this.time - OPEN
    const roof = this.move === 'roof'
    const roll = this.touchdown < 0 ? 0 : ease(this.time - this.touchdown, 0, ROLL)
    const release = roof ? ease(air, .48, .94) : ease(roll, .72, 1)
    const weight = 1 - release
    const clear = ease(air, 0, roof ? .34 : .26)
    const spring = ease(this.time, .04, OPEN)
    const tuck = roof ? ease(air, ROOF_CLEAR, .46) : ease(air, .22, .44)
    const reach = spring * (1 - tuck)
    const offset = rig.object.position.set(...OMEGA_SEAT).multiplyScalar(1 - clear)
    // Lead with the shoulder through the door, or tuck forward of the fixed roof bow.
    if (roof) offset.z = lerp(OMEGA_SEAT[2], ROOF_BAY_Z[0], spring) * (1 - tuck)
    else offset.z -= .23 * reach
    offset.x += (roof ? .09 : -.26) * reach * (1 - clear)
    const yaw = roof ? TAU * ease(air, ROOF_CLEAR, .94) : 1.32 * reach
    rig.object.rotation.set(0, yaw, 0)
    // Put a shoulder under the centre of mass and tuck the chin to the other side.
    const lean = roof ? 0 : tuck * (1 - ease(roll, .24, .55))
    const shoulder = ease(roll, 0, .15) * (1 - ease(roll, .27, .43))
    const drop = roof ? 0 : .31 * tuck - .26 * shoulder + .23 * ease(roll, .37, .54)
    rig.pelvis.position.lerp(this.hipTarget.set(0, -.02 - drop, 0), weight)
    // Pitch into the shoulder before ground contact, complete the turn on the ground.
    const pitch = roof ? -.18 * reach : -1.12 * spring - (TAU - 1.12) * roll
    const pelvis = rig.pelvis.rotation
    pelvis.set(pitch + release * pelvis.x, -.15 * reach + release * pelvis.y,
      (roof ? -.16 : -.32) * reach + release * pelvis.z)
    this.bend(rig.torso, -.11 - .77 * tuck, .26 * reach, .38 * tuck + .49 * lean, weight)
    this.bend(rig.head, .34 * reach - .54 * tuck - .35 * lean, -.26 * reach - .32 * lean, .16 * lean, weight)
    const kick = ease(air, -.02, .14)
    // Keep the outside hand inboard until the elbow clears the window sill.
    const spread = roof ? ease(air, .04, .16) : 1
    for (const side of [-1, 1]) {
      const arm = side < 0 ? rig.leftArm : rig.rightArm
      const leg = side < 0 ? rig.leftLeg : rig.rightLeg
      const stride = roof ? .56 - side * .14 : .31 - side * .46
      this.bend(leg.hip, lerp(1.54, stride, kick) * (1 - tuck) + (1.94 + side * .21) * tuck, 0, side * .18, weight)
      this.bend(leg.knee, -1.58 + .84 * kick * reach - .72 * tuck, 0, 0, weight)
      this.bend(arm.shoulder, .82 + (side < 0 ? 1.68 : -.98) * reach * (roof ? kick : 1), 0, side * (.17 + .51 * reach) * spread, weight)
      this.bend(arm.elbow, .72 - .53 * reach + .61 * tuck, 0, 0, weight)
    }
  }

  private readonly hipTarget = new T.Vector3()

  private bend(joint: T.Object3D, x: number, y: number, z: number, weight: number) {
    joint.quaternion.slerp(this.target.setFromEuler(this.angles.set(x, y, z)), weight)
  }

  private vault(dt: number) {
    const { rig, hoverboard } = this.rey
    const t = Math.min(1, this.time / .84)
    const jump = 4 * t * (1 - t)
    const seat = ease(t, .48, 1)
    const root = rig.object
    root.position.set(...OMEGA_SEAT).multiplyScalar(ease(t, 0, .64))
    root.position.y += 1.96 * jump
    root.position.z -= .34 * jump
    root.position.applyQuaternion(this.omega.object.quaternion).add(this.omega.object.position)
    root.quaternion.copy(this.omega.object.quaternion)
    root.rotateY(-.64 * jump)
    hoverboard.update(dt, false, 0, 0, 0)
    rig.pelvis.position.copy(this.hips).lerp(this.hipTarget.set(0, -.02, 0), ease(t, 0, .3))
    rig.transferJoints.forEach((joint, i) => joint.quaternion.copy(this.startAngles[i]))
    const w = ease(t, 0, .32)
    this.bend(rig.pelvis, 0, 0, 0, w)
    this.bend(rig.torso, -.62 * jump, 0, -.32 * jump, w)
    this.bend(rig.head, .32 * jump, 0, 0, w)
    for (const side of [-1, 1]) {
      const leg = side < 0 ? rig.leftLeg : rig.rightLeg
      const arm = side < 0 ? rig.leftArm : rig.rightArm
      this.bend(leg.hip, 1.46 + jump * (.32 + side * .36), 0, 0, w)
      this.bend(leg.knee, -1.58 - .72 * jump, 0, 0, w)
      this.bend(arm.shoulder, .82 - .92 * jump, 0, side * (.12 + 1.23 * jump), w)
      this.bend(arm.elbow, .78 - .63 * jump, 0, 0, w)
    }
    rig.syncPose(dt, seat, 1.32 * seat, 0, seat, 0, seat)
  }

  update(dt: number, current: Vehicle, held: boolean): boolean {
    if (this.closed) return true
    if (current !== this.active || held || this.active.zorbed || this.omega.underwaterSeal || !Number.isFinite(dt)) {
      this.cancel()
      return true
    }
    const { craft, object } = this.omega
    if (this.entering) {
      this.time += dt
      const open = ease(this.time, 0, .16) * (1 - ease(this.time, .76, 1.02))
      craft.setRoofOpen(lerp(this.omega.roofOpen, 1, open))
      this.vault(dt)
      if (this.time >= 1.02 || current.input.brakes || current.input.special) this.cancel()
    } else {
      const air = this.time - OPEN
      const roof = this.move === 'roof'
      if (air < 0) object.position.copy(this.rey.object.position)
      else if (roof && air < ROOF_CLEAR) {
        // Keep the empty shell under both boots until they clear the windshield.
        const { x, z } = this.rey.object.position
        object.position.set(x, object.position.y + this.velocity.y * dt, z)
      } else {
        // Let the empty shell coast down behind the leap so its departure beam
        // misses the turn. Only the shell slows, the rider keeps the launch speed.
        if (roof) this.velocity.multiplyScalar(Math.exp(-3.35 * dt))
        object.position.addScaledVector(this.velocity, dt)
      }
      const open = ease(this.time, 0, OPEN)
      if (this.move === 'door') craft.setDriverDoor(open)
      else craft.setRoofOpen(lerp(this.roofAtStart, 1, open))
      const departAt = roof ? ROOF_CLEAR + .11 : .16
      if (air >= departAt && !this.departing) {
        this.departing = true
        void this.effect?.depart(this.omega, { holdSeconds: DISSOLVE })
      }
      if (air >= departAt + DISSOLVE) object.removeFromParent()
      if (this.move === 'roof' ? air >= .96 : (this.touchdown >= 0 && this.time - this.touchdown >= ROLL) || air > 1.65) this.cancel()
    }
    return this.closed
  }

  cancel() {
    if (this.closed) return
    this.closed = true
    const { rig } = this.rey
    delete this.rey.object.userData.transferring
    this.rey.movingExit = undefined
    this.omega.craft.setDriverDoor(0)
    this.omega.craft.setRoofOpen(this.omega.roofOpen)
    this.omega.craft.setTransferDriverHidden(false)
    if (this.entering) {
      this.rey.object.add(rig.object)
      rig.transferJoints.forEach((joint, i) => joint.quaternion.copy(this.startAngles[i]))
      rig.pelvis.position.copy(this.hips)
    } else {
      this.omega.object.removeFromParent()
      if (this.departing) this.effect?.cancel(this.omega)
    }
    rig.object.position.copy(this.root)
    rig.object.quaternion.copy(this.facing)
  }
}
