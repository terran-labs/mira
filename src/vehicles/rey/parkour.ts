import { MathUtils, Quaternion, Vector3 } from 'three/webgpu'
import { GROUP_TERRAIN, GROUP_VEHICLE, GROUP_WALKER, groups, RAPIER, WALKER_WALL_GROUPS } from '../../core/physics'
import type { RayCaster } from '../rayCast'
import type { Vehicle } from '../Vehicle'
import type { Rey } from './Rey'
import { ContactIK } from './contactIK'
import { airPose, Cartwheel, chooseAerial, type Aerial } from './acrobatics'
import { REY_REST_HEIGHT, reyJumpSpeed, reyShieldBaseRange, reyShieldThreshold, reyShieldVelGain } from './params'
import { shieldReachForSpeed } from './shield'

const { clamp, smoothstep } = MathUtils
const noSensors = RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
const fixed = noSensors | RAPIER.QueryFilterFlags.ONLY_FIXED
const solids = groups(GROUP_VEHICLE | GROUP_WALKER, GROUP_TERRAIN | GROUP_VEHICLE)
const down = { x: 0, y: -1, z: 0 }
const standing = new RAPIER.Capsule(REY_REST_HEIGHT - .36, .36)
const crouched = new RAPIER.Capsule(.23, .36)
export const COIL_LIFT = .55
const coiled = new RAPIER.Capsule(standing.halfHeight - COIL_LIFT / 2, .36)
const overhead = new RAPIER.Cuboid(.35, .34, .35)
const wheelRoom = new RAPIER.Cuboid(.36, .47, .36)
const vaultRoom = new RAPIER.Cuboid(.36, 1.03, .55)
const identity = new Quaternion()
const flatHand = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 1.51)

export type ParkourState = 'ground' | 'crouch' | 'sprint' | 'slide' | 'vault' | 'wallrun' | 'ledge' | 'roll' | 'air' | 'cartwheel'

// The active player bridge runs after the vehicle's ordinary gait and camera.
// Keep targets per actor, including when two worlds share a render frame.
export const parkourFor = new WeakMap<Vehicle, Parkour>()

export class Parkour {
  state: ParkourState = 'air'
  elapsed = 0
  readonly leftPalm = new Vector3()
  readonly rightPalm = new Vector3()
  readonly wallNormal = new Vector3()
  readonly foot = new Vector3()
  side = 1
  private readonly origin = new Vector3()
  private readonly direction = new Vector3()
  private readonly travel = new Vector3()
  private readonly impulse = new Vector3()
  private readonly ik = new ContactIK()
  private readonly pole = new Vector3()
  private readonly target = new Vector3()
  private readonly upper = new Quaternion()
  private readonly lower = new Quaternion()
  private readonly rotation = new Quaternion()
  private low?: RAPIER.Collider
  private speed = 0
  private tucked?: RAPIER.Collider
  private trickTime = 0
  private coilBlend = 0
  aerial: Aerial = 'layout'
  private readonly wheel = new Cartwheel()
  private wheelHeld = false
  private followThrough = 0
  private readonly palmFloor = (point: Vector3) => {
    const hit = this.ray.cast(this.world, point, down, 1.4, true, fixed, WALKER_WALL_GROUPS, undefined)
    if (!hit || hit.normal.y < .72 || hit.timeOfImpact < .1) return false
    point.y += .065 - hit.timeOfImpact
    return true
  }
  private kickTime = 0
  private readonly spentNormal = new Vector3()
  private landingLift = 0
  get coilLift() { return this.tucked ? COIL_LIFT : this.landingLift }
  get bootPulse() { return this.trickTime > 0 && !this.kickTime ? Math.sin(Math.PI * this.trickTime / .52) : 0 }
  get kicking() { return this.kickTime > 0 }
  get crouching() { return this.state === 'crouch' }
  compression = 0
  private fromSlide = 0

  // Turn the skeleton in the air. The camera and collider stay upright.
  kick(normal: Vector3) {
    this.spentNormal.copy(normal)
    this.kickTime = this.trickTime = .52
    this.aerial = 'back'
  }

  private coil(body: RAPIER.RigidBody, on: boolean) {
    if (on && !this.tucked) {
      this.tucked = body.collider(0)
      this.tucked.setShape(coiled)
      this.tucked.setTranslationWrtParent({ x: 0, y: COIL_LIFT / 2, z: 0 })
    } else if (!on) this.uncoil()
  }

  private uncoil() {
    if (this.tucked?.isValid()) {
      this.tucked.setShape(standing)
      this.tucked.setTranslationWrtParent({ x: 0, y: 0, z: 0 })
    }
    this.tucked = undefined
  }
  private peak = -Infinity
  private landing = 0
  private brace = 0
  private buffered = 0
  private grace = 0
  private cooldown = 0
  private launch = -1
  private crouch = false
  private rollArmed = false
  private vaultY = 0
  private vaultRise = 0
  private vaultTime = 0
  pressed = false
  jumped = false

  constructor(private readonly world: RAPIER.World, private readonly ray: RayCaster) {}

  reset() {
    this.uncoil()
    this.stand()
    this.trickTime = this.kickTime = this.coilBlend = 0
    this.spentNormal.set(0, 0, 0)
    this.state = 'air'
    this.elapsed = this.buffered = this.grace = this.cooldown = this.brace = this.landing = 0
    this.peak = -Infinity
    this.launch = -1
    this.pressed = this.jumped = this.crouch = false
    this.compression = this.fromSlide = 0
    this.rollArmed = false
    this.wheel.reset()
    this.wheelHeld = false
    this.followThrough = 0
  }

  private stand() {
    this.landingLift = 0
    if (!this.low) return
    if (this.low.isValid()) {
      this.low.setShape(standing)
      this.low.setTranslationWrtParent({ x: 0, y: 0, z: 0 })
    }
    this.low = undefined
  }

  private lowerBody(body: RAPIER.RigidBody) {
    if (this.low) return
    // Keep the soles at the same height. The capsule has zero density.
    this.low = body.collider(0)
    this.low.setShape(crouched)
    this.setLowSoles()
  }

  private setLowSoles() {
    this.low?.setTranslationWrtParent({ x: 0, y: crouched.halfHeight - standing.halfHeight + this.landingLift, z: 0 })
  }

  private enter(state: ParkourState) {
    this.state = state
    this.elapsed = 0
  }

  takeoff() {
    this.grace = this.buffered = 0
    this.cooldown = .28
    this.launch = 0
    this.enter('air')
  }

  private vault(rey: Rey, p: RAPIER.Vector, speed: number) {
    const { body } = rey
    const dir = this.travel, q = this.origin
    // A chest-high obstacle otherwise trips the shield before the plant.
    // Recheck it on each approach step and keep the shield for solid walls.
    const launchRange = .42 + speed * .16
    const reach = Math.max(launchRange, .42 + shieldReachForSpeed(speed + 1,
      reyShieldBaseRange.value, reyShieldVelGain.value, reyShieldThreshold.value))
    const base = p.y - REY_REST_HEIGHT
    const knee = this.ray.cast(this.world, q.set(p.x, base + .39, p.z), dir, reach, true, noSensors, solids, body)
    const distance = knee?.timeOfImpact ?? Infinity
    const chest = this.ray.cast(this.world, q.set(p.x, base + 1.08, p.z), dir, reach, true, noSensors, solids, body, 1)
    const face = chest && chest.timeOfImpact < distance ? chest : knee
    if (!face || face.timeOfImpact < .35 || Math.abs(face.normal.y) > .35 || dir.dot(face.normal) > -.72) return false
    const d = face.timeOfImpact
    const support = face.collider
    const parent = support.parent()
    if (parent && !parent.isFixed() && !rey.parkedSupport?.includes(support)) return false
    this.side = rey.input.x + rey.input.w < 0 ? -1 : 1
    const hand = this.side < 0 ? this.leftPalm : this.rightPalm
    q.set(p.x, base + 1.56, p.z).addScaledVector(dir, d + .06)
    q.x -= dir.z * this.side * .22
    q.z += dir.x * this.side * .22
    const top = this.ray.cast(this.world, q, down, 1.13, true, noSensors, solids, body)
    if (!top || top.collider !== support || top.normal.y < .86) return false
    hand.copy(q).addScaledVector(down, top.timeOfImpact)
    const rise = hand.y - base
    // Resting contacts can sink a few millimetres into the support.
    if (rise < .445 || rise > 1.455) return false
    q.set(p.x, hand.y + 1.08, p.z).addScaledVector(dir, d + .18)
    this.rotation.setFromAxisAngle(down, Math.atan2(dir.x, -dir.z))
    if (this.world.intersectionWithShape(q, this.rotation, vaultRoom, noSensors, solids, undefined, body)) return false
    if (d > launchRange && !this.pressed) return true
    this.speed = speed * .92
    this.vaultTime = clamp((d - .32) / this.speed, .09, .16)
    this.vaultY = p.y
    this.vaultRise = rise + .08
    this.enter('vault')
    this.grace = this.buffered = 0
    this.launch = -1
    return true
  }

  private wall(body: RAPIER.RigidBody, p: RAPIER.Vector, v: RAPIER.Vector, speed: number) {
    const running = this.state === 'wallrun'
    const dir = this.direction
    for (let side = -1; side <= 1; side += 2) {
      if (running && side !== this.side) continue
      if (running) dir.copy(this.wallNormal).negate()
      else dir.set(-v.z * side, 0, v.x * side).divideScalar(speed)
      const hit = this.ray.cast(this.world, p, dir, .85, true, fixed, WALKER_WALL_GROUPS, body)
      if (!hit || hit.timeOfImpact < .25 || Math.abs(hit.normal.y) >= .35) continue
      const n = this.origin.set(hit.normal.x, 0, hit.normal.z).normalize()
      if (!running && n.dot(this.spentNormal) > .85) continue
      if (running && n.dot(this.wallNormal) < .9) continue
      const approach = -n.dot(v) / speed
      if (!running && (approach < Math.sin(Math.PI / 12) || approach > Math.sin(65 * Math.PI / 180))) continue
      this.side = side
      this.wallNormal.copy(n)
      this.foot.copy(p).addScaledVector(dir, hit.timeOfImpact)
      this.foot.y -= .35
      this.travel.set(n.z * side, 0, -n.x * side)
      if (this.travel.dot(v) < 0) this.travel.negate()
      if (!running) {
        this.enter('wallrun')
        this.launch = -1
        this.speed = speed
      }
      return true
    }
    return false
  }

  // Returning true transfers this step to Rey's bounded impulse writer. Ordinary
  // steering, swimming, board and rope control stay with their existing owners.
  step(rey: Rey, dt: number, p: RAPIER.Vector, v: RAPIER.Vector, fx: number, fz: number,
    gravity: number, mass: number, grounded: boolean, cancel: boolean,
    forward: Vector3, out: Vector3, pressed: boolean): boolean {
    const { input, body } = rey
    const held = rey.jumpHeld
    this.pressed = pressed
    this.jumped = false
    const duck = input.z < -.25
    const slide = duck && !this.crouch
    this.crouch = duck
    if (cancel) {
      this.reset()
      return false
    }
    if (this.state === 'ledge') return false
    const speed = Math.hypot(v.x, v.z)
    const along = v.x * fx + v.z * fz
    this.compression = MathUtils.damp(this.compression, this.crouching ? 1 : 0, 17, dt)
    this.trickTime = Math.max(0, this.trickTime - dt)
    this.kickTime = Math.max(0, this.kickTime - dt)
    const landingCoil = grounded && !!this.tucked
    // On touchdown the hips are still low. Extend the legs over several steps
    // instead of growing a full 55 cm of collider into the support in one tick.
    if (landingCoil) this.landingLift = COIL_LIFT
    else if (this.landingLift && this.low) {
      this.landingLift = Math.max(0, this.landingLift - 3 * dt)
      this.setLowSoles()
    }
    this.coil(body, !grounded && duck && !this.low && this.state === 'air')
    this.coilBlend = grounded || this.trickTime ? 0 : MathUtils.damp(this.coilBlend, this.tucked ? 1 : 0, 18, dt)
    this.elapsed += dt
    this.cooldown = Math.max(0, this.cooldown - dt)
    this.buffered = this.pressed ? .14 : Math.max(0, this.buffered - dt)
    this.grace = grounded && !this.cooldown ? .12 : Math.max(0, this.grace - dt)
    this.brace = slide || (this.pressed && input.brakes) ? .22 : Math.max(0, this.brace - dt)
    this.peak = Math.max(this.peak, p.y)
    this.landing = Math.max(0, this.landing - dt)
    if (grounded) {
      this.spentNormal.set(0, 0, 0)
      this.kickTime = this.trickTime = 0
      // A drop of more than a storey is rolled out (the owner, 31 December 2026: "more kind of ninja ... parkour tucks and rolls").
      if (this.peak - p.y > 2.4) this.landing = .22
      this.peak = p.y
    }
    forward.set(fx, 0, fz)
    out.set(0, 0, 0)

    this.followThrough = grounded ? Math.max(0, this.followThrough - dt) : 0
    const wheel = duck && Math.abs(input.w) > .4
    if (wheel && !this.wheelHeld && grounded && !landingCoil &&
      (this.crouching || this.state === 'ground' || this.state === 'sprint' || this.state === 'slide') &&
      !this.world.intersectionWithShape(this.origin.set(p.x, p.y + .71, p.z), identity, wheelRoom, noSensors, solids, undefined, body)) {
      this.stand()
      rey.footHeading(forward)
      this.wheel.start(input.w, forward.x, forward.z, v, Math.atan2(fz * forward.x - fx * forward.z, fx * forward.x + fz * forward.z))
      this.enter('cartwheel')
    }
    this.wheelHeld = wheel
    const follow = this.followThrough > 0 && pressed && !this.low
    if (this.state === 'cartwheel' || follow) {
      this.buffered = this.grace = 0
      if (follow || this.wheel.step(dt, pressed, grounded, v, out)) {
        this.followThrough = 0
        out.y = Math.max(0, reyJumpSpeed.value * 1.32 - v.y)
        this.jumped = true
        this.aerial = 'handspring'
        this.trickTime = .52
        this.takeoff()
      } else if (this.wheel.finished) {
        this.followThrough = grounded ? .16 : 0
        this.enter(grounded ? 'ground' : 'air')
      }
      out.clampLength(0, 750 * dt).multiplyScalar(mass)
      return true
    }

    // A short press works at a jog too. A held slide flows into a low
    // walk, including when the exit is still underneath an overhang.
    const tap = !duck && this.elapsed < .2 && (this.state === 'slide' || (this.crouching && this.speed > 1.6))
    const pushOff = this.crouching && duck && rey.sprinting && input.y > .4 && this.rollArmed
    if (grounded && !this.pressed && (tap || pushOff)) {
      this.fromSlide = this.state === 'slide' ? smoothstep(this.elapsed, 0, .12) : 0
      this.side = input.x < 0 ? -1 : 1
      this.enter('roll')
      this.speed = Math.max(speed, this.speed)
      out.y = Math.max(0, 1.35 - v.y)
      if (pushOff) {
        rey.footHeading(forward)
        this.speed = Math.max(this.speed, reyJumpSpeed.value * .58)
        out.copy(forward).multiplyScalar(this.speed).sub(v)
        out.y = Math.max(0, 1.35 - v.y)
      }
    }
    const finished = this.crouching ? !duck : this.elapsed >= (this.state === 'roll' ? .56 : .75)
    if (this.low && (finished || !grounded || this.pressed)) {
      const roof = this.origin.set(p.x, p.y + .61, p.z)
      const blocked = this.world.intersectionWithShape(roof, identity, overhead, noSensors, solids, undefined, body)
      if (!blocked && !(grounded && duck && !this.pressed)) {
        this.stand()
        this.enter(grounded ? 'ground' : 'air')
      } else if (finished && !this.crouching) {
        this.enter('crouch')
        this.speed = 0
        this.rollArmed = false
      }
    }
    // Braced for by a key, or carried by its own momentum: running off a drop rolls by itself.
    if (grounded && !this.low && ((this.landing && (this.brace || speed > 3.2 || landingCoil)) ||
      (landingCoil && along <= 8.5))) {
      this.enter('roll')
      this.fromSlide = 0
      this.speed = speed * .85
      this.brace = this.landing = this.buffered = 0
      this.lowerBody(body)
    } else if (grounded && (slide || landingCoil) && along > 8.5 && !this.low) {
      this.enter('slide')
      this.speed = speed
      this.buffered = 0
      this.lowerBody(body)
    }
    if (grounded && duck && !this.low && !this.pressed) {
      this.enter('crouch')
      this.rollArmed = !rey.sprinting
      this.speed = speed
      this.lowerBody(body)
    }
    if (this.crouching) return false
    if (this.low) {
      // Leave downhill gravity to Rapier. Replace only part of contact friction.
      if (this.state === 'roll' && speed > this.speed) {
        const slow = this.speed / speed - 1
        out.x = v.x * slow
        out.z = v.z * slow
      }
      if (this.state === 'slide' && speed > 1) out.set(v.x, 0, v.z).multiplyScalar(.16 * gravity * dt / speed)
      if (landingCoil) out.y = Math.max(0, -v.y)
    } else if (this.state === 'vault' && this.elapsed < .36) {
      forward.copy(this.travel)
      const t = Math.min(1, this.elapsed / this.vaultTime)
      const target = this.vaultY + this.vaultRise * (1 - (1 - t) ** 2)
      out.copy(forward).multiplyScalar(this.speed).sub(v)
      out.y = clamp((target - p.y) / dt, -3, 17) + gravity * dt - v.y
    } else if (this.state === 'wallrun' && this.pressed) {
      out.copy(this.wallNormal).multiplyScalar(7.5 - this.wallNormal.dot(v))
      out.y = 8.5 - v.y
      this.kick(this.wallNormal)
      this.jumped = true
      this.takeoff()
    } else if (!grounded && (this.state !== 'wallrun' || this.elapsed < 1.15) &&
      input.y > .25 && speed > 5.5 && this.wall(body, p, v, speed)) {
      this.uncoil()
      rey.airJumpReady = true
      this.trickTime = this.kickTime = 0
      forward.copy(this.travel)
      out.copy(forward).multiplyScalar(this.speed).sub(v)
      out.y = gravity * .72 * dt + (this.elapsed === 0 ? 2.2 : 0)
    } else {
      if (this.state === 'wallrun') this.spentNormal.copy(this.wallNormal)
      if (this.buffered > 1e-6 && this.grace > 1e-6 && !this.cooldown && !(grounded && this.pressed)) {
        out.y = Math.max(0, reyJumpSpeed.value - v.y)
        this.jumped = true
        this.takeoff()
      } else {
        const running = grounded && rey.sprinting && input.y > .25 && along > 0
        this.state = grounded ? (running ? 'sprint' : 'ground') : 'air'
        if (running && along > 4 && (this.pressed || along > 8.5)) {
          this.travel.set(v.x, 0, v.z).divideScalar(speed)
          if (this.vault(rey, p, speed)) {
            forward.copy(this.travel)
            if (this.state === 'sprint') return true
            out.copy(forward).multiplyScalar(this.speed).sub(v)
            out.y = Math.min(17, this.vaultRise * (2 - dt / this.vaultTime) / this.vaultTime) - v.y + gravity * dt
            this.elapsed = dt
            out.clampLength(0, 750 * dt).multiplyScalar(mass)
            return true
          }
        }
        if (!grounded && this.pressed && rey.airJumpReady) {
          rey.airJumpReady = false
          this.trickTime = .52
          this.kickTime = 0
          this.aerial = chooseAerial(input.x, input.y, input.w, duck)
          this.side = Math.sign(this.aerial === 'corkscrew' ? input.w : input.x) || 1
          // A late boost arrests a fall. An early one cannot stack two full launches.
          out.y = Math.max(0, reyJumpSpeed.value - v.y)
          this.jumped = true
          this.takeoff()
          out.clampLength(0, 750 * dt).multiplyScalar(mass)
          return true
        }
        if (this.launch >= 0) this.launch = grounded || v.y <= 0 ? -1 : this.launch + dt
        const fall = !held && this.launch > .14 ? -.8 * gravity : 0
        if (fall) body.applyImpulse(this.impulse.set(0, fall, 0).multiplyScalar(mass * dt), true)
        return false
      }
    }
    out.clampLength(0, 750 * dt).multiplyScalar(mass)
    return true
  }

  /**
   * Layer contacts on the interpolated skeleton, never on the camera or body. Rey hands this
   * to the rig as its pose overlay, so it runs inside the rig's own update: after the
   * locomotion pose, before the suit takes the joints and before the cape's cloth step. The
   * cloth is then simulated against the lean of a vault or wall run, not turned with it.
   */
  layer(rey: Rey) {
    const rig = rey.rig
    if (rig.object.parent !== rey.object || rey.isHoverboarding || rey.zorbed) return
    if (this.state === 'cartwheel') {
      this.wheel.pose(rig, this.palmFloor)
      return
    }
    if (this.state === 'air') {
      if (this.coilBlend > .001 || this.trickTime) airPose(rig, this.aerial, this.side, 1 - this.trickTime / .52, this.coilBlend)
      return
    }
    if (this.state === 'ground' || this.state === 'sprint') return
    this.applyPose(rig)
  }

  private applyPose(rig: Rey['rig']) {
    const { pelvis, torso, leftLeg, rightLeg } = rig
    const t = this.elapsed
    if (this.state === 'wallrun') {
      const bank = smoothstep(t, 0, .12) * (1 - smoothstep(t, 1, 1.15))
      torso.rotation.z += this.side * bank * Math.PI * 24 / 180
      const { hip, knee, ankle } = this.side < 0 ? leftLeg : rightLeg
      this.target.copy(this.foot).addScaledVector(this.travel, Math.sin(t * 22) * .18)
      this.target.addScaledVector(this.wallNormal, .07 + .18 * Math.max(0, Math.cos(t * 22)))
      this.ik.solve(hip, knee, this.target, this.pole.set(this.side, .1, -1), ankle.position.length())
      return
    }
    // Crouch is blended before the ground IK pass so the boots stay planted.
    if (this.crouching) return
    if (this.state === 'slide' || this.state === 'roll') {
      const roll = this.state === 'roll'
      const u = Math.min(1, t / (roll ? .56 : .75))
      const w = smoothstep(u, 0, .2) * (1 - smoothstep(u, .7, 1))
      const slide = roll ? this.fromSlide * (1 - smoothstep(u, 0, .2)) : 0
      const shoulder = this.side * (roll ? .46 : .33) * w
      pelvis.position.y += this.landingLift - (roll ? .28 : .49) * w - .49 * slide
      if (roll) {
        // Shift weight across one shoulder, open the legs ahead of the
        // hips, then let the planted gait absorb the last quarter turn.
        pelvis.position.x += .11 * shoulder
        pelvis.rotation.z += shoulder
        pelvis.rotation.x -= 2 * Math.PI * (u - Math.sin(2 * Math.PI * u) * .72 / (2 * Math.PI))
        for (const arm of [rig.leftArm, rig.rightArm]) {
          const lead = (arm === rig.leftArm) === (this.side < 0)
          arm.shoulder.rotation.x = MathUtils.lerp(arm.shoulder.rotation.x, lead ? 1.8 : 1.1, w)
          arm.elbow.rotation.x = MathUtils.lerp(arm.elbow.rotation.x, lead ? .9 : 1.5, w)
        }
      }
      torso.rotation.x += (roll ? -.88 : .46) * w + .46 * slide
      torso.rotation.z += shoulder + .33 * slide
      rig.head.rotation.x -= .6 * w
      for (const leg of [leftLeg, rightLeg]) {
        const tuck = roll ? smoothstep(u, 0, .19) * (1 - smoothstep(u, leg === leftLeg ? .6 : .72, 1)) : 0
        leg.hip.rotation.x = MathUtils.lerp(leg.hip.rotation.x, 1.29, slide || (!roll ? w : 0))
        leg.knee.rotation.x = MathUtils.lerp(leg.knee.rotation.x, leg === leftLeg ? -.42 : -1.1, slide || (!roll ? w : 0))
        leg.hip.rotation.x = MathUtils.lerp(leg.hip.rotation.x, 2.22, tuck)
        leg.knee.rotation.x = MathUtils.lerp(leg.knee.rotation.x, -2.4, tuck)
      }
      return
    }
    if (this.state !== 'vault' && this.state !== 'ledge') return
    const vault = this.state === 'vault'
    if (vault) {
      const w = smoothstep(t, 0, .12) * (1 - smoothstep(t, .22, .36))
      pelvis.position.y = MathUtils.lerp(pelvis.position.y, -.61, w)
      torso.rotation.x = MathUtils.lerp(torso.rotation.x, -1.42, w)
      torso.rotation.z = MathUtils.lerp(torso.rotation.z, -this.side * .58, w)
      rig.head.rotation.x += .75 * w
      // Swing both boots clear on the side opposite the planted hand.
      for (const leg of [leftLeg, rightLeg]) {
        leg.hip.rotation.z = MathUtils.lerp(leg.hip.rotation.z, -this.side * 1.42, w)
        leg.knee.rotation.x = MathUtils.lerp(leg.knee.rotation.x, -1.25, w)
      }
    }
    // The cuff sits behind the palm. Turn the fingers along the surface
    // independently of the elbow, even when the arm is fully extended.
    const f = this.direction
    if (vault) f.copy(this.travel)
    else f.set(this.rightPalm.z - this.leftPalm.z, 0, this.leftPalm.x - this.rightPalm.x).normalize()
    this.rotation.setFromAxisAngle(down, Math.atan2(f.x, -f.z)).multiply(flatHand)
    for (const side of [-1, 1]) {
      if (vault && side !== this.side) continue
      const { shoulder, elbow, wrist } = side < 0 ? rig.leftArm : rig.rightArm
      const point = side < 0 ? this.leftPalm : this.rightPalm
      const weight = vault
        ? 1 - smoothstep(shoulder.getWorldPosition(this.target).distanceTo(point), .51, .86)
        : smoothstep(t, 0, .14) * (1 - smoothstep(t, .99, 1.2))
      if (!weight) continue
      this.upper.copy(shoulder.quaternion)
      this.lower.copy(elbow.quaternion)
      this.target.copy(point).addScaledVector(f, -.05)
      this.target.y += .03
      this.ik.solve(shoulder, elbow, this.target, this.pole.set(side, -.3, 1), wrist.position.length())
      shoulder.quaternion.slerp(this.upper, 1 - weight)
      elbow.quaternion.slerp(this.lower, 1 - weight)
      wrist.quaternion.slerp(elbow.getWorldQuaternion(this.upper).invert().multiply(this.rotation), weight)
    }
  }
}
