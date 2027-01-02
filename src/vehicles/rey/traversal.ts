import { MathUtils, Quaternion, Vector3 } from 'three/webgpu'
import type { RAPIER } from '../../core/physics'
import type { RayCaster } from '../rayCast'
import type { Rey } from './Rey'
import { Cliff, clingReach } from './cliff'
import { Swing } from './swing'
import { reyJumpSpeed } from './params'

const { clamp } = MathUtils
const levelLine = Math.sin(MathUtils.degToRad(25))
const pitchAxis = new Vector3(1, 0, 0)
const up = new Vector3(0, 1, 0)

/** Only the owning player's planted hook hands the motor to Rey. The
 * Bungee still owns targeting, removal, wrap images and network state. */
export class Traversal {
  readonly swing = new Swing()
  readonly cliff: Cliff
  readonly forward = new Vector3()
  readonly delta = new Vector3()
  private readonly direction = new Vector3()
  private readonly exit = new Vector3()
  private readonly rotation = new Quaternion()
  private zipBlend = 0
  private kick = 0
  private unhook?: (stow?: boolean) => void
  private anchorNormal?: Vector3
  private cooldown = 0
  private readonly lastWall = new Vector3()
  private chain = 0
  kicked = false
  get chaining() { return this.chain > 0 }
  get kickNormal() { return this.lastWall }
  private mantle = 0
  private firstStep = false
  private reel = 0
  private min = 1
  private max = 300
  active = false
  jumped = false
  get attached() { return !!this.unhook }

  constructor(world: RAPIER.World, ray: RayCaster) {
    this.cliff = new Cliff(world, ray)
  }

  hook(p: RAPIER.Vector, anchor: Vector3, reel: number, min: number, max: number,
    release: (stow?: boolean) => void, normal?: Vector3) {
    if (!this.attached) {
      this.swing.attach(p, anchor)
      this.firstStep = true
    }
    this.swing.anchor.copy(anchor)
    this.unhook = release
    this.anchorNormal = normal
    this.reel = reel
    this.min = min
    this.max = max
  }

  detach() {
    this.unhook = undefined
    this.anchorNormal = undefined
    this.kick = this.zipBlend = 0
    if (this.cliff.mode === 'rappel') this.cliff.mode = undefined
  }

  reset() {
    this.detach()
    this.cliff.mode = undefined
    this.active = false
    this.chain = 0
    this.mantle = this.cooldown = this.swing.arrival = 0
  }

  private leave() {
    this.cliff.mode = undefined
    this.cooldown = .34
    this.swing.arrival = 0
    this.unhook?.()
    this.detach()
  }

  private stow() {
    this.swing.arrival = this.swing.tension = 0
    this.swing.zip = this.swing.taut = false
    this.unhook?.(true)
    this.detach()
  }

  step(rey: Rey, p: RAPIER.Vector, v: RAPIER.Vector, dt: number, g: number, fx: number, fz: number,
    clearance: number, pressed: boolean, eligible: boolean) {
    const { cliff, swing, delta, forward } = this
    this.kicked = this.jumped = this.active = false
    this.chain = clearance < .18 && v.y <= 0 ? 0 : Math.max(0, this.chain - dt)
    this.cooldown = Math.max(0, this.cooldown - dt)
    if (!eligible || !(dt > 0 && dt <= .1 && Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z + g))) {
      this.reset()
      return false
    }
    const { input, body } = rey
    const across = clamp(input.x + input.w, -1, 1)
    const tether = this.attached
    this.kick = Math.max(0, this.kick - dt)
    // The hook may finish on the far side of Rey's fixed update. Start
    // the constraint from the actual first solve, avoiding a second tick
    // of radial correction and a spurious rebound on a fast dive.
    if (tether && this.firstStep) {
      swing.attach(p, swing.anchor)
      this.firstStep = false
    }
    const distance = this.direction.subVectors(swing.anchor, p).length()
    const height = this.direction.y
    // A long minimum cord is not permission to grab a distant wall.
    const remaining = tether && this.reel > 0 ? distance - Math.min(this.min + .08, clingReach) : Infinity
    const close = remaining <= 0
    const floor = this.anchorNormal && this.anchorNormal.y > .706
    if (close && floor && clearance <= .24 && !pressed) {
      this.stow()
      cliff.mode = undefined
      return false
    }
    forward.set(fx, 0, fz)
    if (tether && distance > .01) {
      this.direction.setY(0)
      if (this.direction.lengthSq() > .02) forward.copy(this.direction).normalize()
    }
    if (tether && this.reel > 0 && distance < 3.4 && swing.zip) swing.arrival = .19
    const launch = pressed && swing.arrival > 0 && !cliff.mode
    if (!tether) swing.arrival = Math.max(0, swing.arrival - dt)
    if (launch) {
      if (!tether) forward.copy(this.exit)
      delta.copy(forward).multiplyScalar(13).sub(v)
      delta.y = Math.max(16, reyJumpSpeed.value * 1.65, v.y + 6) - v.y
      this.jumped = true
      this.mantle = swing.arrival = 0
      this.leave()
    } else if (!tether && this.mantle > 0) {
      this.mantle -= dt
      forward.copy(this.exit)
      delta.copy(forward).multiplyScalar(this.mantle > .19 ? .4 : 6).sub(v)
      delta.y = Math.max(0, (this.mantle > .19 ? 8 : 2) - v.y) + g * dt
    } else {
      const wasWall = !!cliff.mode
      const base = clearance < .18 && input.y < -.25
      // The camera can still be looking at the launch face. Probe along the kick
      // while crossing the gap, including narrow shafts inside the cooldown.
      const crossing = !tether && !wasWall && this.chaining
      if (crossing) forward.copy(this.lastWall).setY(0).normalize()
      const seek = !this.kick && (wasWall || tether || (input.y > .25 && !pressed && (!this.cooldown || crossing)))
      let found = seek && cliff.find(body, p, forward, across, tether, close && !floor ? this.anchorNormal : undefined)
      if (found && crossing && cliff.normal.dot(this.lastWall) > .85) found = false
      // An overhead hook may be almost directly above the player.
      if (!found && seek && tether && !wasWall) found = cliff.find(body, p, forward.set(fx, 0, fz), across, true)
      if (found && !base) {
        this.chain = 0
        if (cliff.normal.y > -.999) forward.copy(cliff.normal).setY(0).normalize().negate()
        const move = input.y || (tether && this.reel > 0 ? 1 : 0)
        // Measure the actual 3D line, including lateral offset. Never
        // mistake a level swing through open air for a planted rappel.
        const sameFace = !this.anchorNormal || cliff.normal.dot(this.anchorNormal) > .5
        const climbing = cliff.mode === 'rappel' && (move > 0 || v.y > .1)
        const toLevel = climbing ? Math.abs(height) - distance * levelLine : Infinity
        const toHold = tether && !floor && sameFace ? Math.min(remaining, toLevel) : Infinity
        if (!pressed && toHold <= 0 && cliff.gap <= clingReach) {
          cliff.drive(body, v, dt, 0, 0, false, delta)
          if (cliff.contacts.every(c => c.supported)) {
            this.stow()
            // Arrest the winch without a release boost or free fall; Rey
            // holds gravity continuously while cliff.mode is active.
            delta.copy(v).negate()
            this.active = true
            return true
          }
        }
        if (pressed) {
          if (cliff.normal.y >= -.15) {
            if (!tether) {
              this.lastWall.copy(cliff.normal)
              this.chain = .75
              this.kicked = true
              forward.negate()
              delta.copy(forward).multiplyScalar(9).sub(v)
            } else {
              delta.copy(cliff.normal).multiplyScalar(9).sub(v)
            }
            delta.y = reyJumpSpeed.value + 1.5 - v.y
          } else {
            delta.copy(cliff.normal).multiplyScalar(9).sub(v)
          }
          this.jumped = true
          if (tether) {
            // Let the boots clear the contact probe before the wall or a
            // held winch can take over again. The line still limits the arc.
            this.kick = .34
            cliff.mode = undefined
            swing.zip = false
            swing.arrival = 0
            swing.length = Math.max(distance, this.min)
          } else this.leave()
        } else if (move > .2 && cliff.lip(body, p)) {
          this.exit.copy(forward)
          this.mantle = .35
          delta.copy(forward).multiplyScalar(.4).sub(v)
          delta.y = 8 - v.y
          if (tether && floor) {
            this.stow()
            cliff.mode = undefined
          } else this.leave()
        } else {
          // Across the slope the rope traces a circle. Turn the lateral
          // command up the arc as the boots move to either side of plumb.
          const height = this.direction.subVectors(swing.anchor, p).dot(cliff.rise)
          const offset = -this.direction.dot(cliff.right)
          const radius = Math.hypot(height, offset)
          const arc = tether && height > .5 && radius > 1
          const rise = arc ? move + across * offset / radius : move
          const side = arc ? across * height / radius : across
          const approach = 1 - MathUtils.smoothstep(toHold, 0, 1.25)
          cliff.drive(body, v, dt, rise, side, tether, delta, rey.sprinting, approach)
          if (tether) {
            // The belay pays out as the boots descend and takes up slack
            // on ascent. Swinging off the wall starts at the actual span.
            swing.length = clamp(distance, this.min, this.max)
            swing.taut = true
            swing.tension = g
          }
          delta.sub(v)
        }
      } else if (base && wasWall) {
        this.leave()
        return false
      } else if (tether) {
        cliff.mode = undefined
        if (!this.anchorNormal && swing.zip && distance < 1.55 && this.reel > 0) {
          this.exit.copy(forward)
          delta.copy(forward).multiplyScalar(6).sub(v)
          delta.y = 7 - v.y
          this.leave()
          swing.arrival = .19
        } else {
          if (Math.hypot(v.x, v.z) > 3) forward.set(v.x, 0, v.z).normalize()
          swing.step(p, v, dt, g, forward, across, Math.max(0, input.y), this.kick ? 0 : this.reel, clearance, this.min, this.max, delta)
          if (pressed && clearance <= .24) {
            delta.y = Math.max(delta.y, reyJumpSpeed.value - v.y)
            this.jumped = true
          }
        }
      } else {
        cliff.mode = undefined
        return false
      }
    }
    const closing = swing.zip && !cliff.mode && clearance > .24 ? -swing.radial.dot(v) : 0
    const reach = MathUtils.smoothstep(closing, 4, 15) * MathUtils.smoothstep(distance, 1.5, 6)
    this.zipBlend = MathUtils.damp(this.zipBlend, reach, 16, dt)
    this.active = true
    return true
  }

  pose(rey: Rey) {
    if (!this.active) return
    const rig = rey.rig
    if (this.cliff.mode) this.cliff.pose(rig, this.attached ? this.swing.anchor : undefined)
    else if (this.attached) {
      rig.torso.rotation.x += .22
      rig.leftLeg.hip.rotation.x += .65
      rig.leftLeg.knee.rotation.x -= .82
      rig.rightLeg.hip.rotation.x -= .45
      rig.rightLeg.knee.rotation.x -= .48
      const blend = this.zipBlend
      if (blend > .001) {
        // Rotate the skeleton, never the capsule. The cape samples this
        // pose and the muzzle solve below still has the final say on aim.
        const pull = this.direction.copy(this.swing.radial).negate()
        pull.applyQuaternion(rig.object.getWorldQuaternion(this.rotation).invert())
        rig.pelvis.quaternion.slerp(this.rotation.setFromUnitVectors(up, pull), blend)
        rig.torso.quaternion.slerp(this.rotation.identity(), blend)
        rig.head.quaternion.slerp(this.rotation.setFromAxisAngle(pitchAxis, .96), blend)
        rig.leftArm.shoulder.quaternion.slerp(this.rotation.setFromAxisAngle(pitchAxis, -.18), blend)
        rig.leftArm.elbow.quaternion.slerp(this.rotation.identity(), blend)
        for (const leg of [rig.leftLeg, rig.rightLeg]) {
          leg.hip.quaternion.slerp(this.rotation.setFromAxisAngle(pitchAxis, leg === rig.leftLeg ? .09 : -.04), blend)
          leg.knee.quaternion.slerp(this.rotation.setFromAxisAngle(pitchAxis, -.06), blend)
          leg.ankle.quaternion.slerp(this.rotation.setFromAxisAngle(pitchAxis, -.72), blend)
        }
      }
      rig.getGrappleMuzzleWorld(this.direction, this.swing.anchor)
    }
  }
}
