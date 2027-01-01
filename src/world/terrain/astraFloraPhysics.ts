/**
 * Shared physics and spring-bend controller for the five Astra living biome floras (#710, #802):
 * Tropic, Mire, Desert, Fire, and Glacial.
 *
 * Reuses Mira's existing `SpringFlora` + `PlantChain` solver for every flexible, rosette, or
 * floating plant and streams low-friction upright Rapier colliders around the player for
 * massive timber trunks (Cathedral Fig, Sunvault, Araucaria, Frost Bristlecone), keeping
 * zero per-frame heap allocations, zero extra draw calls, zero extra sampled textures, and
 * zero post-reveal shader builds.
 */
import * as THREE from 'three/webgpu'
import { RAPIER } from '../../core/physics'
import { scenerySpringPhysics } from '../../../shared/previewParams'
import { chainShape, geometryPoints, plantChain, plantChainContact, plantChainReach, type ChainShape } from './plantChain'
import { barkDiscs, timberSteps, timberSite, type Timber } from './timber'
import type { HardShape } from './hardParts'
import { SpringFlora } from './springFlora'

const TRUNK_CELL = 32
const TRUNK_WAKE = 90
const TRUNK_WAKE_SQ = TRUNK_WAKE * TRUNK_WAKE
const TRUNK_HYSTERESIS_SQ = 12 * 12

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
  visit: (ox: number, oz: number, radius: number, core?: number) => void,
  driving = false,
): void {
  if (activeFloraPhysics.size === 0) return
  for (const flora of activeFloraPhysics) {
    flora.forEachSolidTrunkNear(x, z, queryRadius, visit, driving)
  }
}

export interface SolidTrunkSite {
  x: number
  y: number
  z: number
  timber?: Timber
  /** Horizontal reach including roots, for steering. */
  radius: number
  /** Drawn top above the root for species with a separate crown. */
  crownTop?: number
  /** Full vertical height (m) of the trunk above `y`. */
  height: number
  /** Optional live visibility gate: when false, trunk colliders and solid queries exclude this site (#1247). */
  visible?: () => boolean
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
  wood?: HardShape
  /** A compressible stem with a firm, planted heart. */
  bow?: boolean
  motion?: (lean?: { vx: number; vz: number }) => void
  shape: ChainShape
  /** Force sensor-chain soft yield + gentle brush drag (floating pads, lotuses, reeds, low rosettes). */
  soft?: boolean
  /** Optional bend angle clamp (radians) for soft floating/rosette plants. */
  softBend?: number
  /** Optional override for SpringFlora wake distance (m). */
  wake?: number
  /** Optional live visibility gate: when false, spring colliders and solid queries exclude this plant (#1247). */
  visible?: () => boolean
  /** Live root-pivot tilt updated in place by SpringFlora (identity at rest). */
  tilt: THREE.Quaternion
}

interface ActiveTrunk {
  colliders: RAPIER.Collider[]
  building?: Generator<RAPIER.Collider, void>
  wx: number
  wz: number
}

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
  private readonly pending: { i: number; wx: number; wz: number; distanceSq: number }[] = []
  private lastX = NaN
  private lastZ = NaN
  private visibilityKey?: () => number
  private lastVisKey = NaN
  private springs?: SpringFlora
  private springCount = 0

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

  private cellKey(cx: number, cz: number): number {
    const n = this.cellsPerSide
    return (((cz % n) + n) % n) * n + (((cx % n) + n) % n)
  }

  /** Replace all solid trunk sites and springy plant registrations for the current world. */
  setSites(
    worldSize: number,
    trunks: readonly SolidTrunkSite[],
    springPlants: readonly SpringPlantSite[],
    visibilityKey?: () => number,
  ): void {
    this.clear()
    this.worldSize = worldSize
    this.visibilityKey = visibilityKey
    this.lastVisKey = NaN
    // A woody plant still senses a brush and sways. Only the wood blocks the hull.
    const standing: SolidTrunkSite[] = []
    const woody = new Map<SpringPlantSite, number>()
    const sprung = scenerySpringPhysics.value > 0 && plantChainContact.value > 0
    for (const p of springPlants) {
      if (p.wood && (p.bow || p.wood.height * p.scale >= 2) && p.wood.struts.some(s => s.role === 'trunk')) {
        const site: SolidTrunkSite = timberSite(p, p.wood, p.girth, p.scale)
        // The approach still sees the full width. Only the inner fibres are
        // rigid. If springs are disabled keep the ordinary hard trunk instead.
        const core = p.bow && sprung ? 0.14 * p.girth : 0
        if (core && site.timber) site.timber.core = core
        // On short stems the crown itself reaches a visitor's car. Keep the
        // old berth for arrivals even when only the stem resists a driver.
        if (p.bow && site.height < 2) {
          const chain = plantChain(p.shape, p.girth, p.scale, p.yaw)
          site.radius = Math.max(site.radius, plantChainReach(chain, 2.2))
        }
        if (p.visible) site.visible = p.visible
        standing.push(site)
        woody.set(p, core)
      }
    }
    trunks = trunks.concat(standing)
    this.trunks = trunks
    this.cellsPerSide = Math.max(1, Math.round(worldSize / TRUNK_CELL))
    const half = worldSize * 0.5
    let maxR = 0
    for (let i = 0; i < trunks.length; i++) {
      const t = trunks[i]
      if (t.radius > maxR) maxR = t.radius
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
    if (!sprung) return

    const springs = new SpringFlora(this.world, worldSize)
    const onDirty = this.onTiltDirty
    for (let i = 0; i < springPlants.length; i++) {
      const s = springPlants[i]
      const chain = plantChain(s.shape, s.girth, s.scale, s.yaw)
      const core = woody.get(s)
      if (core !== undefined) {
        chain.soft = true
        chain.bend = Math.min(chain.bend, core ? 0.43 : 0.08)
      } else if (s.soft) {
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
        stem: core ? { core, points: s.wood!.struts.find(t => t.role === 'trunk')!.points } : undefined,
        chain,
        wake: s.wake ?? Math.min(48, s.radius + 16),
        visible: s.visible ?? (() => true),
        shapes: () => [],
        draw: (q, lean) => {
          s.motion?.(lean && (lean.x || lean.z) ? lean : undefined)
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

  // Recheck distance every 12 m. Make the nearest trunks first, even
  // when a car starts inside a stand. Continue draining while stationary.
  private wakeNext(world: RAPIER.World) {
    let budget = 6
    while (this.pending.length && budget > 0) {
      const { i, wx, wz } = this.pending[this.pending.length - 1]
      let tree = this.activeTrunks.get(i)
      if (!tree) {
        tree = { wx, wz, colliders: [], building: timberSteps(world, this.trunks[i], wx, wz) }
        this.activeTrunks.set(i, tree)
      }
      const step = tree.building!.next()
      if (step.done) {
        tree.building = undefined
        this.pending.pop()
      } else {
        tree.colliders.push(step.value)
        budget--
      }
    }
  }

  /** Stream low-friction solid trunks within 90 m of `(px, pz)`. */
  syncColliders(px: number, pz: number): void {
    const world = this.world
    if (!world || !this.trunks.length) return
    const visKey = this.visibilityKey ? this.visibilityKey() : NaN
    const visChanged = this.visibilityKey !== undefined && !Object.is(visKey, this.lastVisKey)
    if (!visChanged && !Number.isNaN(this.lastX)) {
      const dpx = px - this.lastX
      const dpz = pz - this.lastZ
      if (dpx * dpx + dpz * dpz < TRUNK_HYSTERESIS_SQ) return this.wakeNext(world)
    }
    this.pending.length = 0
    this.lastX = px
    this.lastZ = pz
    this.lastVisKey = visKey

    const size = this.worldSize
    const half = size * 0.5
    const invSize = size > 0 ? 1 / size : 0

    // 1. Prune active trunks outside the wake distance or hidden (e.g. submerged by rising lava, #1247).
    if (this.activeTrunks.size > 0) {
      for (const [i, existing] of this.activeTrunks) {
        const t = this.trunks[i]
        let dx = t.x - px
        let dz = t.z - pz
        if (size > 0) {
          if (dx > half || dx < -half) dx -= size * Math.round(dx * invSize)
          if (dz > half || dz < -half) dz -= size * Math.round(dz * invSize)
        }
        if (dx * dx + dz * dz > TRUNK_WAKE_SQ || (t.visible && !t.visible())) {
          for (const collider of existing.colliders) world.removeCollider(collider, true)
          this.activeTrunks.delete(i)
        }
      }
    }

    // 2. Wake solid trunks inside overlapping 32 m grid cells.
    const span = Math.ceil((TRUNK_WAKE + 8) / TRUNK_CELL)
    const cx = Math.floor((px + half) / TRUNK_CELL)
    const cz = Math.floor((pz + half) / TRUNK_CELL)
    const n = this.cellsPerSide
    const all = span * 2 + 1 >= n
    const visit = (bucket: readonly number[]) => {
      for (let b = 0; b < bucket.length; b++) {
        const i = bucket[b]
        const t = this.trunks[i]
        if (t.visible && !t.visible()) continue
        let dx = t.x - px
        let dz = t.z - pz
        if (size > 0) {
          if (dx > half || dx < -half) dx -= size * Math.round(dx * invSize)
          if (dz > half || dz < -half) dz -= size * Math.round(dz * invSize)
        }
        if (dx * dx + dz * dz > TRUNK_WAKE_SQ) continue
        const wx = px + dx
        const wz = pz + dz
        const existing = this.activeTrunks.get(i)
        if (existing) {
          if (Math.abs(existing.wx - wx) < 1e-5 && Math.abs(existing.wz - wz) < 1e-5) {
            if (existing.building) this.pending.push({ i, wx, wz, distanceSq: dx * dx + dz * dz })
            continue
          }
          for (const collider of existing.colliders) world.removeCollider(collider, true)
          this.activeTrunks.delete(i)
        }
        this.pending.push({ i, wx, wz, distanceSq: dx * dx + dz * dz })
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
    this.pending.sort((a, b) => b.distanceSq - a.distanceSq)
    this.wakeNext(world)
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
    visit: (ox: number, oz: number, radius: number, core?: number) => void,
    driving = false,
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
          if (t.visible && !t.visible()) continue
          const r = t.radius
          if (r <= 0) continue
          const reach = queryRadius + r
          let dx = t.x - x
          if (size > 0 && (dx > half || dx < -half)) dx -= size * Math.round(dx * invSize)
          if (dx > reach || dx < -reach) continue
          let dz = t.z - z
          if (size > 0 && (dz > half || dz < -half)) dz -= size * Math.round(dz * invSize)
          if (dz > reach || dz < -reach) continue
          if (dx * dx + dz * dz <= reach * reach) {
            if (!driving || !t.timber) {
              visit(x + dx, z + dz, r, !driving ? undefined : r)
              continue
            }
            for (const disc of barkDiscs(t.timber)) {
              const ox = dx + disc.x, oz = dz + disc.z
              if (ox * ox + oz * oz <= (queryRadius + disc.r) ** 2) visit(x + ox, z + oz, disc.r, disc.r)
            }
          }
        }
      }
    }
  }

  clear(): void {
    activeFloraPhysics.delete(this)
    if (this.world && this.activeTrunks.size > 0) {
      for (const existing of this.activeTrunks.values()) {
        for (const collider of existing.colliders) this.world.removeCollider(collider, true)
      }
    }
    this.pending.length = 0
    this.activeTrunks.clear()
    this.trunkCells.clear()
    this.trunks = []
    this.maxTrunkRadius = 0
    this.lastX = NaN
    this.lastZ = NaN
    this.visibilityKey = undefined
    this.lastVisKey = NaN
    this.springs?.dispose()
    this.springs = undefined
    this.springCount = 0
  }

  dispose(): void {
    this.clear()
  }
}
