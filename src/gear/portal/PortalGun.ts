/**
 * Shared-Room Multiplayer Portal Gun (#37).
 *
 * Controls (when Portal Gun is selected in GearRack):
 *  - Desktop: Primary click / L places Portal A (amber); Secondary click / E places Portal B (cyan);
 *             R closes your active pair.
 *  - Touch:   Primary trigger alternates Portal A / B ("Place A/B"); secondary button closes pair.
 *
 * Every player in the room can hold at most 1 active A/B pair (bounded strictly by room player
 * count), rendered in 2 draw calls per pair (0 when none exist), and every vehicle in the room
 * can drive or fly smoothly through any linked pair with preserved momentum and orientation.
 */
import * as THREE from 'three/webgpu'
import { noseWorld, type Nosed } from '../nose'
import { plasmaFx, type PlasmaFx } from '../plasma/PlasmaFx'
import { uniform } from 'three/tsl'
import { params } from '../../../shared/params'
import type { PortalWire } from '../../../shared/protocol'
import { nearestImage, wrapCoord } from '../../../shared/wrap'
import type { Game, System } from '../../core/Game'
import { gearWaits } from '../../core/lateGear'
import { retire } from '../../core/retire'
import { GROUP_PROJECTILE, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { DISTURBANCE_LASER, emitDisturbance } from '../../world/disturbance'
import type { Terrain } from '../../world/Terrain'
import { registerAcrossWater, unregisterAcrossWater } from '../../world/water/acrossSurface'
import { aimFrom } from '../aim'
import { SparkBatch, type SparkSpec } from '../impact/SparkBatch'
import { warmGear } from '../warm'
import { gatewayGunOffered, portalAllowed, portalRange, portalReach } from './params'
import {
  PORTAL_COOLDOWN_S,
  PORTAL_GROUND_NORMAL_Y,
  PORTAL_MIN_SEPARATION,
  PORTAL_WALL_CEIL_CLEARANCE,
  PORTAL_WALL_CLEARANCE,
  PORTAL_WALL_FLOOR_CLEARANCE,
  type PortalPose,
  type Vec3Tuple,
  checkPortalCrossing,
  computePortalPlacement,
  computePortalTransit,
  isFiniteVec3,
  orthonormalPortalFrame,
} from './portalMath'
import {
  PORTAL_COLOR_A,
  PORTAL_COLOR_B,
  buildPortalGeometry,
  createPortalMaterial,
  type PortalMaterialRig,
} from './portalMesh'

export interface PortalVehicle {
  readonly body: RAPIER.RigidBody
  readonly object: THREE.Object3D
  readonly kind?: string
  readonly bottomOffset?: number
  teleportPose(position: THREE.Vector3, rotation: THREE.Quaternion, linvel: THREE.Vector3, angvel: THREE.Vector3): void
}

export interface PortalGunHooks {
  self(): number
  localVehicle(): PortalVehicle | undefined
  terrain(): Terrain
  wrapSize(): number
  inHand(): boolean
  /** Send local portal update to the room server. */
  send?(portal: PortalWire): void
  /** Snap camera and invalidate temporal history right after local transit. */
  onTransit?(exitRotation: THREE.Quaternion, exitPosition: THREE.Vector3): void
  /** Procedural audio shimmer/whoosh cue. */
  cue?(name: 'portalPlace' | 'portalTransit', at: THREE.Vector3): void
}

interface PlacedPortal {
  readonly owner: number
  readonly slot: 0 | 1
  /** Canonical wrapped pose (x, z inside [-wrap/2, wrap/2]). */
  pose: PortalPose
  /** Pop-in animation age in seconds. */
  age: number
  readonly mesh: THREE.Mesh
  readonly rig: PortalMaterialRig
  readonly pooled: boolean
}

interface OwnerPair {
  a: PlacedPortal | null
  b: PlacedPortal | null
}

const TERRAIN_RAY_GROUPS = groups(GROUP_PROJECTILE, GROUP_TERRAIN)
const PORTAL_SPARK_SPEC: SparkSpec = {
  life: 0.65,
  width: 0.3,
  drag: 3.4,
  gravity: 0.12,
  streak: 0.04,
  normal: { x: 0, y: 1, z: 0 },
  bounce: 0.35,
}
const SPARK_CAP = 128
/** Seconds between two portals placed. */
const PLACE_GAP = 0.16
/** Seconds a portal takes to tear open. It carries a vehicle from its first frame, as it always has. */
const OPEN_SECONDS = 0.38

const _rayOrigin = { x: 0, y: 0, z: 0 }
const _rayDir = { x: 0, y: 0, z: 1 }
const _probeRay = new RAPIER.Ray(_rayOrigin, _rayDir)
const _tmpPos = new THREE.Vector3()
const _tmpVel = new THREE.Vector3()
const _tmpAng = new THREE.Vector3()
const _tmpQuat = new THREE.Quaternion()
const _tmpMat = new THREE.Matrix4()
const _tmpRight = new THREE.Vector3()
const _tmpUp = new THREE.Vector3()
const _tmpNormal = new THREE.Vector3()
const _tmpSparkPos = new THREE.Vector3()
const _tmpSparkVel = new THREE.Vector3()
const _tmpColor = new THREE.Color()

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
}

export class PortalGun implements System {
  private readonly root = new THREE.Group()
  private readonly pairs = new Map<number, OwnerPair>()
  private readonly uTime = uniform(0)
  private readonly geometry: THREE.BufferGeometry
  private readonly sparks: SparkBatch
  /** The thread thrown to the spot and the burst that tears it open (plasma/PlasmaFx.ts). */
  private readonly plasma: PlasmaFx
  private readonly releasePlasma: () => void
  private readonly warmRigA: PortalMaterialRig
  private readonly warmRigB: PortalMaterialRig
  private readonly warmMeshA: THREE.Mesh
  private readonly warmMeshB: THREE.Mesh
  private warmAInUse = false
  private warmBInUse = false
  private readonly unbind: (() => void)[] = []
  private readonly unwarm: () => void
  private readonly unparam: () => void

  private fireWas = false
  /** Portals asked for while their shaders were still being built (#1477): placed as soon as they can be seen. */
  private readonly kept = new Set<0 | 1>()
  private nextTouchSlot: 0 | 1 = 0
  private lastPlaceTime = -Infinity
  private cooldownUntil = -Infinity
  private prevVehiclePos = new THREE.Vector3()
  private hasPrevPos = false
  private lastVehicleBody = -1
  private serial = 0.2718281828

  constructor(private readonly game: Game, private readonly hooks: PortalGunHooks) {
    this.root.name = 'portal-gun-root'
    this.geometry = buildPortalGeometry()
    this.warmRigA = createPortalMaterial(0, this.uTime)
    this.warmRigB = createPortalMaterial(1, this.uTime)
    this.warmMeshA = new THREE.Mesh(this.geometry, this.warmRigA.material)
    this.warmMeshA.name = 'portal-warm-a'
    this.warmMeshA.renderOrder = 6
    this.warmMeshA.visible = false
    registerAcrossWater(this.warmMeshA, 'auto')
    this.warmMeshB = new THREE.Mesh(this.geometry, this.warmRigB.material)
    this.warmMeshB.name = 'portal-warm-b'
    this.warmMeshB.renderOrder = 6
    this.warmMeshB.visible = false
    registerAcrossWater(this.warmMeshB, 'auto')
    const plasma = plasmaFx(game)
    this.plasma = plasma.look; this.releasePlasma = plasma.release
    this.sparks = new SparkBatch(SPARK_CAP, 'portal sparks', false, true)
    this.sparks.minWidth.value = 0.013
    this.sparks.taper.value = 1
    this.root.add(this.warmMeshA, this.warmMeshB, this.sparks.mesh)
    this.game.scene.add(this.root)

    this.unwarm = warmGear(
      game,
      [],
      undefined,
      () => [this.warmMeshA, this.warmMeshB, this.sparks.mesh],
    )
    this.unparam = params.onChange((id) => {
      if (id === portalAllowed.def.id && !portalAllowed.value) this.clearAll()
      // Putting the tool away closes this player's own pair for everyone: they would have no way
      // left to close it (#1038). Other players' pairs stay.
      if (id === gatewayGunOffered.def.id && !gatewayGunOffered.value && this.state !== 'idle') this.clearOwn()
    })

    const unsubClear = game.input?.onClear?.(() => { this.fireWas = false; this.kept.clear() })
    if (unsubClear) this.unbind.push(unsubClear)

    if (typeof window !== 'undefined') {
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
        if (this.game.input.suspended || this.game.input.typing || !this.hooks.inHand() || !portalAllowed.value) return
        if (isEditableTarget(e.target)) return
        if (e.code === 'KeyE') {
          // Rey uses E for movement, including ascent. Right click still places cyan.
          if (this.hooks.localVehicle()?.kind === 'rey') return
          e.preventDefault()
          this.placeFromAim(1)
        } else if (e.code === 'KeyR') {
          e.preventDefault()
          this.clearOwn()
        }
      }
      const onPointerDown = (e: PointerEvent) => {
        if (e.button !== 2 || e.pointerType === 'touch') return
        if (this.game.input.suspended || this.game.input.typing || !this.hooks.inHand() || !portalAllowed.value) return
        if (e.target !== this.game.canvas) return
        e.preventDefault()
        this.placeFromAim(1)
      }
      window.addEventListener('keydown', onKeyDown)
      this.game.canvas?.addEventListener('pointerdown', onPointerDown)
      this.unbind.push(() => {
        window.removeEventListener('keydown', onKeyDown)
        this.game.canvas?.removeEventListener('pointerdown', onPointerDown)
      })
    }
  }

  /** State for GearRack controls & HUD status. */
  get state(): 'idle' | 'one' | 'linked' {
    const own = this.pairs.get(this.hooks.self())
    if (!own) return 'idle'
    if (own.a && own.b) return 'linked'
    if (own.a || own.b) return 'one'
    return 'idle'
  }

  /** Which single slot is open when state === 'one', or distance in metres when linked. */
  get statusDetail(): number {
    const own = this.pairs.get(this.hooks.self())
    if (!own) return NaN
    if (own.a && own.b) {
      const size = this.hooks.wrapSize()
      const ax = own.a.pose.p[0], az = own.a.pose.p[2]
      const bx = size > 0 ? nearestImage(own.b.pose.p[0], ax, size) : own.b.pose.p[0]
      const bz = size > 0 ? nearestImage(own.b.pose.p[2], az, size) : own.b.pose.p[2]
      return Math.hypot(bx - ax, own.b.pose.p[1] - own.a.pose.p[1], bz - az)
    }
    if (own.a) return -1
    if (own.b) return -2
    return NaN
  }

  /** Number of active rendered portal meshes across all players in the room. */
  get activeCount(): number {
    let n = 0
    for (const pair of this.pairs.values()) {
      if (pair.a) n++
      if (pair.b) n++
    }
    return n
  }

  /** Snapshot of an owner's portals (for tests and diagnostics). */
  getPair(owner = this.hooks.self()): { a: PortalPose | null; b: PortalPose | null } {
    const pair = this.pairs.get(owner)
    return { a: pair?.a?.pose ?? null, b: pair?.b?.pose ?? null }
  }

  /** Which portal slot the next touch tap will place (0 = Portal A, 1 = Portal B). */
  get nextSlot(): 0 | 1 {
    const own = this.pairs.get(this.hooks.self())
    if (own?.a && !own.b) return 1
    if (!own?.a && own?.b) return 0
    return this.nextTouchSlot
  }

  /** Touch action: alternate placing Portal A and Portal B. */
  placeNext(): boolean {
    const slot = this.nextSlot
    const ok = this.placeFromAim(slot)
    if (ok) this.nextTouchSlot = slot === 0 ? 1 : 0
    return ok
  }

  /** Local supporting floor height at (x, y, z): honours #705 real-cut cavern floors & stacked crossings. */
  private supportHeight(terrain: Terrain, x: number, y: number, z: number): number {
    return terrain.supportBelow ? terrain.supportBelow(x, y, z) : terrain.heightAt(x, z)
  }

  /** Place Portal A (0) or B (1) along the current aim ray against GROUP_TERRAIN. */
  placeFromAim(slot: 0 | 1): boolean {
    if (!portalAllowed.value) return false
    if (gearWaits('portal', true)) { this.kept.add(slot); return false }
    if (this.game.time - this.lastPlaceTime < PLACE_GAP) return false
    const vehicle = this.hooks.localVehicle()
    if (!vehicle || (typeof vehicle.body.isValid === 'function' && !vehicle.body.isValid())) return false

    const range = portalReach(portalRange.value)
    const aim = aimFrom(this.game, vehicle.body, range)
    const hit = this.castTerrainRay(aim.o, aim.d, range, vehicle.body)
    if (!hit) return false

    // Reject underwater or under-lava placement so portals stay on solid dry terrain/pads.
    const terrain = this.hooks.terrain()
    const liqY = terrain.liquidHeightAt?.(hit.point.x, hit.point.z)
    if (liqY !== undefined && Number.isFinite(liqY) && hit.point.y < liqY + 0.15) return false

    const probeY = hit.point.y + 1.5
    const pose = computePortalPlacement(hit.point, hit.normal, aim.d, (x, z) => this.supportHeight(terrain, x, probeY, z))
    // Steep walls require radial clearance so vehicles do not emerge embedded inside a corner.
    if (hit.normal.y <= PORTAL_GROUND_NORMAL_Y && !this.hasWallClearance(pose, vehicle.body)) return false

    return this.placeLocalPose(slot, pose)
  }

  /** Place a local portal at an explicit pose (used by placeFromAim and tests/captures). */
  placeLocalPose(slot: 0 | 1, pose: PortalPose): boolean {
    if (!portalAllowed.value) return false
    const canonical = this.canonicalizePose(pose)
    if (!canonical) return false

    const owner = this.hooks.self()
    const existing = this.pairs.get(owner)
    const partner = slot === 0 ? existing?.b : existing?.a
    if (partner) {
      const size = this.hooks.wrapSize()
      const px = size > 0 ? nearestImage(partner.pose.p[0], canonical.p[0], size) : partner.pose.p[0]
      const pz = size > 0 ? nearestImage(partner.pose.p[2], canonical.p[2], size) : partner.pose.p[2]
      const sep = Math.hypot(px - canonical.p[0], partner.pose.p[1] - canonical.p[1], pz - canonical.p[2])
      if (sep < PORTAL_MIN_SEPARATION) return false
    }

    this.lastPlaceTime = this.game.time
    this.setPortal(owner, slot, canonical, true)
    this.hooks.send?.({ slot, p: canonical.p, n: canonical.n, up: canonical.up })
    return true
  }

  /** Close the local player's portal pair and always notify the room so no peer keeps a stale pair (#987). */
  clearOwn(): void {
    const owner = this.hooks.self()
    this.forgetOwner(owner)
    this.nextTouchSlot = 0
    this.hooks.send?.({ slot: 'clear' })
  }

  /** Apply a portal message relayed from the room server (for any player, or welcome replay). */
  applyRemote(from: number, wire: PortalWire): void {
    if (!Number.isFinite(from)) return
    if (!portalAllowed.value && wire.slot !== 'clear') return
    if (wire.slot === 'clear') {
      this.forgetOwner(from)
      return
    }
    if (wire.slot !== 0 && wire.slot !== 1) return
    if (!isFiniteVec3(wire.p) || !isFiniteVec3(wire.n) || !isFiniteVec3(wire.up)) return
    const canonical = this.canonicalizePose({ p: wire.p, n: wire.n, up: wire.up })
    if (!canonical) return
    if (!this.pairs.has(from) && this.pairs.size >= 32) {
      const self = this.hooks.self()
      for (const owner of this.pairs.keys()) {
        if (owner !== self) { this.forgetOwner(owner); break }
      }
    }
    this.setPortal(from, wire.slot, canonical, false)
  }

  /**
   * The room did not take the portal this player just placed in `slot` at `p` (out of reach, or too
   * soon after the last). Nobody else has it, so it must not stay here and carry its owner alone:
   * the slot goes back to what the room holds, `held`, or closes. Only that slot, and only while it
   * is still the refused one: the player may have placed it again, or closed the pair, while the
   * answer was on its way.
   */
  refused(slot: 0 | 1, p: readonly number[], held: PortalPose | null): void {
    if (slot !== 0 && slot !== 1) return
    const owner = this.hooks.self()
    const pair = this.pairs.get(owner)
    const mine = slot === 0 ? pair?.a : pair?.b
    if (!pair || !mine || !Array.isArray(p) || !mine.pose.p.every((v, i) => Math.abs(v - p[i]) < 0.01)) return
    const kept = held ? this.canonicalizePose(held) : null
    if (kept) {
      this.setPortal(owner, slot, kept, false)
    } else {
      this.removePortalMesh(mine)
      if (slot === 0) pair.a = null
      else pair.b = null
      if (pair.a || pair.b) this.updatePairLinks(pair)
      else this.pairs.delete(owner)
    }
    this.nextTouchSlot = slot
  }

  /** Remove all portals belonging to a disconnected or reset owner. */
  forgetOwner(owner: number): void {
    const pair = this.pairs.get(owner)
    if (!pair) return
    if (pair.a) this.removePortalMesh(pair.a)
    if (pair.b) this.removePortalMesh(pair.b)
    this.pairs.delete(owner)
  }

  /** Forget vehicle crossing history across a same-world terrain rebuild so re-seating cannot cross a ring (#987). */
  resetCrossingTracking(): void {
    this.hasPrevPos = false
    this.lastVehicleBody = -1
  }

  /** Clear every portal in the room (world rebuild / seed switch / portal.allowed = false). */
  clearAll(): void {
    for (const owner of [...this.pairs.keys()]) this.forgetOwner(owner)
    this.sparks.clear()
    this.nextTouchSlot = 0
    this.fireWas = false
    this.hasPrevPos = false
    this.lastVehicleBody = -1
    this.lastPlaceTime = -Infinity
    this.kept.clear()
    this.cooldownUntil = -Infinity
  }

  /** Shift live spark pool and local crossing history across toroidal world seams (`tileshift`). */
  shift(dx: number, dz: number): void {
    this.sparks.shift(dx, dz)
    if (this.hasPrevPos) {
      this.prevVehiclePos.x += dx
      this.prevVehiclePos.z += dz
    }
    this.syncWorldTransforms()
  }

  fixedUpdate(_dt: number): void {
    if (this.kept.size && !this.hooks.inHand()) this.kept.clear()
    // One a time: two at once would be refused as a double press.
    if (this.kept.size && this.game.time - this.lastPlaceTime >= PLACE_GAP && !gearWaits('portal', true)) {
      const [slot] = this.kept
      this.kept.delete(slot)
      this.placeFromAim(slot)
    }
    // Rising-edge primary click / L trigger when Portal Gun is held.
    const fire = this.hooks.inHand() && this.game.input.state.fire && !this.game.input.suspended && !this.game.input.typing
    if (fire && !this.fireWas && portalAllowed.value) {
      this.placeFromAim(0)
    }
    this.fireWas = fire

    if (!portalAllowed.value || this.pairs.size === 0) {
      const v = this.hooks.localVehicle()
      if (v && (typeof v.body.isValid !== 'function' || v.body.isValid())) {
        const t = v.body.translation()
        if (Number.isFinite(t.x + t.y + t.z)) {
          this.prevVehiclePos.set(t.x, t.y, t.z)
          this.hasPrevPos = true
          this.lastVehicleBody = v.body.handle
        }
      }
      return
    }

    const vehicle = this.hooks.localVehicle()
    if (!vehicle || (typeof vehicle.body.isValid === 'function' && !vehicle.body.isValid())) return

    const t = vehicle.body.translation()
    if (!Number.isFinite(t.x + t.y + t.z)) return
    if (!this.hasPrevPos || this.lastVehicleBody !== vehicle.body.handle) {
      this.prevVehiclePos.set(t.x, t.y, t.z)
      this.hasPrevPos = true
      this.lastVehicleBody = vehicle.body.handle
      return
    }

    const currPos = _tmpPos.set(t.x, t.y, t.z)
    const lv = vehicle.body.linvel()
    const vel = _tmpVel.set(
      Number.isFinite(lv.x) ? lv.x : 0,
      Number.isFinite(lv.y) ? lv.y : 0,
      Number.isFinite(lv.z) ? lv.z : 0,
    )

    if (this.game.time >= this.cooldownUntil) {
      const size = this.hooks.wrapSize()
      // Re-image prevVehiclePos into currPos's toroidal tile so a ±1024 m wrap jump never forms
      // a 2048 m phantom segment across the planet or misses a portal straddling the seam.
      if (size > 0) {
        this.prevVehiclePos.x = nearestImage(this.prevVehiclePos.x, currPos.x, size)
        this.prevVehiclePos.z = nearestImage(this.prevVehiclePos.z, currPos.z, size)
      }
      // Zorbed vehicles ride with their rigid-body centre elevated by zorb.radius (bottomOffset ~5.35 m);
      // expand crossing aperture strictly proportionally so rolling/bouncing Zorbs never skip ground portals.
      const extraRadius = Math.max(0, (vehicle.bottomOffset ?? 0.9) - 0.9) * 0.65
      let transited = false
      for (const pair of this.pairs.values()) {
        if (!pair.a || !pair.b) continue
        const aImaged = this.imagedPose(pair.a.pose, currPos.x, currPos.z, size)
        const bImaged = this.imagedPose(pair.b.pose, currPos.x, currPos.z, size)
        if (checkPortalCrossing(aImaged, this.prevVehiclePos, currPos, vel, extraRadius)) {
          this.performTransit(vehicle, aImaged, bImaged, pair.a.slot, pair.b.slot)
          transited = true
          break
        }
        if (checkPortalCrossing(bImaged, this.prevVehiclePos, currPos, vel, extraRadius)) {
          this.performTransit(vehicle, bImaged, aImaged, pair.b.slot, pair.a.slot)
          transited = true
          break
        }
      }
      if (transited) return
    }

    this.prevVehiclePos.copy(currPos)
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    yield this.warmMeshA
    yield this.warmMeshB
    yield this.sparks.mesh
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(dt: number): void {
    // Pause-freeze safe (#796): never advance portal vortex shader time when dt <= 0.
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0
    if (safeDt > 0) {
      this.uTime.value += safeDt
      this.sparks.clock.value = this.game.time
      for (const pair of this.pairs.values()) {
        if (pair.a) pair.a.age = Math.min(1, pair.a.age + safeDt / OPEN_SECONDS)
        if (pair.b) pair.b.age = Math.min(1, pair.b.age + safeDt / OPEN_SECONDS)
      }
    }
    this.sparks.flush()
    if (this.pairs.size > 0) this.syncWorldTransforms()
  }

  private disposed = false

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const fn of this.unbind) fn()
    this.unbind.length = 0
    this.unparam()
    this.unwarm()
    this.clearAll()
    unregisterAcrossWater(this.warmMeshA)
    unregisterAcrossWater(this.warmMeshB)
    this.warmMeshA.removeFromParent()
    this.warmMeshB.removeFromParent()
    this.warmMeshA.dispose()
    this.warmMeshB.dispose()
    this.sparks.dispose()
    this.releasePlasma()
    this.geometry.dispose()
    this.warmRigA.material.dispose()
    this.warmRigB.material.dispose()
    this.root.removeFromParent()
    retire(this.root)
  }

  private performTransit(
    vehicle: PortalVehicle,
    entry: PortalPose,
    exit: PortalPose,
    entrySlot: 0 | 1,
    exitSlot: 0 | 1,
  ): void {
    if (typeof vehicle.body.isValid === 'function' && !vehicle.body.isValid()) return
    const t = vehicle.body.translation()
    const r = vehicle.body.rotation()
    const lv = vehicle.body.linvel()
    const av = vehicle.body.angvel()
    if (!Number.isFinite(t.x + t.y + t.z + r.x + r.y + r.z + r.w)) return
    const terrain = this.hooks.terrain()
    const size = this.hooks.wrapSize()
    const exitProbeY = exit.p[1] + 2.0

    const result = computePortalTransit(
      entry,
      exit,
      t,
      r,
      {
        x: Number.isFinite(lv.x) ? lv.x : 0,
        y: Number.isFinite(lv.y) ? lv.y : 0,
        z: Number.isFinite(lv.z) ? lv.z : 0,
      },
      {
        x: Number.isFinite(av.x) ? av.x : 0,
        y: Number.isFinite(av.y) ? av.y : 0,
        z: Number.isFinite(av.z) ? av.z : 0,
      },
      vehicle.bottomOffset ?? 0.9,
      (x, z) => this.supportHeight(terrain, size > 0 ? wrapCoord(x, size) : x, exitProbeY, size > 0 ? wrapCoord(z, size) : z),
    )

    if (
      !Number.isFinite(result.pos.x + result.pos.y + result.pos.z)
      || !Number.isFinite(result.rot.x + result.rot.y + result.rot.z + result.rot.w)
    ) return

    // Wrap exit coordinates into canonical [-size/2, size/2) when crossing the toroidal seam so
    // the vehicle lands directly inside active terrain/cavern colliders with zero 1-tick jump.
    const outX = size > 0 ? wrapCoord(result.pos.x, size) : result.pos.x
    const outZ = size > 0 ? wrapCoord(result.pos.z, size) : result.pos.z
    _tmpPos.set(outX, result.pos.y, outZ)
    _tmpQuat.set(result.rot.x, result.rot.y, result.rot.z, result.rot.w)
    if (_tmpQuat.lengthSq() > 1e-8) _tmpQuat.normalize()
    else _tmpQuat.set(0, 0, 0, 1)
    _tmpVel.set(
      Number.isFinite(result.vel.x) ? result.vel.x : 0,
      Number.isFinite(result.vel.y) ? result.vel.y : 0,
      Number.isFinite(result.vel.z) ? result.vel.z : 0,
    )
    _tmpAng.set(
      Number.isFinite(result.angvel.x) ? result.angvel.x : 0,
      Number.isFinite(result.angvel.y) ? result.angvel.y : 0,
      Number.isFinite(result.angvel.z) ? result.angvel.z : 0,
    )

    vehicle.teleportPose(_tmpPos, _tmpQuat, _tmpVel, _tmpAng)
    this.prevVehiclePos.copy(_tmpPos)
    this.cooldownUntil = this.game.time + PORTAL_COOLDOWN_S
    this.syncWorldTransforms()

    // Re-image both ends around the post-transit exit position so sparks & audio spawn locally.
    const entryLocal = this.imagedPose(entry, _tmpPos.x, _tmpPos.z, size)
    const exitLocal = this.imagedPose(exit, _tmpPos.x, _tmpPos.z, size)
    this.burstSparks(entryLocal, entrySlot, 18)
    this.burstSparks(exitLocal, exitSlot, 24)
    this.burstPlasma(entryLocal, entrySlot, 1.6, 2.6)
    this.burstPlasma(exitLocal, exitSlot, 2, 3.4)
    emitDisturbance(exitLocal.p[0], exitLocal.p[1], exitLocal.p[2], 3.5, this.hooks.self(), DISTURBANCE_LASER)
    try { this.hooks.cue?.('portalTransit', _tmpPos) } catch { /* audio cue optional */ }

    if (this.hooks.onTransit) {
      this.hooks.onTransit(_tmpQuat, _tmpPos)
    } else {
      this.game.invalidatePostHistory?.()
    }
  }

  private setPortal(owner: number, slot: 0 | 1, pose: PortalPose, localEffect: boolean): void {
    let pair = this.pairs.get(owner)
    if (!pair) {
      pair = { a: null, b: null }
      this.pairs.set(owner, pair)
    }
    const existing = slot === 0 ? pair.a : pair.b
    if (existing) {
      existing.pose = pose
      existing.age = 0.05
    } else {
      let rig: PortalMaterialRig
      let mesh: THREE.Mesh
      let pooled = false
      if (slot === 0 && !this.warmAInUse) {
        this.warmAInUse = true
        rig = this.warmRigA
        mesh = this.warmMeshA
        pooled = true
      } else if (slot === 1 && !this.warmBInUse) {
        this.warmBInUse = true
        rig = this.warmRigB
        mesh = this.warmMeshB
        pooled = true
      } else {
        rig = createPortalMaterial(slot, this.uTime)
        mesh = new THREE.Mesh(this.geometry, rig.material)
        mesh.renderOrder = 6
        registerAcrossWater(mesh, 'auto')
        this.root.add(mesh)
      }
      mesh.name = `portal-${owner}-${slot === 0 ? 'a' : 'b'}`
      mesh.frustumCulled = true
      mesh.visible = true
      const created: PlacedPortal = { owner, slot, pose, age: 0.05, mesh, rig, pooled }
      if (slot === 0) pair.a = created
      else pair.b = created
    }
    this.updatePairLinks(pair)
    // Either end can be the exit. Start on placement, including a guest's first end.
    this.hooks.terrain().preparePortalCave?.(pose.p[0], pose.p[1], pose.p[2])
    this.syncWorldTransforms()

    const vehicle = this.hooks.localVehicle()
    const validVehicle = vehicle && (typeof vehicle.body.isValid !== 'function' || vehicle.body.isValid())
    const refX = validVehicle ? vehicle.body.translation().x : pose.p[0]
    const refZ = validVehicle ? vehicle.body.translation().z : pose.p[2]
    const imaged = this.imagedPose(pose, refX, refZ, this.hooks.wrapSize())
    this.burstSparks(imaged, slot, localEffect ? 20 : 12)
    this.burstPlasma(imaged, slot, 0.6, 2.8)
    // Your own is thrown: a thread from the nose to the spot. The portal itself never waits for it.
    if (localEffect && validVehicle) this.throwThread(vehicle, imaged, slot)
    emitDisturbance(imaged.p[0], imaged.p[1], imaged.p[2], 2.2, owner, DISTURBANCE_LASER)
    if (localEffect) {
      try {
        this.hooks.cue?.('portalPlace', _tmpSparkPos.set(imaged.p[0], imaged.p[1], imaged.p[2]))
      } catch { /* audio cue optional */ }
    }
  }

  private removePortalMesh(portal: PlacedPortal): void {
    if (portal.pooled) {
      portal.mesh.visible = false
      if (portal.slot === 0) this.warmAInUse = false
      else this.warmBInUse = false
      return
    }
    unregisterAcrossWater(portal.mesh)
    portal.mesh.removeFromParent()
    retire(portal.mesh)
    portal.rig.material.dispose()
  }

  private updatePairLinks(pair: OwnerPair): void {
    const linked = pair.a !== null && pair.b !== null ? 1 : 0
    if (pair.a) {
      pair.a.rig.uLinked.value = linked
      this.updateDestinationTint(pair.a, pair.b)
    }
    if (pair.b) {
      pair.b.rig.uLinked.value = linked
      this.updateDestinationTint(pair.b, pair.a)
    }
  }

  private updateDestinationTint(portal: PlacedPortal, dest: PlacedPortal | null): void {
    if (!dest) {
      portal.rig.uDestTint.value.copy(portal.slot === 0 ? PORTAL_COLOR_A : PORTAL_COLOR_B).multiplyScalar(0.35)
      return
    }
    // Subtly tint the swirling vortex by destination altitude and partner hue.
    const altT = Math.max(0, Math.min(1, (dest.pose.p[1] + 20) / 360))
    const partnerCol = dest.slot === 0 ? PORTAL_COLOR_A : PORTAL_COLOR_B
    portal.rig.uDestTint.value.setRGB(
      0.18 + altT * 0.22 + partnerCol.r * 0.25,
      0.34 + altT * 0.30 + partnerCol.g * 0.22,
      0.56 + altT * 0.34 + partnerCol.b * 0.25,
    )
  }

  private syncWorldTransforms(): void {
    const vehicle = this.hooks.localVehicle()
    const validVehicle = vehicle && (typeof vehicle.body.isValid !== 'function' || vehicle.body.isValid())
    const refX = validVehicle ? vehicle.body.translation().x : this.game.camera.position.x
    const refZ = validVehicle ? vehicle.body.translation().z : this.game.camera.position.z
    const size = this.hooks.wrapSize()

    for (const pair of this.pairs.values()) {
      for (const portal of [pair.a, pair.b]) {
        if (!portal) continue
        const imaged = this.imagedPose(portal.pose, refX, refZ, size)
        const frame = orthonormalPortalFrame(imaged.n, imaged.up)
        _tmpRight.set(frame.right[0], frame.right[1], frame.right[2])
        _tmpUp.set(frame.up[0], frame.up[1], frame.up[2])
        _tmpNormal.set(frame.n[0], frame.n[1], frame.n[2])
        _tmpMat.makeBasis(_tmpRight, _tmpUp, _tmpNormal)
        portal.mesh.quaternion.setFromRotationMatrix(_tmpMat)
        portal.mesh.position.set(imaged.p[0], imaged.p[1], imaged.p[2])
        // The gas is there from the first frame; the shader opens the tear (portalMesh.ts).
        const s = 1 - Math.pow(1 - Math.max(0.02, Math.min(1, portal.age)), 3)
        portal.mesh.scale.setScalar(0.35 + 0.65 * s)
        portal.rig.uOpen.value = s
      }
    }
  }

  private canonicalizePose(pose: PortalPose): PortalPose | null {
    if (!isFiniteVec3(pose.p) || !isFiniteVec3(pose.n) || !isFiniteVec3(pose.up)) return null
    const size = this.hooks.wrapSize()
    const frame = orthonormalPortalFrame(pose.n, pose.up)
    const x = size > 0 ? wrapCoord(pose.p[0], size) : pose.p[0]
    const z = size > 0 ? wrapCoord(pose.p[2], size) : pose.p[2]
    return { p: [x, pose.p[1], z], n: frame.n, up: frame.up }
  }

  private imagedPose(pose: PortalPose, refX: number, refZ: number, size: number): PortalPose {
    if (!(size > 0)) return pose
    return {
      p: [nearestImage(pose.p[0], refX, size), pose.p[1], nearestImage(pose.p[2], refZ, size)],
      n: pose.n,
      up: pose.up,
    }
  }

  private castTerrainRay(
    from: THREE.Vector3,
    dir: THREE.Vector3,
    range: number,
    skip: RAPIER.RigidBody,
  ): { point: THREE.Vector3; normal: THREE.Vector3 } | null {
    _rayOrigin.x = from.x; _rayOrigin.y = from.y; _rayOrigin.z = from.z
    _rayDir.x = dir.x; _rayDir.y = dir.y; _rayDir.z = dir.z
    _probeRay.origin = _rayOrigin
    _probeRay.dir = _rayDir
    const hit = this.game.world.castRayAndGetNormal(
      _probeRay, range, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, TERRAIN_RAY_GROUPS,
      undefined, skip,
    )
    if (!hit) return null
    const parent = hit.collider.parent()
    if (parent && !parent.isFixed()) return null
    const hn = hit.normal
    return {
      point: from.clone().addScaledVector(dir, hit.timeOfImpact),
      normal: new THREE.Vector3(hn.x, hn.y, hn.z).normalize(),
    }
  }

  /**
   * Verify radial clearance around wall-mounted portals so vehicles never clip into tight corners,
   * while allowing drivable wall portals seated near cavern floors or cliff bases.
   */
  private hasWallClearance(pose: PortalPose, skip: RAPIER.RigidBody): boolean {
    const frame = orthonormalPortalFrame(pose.n, pose.up)
    const ox = pose.p[0] + frame.n[0] * 0.65
    const oy = pose.p[1] + frame.n[1] * 0.65
    const oz = pose.p[2] + frame.n[2] * 0.65
    const checks: readonly [Vec3Tuple, number][] = [
      [frame.right, PORTAL_WALL_CLEARANCE * 0.85],
      [[-frame.right[0], -frame.right[1], -frame.right[2]], PORTAL_WALL_CLEARANCE * 0.85],
      [frame.up, PORTAL_WALL_CEIL_CLEARANCE],
      [[-frame.up[0], -frame.up[1], -frame.up[2]], PORTAL_WALL_FLOOR_CLEARANCE],
    ]
    for (const [d, minDist] of checks) {
      _rayOrigin.x = ox; _rayOrigin.y = oy; _rayOrigin.z = oz
      _rayDir.x = d[0]; _rayDir.y = d[1]; _rayDir.z = d[2]
      _probeRay.origin = _rayOrigin
      _probeRay.dir = _rayDir
      const hit = this.game.world.castRay(
        _probeRay, PORTAL_WALL_CLEARANCE, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        TERRAIN_RAY_GROUPS, undefined, skip,
      )
      if (hit && hit.timeOfImpact < minDist) return false
    }
    return true
  }

  /** A ball of the portal's gas let go at its middle, drifting out of its face. */
  private burstPlasma(pose: PortalPose, slot: 0 | 1, from: number, to: number): void {
    const color = _tmpColor.copy(slot === 0 ? PORTAL_COLOR_A : PORTAL_COLOR_B).multiplyScalar(2.4)
    this.plasma.burst({
      at: _tmpSparkPos.set(pose.p[0] + pose.n[0] * 0.3, pose.p[1] + pose.n[1] * 0.3, pose.p[2] + pose.n[2] * 0.3),
      drift: _tmpSparkVel.set(pose.n[0] * 3, pose.n[1] * 3, pose.n[2] * 3),
      color, seconds: 0.6, from, to, strength: 0.7, light: 14, lightStrength: 1.3,
    })
  }

  private throwThread(vehicle: PortalVehicle, pose: PortalPose, slot: 0 | 1): void {
    const nosed = vehicle as PortalVehicle & Partial<Nosed>
    const from = noseWorld({ body: vehicle.body as unknown as Nosed['body'], noseLocal: nosed.noseLocal ? (out) => nosed.noseLocal!(out) : undefined }, _tmpSparkPos)
    const to = _tmpSparkVel.set(pose.p[0], pose.p[1], pose.p[2])
    if (from.distanceToSquared(to) < 9) return
    this.plasma.streak(from, to, _tmpColor.copy(slot === 0 ? PORTAL_COLOR_A : PORTAL_COLOR_B).multiplyScalar(2.4), 0.24, 0.42, 1)
  }

  private burstSparks(pose: PortalPose, slot: 0 | 1, count: number): void {
    const frame = orthonormalPortalFrame(pose.n, pose.up)
    _tmpColor.copy(slot === 0 ? PORTAL_COLOR_A : PORTAL_COLOR_B).multiplyScalar(1.8)
    this.sparks.clock.value = this.game.time
    for (let i = 0; i < count; i++) {
      this.serial = (this.serial + 0.6180339887498949) % 1
      const a = this.serial * Math.PI * 2
      const ca = Math.cos(a), sa = Math.sin(a)
      const rad = 2.8 + (i % 3) * 0.25
      _tmpSparkPos.set(
        pose.p[0] + (frame.right[0] * ca + frame.up[0] * sa) * rad,
        pose.p[1] + (frame.right[1] * ca + frame.up[1] * sa) * rad,
        pose.p[2] + (frame.right[2] * ca + frame.up[2] * sa) * rad,
      )
      const speed = 4 + (i % 5) * 1.4
      _tmpSparkVel.set(
        frame.n[0] * speed + (frame.right[0] * ca + frame.up[0] * sa) * 2.5,
        frame.n[1] * speed + (frame.right[1] * ca + frame.up[1] * sa) * 2.5,
        frame.n[2] * speed + (frame.right[2] * ca + frame.up[2] * sa) * 2.5,
      )
      this.sparks.emit(_tmpSparkPos, _tmpSparkVel, PORTAL_SPARK_SPEC, _tmpColor)
    }
  }
}
