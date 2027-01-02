import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, RAPIER } from '../../core/physics'
import { wrapDelta } from '../../../shared/wrap'
import { clearSurfaceVelocity, setSurfaceVelocity } from '../../vehicles/chassis/VehicleContact'
import { worldVehicles, type WorldPerson } from '../people'
import { Metalwork, type Detail } from './metalwork'
import { sinceCatch, type Tower } from './schedule'
import { canonical, towers, type PortSite } from './site'
import {
  CAA_DECK_Y,
  CAA_DEPLOY_ANGLE,
  CAA_HINGE_X,
  CAA_HINGE_Z,
  CAA_LENGTH,
  CAA_STOW_OFFSET,
  CAA_WIDTH,
  ELEVATOR_X,
  ELEVATOR_Z,
} from './tower'

/** Mechazilla Tower Vehicle/Cargo Elevator platform dimensions (m). */
export const MECHAZILLA_ELEVATOR_WIDTH = 7.6
export const MECHAZILLA_ELEVATOR_LENGTH = 9.6
export const ELEVATOR_DECK_THICKNESS = 0.9
export const ELEVATOR_BOTTOM_Y = 0.22

/** HLS Exterior Flank Winch Elevator platform dimensions (m). */
export const HLS_ELEVATOR_WIDTH = 5.6
export const HLS_ELEVATOR_LENGTH = 7.6
export const HLS_ELEVATOR_TOP_Y = 34.0
export const HLS_ELEVATOR_OFFSET_Z = 8.55

/** Kinematic elevator tuning: acceleration kept strictly below Mars gravity (3.72 m/s²)
 * so wheeled vehicles and Rey stay smoothly seated without bouncing or detaching. */
export const ELEVATOR_MAX_SPEED = 4.4
export const ELEVATOR_MAX_ACCEL = 1.5
export const ELEVATOR_DWELL_SECONDS = 0.6
export const ELEVATOR_PAUSE_SPEED = 1.2
export const ELEVATOR_RECALL_SECONDS = 0.5

export type ElevatorState = 'at_bottom' | 'rising' | 'at_top' | 'lowering'

export interface ElevatorSpec {
  id: string
  /** Local position of platform centre in port space. */
  localX: number
  localZ: number
  /** Local yaw around +Y relative to port yaw. */
  localYaw: number
  bottomY: number
  topY: number
  width: number
  length: number
  /** Optional entry-axis open ends ('z' for Mechazilla front/back drive-through, 'z' for HLS cargo bay). */
  guardOnSides?: boolean
}

export interface ElevatorSnapshot {
  readonly id: string
  readonly state: ElevatorState
  readonly deckY: number
  readonly velocityY: number
  readonly normalized: number
  readonly riderOnDeck: boolean
  readonly guardRaise: number
  readonly localX: number
  readonly localZ: number
  readonly localYaw: number
}

export interface AccessArmSnapshot {
  readonly tower: Tower
  readonly deploy: number
  readonly localAngle: number
  readonly hingeX: number
  readonly hingeY: number
  readonly hingeZ: number
}

function smooth(u: number) {
  const v = Math.min(1, Math.max(0, u))
  return v * v * (3 - 2 * v)
}

/**
 * Retractable Crew/Cargo Access Swing Arm (CAA) deployment schedule [0 = stowed, 1 = sealed].
 * Extends smoothly after Starship settles onto the OLM and catch arms open (age 28..34 s),
 * stays sealed throughout boarding (34..284 s), and retracts cleanly BEFORE ignition (284..292 s).
 */
export function accessArmDeploy(clock: number, tower: Tower): number {
  const age = sinceCatch(clock, tower)
  if (age < 28 || age >= 292) return 0
  if (age < 34) return smooth((age - 28) / 6)
  if (age <= 284) return 1
  return 1 - smooth((age - 284) / 8)
}

/** Quick-Disconnect (QD) Umbilical Arm stays connected slightly longer right up to T-3 s before liftoff. */
export function qdArmDeploy(clock: number, tower: Tower): number {
  const age = sinceCatch(clock, tower)
  if (age < 24 || age >= 297) return 0
  if (age < 29) return smooth((age - 24) / 5)
  if (age <= 293) return 1
  return 1 - smooth((age - 293) / 4)
}

function quatY(yaw: number) {
  const half = yaw * 0.5
  return { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) }
}

/** Build the heavy-duty drive-on Mechazilla Vehicle/Cargo Elevator platform mesh (top surface at local y = 0). */
export function buildMechazillaElevatorPlatform(detail: Detail = 'middle') {
  const m = new Metalwork()
  const far = detail === 'far'
  const w = MECHAZILLA_ELEVATOR_WIDTH
  const l = MECHAZILLA_ELEVATOR_LENGTH
  const hw = w * 0.5, hl = l * 0.5

  // Main structural deck plate (top flush at y = 0).
  m.box('iron', [0, -ELEVATOR_DECK_THICKNESS * 0.5, 0], [w, ELEVATOR_DECK_THICKNESS, l])
  m.box('satin', [0, -0.015, 0], [w - 0.5, 0.04, l - 0.35])
  // Low chamfered entry thresholds on +Z and -Z (drive-on without snagging).
  for (const sz of [-1, 1]) {
    m.box('copper', [0, -0.06, sz * (hl - 0.14)], [w - 0.8, 0.12, 0.28])
    if (!far) m.box('warm', [0, -0.01, sz * (hl - 0.36)], [w - 1.6, 0.04, 0.14])
  }
  // Guide-rail side carriages & guard rails along +/-X (leaving +/-Z drive-through wide open).
  for (const sx of [-1, 1]) {
    m.box('frame', [sx * (hw - 0.18), 0.38, 0], [0.36, 0.76, l - 0.4])
    m.box('iron', [sx * (hw + 0.18), 1.4, 0], [0.42, 3.6, 1.35])
    if (!far) {
      m.box('ice', [sx * (hw - 0.28), 0.64, 0], [0.1, 0.14, l - 1.2])
      for (const sz of [-1, 1]) {
        m.box('steel', [sx * (hw + 0.12), 1.35, sz * (hl - 0.65)], [0.32, 3.3, 0.38])
      }
    }
  }
  // Overhead open steel yoke arch at y = 4.5 m (clears Leviathan 3.1 m height easily).
  m.box('frame', [0, 4.55, -hl + 0.65], [w + 0.5, 0.42, 0.48])
  m.box('frame', [0, 4.55, hl - 0.65], [w + 0.5, 0.42, 0.48])
  for (const sx of [-1, 1]) {
    m.box('iron', [sx * (hw + 0.08), 2.35, -hl + 0.65], [0.34, 4.5, 0.38])
    m.box('iron', [sx * (hw + 0.08), 2.35, hl - 0.65], [0.34, 4.5, 0.38])
  }
  if (!far) {
    m.box('warm', [0, 4.3, -hl + 0.65], [w - 1.8, 0.12, 0.18])
    m.box('warm', [0, 4.3, hl - 0.65], [w - 1.8, 0.12, 0.18])
  }
  return m.mesh('Mechazilla vehicle elevator platform')
}

/**
 * Interactive kinematic Rapier elevator controller.
 * Moves purely via `setNextKinematicTranslation` at Mars-safe acceleration (<= 1.5 m/s²)
 * so Buggy, Cyber, Omega, and Rey ride smoothly by physics with zero teleporting.
 */
export class ElevatorController {
  readonly spec: ElevatorSpec
  private readonly world: RAPIER.World
  private readonly site: PortSite
  private readonly body: RAPIER.RigidBody
  private readonly colliders: RAPIER.Collider[] = []
  private readonly approachColliders: RAPIER.Collider[] = []
  private readonly guardColliders: RAPIER.Collider[] = []

  private state: ElevatorState = 'at_bottom'
  private deckY: number
  private velocityY = 0
  private dwellTimer = 0
  private recallTimer = 0
  private arrivedWithRider = false
  private riderOnDeck = false
  private guardRaise = 0
  private enabled: boolean

  constructor(world: RAPIER.World, site: PortSite, spec: ElevatorSpec, staged = false) {
    this.world = world
    this.site = site
    this.spec = spec
    this.deckY = spec.bottomY
    this.enabled = !staged

    const worldPos = canonical(site, { x: spec.localX, y: spec.bottomY, z: spec.localZ })
    const rot = quatY(site.yaw + spec.localYaw)
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(worldPos.x, worldPos.y, worldPos.z)
        .setRotation(rot),
    )

    const hw = spec.width * 0.5
    const hl = spec.length * 0.5
    const ht = ELEVATOR_DECK_THICKNESS * 0.5
    const deck = world.createCollider(
      RAPIER.ColliderDesc.cuboid(hw, ht, hl)
        .setTranslation(0, -ht, 0)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setFriction(1.15)
        .setRestitution(0)
        .setEnabled(this.enabled),
      this.body,
    )
    this.colliders.push(deck)

    // Low permanent side curbs along +/-X so vehicles cannot slide sideways off the deck.
    if (spec.guardOnSides !== false) {
      for (const sx of [-1, 1]) {
        const rail = world.createCollider(
          RAPIER.ColliderDesc.cuboid(0.22, 0.42, hl)
            .setTranslation(sx * (hw - 0.16), 0.42, 0)
            .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
            .setFriction(0.15)
            .setRestitution(0)
            .setEnabled(this.enabled),
          this.body,
        )
        this.colliders.push(rail)
      }
    }

    // Retractable low end safety curbs (disabled when docked at bottom/top so vehicles drive
    // straight on/off with zero snagging, enabled automatically while rising/lowering).
    for (const sz of [-1, 1]) {
      const curb = world.createCollider(
        RAPIER.ColliderDesc.cuboid(hw - 0.4, 0.18, 0.16)
          .setTranslation(0, 0.18, sz * (hl - 0.14))
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
          .setFriction(0.3)
          .setRestitution(0)
          .setEnabled(false),
        this.body,
      )
      this.guardColliders.push(curb)
    }

    // Fixed zero-lip buried concrete approach ramps at the ground landing (+Z and -Z)
    // transitioning smoothly from y = -0.05 up to spec.bottomY (0.22 m) over 2.4 m (~6.4 deg).
    const rampLen = 2.4
    const rampRise = spec.bottomY + 0.04
    const wedge = new Float32Array([
      -hw, -0.25, 0,
      hw, -0.25, 0,
      -hw, spec.bottomY, 0,
      hw, spec.bottomY, 0,
      -hw, -0.25, rampLen,
      hw, -0.25, rampLen,
      -hw, spec.bottomY - rampRise, rampLen,
      hw, spec.bottomY - rampRise, rampLen,
    ])
    for (const sz of [-1, 1]) {
      const rYaw = site.yaw + spec.localYaw + (sz > 0 ? 0 : Math.PI)
      const localOffsetX = Math.sin(spec.localYaw) * (sz * hl)
      const localOffsetZ = Math.cos(spec.localYaw) * (sz * hl)
      const q = canonical(site, { x: spec.localX + localOffsetX, y: 0, z: spec.localZ + localOffsetZ })
      const hull = RAPIER.ColliderDesc.convexHull(wedge)
      if (hull) {
        const c = world.createCollider(
          hull
            .setTranslation(q.x, q.y, q.z)
            .setRotation(quatY(rYaw))
            .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
            .setFriction(0.95)
            .setRestitution(0)
            .setEnabled(this.enabled),
        )
        this.approachColliders.push(c)
      }
    }
  }

  stand() {
    this.enabled = true
    for (const c of this.colliders) c.setEnabled(true)
    for (const c of this.approachColliders) c.setEnabled(true)
  }

  /** Programmatically request the elevator to travel to the opposite end (or a chosen stop). */
  trigger(target?: 'bottom' | 'top') {
    if (target === 'top') {
      if (this.state === 'at_bottom' || this.state === 'lowering') {
        this.state = 'rising'
        this.dwellTimer = 0
        this.recallTimer = 0
      }
      return
    }
    if (target === 'bottom') {
      if (this.state === 'at_top' || this.state === 'rising') {
        this.state = 'lowering'
        this.dwellTimer = 0
        this.recallTimer = 0
      }
      return
    }
    if (this.state === 'at_bottom') {
      this.state = 'rising'
      this.dwellTimer = 0
    } else if (this.state === 'at_top') {
      this.state = 'lowering'
      this.dwellTimer = 0
    }
  }

  snapshot(): ElevatorSnapshot {
    const span = Math.max(1e-3, this.spec.topY - this.spec.bottomY)
    return {
      id: this.spec.id,
      state: this.state,
      deckY: this.deckY,
      velocityY: this.velocityY,
      normalized: (this.deckY - this.spec.bottomY) / span,
      riderOnDeck: this.riderOnDeck,
      guardRaise: this.guardRaise,
      localX: this.spec.localX,
      localZ: this.spec.localZ,
      localYaw: this.spec.localYaw,
    }
  }

  step(dt: number, riders: readonly WorldPerson[]) {
    if (!this.enabled) {
      setSurfaceVelocity(this.body, 0, 0, 0)
      return
    }
    const h = dt > 0 ? dt : FIXED_DT
    const prevDeckY = this.deckY
    const { localX, localZ, localYaw, width, length, bottomY, topY } = this.spec
    const hw = width * 0.5 - 0.35
    const hl = length * 0.5 - 0.35
    const totalYaw = this.site.yaw + localYaw
    const cosY = Math.cos(totalYaw), sinY = Math.sin(totalYaw)
    const center = canonical(this.site, { x: localX, y: this.deckY, z: localZ })

    let anyOnDeck = false
    let pausedOnDeck = false
    let waitingAtBottom = false
    let waitingAtTop = false

    for (let i = 0; i < riders.length; i++) {
      const r = riders[i]
      const dx = wrapDelta(center.x, r.x, this.site.size)
      const dz = wrapDelta(center.z, r.z, this.site.size)
      // Transform world delta into elevator local frame (+Z forward, +X right).
      const lx = cosY * dx - sinY * dz
      const lz = sinY * dx + cosY * dz
      const dy = r.y - center.y
      const speedH = Math.hypot(r.vx ?? 0, r.vz ?? 0)
      const speedV = Math.abs((r.vy ?? 0) - this.velocityY)

      if (Math.abs(lx) <= hw && Math.abs(lz) <= hl && dy >= -0.45 && dy <= 3.6) {
        anyOnDeck = true
        if (speedH < ELEVATOR_PAUSE_SPEED && speedV < ELEVATOR_PAUSE_SPEED) {
          pausedOnDeck = true
        }
      } else if (speedH < ELEVATOR_PAUSE_SPEED) {
        // Check auto-call apron zones when elevator is parked at the opposite stop.
        const distHoriz = Math.hypot(lx, lz)
        if (distHoriz <= Math.max(width, length) + 5.5) {
          const bottomWorldY = this.site.origin.y + bottomY
          const topWorldY = this.site.origin.y + topY
          if (Math.abs(r.y - bottomWorldY) <= 3.2) waitingAtBottom = true
          if (Math.abs(r.y - topWorldY) <= 3.2) waitingAtTop = true
        }
      }
    }

    this.riderOnDeck = anyOnDeck
    if (!anyOnDeck) this.arrivedWithRider = false

    if (this.state === 'at_bottom') {
      this.velocityY = 0
      this.deckY = bottomY
      if (pausedOnDeck && !this.arrivedWithRider) {
        this.dwellTimer += h
        this.recallTimer = 0
        if (this.dwellTimer >= ELEVATOR_DWELL_SECONDS) {
          this.state = 'rising'
          this.dwellTimer = 0
        }
      } else if (!anyOnDeck && waitingAtTop) {
        this.recallTimer += h
        this.dwellTimer = 0
        if (this.recallTimer >= ELEVATOR_RECALL_SECONDS) {
          this.state = 'rising'
          this.recallTimer = 0
        }
      } else {
        this.dwellTimer = Math.max(0, this.dwellTimer - h * 2)
        this.recallTimer = Math.max(0, this.recallTimer - h * 2)
      }
    } else if (this.state === 'at_top') {
      this.velocityY = 0
      this.deckY = topY
      if (pausedOnDeck && !this.arrivedWithRider) {
        this.dwellTimer += h
        this.recallTimer = 0
        if (this.dwellTimer >= ELEVATOR_DWELL_SECONDS) {
          this.state = 'lowering'
          this.dwellTimer = 0
        }
      } else if (!anyOnDeck && waitingAtBottom) {
        this.recallTimer += h
        this.dwellTimer = 0
        if (this.recallTimer >= ELEVATOR_RECALL_SECONDS) {
          this.state = 'lowering'
          this.recallTimer = 0
        }
      } else {
        this.dwellTimer = Math.max(0, this.dwellTimer - h * 2)
        this.recallTimer = Math.max(0, this.recallTimer - h * 2)
      }
    } else if (this.state === 'rising') {
      const remaining = topY - this.deckY
      const brakeSpeed = Math.sqrt(Math.max(0, 2 * ELEVATOR_MAX_ACCEL * remaining))
      const desired = Math.min(ELEVATOR_MAX_SPEED, brakeSpeed)
      if (this.velocityY < desired) {
        this.velocityY = Math.min(desired, this.velocityY + ELEVATOR_MAX_ACCEL * h)
      } else {
        this.velocityY = Math.max(desired, this.velocityY - ELEVATOR_MAX_ACCEL * h)
      }
      this.deckY += this.velocityY * h
      if (this.deckY >= topY - 0.005) {
        this.deckY = topY
        this.velocityY = 0
        this.state = 'at_top'
        this.arrivedWithRider = anyOnDeck
      }
    } else if (this.state === 'lowering') {
      const remaining = this.deckY - bottomY
      const brakeSpeed = Math.sqrt(Math.max(0, 2 * ELEVATOR_MAX_ACCEL * remaining))
      const desired = -Math.min(ELEVATOR_MAX_SPEED, brakeSpeed)
      if (this.velocityY > desired) {
        this.velocityY = Math.max(desired, this.velocityY - ELEVATOR_MAX_ACCEL * h)
      } else {
        this.velocityY = Math.min(desired, this.velocityY + ELEVATOR_MAX_ACCEL * h)
      }
      this.deckY += this.velocityY * h
      if (this.deckY <= bottomY + 0.005) {
        this.deckY = bottomY
        this.velocityY = 0
        this.state = 'at_bottom'
        this.arrivedWithRider = anyOnDeck
      }
    }

    const inTransit = this.state === 'rising' || this.state === 'lowering'
    this.guardRaise = inTransit ? Math.min(1, this.guardRaise + h * 4) : Math.max(0, this.guardRaise - h * 4)
    const guardOn = this.enabled && inTransit
    for (const c of this.guardColliders) {
      if (c.isEnabled() !== guardOn) c.setEnabled(guardOn)
    }

    const nextPos = canonical(this.site, { x: localX, y: this.deckY, z: localZ })
    this.body.setNextKinematicTranslation(nextPos)
    setSurfaceVelocity(this.body, 0, (this.deckY - prevDeckY) / h, 0)
  }

  dispose() {
    clearSurfaceVelocity(this.body)
    for (const c of this.approachColliders) this.world.removeCollider(c, true)
    this.approachColliders.length = 0
    this.world.removeRigidBody(this.body)
    this.colliders.length = 0
    this.guardColliders.length = 0
  }
}

/**
 * Kinematic Retractable Crew/Cargo Access Swing Arm (CAA) collider synchronized with the
 * live Starship schedule. Seals smoothly against Starship while parked on the OLM and
 * swings cleanly back to its stowed tower angle before ignition/launch.
 */
export class AccessArmController {
  readonly tower: Tower
  readonly inboardSign: number
  readonly hingeX: number
  readonly hingeY: number
  readonly hingeZ: number
  private readonly world: RAPIER.World
  private readonly site: PortSite
  private readonly body: RAPIER.RigidBody
  private readonly colliders: RAPIER.Collider[] = []
  private readonly gateCollider: RAPIER.Collider
  private deploy = 0
  private localAngle = 0
  private enabled: boolean

  constructor(world: RAPIER.World, site: PortSite, tower: Tower, staged = false) {
    this.world = world
    this.site = site
    this.tower = tower
    const padSide = tower === 0 ? -1 : 1
    this.inboardSign = -padSide
    const mount = site.mounts[tower]
    this.hingeX = mount.x + this.inboardSign * CAA_HINGE_X
    this.hingeY = mount.y + CAA_DECK_Y
    this.hingeZ = mount.z + CAA_HINGE_Z
    this.enabled = !staged

    this.localAngle = this.angleForDeploy(0)
    const hingeWorld = canonical(site, { x: this.hingeX, y: this.hingeY, z: this.hingeZ })
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(hingeWorld.x, hingeWorld.y, hingeWorld.z)
        .setRotation(quatY(site.yaw + this.localAngle)),
    )

    const deckHalfW = CAA_WIDTH * 0.5
    const deckHalfH = 0.42
    const deckHalfL = CAA_LENGTH * 0.5
    // Solid drivable bridge deck (top surface at local y = 0).
    this.colliders.push(
      world.createCollider(
        RAPIER.ColliderDesc.cuboid(deckHalfW, deckHalfH, deckHalfL)
          .setTranslation(0, -deckHalfH, deckHalfL)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
          .setFriction(1.0)
          .setRestitution(0)
          .setEnabled(this.enabled),
        this.body,
      ),
    )
    // Low side guard rails along +/-X so vehicles stay safely on the swing bridge.
    for (const sx of [-1, 1]) {
      this.colliders.push(
        world.createCollider(
          RAPIER.ColliderDesc.cuboid(0.2, 0.42, deckHalfL)
            .setTranslation(sx * (deckHalfW - 0.16), 0.42, deckHalfL)
            .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
            .setFriction(0.15)
            .setRestitution(0)
            .setEnabled(this.enabled),
          this.body,
        ),
      )
    }

    // Safety barrier gate at the vestibule CAA doorway edge: closes automatically when the CAA
    // is retracted so vehicles cannot drive off the open boarding mouth, while keeping the
    // entire elevator exit lane and upper transfer landing unobstructed.
    const gateWorld = canonical(site, {
      x: this.hingeX,
      y: this.hingeY + 0.6,
      z: this.hingeZ + 0.15,
    })
    this.gateCollider = world.createCollider(
      RAPIER.ColliderDesc.cuboid(CAA_WIDTH * 0.5, 0.65, 0.25)
        .setTranslation(gateWorld.x, gateWorld.y, gateWorld.z)
        .setRotation(quatY(site.yaw))
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setFriction(0.2)
        .setRestitution(0)
        .setEnabled(this.enabled),
    )
  }

  private angleForDeploy(deploy: number) {
    // At deploy = 1, the arm points directly from the tower hinge to Starship's boarding hatch.
    // At deploy = 0, it swings backward away from the ship toward the tower rear flank.
    const deployedYaw = this.inboardSign * CAA_DEPLOY_ANGLE
    const stowedYaw = deployedYaw + this.inboardSign * CAA_STOW_OFFSET
    return stowedYaw + (deployedYaw - stowedYaw) * deploy
  }

  stand() {
    this.enabled = true
    for (const c of this.colliders) c.setEnabled(true)
    this.gateCollider.setEnabled(this.deploy < 0.92)
  }

  update(clock: number, dt = FIXED_DT) {
    const prevAngle = this.localAngle
    this.deploy = accessArmDeploy(clock, this.tower)
    this.localAngle = this.angleForDeploy(this.deploy)
    if (!this.enabled) {
      setSurfaceVelocity(this.body, 0, 0, 0)
      return
    }
    const hingeWorld = canonical(this.site, { x: this.hingeX, y: this.hingeY, z: this.hingeZ })
    this.body.setNextKinematicTranslation(hingeWorld)
    this.body.setNextKinematicRotation(quatY(this.site.yaw + this.localAngle))
    const omegaY = dt > 0 ? (this.localAngle - prevAngle) / dt : 0
    setSurfaceVelocity(this.body, 0, 0, 0, 0, omegaY, 0)
    const gateClosed = this.deploy < 0.92
    if (this.gateCollider.isEnabled() !== gateClosed) this.gateCollider.setEnabled(gateClosed)
  }

  snapshot(): AccessArmSnapshot {
    return {
      tower: this.tower,
      deploy: this.deploy,
      localAngle: this.localAngle,
      hingeX: this.hingeX,
      hingeY: this.hingeY,
      hingeZ: this.hingeZ,
    }
  }

  dispose() {
    clearSurfaceVelocity(this.body)
    this.world.removeCollider(this.gateCollider, true)
    this.world.removeRigidBody(this.body)
    this.colliders.length = 0
  }
}

export interface SpaceportElevators {
  readonly towerElevators: readonly [ElevatorController, ElevatorController]
  readonly hlsElevator: ElevatorController | null
  readonly accessArms: readonly [AccessArmController, AccessArmController]
  stand(): void
  update(clock: number, dt?: number, riders?: readonly WorldPerson[]): void
  dispose(): void
}

/** Build all interactive kinematic elevators (2 Mechazilla towers + 1 HLS flank winch)
 * and retractable CAA swing arms for a grounded Spaceport. */
export function createSpaceportElevators(world: RAPIER.World, site: PortSite, staged = false): SpaceportElevators {
  const towerElevators = towers.map(i => {
    const padSide = i === 0 ? -1 : 1
    const inboardSign = -padSide
    const mount = site.mounts[i]
    return new ElevatorController(
      world,
      site,
      {
        id: `mechazilla-elevator-${i}`,
        localX: mount.x + inboardSign * ELEVATOR_X,
        localZ: mount.z + ELEVATOR_Z,
        localYaw: 0,
        bottomY: ELEVATOR_BOTTOM_Y,
        topY: CAA_DECK_Y,
        width: MECHAZILLA_ELEVATOR_WIDTH,
        length: MECHAZILLA_ELEVATOR_LENGTH,
      },
      staged,
    )
  }) as unknown as readonly [ElevatorController, ElevatorController]

  const accessArms = towers.map(i => new AccessArmController(world, site, i, staged)) as unknown as readonly [
    AccessArmController,
    AccessArmController,
  ]

  const hls = site.hls
  const hlsElevator = hls
    ? new ElevatorController(
        world,
        site,
        {
          id: 'hls-flank-elevator',
          localX: hls.x + Math.sin(hls.yaw) * HLS_ELEVATOR_OFFSET_Z,
          localZ: hls.z + Math.cos(hls.yaw) * HLS_ELEVATOR_OFFSET_Z,
          localYaw: hls.yaw,
          bottomY: ELEVATOR_BOTTOM_Y,
          topY: HLS_ELEVATOR_TOP_Y,
          width: HLS_ELEVATOR_WIDTH,
          length: HLS_ELEVATOR_LENGTH,
        },
        staged,
      )
    : null

  return {
    towerElevators,
    hlsElevator,
    accessArms,
    stand() {
      for (const e of towerElevators) e.stand()
      hlsElevator?.stand()
      for (const a of accessArms) a.stand()
    },
    update(clock: number, dt = FIXED_DT, riders = worldVehicles()) {
      for (const e of towerElevators) e.step(dt, riders)
      hlsElevator?.step(dt, riders)
      for (const a of accessArms) a.update(clock, dt)
    },
    dispose() {
      for (const e of towerElevators) e.dispose()
      hlsElevator?.dispose()
      for (const a of accessArms) a.dispose()
    },
  }
}
