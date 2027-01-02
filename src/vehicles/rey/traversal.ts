import { MathUtils, Vector3 } from 'three/webgpu'
import type { RAPIER } from '../../core/physics'
import type { RayCaster } from '../rayCast'
import type { Rey } from './Rey'
import { Cliff } from './cliff'
import { Swing } from './swing'
import { reyJumpSpeed } from './params'

const { clamp } = MathUtils

/** Only the owning player's planted hook hands the motor to Rey. The
 * Bungee still owns targeting, removal, wrap images and network state. */
export class Traversal {
  readonly swing = new Swing()
  readonly cliff: Cliff
  readonly forward = new Vector3()
  readonly delta = new Vector3()
  private readonly direction = new Vector3()
  private readonly exit = new Vector3()
  private unhook?: (stow?: boolean) => void
  private cooldown = 0
  private readonly lastWall = new Vector3()
  private chain = 0
  kicked = false
  get chaining() { return this.chain > 0 }
  get kickNormal() { return this.lastWall }
  private mantle = 0
  private mantleFromBelow = false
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

  hook(p: RAPIER.Vector, anchor: Vector3, reel: number, min: number, max: number, release: () => void) {
    if (!this.attached) {
      this.swing.attach(p, anchor)
      this.firstStep = true
    }
    this.swing.anchor.copy(anchor)
    this.unhook = release
    this.reel = reel
    this.min = min
    this.max = max
  }

  detach() {
    this.unhook = undefined
    if (this.cliff.mode === 'rappel') this.cliff.mode = undefined
  }

  reset() {
    this.cliff.underside.active = false
    this.detach()
    this.cliff.mode = undefined
    this.active = false
    this.chain = 0
    this.mantle = this.cooldown = this.swing.arrival = 0
  }

  private climbOver(v: RAPIER.Vector) {
    this.exit.copy(this.forward)
    this.mantleFromBelow = this.cliff.underside.active
    this.mantle = .35
    this.delta.copy(this.forward).multiplyScalar(.4).sub(v)
    this.delta.y = 8 - v.y
  }

  private leave() {
    this.cliff.underside.active = false
    this.cliff.mode = undefined
    this.cooldown = .34
    this.swing.arrival = 0
    this.unhook?.()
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
    // The hook may finish on the far side of Rey's fixed update. Start
    // the constraint from the actual first solve, avoiding a second tick
    // of radial correction and a spurious rebound on a fast dive.
    if (tether && this.firstStep) {
      swing.attach(p, swing.anchor)
      this.firstStep = false
    }
    const distance = this.direction.subVectors(swing.anchor, p).length()
    forward.set(fx, 0, fz)
    // Catch the actual ceiling before the generic zip exit can launch
    // Rey into it. Leave the rope only after the crawl owns this tick.
    const under = cliff.underside
    if (tether) under.active = false
    const caught = tether && this.reel > 0 && !pressed && under.catch(body, p, swing.anchor, forward, cliff)
    if (under.active) {
      if (!caught && !under.follow(body, p, cliff)) {
        this.leave()
        return false
      }
      if (cliff.normal.y > -.99) forward.copy(cliff.normal).setY(0).normalize().negate()
      // The inverted rig's right axis can point left relative to Rey's heading.
      // Remap the input, keeping the pose and contact frame right-handed.
      const side = -fz * cliff.right.x + fx * cliff.right.z < 0 ? -across : across
      const ascent = input.y * cliff.rise.y + side * cliff.right.y
      if (pressed) {
        delta.copy(cliff.normal).multiplyScalar(9).sub(v)
        this.jumped = true
        this.leave()
      } else if (ascent > .2 && under.canCross(body, p, cliff, forward)) {
        this.climbOver(v)
        this.leave()
      } else {
        cliff.drive(body, v, dt, input.y, side, false, delta)
        if (caught) {
          swing.zip = swing.taut = false
          swing.arrival = swing.tension = 0
          this.unhook?.(true)
          this.detach()
        }
        delta.sub(v)
      }
      this.active = true
      return true
    }
    if (tether && distance > .01) {
      this.direction.setY(0)
      if (this.direction.lengthSq() > .02) forward.copy(this.direction).normalize()
    }
    if (tether && this.reel > 0 && distance < 3.4 && swing.zip) swing.arrival = .19
    const launch = pressed && swing.arrival > 0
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
      const lifting = this.mantle > .19
      delta.copy(forward).multiplyScalar(lifting ? .4 : 6).sub(v)
      // A controlled crawl has already lifted the feet over the crown.
      // Brake the ascent on the way across, preserving ordinary vaults.
      const lift = this.mantleFromBelow && !lifting ? -v.y : Math.max(0, (lifting ? 8 : 2) - v.y)
      delta.y = lift + g * dt
    } else {
      const wasWall = !!cliff.mode
      const base = clearance < .18 && input.y < -.25
      // The camera can still be looking at the launch face. Probe along the kick
      // while crossing the gap, including narrow shafts inside the cooldown.
      const crossing = !tether && !wasWall && this.chaining
      if (crossing) forward.copy(this.lastWall).setY(0).normalize()
      const seek = wasWall || tether || (input.y > .25 && !pressed && (!this.cooldown || crossing))
      let found = seek && cliff.find(body, p, forward, across, tether)
      if (found && crossing && cliff.normal.dot(this.lastWall) > .85) found = false
      // An overhead hook may be almost directly above the player.
      if (!found && tether && !wasWall) found = cliff.find(body, p, forward.set(fx, 0, fz), across, true)
      if (found && !base) {
        this.chain = 0
        forward.copy(cliff.normal).setY(0).normalize().negate()
        const move = input.y || (tether && this.reel > 0 ? 1 : 0)
        if (pressed) {
          this.lastWall.copy(cliff.normal)
          this.chain = .75
          this.kicked = true
          forward.negate()
          delta.copy(forward).multiplyScalar(9).sub(v)
          delta.y = reyJumpSpeed.value + 1.5 - v.y
          this.jumped = true
          this.leave()
        } else if (move > .2 && cliff.lip(body, p)) {
          this.climbOver(v)
          this.leave()
        } else {
          // Across the slope the rope traces a circle. Turn the lateral
          // command up the arc as the boots move to either side of plumb.
          const height = this.direction.subVectors(swing.anchor, p).dot(cliff.rise)
          const offset = -this.direction.dot(cliff.right)
          const radius = Math.hypot(height, offset)
          const arc = tether && height > .5 && radius > 1
          const rise = arc ? move + across * offset / radius : move
          const side = arc ? across * height / radius : across
          cliff.drive(body, v, dt, rise, side, tether, delta, rey.sprinting)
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
        if (swing.zip && distance < 1.55 && this.reel > 0) {
          this.exit.copy(forward)
          delta.copy(forward).multiplyScalar(6).sub(v)
          delta.y = 7 - v.y
          this.leave()
          swing.arrival = .19
        } else {
          if (Math.hypot(v.x, v.z) > 3) forward.set(v.x, 0, v.z).normalize()
          swing.step(p, v, dt, g, forward, across, Math.max(0, input.y), this.reel, clearance, this.min, this.max, delta)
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
      rig.getGrappleMuzzleWorld(this.direction, this.swing.anchor)
    }
  }
}
