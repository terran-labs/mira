/**
 * Rey: the playable Space Gecko on foot and on his glowing energy hoverboard (#459, admin-only).
 *
 * Modes & Capabilities:
 *   1. On Foot (`!boardActive`): Third-person walk, run, strafe (`Q`/`E`), turn (`A`/`D`), jump
 *      (`Shift` or `R`), slopes, realistic articulated gait with swishing 5-segment tail & flowing
 *      tunic, and natural swimming/wading out of deep water or lava (no-reset compliant).
 *   2. Energy Hoverboard (`Space` toggle): Snowboard-style glowing energy force field with a
 *      single unbroken travelling maglev wave underneath. Pure glide physics on land (no engine),
 *      carving edge grip & turn banking, ollie pops (`Shift`/`R`), mid-air spins & flips, and
 *      energy grapple acceleration!
 *   3. Hovercraft Wakeboarding: Attaching the Energy Grapple/Winch to a moving Hovercraft (or any
 *      vehicle/bot) engages smooth carving edge control, board bank-into-turn physics, physical
 *      stern-wake crest riding & flip launch boosts, and generic water wakes/spray via
 *      `getWaterWheels()` + `liquidAir()`.
 *   4. Velocity-Scaled Dune Personal Shield + Personal Inertial Mass Stabilizer: Invisible at slow
 *      speeds; intercepts speeding vehicles, plasma/laser bolts, and high-speed cliff walls at a
 *      distance proportional to closing velocity with a localized glowing contact rim.
 *   5. Precipice Gliding + Automatic Maglev Landing Cushion: Leaping off tall cliffs allows gentle
 *      squirrel-suit gliding; approaching terrain automatically deploys the hoverboard's maglev
 *      landing cushion for silky, zero-damage stops.
 */
import * as THREE from 'three/webgpu'
import { worldGravity } from '../../../shared/params'
import type { Game } from '../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import type { Terrain } from '../../world/Terrain'
import { Vehicle, activeVehicles, createWaterWheels, type WaterWheel } from '../Vehicle'
import { RayCaster } from '../rayCast'
import { applySharedPlainShowroom } from '../skins/sharedPlain'
import { EnergyHoverboard } from './hoverboard'
import {
  REY_REST_HEIGHT,
  reyGlideLift,
  reyGlideSink,
  reyHoverAirSpin,
  reyHoverCarve,
  reyHoverDrag,
  reyHoverHeight,
  reyHoverOllie,
  reyHoverSideGrip,
  reyJumpSpeed,
  reyMaglevCushion,
  reyRunSpeed,
  reyShieldBaseRange,
  reyShieldDeflect,
  reyShieldThreshold,
  reyShieldVelGain,
  reyStrafeSpeed,
  reyTurnRate,
  reyWakeCarve,
  reyWakeDamping,
  reyWakeRampBoost,
  reyWalkSpeed,
} from './params'
import { ReyRig } from './ReyRig'
import {
  PersonalShieldVisual,
  deflectProjectileVelocity,
  evaluateShieldIntercept,
  shieldReachForSpeed,
  type ShieldParams,
} from './shield'
import {
  computeMaglevLandingCushion,
  computePrecipiceGlide,
  computeWakeboardCarve,
  sampleCraftWake,
} from './wakeboarding'

const RAY_GROUPS = groups(GROUP_ALL, GROUP_TERRAIN)
const REY_MASS = 14
const CAPSULE_HALF_HEIGHT = 0.56
const CAPSULE_RADIUS = 0.36

export class Rey extends Vehicle {
  readonly kind = 'rey' as const
  readonly rig: ReyRig
  readonly hoverboard: EnergyHoverboard
  readonly shieldVisual: PersonalShieldVisual
  override readonly ridePosition = new THREE.Object3D()

  private readonly collider: RAPIER.Collider
  private readonly ray = new RayCaster()
  private readonly waterWheels: WaterWheel[] = createWaterWheels(2)
  private detachShowroom?: () => void
  private readonly surfNormal = new THREE.Vector3(0, 1, 0)
  private readonly groundSample = { surfaceY: 0, liquidY: -Infinity, isLiquid: false, nx: 0, ny: 1, nz: 0, surfaceVy: 0 }

  // Live state for animation, wakeboarding, gliding, shield & tests
  private boardActive = false
  private autoBoardTimer = 0
  private jumpCooldown = 0
  private prevJumpHeld = false
  private groundedNow = false
  private lastClearance = 0
  private bankRad = 0
  private glideBlend = 0
  private wasGlidingTimer = 0
  private crouchPulse = 0
  private maglevFlare = 0
  private shieldReachVisual = 1
  private energyHex = '#49e6ff'

  // Active wakeboarding tow signal (updated via `onWakeboardTow` from Bungee)
  private towTimer = 0
  private readonly towCraftPos = new THREE.Vector3()
  private readonly towCraftVel = new THREE.Vector3()
  private readonly towDir = new THREE.Vector3()
  private towPull = 0
  private towIsVehicle = false

  // Scratch vectors (zero per-step allocations)
  private readonly tmpQuat = new THREE.Quaternion()
  private readonly tmpFwd = new THREE.Vector3()
  private readonly tmpRight = new THREE.Vector3()
  private readonly tmpUp = new THREE.Vector3()
  private readonly tmpImpulse = { x: 0, y: 0, z: 0 }
  private readonly tmpVel = { x: 0, y: 0, z: 0 }
  private readonly tmpAng = { x: 0, y: 0, z: 0 }
  private readonly rayOrigin = { x: 0, y: 0, z: 0 }
  private readonly rayDir = { x: 0, y: -1, z: 0 }

  override restHeight(): number {
    return REY_REST_HEIGHT
  }

  override noseLocal(out: THREE.Vector3): THREE.Vector3 {
    return out.set(0, 0.34, -0.42)
  }

  override towHitchLocal(out: THREE.Vector3): THREE.Vector3 {
    return out.set(0, 0.25, 0.42)
  }

  override liquidAir(): 'cushion' | 'downwash' | null {
    return this.boardActive ? 'cushion' : null
  }

  override getWaterWheels(): readonly WaterWheel[] {
    return this.waterWheels
  }

  /** Whether Rey's glowing energy hoverboard is currently deployed (manual toggle or auto-landing). */
  get isHoverboarding(): boolean {
    return this.boardActive
  }

  /** Whether Rey is currently in squirrel-suit precipice glide. */
  get isGliding(): boolean {
    return this.glideBlend > 0.15
  }

  /** Current maglev landing cushion flare intensity (0..1). */
  get landingCushionFlare(): number {
    return this.maglevFlare
  }

  /** Current Dune personal shield visual intensity (0..1; 0 when idle/invisible). */
  get shieldIntensity(): number {
    return this.shieldVisual.intensity
  }

  /** True while actively wakeboarding behind a towed vehicle. */
  get isWakeboarding(): boolean {
    return this.boardActive && this.towTimer > 0 && this.towIsVehicle
  }

  constructor(game: Game, terrain: Terrain, position: THREE.Vector3, heading = 0) {
    super(game, terrain, position, heading)

    // Smooth capsule collider: radius 0.36 m, halfHeight 0.56 m -> bottom sits at -0.92 m (matches REY_REST_HEIGHT).
    this.collider = game.world.createCollider(
      RAPIER.ColliderDesc.capsule(CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS)
        .setDensity(0)
        .setFriction(0.15)
        .setRestitution(0.05)
        .setCollisionGroups(Vehicle.chassisGroups()),
      this.body,
    )
    this.body.setAdditionalMassProperties(
      REY_MASS,
      { x: 0, y: -0.05, z: 0 },
      { x: 6.5, y: 4.0, z: 6.5 },
      { x: 0, y: 0, z: 0, w: 1 },
      true,
    )
    this.body.setLinearDamping(0.08)
    this.body.setAngularDamping(2.0)

    this.rig = new ReyRig()
    this.object.add(this.rig.object)
    // Apply shared showroom on the vehicle root (`this.object`) so `heatOwner(this.object)` matches
    // and Rey shares the existing heated showroom & plain-palette shaders instead of compiling a copy.
    if (typeof window !== 'undefined') this.detachShowroom = applySharedPlainShowroom(this.object)
    this.hoverboard = new EnergyHoverboard(this.energyHex)
    this.shieldVisual = new PersonalShieldVisual(this.energyHex)

    this.rig.boardAnchor.add(this.hoverboard.object)
    this.object.add(this.shieldVisual.mesh)

    this.ridePosition.position.set(0, 0.74, -0.14)
    this.object.add(this.ridePosition)
    this.rig.head.userData.hideInRide = true
    // Rey is a humanoid Space Gecko with his own glowing chest core, collar, and boot lights:
    // skip generic car headlight/taillight discs in VehicleEffects.writeLamps().
    this.object.userData.ownLamps = true

    // Apply current shared vehicle colours immediately.
    this.applyColors()
    this.updateWaterWheelContract(0)
  }

  protected override applyColors(): void {
    this.rig.setColors(this.colors.body, this.colors.accent, this.colors.trim)
    this.energyHex = this.energyTint()
    this.hoverboard.setTint(this.energyHex)
    this.shieldVisual.setTint(this.energyHex)
  }

  /** Reveal hidden hoverboard and Dune shield meshes during covered boot warm-up (zero mid-play GPU builds). */
  drawCoveredParts(draw: () => void): void {
    const prevBoard = this.hoverboard.object.visible
    const prevShield = this.shieldVisual.mesh.visible
    this.hoverboard.object.visible = true
    this.shieldVisual.mesh.visible = true
    try {
      draw()
    } finally {
      this.hoverboard.object.visible = prevBoard
      this.shieldVisual.mesh.visible = prevShield
    }
  }

  /**
   * Called by `Bungee.ts` while Rey is tethered to another vehicle or anchor so his hoverboard
   * engages responsive wakeboarding carving, stern-wake ramp detection, and tow damping.
   */
  onWakeboardTow(
    anchorX: number, anchorY: number, anchorZ: number,
    towVx: number, towVy: number, towVz: number,
    pullForce: number,
    isVehicle: boolean,
  ): void {
    this.towTimer = 0.16
    this.towCraftPos.set(anchorX, anchorY, anchorZ)
    this.towCraftVel.set(towVx, towVy, towVz)
    this.towPull = Math.max(0, pullForce)
    this.towIsVehicle = isVehicle
    const p = this.body.translation()
    this.towDir.set(anchorX - p.x, anchorY - p.y, anchorZ - p.z)
    if (this.towDir.lengthSq() > 1e-6) this.towDir.normalize()
  }

  /**
   * Velocity-scaled Dune shield projectile interception hook (called by `Lasers.ts` before registering
   * a hit on Rey). Reflects fast incoming laser/Plasma Thunder bolts cleanly away and flashes the
   * localized contact shield hemisphere toward the incoming bolt normal!
   */
  interceptProjectile(
    boltPos: THREE.Vector3,
    boltVel: THREE.Vector3,
    _red: boolean,
  ): { deflected: boolean; newVel: [number, number, number]; normal: [number, number, number] } {
    const p = this.body.translation()
    const v = this.body.linvel()
    const rx = boltPos.x - p.x, ry = boltPos.y - (p.y + 0.1), rz = boltPos.z - p.z
    const rvx = boltVel.x - v.x, rvy = boltVel.y - v.y, rvz = boltVel.z - v.z
    const resp = evaluateShieldIntercept(rx, ry, rz, rvx, rvy, rvz, 0.35, this.shieldParams())
    // Even if a bolt arrives point-blank, any closing speed above shield threshold is deflected!
    const closing = resp.closingSpeed
    if (!resp.active && closing <= reyShieldThreshold.value) {
      return { deflected: false, newVel: [boltVel.x, boltVel.y, boltVel.z], normal: [resp.nx, resp.ny, resp.nz] }
    }
    const newVel = deflectProjectileVelocity(boltVel.x, boltVel.y, boltVel.z, resp.nx, resp.ny, resp.nz)
    const r = this.body.rotation()
    this.tmpQuat.set(r.x, r.y, r.z, r.w)
    this.shieldVisual.pulse(resp.nx, resp.ny, resp.nz, Math.max(0.75, resp.penetration), this.tmpQuat, false)
    this.shieldReachVisual = Math.max(this.shieldReachVisual, Math.min(3.5, resp.reach))
    return { deflected: true, newVel, normal: [resp.nx, resp.ny, resp.nz] }
  }

  private shieldParams(): ShieldParams {
    return {
      threshold: reyShieldThreshold.value,
      baseRange: reyShieldBaseRange.value,
      velGain: reyShieldVelGain.value,
      deflect: reyShieldDeflect.value,
    }
  }

  /** Read terrain & liquid height, surface normal, and vertical wave speed cleanly underneath Rey. */
  private sampleGround(x: number, y: number, z: number): {
    surfaceY: number
    liquidY: number
    isLiquid: boolean
    nx: number
    ny: number
    nz: number
    surfaceVy: number
  } {
    const t = this.terrain
    const out = this.groundSample
    const liquidY = t.liquidHeightAt?.(x, z) ?? -Infinity
    // Cast a ray downward against solid terrain colliders (catches bridges, caverns, and ground).
    this.rayOrigin.x = x; this.rayOrigin.y = y + 0.15; this.rayOrigin.z = z
    this.rayDir.x = 0; this.rayDir.y = -1; this.rayDir.z = 0
    const hit = this.ray.cast(
      this.game.world,
      this.rayOrigin,
      this.rayDir,
      28,
      true,
      0 as RAPIER.QueryFilterFlags,
      RAY_GROUPS,
      this.body,
    )
    let terrainY = hit ? (y + 0.15 - hit.timeOfImpact) : (t.heightAt?.(x, z) ?? 0)
    if (!Number.isFinite(terrainY)) terrainY = 0
    // On hoverboard, Rey rides over water/lava surfaces just as smoothly as over ground, aligned to wave faces!
    if (this.boardActive && Number.isFinite(liquidY) && liquidY > terrainY) {
      let nx = 0, ny = 1, nz = 0
      if (t.liquidNormalAt) {
        t.liquidNormalAt(x, z, this.surfNormal)
        if (this.surfNormal.y > 0.2) {
          nx = this.surfNormal.x; ny = this.surfNormal.y; nz = this.surfNormal.z
        }
      }
      const surfaceVy = t.liquidVerticalSpeedAt?.(x, z) ?? 0
      out.surfaceY = liquidY
      out.liquidY = liquidY
      out.isLiquid = true
      out.nx = nx
      out.ny = ny
      out.nz = nz
      out.surfaceVy = Number.isFinite(surfaceVy) ? surfaceVy : 0
      return out
    }
    let nx = 0, ny = 1, nz = 0
    if (hit && hit.normal.y > 0.2) {
      nx = hit.normal.x; ny = hit.normal.y; nz = hit.normal.z
    } else if (t.normalAt) {
      t.normalAt(x, z, this.surfNormal)
      if (this.surfNormal.y > 0.2) {
        nx = this.surfNormal.x; ny = this.surfNormal.y; nz = this.surfNormal.z
      }
    }
    out.surfaceY = terrainY
    out.liquidY = liquidY
    out.isLiquid = Number.isFinite(liquidY) && liquidY > terrainY
    out.nx = nx
    out.ny = ny
    out.nz = nz
    out.surfaceVy = 0
    return out
  }

  protected override applyForces(dt: number): void {
    const p = this.body.translation()
    const v = this.body.linvel()
    const r = this.body.rotation()
    const w = this.body.angvel()
    this.tmpQuat.set(r.x, r.y, r.z, r.w)
    this.tmpFwd.set(0, 0, -1).applyQuaternion(this.tmpQuat)
    this.tmpRight.set(1, 0, 0).applyQuaternion(this.tmpQuat)
    this.tmpUp.set(0, 1, 0).applyQuaternion(this.tmpQuat)

    // Flatten horizontal basis vectors for crisp third-person movement & carving.
    let fx = this.tmpFwd.x, fz = this.tmpFwd.z
    const fLen = Math.hypot(fx, fz)
    if (fLen > 1e-4) { fx /= fLen; fz /= fLen } else { fx = 0; fz = -1 }
    const rx = -fz, rz = fx

    const g = Math.max(0.5, worldGravity.value)
    const m = this.body.mass() || REY_MASS

    if (this.jumpCooldown > 0) this.jumpCooldown = Math.max(0, this.jumpCooldown - dt)
    if (this.towTimer > 0) this.towTimer = Math.max(0, this.towTimer - dt)
    if (this.autoBoardTimer > 0) this.autoBoardTimer = Math.max(0, this.autoBoardTimer - dt)
    if (this.wasGlidingTimer > 0) this.wasGlidingTimer = Math.max(0, this.wasGlidingTimer - dt)
    if (this.crouchPulse > 0) this.crouchPulse = Math.max(0, this.crouchPulse - dt * 3.5)

    // Manual toggle (`Space` -> input.special) OR temporary auto-deploy for maglev cliff landings.
    const wantBoard = this.input.special || this.autoBoardTimer > 0
    this.boardActive = wantBoard
    // Expose glide/board state cleanly on `wingsOpen` for subtle wind/hum audio cues without breaking flight semantics.
    this.wingsOpen = this.glideBlend > 0.2

    const gnd = this.sampleGround(p.x, p.y, p.z)
    let surfaceY = gnd.surfaceY

    // Physical Hovercraft stern-wake crest sampling when riding over water near a moving towing craft!
    let wakeRamp = 0
    if (this.boardActive && gnd.isLiquid && this.towTimer > 0 && this.towIsVehicle) {
      const wake = sampleCraftWake(
        p.x, p.z, v.x, v.z,
        this.towCraftPos.x, this.towCraftPos.z,
        this.towCraftVel.x, this.towCraftVel.z,
      )
      if (wake.inWake) {
        surfaceY += wake.height
        wakeRamp = wake.rampBoost
      }
    }

    const footY = p.y - REY_REST_HEIGHT
    const clearance = footY - surfaceY
    this.lastClearance = Math.max(0, clearance)

    const hoverClearance = this.boardActive ? reyHoverHeight.value + 0.55 : 0.24
    const wasGrounded = this.groundedNow
    this.groundedNow = clearance <= hoverClearance && v.y - gnd.surfaceVy < 6.5
    this.wheelsGrounded = this.groundedNow ? 2 : 0
    if (this.groundedNow && !wasGrounded) {
      this.landedThisStep = true
      this.landingImpact = Math.max(0, -v.y)
      this.crouchPulse = Math.min(1, 0.35 + this.landingImpact * 0.08)
    }

    // --- 1. Automatic Hoverboard Maglev Landing Cushion on tall drops / precipice glides (over solid terrain) ---
    const fromGlide = this.glideBlend > 0.08 || this.wasGlidingTimer > 0
    const cushion = !gnd.isLiquid
      ? computeMaglevLandingCushion(clearance, v.y, g, reyMaglevCushion.value, fromGlide)
      : { active: false, upwardAccel: 0, flare: 0 }
    if (cushion.active) {
      // Auto-deploy Rey's hoverboard for a silky, zero-damage maglev catch!
      this.autoBoardTimer = Math.max(this.autoBoardTimer, 0.55)
      this.boardActive = true
      this.maglevFlare = Math.max(this.maglevFlare, cushion.flare)
      this.tmpImpulse.x = 0
      this.tmpImpulse.y = m * cushion.upwardAccel * dt
      this.tmpImpulse.z = 0
      this.body.applyImpulse(this.tmpImpulse, true)
    } else {
      this.maglevFlare = Math.max(0, this.maglevFlare - dt * 2.8)
    }

    // --- 2. Precipice Gliding (squirrel-suit style) when leaping off tall cliffs ---
    const airAltitude = Math.max(0, footY - Math.max(surfaceY, Number.isFinite(gnd.liquidY) ? gnd.liquidY : -Infinity))
    const glideHold = this.input.brakes || this.input.z > 0.2
    const glide = !this.groundedNow
      ? computePrecipiceGlide(airAltitude, v.y, this.input.y, glideHold, g, reyGlideLift.value, reyGlideSink.value)
      : { gliding: false, liftAccel: 0, forwardAccel: 0, poseBlend: 0 }
    if (glide.gliding) this.wasGlidingTimer = 1.2
    this.glideBlend += (glide.poseBlend - this.glideBlend) * (1 - Math.exp(-8 * dt))
    if (glide.gliding) {
      this.tmpImpulse.x = m * fx * glide.forwardAccel * dt
      this.tmpImpulse.y = m * glide.liftAccel * dt
      this.tmpImpulse.z = m * fz * glide.forwardAccel * dt
      this.body.applyImpulse(this.tmpImpulse, true)
    }

    // --- 3. Jump / Ollie rising edge (`Shift` or `R`) ---
    const jumpHeld = this.input.brakes || this.input.z > 0.25
    const jumpPressed = jumpHeld && !this.prevJumpHeld
    this.prevJumpHeld = jumpHeld

    const forwardVel = v.x * fx + v.z * fz
    const lateralVel = v.x * rx + v.z * rz
    const inDeepLiquid = Number.isFinite(gnd.liquidY) && gnd.liquidY > p.y - 0.55

    // --- 4. Locomotion: On-Foot vs Energy Hoverboard ---
    if (!this.boardActive) {
      this.stepOnFoot(dt, m, g, fx, fz, rx, rz, v, forwardVel, lateralVel, gnd.liquidY, inDeepLiquid, jumpPressed)
    } else {
      this.stepHoverboard(dt, m, g, fx, fz, rx, rz, p, v, w, forwardVel, lateralVel, clearance, surfaceY, gnd.isLiquid, gnd.nx, gnd.ny, gnd.nz, gnd.surfaceVy, wakeRamp, jumpPressed)
    }

    // --- 5. Velocity-Scaled Dune Personal Energy Shield (Walls & Speeding Vehicles) ---
    this.stepDuneShield(dt, m, p, this.body.linvel())

    // --- 6. Update generic water-wheel contract (`getWaterWheels`) for wakes/spray/audio ---
    const horizSpeed = Math.hypot(v.x, v.z)
    this.updateWaterWheelContract(horizSpeed)
  }

  private stepOnFoot(
    dt: number, m: number, g: number,
    fx: number, fz: number, rx: number, rz: number,
    v: { x: number; y: number; z: number },
    forwardVel: number, lateralVel: number,
    liquidY: number, inDeepLiquid: boolean, jumpPressed: boolean,
  ): void {
    const moveFwd = this.input.y
    const strafe = this.input.w
    const turn = this.input.x

    // Natural upright body stabilization on foot (smooth yaw turn, zero awkward toppling).
    const yawRate = -turn * (reyTurnRate.value * Math.PI / 180)
    this.stabilizeUpright(dt, yawRate, 0, 0, 14)
    this.bankRad *= Math.exp(-10 * dt)

    if (inDeepLiquid) {
      // Natural buoyancy & swimming/wading out of deep water or thick lava (strictly physics forces, no-reset compliant!).
      const p = this.body.translation()
      // Equilibrium sits slightly below the liquid surface (chest-deep) so Rey floats naturally without launching out.
      const subDepth = Math.max(0, Math.min(2.5, (liquidY - 0.35) - (p.y - 0.55)))
      const buoyAccel = g * Math.min(2.2, 0.45 + subDepth * 1.15) - v.y * 2.6
      const swimSpeed = Math.max(8.5, reyWalkSpeed.value * 1.15)
      const wantVx = fx * moveFwd * swimSpeed + rx * strafe * (swimSpeed * 0.7)
      const wantVz = fz * moveFwd * swimSpeed + rz * strafe * (swimSpeed * 0.7)
      const swimGain = 11.5
      this.tmpImpulse.x = m * (wantVx - v.x) * swimGain * dt
      this.tmpImpulse.y = m * buoyAccel * dt
      this.tmpImpulse.z = m * (wantVz - v.z) * swimGain * dt
      this.body.applyImpulse(this.tmpImpulse, true)
      return
    }

    const baseSpeed = Math.abs(moveFwd) > 0.65 ? reyRunSpeed.value : reyWalkSpeed.value
    const wantFwd = moveFwd * baseSpeed
    const wantLat = strafe * reyStrafeSpeed.value
    // Preserve ballistic horizontal momentum in mid-air when hands are off; brake smoothly on touchdown.
    const coastingFast = Math.abs(moveFwd) < 0.05 && Math.abs(strafe) < 0.05 && Math.abs(forwardVel) > 4.5
    const accelGain = coastingFast ? 1.8 : 9.5
    const dvFwd = this.groundedNow
      ? (wantFwd - forwardVel) * Math.min(1, accelGain * dt)
      : Math.abs(moveFwd) > 0.05 ? (wantFwd - forwardVel) * Math.min(1, 2.2 * dt) : 0
    const dvLat = this.groundedNow
      ? (wantLat - lateralVel) * Math.min(1, accelGain * dt)
      : Math.abs(strafe) > 0.05 ? (wantLat - lateralVel) * Math.min(1, 2.2 * dt) : 0
    this.tmpImpulse.x = m * (fx * dvFwd + rx * dvLat)
    this.tmpImpulse.y = 0
    this.tmpImpulse.z = m * (fz * dvFwd + rz * dvLat)

    if (jumpPressed && this.groundedNow && this.jumpCooldown <= 0) {
      this.tmpImpulse.y = m * Math.max(0, reyJumpSpeed.value - Math.max(0, v.y))
      this.jumpCooldown = 0.28
      this.crouchPulse = 0.75
    }
    this.body.applyImpulse(this.tmpImpulse, true)
  }

  private stepHoverboard(
    dt: number, m: number, g: number,
    fx: number, fz: number, rx: number, rz: number,
    p: { x: number; y: number; z: number },
    v: { x: number; y: number; z: number },
    w: { x: number; y: number; z: number },
    forwardVel: number, lateralVel: number,
    clearance: number, _surfaceY: number, isLiquid: boolean,
    surfNx: number, surfNy: number, surfNz: number, surfVy: number,
    wakeRamp: number, jumpPressed: boolean,
  ): void {
    const steer = this.input.x
    const pitchIn = this.input.y
    const edgeCut = this.input.w
    const rideH = reyHoverHeight.value
    const horizSpeed = Math.hypot(v.x, v.z)

    // Maglev repulsor suspension cushion: pushes along local surface normal over ground AND tilted wave faces.
    if (clearance < rideH + 0.85) {
      const gapErr = rideH - clearance * surfNy
      const vn = v.x * surfNx + (v.y - surfVy) * surfNy + v.z * surfNz
      // Smooth spring-damper cushion (strong enough to glide over slopes & wakes without bouncing).
      const normalAccel = Math.max(-g * 0.45, g * surfNy + gapErr * 28.0 - vn * 7.2)
      const liquidClamp = isLiquid ? g * 2.8 : g * 3.8
      const clampedN = Math.min(liquidClamp, normalAccel)
      this.tmpImpulse.x = m * surfNx * clampedN * dt
      this.tmpImpulse.y = m * surfNy * clampedN * dt
      this.tmpImpulse.z = m * surfNz * clampedN * dt
      this.body.applyImpulse(this.tmpImpulse, true)
    }

    // Wakeboarding mode when towed by a moving vehicle (e.g. Hovercraft!):
    if (this.towTimer > 0 && this.towIsVehicle) {
      const carve = computeWakeboardCarve(
        steer + edgeCut * 0.5,
        horizSpeed,
        lateralVel,
        reyWakeCarve.value,
        reyWakeDamping.value,
      )
      this.bankRad += (carve.bankRad - this.bankRad) * (1 - Math.exp(-10 * dt))
      this.stabilizeUpright(dt, carve.yawRate, 0, this.bankRad, 13, surfNx, surfNy, surfNz)

      // Apply crisp lateral wakeboard edge carving + gentle stern wake ramp lift!
      const rampLift = wakeRamp > 0.05 ? wakeRamp * reyWakeRampBoost.value * 9.5 : 0
      this.tmpImpulse.x = m * rx * carve.lateralAccel * dt
      this.tmpImpulse.y = m * rampLift * dt
      this.tmpImpulse.z = m * rz * carve.lateralAccel * dt
      this.body.applyImpulse(this.tmpImpulse, true)

      // Ollie off the Hovercraft's stern wake for wakeboard flips!
      if (jumpPressed && this.groundedNow && this.jumpCooldown <= 0) {
        const pop = reyHoverOllie.value * (1 + wakeRamp * 0.35 * reyWakeRampBoost.value)
        this.tmpImpulse.x = 0
        this.tmpImpulse.y = m * Math.max(0, pop - Math.max(0, v.y))
        this.tmpImpulse.z = 0
        this.body.applyImpulse(this.tmpImpulse, true)
        this.jumpCooldown = 0.34
        this.crouchPulse = 0.85
      }
      return
    }

    // Free hoverboard gliding (NO flat-ground engine: gravity slopes, water surf paddle-in, carving, ollie & air stunts):
    if (this.groundedNow) {
      const carveRate = -steer * reyHoverCarve.value * (1.25 + Math.min(1.1, horizSpeed * 0.04))
      const wantBank = Math.max(-0.52, Math.min(0.52, steer * 0.42 * Math.min(1, 0.25 + horizSpeed * 0.06)))
      this.bankRad += (wantBank - this.bankRad) * (1 - Math.exp(-9 * dt))
      // Blend toward wave-face normal on liquid so Rey tilts naturally into steep wave walls while carving.
      let baseNx = 0, baseNy = 1, baseNz = 0
      if (isLiquid && surfNy < 0.999) {
        const blend = 0.85
        baseNx = surfNx * blend
        baseNy = 1 - blend + surfNy * blend
        baseNz = surfNz * blend
        const bl = Math.hypot(baseNx, baseNy, baseNz) || 1
        baseNx /= bl; baseNy /= bl; baseNz /= bl
      }
      this.stabilizeUpright(dt, carveRate, 0, this.bankRad, 12, baseNx, baseNy, baseNz)

      // Edge grip kills unwanted sideslip while allowing silky carving arcs; low glide drag preserves downhill speed.
      const brakeDrag = this.input.brakes ? 2.4 : 0
      const drag = reyHoverDrag.value + brakeDrag
      const sideGrip = Math.min(1, reyHoverSideGrip.value * dt * 0.35)
      // On water only: paddle-in stroke accelerates up to ~10.8 m/s to catch moving waves solo; dry ground keeps 0 engine.
      let poolPaddle = 0
      if (isLiquid && Math.abs(pitchIn) > 0.1) {
        if (pitchIn > 0.1) {
          const maxPaddle = 10.8
          const share = Math.max(0, 1 - Math.max(0, forwardVel) / maxPaddle)
          poolPaddle = pitchIn * 11.5 * share
        } else if (horizSpeed < 3.6) {
          poolPaddle = pitchIn * 5.2
        }
      }
      const ax = fx * (poolPaddle - forwardVel * drag) - rx * (lateralVel * (sideGrip / Math.max(dt, 0.01)))
      const az = fz * (poolPaddle - forwardVel * drag) - rz * (lateralVel * (sideGrip / Math.max(dt, 0.01)))
      let impX = m * ax * dt
      let impY = 0
      let impZ = m * az * dt

      if (jumpPressed && this.jumpCooldown <= 0) {
        const lipBoost = isLiquid ? Math.min(4.5, Math.max(0, surfVy) * 1.1 + Math.max(0, 1 - surfNy) * 14) : 0
        const kick = Math.max(0, reyHoverOllie.value + lipBoost - Math.max(0, v.y - Math.max(0, surfVy)))
        impX += m * surfNx * kick * 0.4
        impY += m * kick
        impZ += m * surfNz * kick * 0.4
        this.jumpCooldown = 0.34
        this.crouchPulse = 0.85
      }
      this.tmpImpulse.x = impX
      this.tmpImpulse.y = impY
      this.tmpImpulse.z = impZ
      this.body.applyImpulse(this.tmpImpulse, true)
    } else {
      // Mid-air snow/skate stunts: A/D spins, W/S flips, Q/E rolls, with clean landing auto-leveling near ground!
      const spinRad = (reyHoverAirSpin.value * Math.PI) / 180
      const nearLanding = clearance < 4.0 && v.y < -2.0
      if (nearLanding) {
        // Automatically square up board attitude before touchdown so landings feel buttery!
        this.stabilizeUpright(dt, -steer * 1.8, 0, 0, 12, isLiquid ? surfNx : 0, isLiquid ? surfNy : 1, isLiquid ? surfNz : 0)
      } else {
        const tx = pitchIn * spinRad * 0.65
        const ty = -steer * spinRad * 0.85
        const tz = -edgeCut * spinRad * 0.55
        const mix = 1 - Math.exp(-5.5 * dt)
        this.tmpAng.x = w.x + (tx - w.x) * mix
        this.tmpAng.y = w.y + (ty - w.y) * mix
        this.tmpAng.z = w.z + (tz - w.z) * mix
        this.body.setAngvel(this.tmpAng, true)
      }
      this.bankRad *= Math.exp(-4 * dt)
    }
  }

  /** Smoothly align Rey's body toward a desired surface up axis tilted by pitch and bank. */
  private stabilizeUpright(
    dt: number, targetYawRate: number, targetPitch: number, targetBank: number, stiffness: number,
    baseNx = 0, baseNy = 1, baseNz = 0,
  ): void {
    const r = this.body.rotation()
    const w = this.body.angvel()
    this.tmpQuat.set(r.x, r.y, r.z, r.w)
    this.tmpUp.set(0, 1, 0).applyQuaternion(this.tmpQuat)
    this.tmpRight.set(1, 0, 0).applyQuaternion(this.tmpQuat)
    this.tmpFwd.set(0, 0, -1).applyQuaternion(this.tmpQuat)

    const tiltBase = Math.cos(targetBank) * Math.cos(targetPitch)
    let wantUpX = baseNx * tiltBase + Math.sin(targetBank) * this.tmpRight.x + Math.sin(targetPitch) * this.tmpFwd.x
    let wantUpY = baseNy * tiltBase
    let wantUpZ = baseNz * tiltBase + Math.sin(targetBank) * this.tmpRight.z + Math.sin(targetPitch) * this.tmpFwd.z
    const wantLen = Math.hypot(wantUpX, wantUpY, wantUpZ)
    if (wantLen > 1e-4) {
      wantUpX /= wantLen; wantUpY /= wantLen; wantUpZ /= wantLen
    } else {
      wantUpX = 0; wantUpY = 1; wantUpZ = 0
    }

    // Cross(currentUp, wantUp) gives axis-angle correction torque toward desired attitude.
    const cx = this.tmpUp.y * wantUpZ - this.tmpUp.z * wantUpY
    const cy = this.tmpUp.z * wantUpX - this.tmpUp.x * wantUpZ
    const cz = this.tmpUp.x * wantUpY - this.tmpUp.y * wantUpX

    const blend = Math.min(1, stiffness * dt)
    this.tmpAng.x = w.x * (1 - blend * 0.7) + cx * stiffness * 0.85
    this.tmpAng.y = w.y + (targetYawRate - w.y) * Math.min(1, 10 * dt) + cy * stiffness * 0.25
    this.tmpAng.z = w.z * (1 - blend * 0.7) + cz * stiffness * 0.85
    this.body.setAngvel(this.tmpAng, true)
  }

  /**
   * Run Rey's velocity-scaled Dune Personal Energy Shield against:
   *   (a) High-speed cliff/wall approaches (3D Rapier raycast along velocity -> bright glowing shield edge!)
   *   (b) Speeding nearby vehicles (smooth separation & deflection before anything hits Rey!)
   */
  private stepDuneShield(
    dt: number, m: number,
    p: { x: number; y: number; z: number },
    v: { x: number; y: number; z: number },
  ): void {
    const sp = this.shieldParams()
    const r = this.body.rotation()
    this.tmpQuat.set(r.x, r.y, r.z, r.w)
    this.shieldReachVisual = Math.max(1, this.shieldReachVisual - dt * 2.5)

    // (a) High-speed cliff/wall collision check along horizontal velocity vector.
    const hSpeed = Math.hypot(v.x, v.z)
    const wallReach = shieldReachForSpeed(hSpeed, sp.baseRange, sp.velGain, sp.threshold)
    if (wallReach > 0 && hSpeed > 1e-3) {
      const dx = v.x / hSpeed, dz = v.z / hSpeed
      this.rayOrigin.x = p.x; this.rayOrigin.y = p.y + 0.12; this.rayOrigin.z = p.z
      this.rayDir.x = dx; this.rayDir.y = 0; this.rayDir.z = dz
      const hit = this.ray.cast(
        this.game.world,
        this.rayOrigin,
        this.rayDir,
        wallReach + CAPSULE_RADIUS,
        true,
        0 as RAPIER.QueryFilterFlags,
        RAY_GROUPS,
        this.body,
      )
      // Only treat steep walls/cliffs (normal.y < 0.55) as wall-shield contacts so normal hills ride freely.
      if (hit && hit.normal.y < 0.55) {
        const dist = hit.timeOfImpact
        const hx = p.x + dx * dist, hy = p.y + 0.12, hz = p.z + dz * dist
        // Wall has zero velocity; relative velocity of wall w.r.t. Rey is (-v.x, -v.y, -v.z).
        const resp = evaluateShieldIntercept(
          hx - p.x, hy - p.y, hz - p.z,
          -v.x, -v.y, -v.z,
          CAPSULE_RADIUS,
          sp,
        )
        if (resp.active) {
          // Cushion & slide smoothly along the wall normal — glowing energy edge pressed against rock!
          const push = Math.min(hSpeed * 1.15, resp.deflectSpeed) * Math.min(1, dt * 14)
          this.tmpVel.x = v.x + hit.normal.x * push
          this.tmpVel.y = v.y
          this.tmpVel.z = v.z + hit.normal.z * push
          this.body.setLinvel(this.tmpVel, true)
          this.shieldVisual.pulse(-hit.normal.x, -hit.normal.y, -hit.normal.z, Math.max(0.45, resp.penetration), this.tmpQuat, true)
          this.shieldReachVisual = Math.max(this.shieldReachVisual, resp.reach)
        }
      }
    }

    // (b) Speeding nearby vehicles in this same physics world (deflects both away gently before contact; zero violence!).
    for (const other of activeVehicles) {
      if (other === this || other.object.parent !== this.object.parent || !other.body.isValid()) continue
      const op = other.body.translation()
      const ov = other.body.linvel()
      const rx = op.x - p.x, ry = op.y - p.y, rz = op.z - p.z
      if (rx * rx + ry * ry + rz * rz > 160) continue
      const resp = evaluateShieldIntercept(rx, ry, rz, ov.x - v.x, ov.y - v.y, ov.z - v.z, 1.85, sp)
      if (!resp.active) continue

      const sep = resp.deflectSpeed * Math.min(1, dt * 10)
      // Push Rey softly away along -n (inertial mass stabilizer cancels local G-spike).
      this.tmpImpulse.x = -resp.nx * m * sep * 0.45
      this.tmpImpulse.y = Math.max(0, m * sep * 0.18)
      this.tmpImpulse.z = -resp.nz * m * sep * 0.45
      this.body.applyImpulse(this.tmpImpulse, true)

      // Deflect the approaching vehicle cleanly outward if simulated locally.
      if (!other.body.isKinematic()) {
        const om = other.body.mass() || 30
        this.tmpImpulse.x = resp.nx * om * sep * 0.65
        this.tmpImpulse.y = Math.max(0, om * sep * 0.14)
        this.tmpImpulse.z = resp.nz * om * sep * 0.65
        other.body.applyImpulse(this.tmpImpulse, true)
      }

      this.shieldVisual.pulse(resp.nx, resp.ny, resp.nz, Math.max(0.6, resp.penetration), this.tmpQuat, false)
      this.shieldReachVisual = Math.max(this.shieldReachVisual, resp.reach)
    }
  }

  /**
   * Populate `getWaterWheels()` generically per AGENTS.md (#498):
   *   - On hoverboard: nose & tail carving contact pads ride the waterline -> crisp rooster-tail spray & wakes!
   *   - On foot: left & right boots splash naturally when wading or running across shallows!
   */
  private updateWaterWheelContract(horizSpeed: number): void {
    if (this.boardActive) {
      // Seat the hoverboard's maglev waterline contact right at the surface (REY_REST_HEIGHT + reyHoverHeight below origin)
      // so carving across water throws crisp generic V-wakes and rooster-tail spray (#498, #459).
      const contactY = -(REY_REST_HEIGHT + reyHoverHeight.value) + 0.16
      this.waterWheels[0].x = -0.18; this.waterWheels[0].y = contactY; this.waterWheels[0].z = -0.58
      this.waterWheels[0].radius = 0.28; this.waterWheels[0].width = 0.52; this.waterWheels[0].rimSpeed = horizSpeed * 1.35
      this.waterWheels[1].x = 0.18; this.waterWheels[1].y = contactY; this.waterWheels[1].z = 0.62
      this.waterWheels[1].radius = 0.30; this.waterWheels[1].width = 0.56; this.waterWheels[1].rimSpeed = horizSpeed * 1.55
    } else {
      this.waterWheels[0].x = -0.14; this.waterWheels[0].y = -0.74; this.waterWheels[0].z = 0
      this.waterWheels[0].radius = 0.18; this.waterWheels[0].width = 0.18; this.waterWheels[0].rimSpeed = horizSpeed
      this.waterWheels[1].x = 0.14; this.waterWheels[1].y = -0.74; this.waterWheels[1].z = 0
      this.waterWheels[1].radius = 0.18; this.waterWheels[1].width = 0.18; this.waterWheels[1].rimSpeed = horizSpeed
    }
  }

  override update(dt: number, alpha: number): void {
    super.update(dt, alpha)
    const v = this.body.linvel()
    const r = this.body.rotation()
    this.tmpQuat.set(r.x, r.y, r.z, r.w)
    this.tmpFwd.set(0, 0, -1).applyQuaternion(this.tmpQuat)
    this.tmpRight.set(1, 0, 0).applyQuaternion(this.tmpQuat)

    const fwdSpd = v.x * this.tmpFwd.x + v.z * this.tmpFwd.z
    const latSpd = v.x * this.tmpRight.x + v.z * this.tmpRight.z
    const horizSpd = Math.hypot(v.x, v.z)

    // Remote Rey copies derive hoverboard state cleanly from replicated `input.special`.
    const showBoard = this.isLocal ? this.boardActive : (this.input.special || this.maglevFlare > 0.05)
    this.hoverboard.update(dt, showBoard, horizSpd, this.input.x, this.maglevFlare)
    this.shieldVisual.update(dt, this.shieldReachVisual)
    this.rig.update({
      dt,
      speed: horizSpd,
      forwardSpeed: fwdSpd,
      lateralSpeed: latSpd,
      verticalSpeed: v.y,
      steer: this.input.x,
      grounded: this.isLocal ? this.groundedNow : Math.abs(v.y) < 1.8,
      boardBlend: this.hoverboard.deployed,
      bankRad: this.bankRad,
      glideBlend: this.glideBlend,
      towed: this.towTimer > 0,
      crouch: this.crouchPulse,
    })
  }

  override dispose(): void {
    this.detachShowroom?.()
    this.detachShowroom = undefined
    this.ray.dispose()
    this.hoverboard.dispose()
    this.shieldVisual.dispose()
    this.rig.dispose()
    super.dispose()
  }
}
