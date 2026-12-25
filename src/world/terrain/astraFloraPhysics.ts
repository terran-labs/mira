/**
 * Shared physics and spring-bend controller for the five Astra living biome floras (#710, #802):
 * Tropic, Mire, Desert, Fire, and Glacial.
 *
 * Reuses Mira's existing `SpringFlora` + `PlantChain` solver for every flexible, rosette, or
 * floating plant and streams low-friction Rapier `Capsule` colliders around the player for
 * massive timber trunks (Cathedral Fig, Sunvault, Araucaria, Frost Bristlecone), keeping
 * zero per-frame heap allocations, zero extra draw calls, zero extra sampled textures, and
 * zero post-reveal shader builds.
 */
import * as THREE from 'three/webgpu'
import { RAPIER, TIMBER_GROUPS } from '../../core/physics'
import { scenerySpringPhysics } from '../../../shared/previewParams'
import { chainShape, geometryPoints, plantChain, plantChainContact, type ChainShape } from './plantChain'
import { SpringFlora } from './springFlora'
import type { HardShape } from './hardParts'
import { type HardCapsule, type RootFin, type TrunkPost, hardFootprint, rootFins, standContact, trunkCapsules, trunkPosts, vegetationContact } from './vegetationContact'

const TRUNK_CELL = 32
const TRUNK_WAKE = 65
const TRUNK_WAKE_SQ = TRUNK_WAKE * TRUNK_WAKE
const TRUNK_HYSTERESIS = 12
const TRUNK_HYSTERESIS_SQ = TRUNK_HYSTERESIS * TRUNK_HYSTERESIS
/**
 * Metres past a tree's root cage inside which its roots have colliders (issue 1011). A cage is up
 * to thirty roots of several fins each, so only the trees a vehicle can reach before the next sync carry theirs: the
 * sync runs again every TRUNK_HYSTERESIS metres, which leaves 18 m of warning at any speed.
 */
const ROOT_WAKE = 30

/** Live AstraFloraPhysics instances with solid trunk colliders, queried by bot steering (#710, #798). */
const activeFloraPhysics = new Set<AstraFloraPhysics>()

/**
 * Invoke `visit(ox, oz, radius)` for every active `#710` Astra solid trunk within
 * `queryRadius + radius` of `(x, z)`, passing its nearest wrapped periodic image `(ox, oz)`.
 * Zero allocations; no-op when no Astra biome with solid trunks is active.
 */
export function forEachAstraSolidTrunkNear(
  x: number,
  z: number,
  queryRadius: number,
  visit: (ox: number, oz: number, radius: number) => void,
): void {
  if (activeFloraPhysics.size === 0) return
  for (const flora of activeFloraPhysics) {
    flora.forEachSolidTrunkNear(x, z, queryRadius, visit)
  }
}

export interface SolidTrunkSite {
  x: number
  y: number
  z: number
  /** Capsule radius (m) matching the solid central trunk. */
  radius: number
  /** Full vertical height (m) of the trunk capsule above `y`. */
  height: number
  /**
   * The trunk and roots as its generator draws them, and how this one is planted (issue 1011).
   * With it, the colliders follow the drawn trunk and every root; `radius` and `height` are then
   * only the fallback for a shape with no trunk recorded.
   */
  hard?: { shape: HardShape; girth: number; scale: number; yaw: number }
}

export interface SpringPlantSite {
  x: number
  y: number
  z: number
  yaw: number
  girth: number
  scale: number
  /** Horizontal reach / wake bounding radius (m). */
  radius: number
  shape: ChainShape
  /** Force sensor-chain soft yield + gentle brush drag (floating pads, lotuses, reeds, low rosettes). */
  soft?: boolean
  /** Optional bend angle clamp (radians) for soft floating/rosette plants. */
  softBend?: number
  /** Optional override for SpringFlora wake distance (m). */
  wake?: number
  /**
   * The trunks, stems and roots its generator draws (issue 1011). With it, a plant that is solid and
   * taller than a vehicle stands on capsules along its trunk and never folds; any other keeps its chain.
   */
  hard?: HardShape
  /** Live root-pivot tilt updated in place by SpringFlora (identity at rest). */
  tilt: THREE.Quaternion
}

interface ActiveTrunk {
  /** The trunk and its stems. */
  colliders: RAPIER.Collider[]
  /** Its roots, while a vehicle is within ROOT_WAKE of its cage. */
  roots: RAPIER.Collider[] | null
  wx: number
  wz: number
}

const _axis = new THREE.Vector3()
const _capQ = new THREE.Quaternion()

const cachedShapes = new Map<string, ChainShape>()

/** Build once and cache a `ChainShape` for an Astra species geometry. */
export function cachedAstraChainShape(key: string, geometry: THREE.BufferGeometry): ChainShape {
  let shape = cachedShapes.get(key)
  if (!shape) {
    const { position, top } = geometryPoints(geometry)
    shape = chainShape(position, top)
    cachedShapes.set(key, shape)
  }
  return shape
}

const _pos = new THREE.Vector3()
const _scl = new THREE.Vector3()
const _up = new THREE.Vector3(0, 1, 0)
const _yawQ = new THREE.Quaternion()
const _rotQ = new THREE.Quaternion()

/**
 * Compose an instance matrix at `(x, y, z)` with `yaw`, scale `(sx, sy, sz)`, and optional
 * root-pivot spring tilt quaternion `tilt` without heap allocations.
 */
export function composeTiltedMatrix(
  out: THREE.Matrix4,
  x: number,
  y: number,
  z: number,
  yaw: number,
  sx: number,
  sy: number,
  sz: number,
  tilt?: THREE.Quaternion,
): THREE.Matrix4 {
  _yawQ.setFromAxisAngle(_up, yaw)
  if (tilt && (tilt.w < 0.9999995 || tilt.x !== 0 || tilt.z !== 0)) {
    _rotQ.copy(tilt).multiply(_yawQ)
  } else {
    _rotQ.copy(_yawQ)
  }
  return out.compose(_pos.set(x, y, z), _rotQ, _scl.set(sx, sy, sz))
}

export class AstraFloraPhysics {
  private trunks: readonly SolidTrunkSite[] = []
  private readonly trunkCells = new Map<number, number[]>()
  private readonly activeTrunks = new Map<number, ActiveTrunk>()
  private cellsPerSide = 1
  private maxTrunkRadius = 0
  /** What a bot steers round, by trunk: the root cage's reach where it has one, else the trunk. */
  private footprints = new Float32Array(0)
  private lastX = NaN
  private lastZ = NaN
  private springs?: SpringFlora
  private springCount = 0
  private standing = 0

  constructor(
    private readonly world: RAPIER.World | undefined,
    private worldSize: number,
    private readonly onTiltDirty?: () => void,
  ) {}

  get floraSprings(): SpringFlora | undefined {
    return this.springs
  }

  get solidTrunkCount(): number {
    return this.trunks.length
  }

  get activeTrunkColliderCount(): number {
    return this.activeTrunks.size
  }

  get springPlantCount(): number {
    return this.springCount
  }

  /** How many of its spring plants stand (solid, taller than a vehicle) instead of folding. */
  get standingPlantCount(): number {
    return this.standing
  }

  private cellKey(cx: number, cz: number): number {
    const n = this.cellsPerSide
    return (((cz % n) + n) % n) * n + (((cx % n) + n) % n)
  }

  /** Replace all solid trunk sites and springy plant registrations for the current world. */
  setSites(
    worldSize: number,
    trunks: readonly SolidTrunkSite[],
    springPlants: readonly SpringPlantSite[],
  ): void {
    this.clear()
    this.worldSize = worldSize
    this.trunks = trunks
    this.cellsPerSide = Math.max(1, Math.round(worldSize / TRUNK_CELL))
    const half = worldSize * 0.5
    let maxR = 0
    this.footprints = new Float32Array(trunks.length)
    for (let i = 0; i < trunks.length; i++) {
      const t = trunks[i]
      const foot = t.hard ? Math.max(t.radius, hardFootprint(t.hard.shape, t.hard.girth, t.hard.scale, true)) : t.radius
      this.footprints[i] = foot
      if (foot > maxR) maxR = foot
      const key = this.cellKey(Math.floor((t.x + half) / TRUNK_CELL), Math.floor((t.z + half) / TRUNK_CELL))
      let bucket = this.trunkCells.get(key)
      if (!bucket) this.trunkCells.set(key, (bucket = []))
      bucket.push(i)
    }
    this.maxTrunkRadius = maxR
    if (trunks.length > 0) activeFloraPhysics.add(this)
    this.lastX = NaN
    this.lastZ = NaN

    if (!this.world || !springPlants.length) return
    if (scenerySpringPhysics.value <= 0 || plantChainContact.value <= 0) return

    const springs = new SpringFlora(this.world, worldSize)
    const onDirty = this.onTiltDirty
    for (let i = 0; i < springPlants.length; i++) {
      const s = springPlants[i]
      const chain = plantChain(s.shape, s.girth, s.scale, s.yaw)
      // Thickness and height decide, never the kind (vegetationContact.ts).
      const contact = s.hard && !s.soft ? vegetationContact(s.hard, s.girth, s.scale) : undefined
      const stand = contact?.cls === 'standing' ? standContact(s.hard!, s.girth, s.scale, s.yaw, contact) : undefined
      if (stand) this.standing++
      if (s.soft) {
        chain.soft = true
        if (s.softBend !== undefined) chain.bend = s.softBend
        else chain.bend = Math.max(chain.bend, 0.55)
      }
      springs.register({
        x: s.x,
        y: s.y,
        z: s.z,
        yaw: s.yaw,
        radius: s.radius,
        chain,
        stand,
        wake: s.wake ?? Math.min(48, s.radius + 16),
        visible: () => true,
        shapes: () => [],
        draw: (q) => {
          const prev = s.tilt
          if (
            Math.abs(q.x - prev.x) > 1e-5 ||
            Math.abs(q.y - prev.y) > 1e-5 ||
            Math.abs(q.z - prev.z) > 1e-5 ||
            Math.abs(q.w - prev.w) > 1e-5
          ) {
            prev.copy(q)
            onDirty?.()
          }
        },
      })
    }
    this.springs = springs
    this.springCount = springPlants.length
  }

  /** Stream low-friction solid trunk capsules within 65 m of `(px, pz)`. */
  syncColliders(px: number, pz: number): void {
    const world = this.world
    if (!world || !this.trunks.length) return
    if (!Number.isNaN(this.lastX)) {
      const dpx = px - this.lastX
      const dpz = pz - this.lastZ
      if (dpx * dpx + dpz * dpz < TRUNK_HYSTERESIS_SQ) return
    }
    this.lastX = px
    this.lastZ = pz

    const size = this.worldSize
    const half = size * 0.5
    const invSize = size > 0 ? 1 / size : 0

    // 1. Prune active trunk capsules outside 65 m.
    if (this.activeTrunks.size > 0) {
      for (const [i, existing] of this.activeTrunks) {
        const t = this.trunks[i]
        let dx = t.x - px
        let dz = t.z - pz
        if (size > 0) {
          if (dx > half || dx < -half) dx -= size * Math.round(dx * invSize)
          if (dz > half || dz < -half) dz -= size * Math.round(dz * invSize)
        }
        if (dx * dx + dz * dz > TRUNK_WAKE_SQ) {
          this.drop(world, existing)
          this.activeTrunks.delete(i)
        }
      }
    }

    // 2. Wake solid trunk capsules inside overlapping 32 m grid cells.
    const span = Math.ceil((TRUNK_WAKE + 8) / TRUNK_CELL)
    const cx = Math.floor((px + half) / TRUNK_CELL)
    const cz = Math.floor((pz + half) / TRUNK_CELL)
    const n = this.cellsPerSide
    const all = span * 2 + 1 >= n
    const visit = (bucket: readonly number[]) => {
      for (let b = 0; b < bucket.length; b++) {
        const i = bucket[b]
        const t = this.trunks[i]
        let dx = t.x - px
        let dz = t.z - pz
        if (size > 0) {
          if (dx > half || dx < -half) dx -= size * Math.round(dx * invSize)
          if (dz > half || dz < -half) dz -= size * Math.round(dz * invSize)
        }
        if (dx * dx + dz * dz > TRUNK_WAKE_SQ) continue
        const wx = px + dx
        const wz = pz + dz
        let existing = this.activeTrunks.get(i)
        if (existing && (existing.wx !== wx || existing.wz !== wz)) {
          this.drop(world, existing)
          this.activeTrunks.delete(i)
          existing = undefined
        }
        const hard = t.hard
        if (!existing) {
          const colliders: RAPIER.Collider[] = []
          if (hard) {
            for (const c of trunkCapsules(hard.shape, hard.girth, hard.scale, hard.yaw)) colliders.push(this.capsule(world, c, wx, t.y, wz))
            for (const p of trunkPosts(hard.shape, hard.girth, hard.scale, hard.yaw)) colliders.push(this.post(world, p, wx, t.y, wz))
          }
          if (!colliders.length) {
            const halfH = Math.max(0.15, (t.height - t.radius * 2) * 0.5)
            colliders.push(world.createCollider(RAPIER.ColliderDesc.capsule(halfH, t.radius)
              .setTranslation(wx, t.y + halfH + t.radius, wz)
              .setCollisionGroups(TIMBER_GROUPS)
              .setFriction(0.15)
              .setRestitution(0.15)))
          }
          existing = { colliders, roots: null, wx, wz }
          this.activeTrunks.set(i, existing)
        }
        if (!hard) continue
        // Roots only for the trees a vehicle can reach before the next sync.
        const rootWake = ROOT_WAKE + this.footprints[i]
        const near = dx * dx + dz * dz <= rootWake * rootWake
        if (near && !existing.roots) {
          existing.roots = rootFins(hard.shape, hard.girth, hard.scale, hard.yaw)
            .map(f => this.fin(world, f, wx, t.y, wz))
        } else if (!near && existing.roots) {
          for (const c of existing.roots) world.removeCollider(c, true)
          existing.roots = null
        }
      }
    }
    if (all) {
      for (const bucket of this.trunkCells.values()) visit(bucket)
    } else {
      for (let gz = -span; gz <= span; gz++) {
        for (let gx = -span; gx <= span; gx++) {
          const bucket = this.trunkCells.get(this.cellKey(cx + gx, cz + gz))
          if (bucket) visit(bucket)
        }
      }
    }
  }

  /** One recorded capsule of a tree rooted at (wx, y, wz), as a static low-friction collider. */
  private capsule(world: RAPIER.World, c: HardCapsule, wx: number, y: number, wz: number): RAPIER.Collider {
    _capQ.setFromUnitVectors(_up, _axis.set(c.ax, c.ay, c.az))
    return world.createCollider(RAPIER.ColliderDesc.capsule(c.halfHeight, c.radius)
      .setTranslation(wx + c.x, y + c.y, wz + c.z)
      .setRotation(_capQ)
      // Timber: a wall to a hull, never ground to a wheel (physics.ts).
      .setCollisionGroups(TIMBER_GROUPS)
      // Slippery, as the trunks were: a hull against a trunk slides round it and backs off it freely.
      .setFriction(0.15)
      .setRestitution(0.15))
  }

  /** One upright post of a tree rooted at (wx, y, wz): its trunk as high as a vehicle reaches. */
  private post(world: RAPIER.World, p: TrunkPost, wx: number, y: number, wz: number): RAPIER.Collider {
    return world.createCollider(RAPIER.ColliderDesc.cylinder(p.halfHeight, p.radius)
      .setTranslation(wx + p.x, y + p.y, wz + p.z)
      .setCollisionGroups(TIMBER_GROUPS)
      .setFriction(0.15)
      .setRestitution(0.15))
  }

  /** One root fin of a tree rooted at (wx, y, wz): an upright slab, timber and slippery as its trunk is. */
  private fin(world: RAPIER.World, f: RootFin, wx: number, y: number, wz: number): RAPIER.Collider {
    return world.createCollider(RAPIER.ColliderDesc.cuboid(f.halfLength, f.halfHeight, f.halfWidth)
      .setTranslation(wx + f.x, y + f.y, wz + f.z)
      .setRotation(_capQ.setFromAxisAngle(_up, f.yaw))
      .setCollisionGroups(TIMBER_GROUPS)
      .setFriction(0.15)
      .setRestitution(0.15))
  }

  private drop(world: RAPIER.World, trunk: ActiveTrunk): void {
    for (const c of trunk.colliders) world.removeCollider(c, true)
    if (trunk.roots) for (const c of trunk.roots) world.removeCollider(c, true)
    trunk.roots = null
  }

  /** How many colliders its streamed trees hold now, trunks and roots: for the cost report. */
  get activeColliderCount(): number {
    let n = 0
    for (const t of this.activeTrunks.values()) n += t.colliders.length + (t.roots?.length ?? 0)
    return n
  }

  /** Step jointed SpringFlora physics for the player and all nearby vehicles. */
  stepSprings(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[]): void {
    this.springs?.step(body, dt, extraBodies)
  }

  /** Query nearby solid trunks in this biome's 32 m toroidal grid. Zero allocations. */
  forEachSolidTrunkNear(
    x: number,
    z: number,
    queryRadius: number,
    visit: (ox: number, oz: number, radius: number) => void,
  ): void {
    const trunks = this.trunks
    if (trunks.length === 0) return
    const size = this.worldSize
    const half = size * 0.5
    const invSize = size > 0 ? 1 / size : 0
    const n = this.cellsPerSide
    const pad = queryRadius + this.maxTrunkRadius
    let minIx = Math.floor((x - pad + half) / TRUNK_CELL)
    let maxIx = Math.floor((x + pad + half) / TRUNK_CELL)
    let minIz = Math.floor((z - pad + half) / TRUNK_CELL)
    let maxIz = Math.floor((z + pad + half) / TRUNK_CELL)
    if (maxIx - minIx >= n) { minIx = 0; maxIx = n - 1 }
    if (maxIz - minIz >= n) { minIz = 0; maxIz = n - 1 }
    for (let gz = minIz; gz <= maxIz; gz++) {
      for (let gx = minIx; gx <= maxIx; gx++) {
        const bucket = this.trunkCells.get(this.cellKey(gx, gz))
        if (!bucket) continue
        for (let b = 0; b < bucket.length; b++) {
          const t = trunks[bucket[b]]
          const r = this.footprints[bucket[b]]
          if (r <= 0) continue
          const reach = queryRadius + r
          let dx = t.x - x
          if (size > 0 && (dx > half || dx < -half)) dx -= size * Math.round(dx * invSize)
          if (dx > reach || dx < -reach) continue
          let dz = t.z - z
          if (size > 0 && (dz > half || dz < -half)) dz -= size * Math.round(dz * invSize)
          if (dz > reach || dz < -reach) continue
          if (dx * dx + dz * dz <= reach * reach) {
            visit(x + dx, z + dz, r)
          }
        }
      }
    }
  }

  clear(): void {
    activeFloraPhysics.delete(this)
    if (this.world && this.activeTrunks.size > 0) {
      for (const existing of this.activeTrunks.values()) this.drop(this.world, existing)
    }
    this.activeTrunks.clear()
    this.trunkCells.clear()
    this.trunks = []
    this.footprints = new Float32Array(0)
    this.maxTrunkRadius = 0
    this.lastX = NaN
    this.lastZ = NaN
    this.springs?.dispose()
    this.springs = undefined
    this.springCount = 0
    this.standing = 0
  }

  dispose(): void {
    this.clear()
  }
}
