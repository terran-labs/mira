import { type BufferGeometry, type Camera, Group, type Scene } from 'three/webgpu'
import { nearestImage, wrapDistance } from '../../../../shared/wrap'
import { effectiveFarObjectCap } from '../../../core/captureLimits'
import type { System } from '../../../core/Game'
import { groups, GROUP_ALL, GROUP_TERRAIN, RAPIER } from '../../../core/physics'
import { qualityBudget } from '../../../core/quality'
import { markStaticCurveTree } from '../../curve'
import { freezeMatrix } from '../../staticMatrix'
import type { TerrainStaticObstacle } from '../../Terrain'
import type { RockShell } from '../graniteBoulders/rockShell'
import { flake, layScree, screeRadius, type Scree } from './scree'
import { type Bounds, ObsidianDraw, packObsidian } from './draw'
import type { GlassSources } from './ember'
import { length2D } from '../noise'
import { type GroundTiles, sameValue } from '../groundTiles'
import type { LavaRiverPoint } from '../lava'
import { glassFalls, glassSill } from './falls'
import { bladeGeometry, bladeGeometrySteps } from './geometry'
import { obsidianObstacles, sillBounds } from './obstacles'
import { clusterShardSteps, type BladeCluster, type Ground, type Shard } from './shape'
import { capCollider, capGeometry, distantCap, type Shelf, shelfProfile } from './shelf'

interface Site extends Bounds {
  plan: BladeCluster | Shelf | Scree | { p: LavaRiverPoint; q: LavaRiverPoint; width: number }
  shelf: boolean
  solids: RAPIER.Collider[]
  dx: number
  dz: number
}

/** Keep the hull near its local origin so a flake a kilometre from the
 * origin gets the same precision as one at the centre of the world. */
export function shardCollider(shard: Shard, x: number, z: number) {
  const vertices = new Float32Array(shard.points.length * 3)
  for (let i = 0; i < shard.points.length; i++) {
    const p = shard.points[i]
    vertices[3 * i] = p.x - x
    vertices[3 * i + 1] = p.y
    vertices[3 * i + 2] = p.z - z
  }
  // The clipped faces already describe the closed convex solid. Give
  // Rapier those triangles so it need not rediscover each face.
  const triangles: number[] = []
  for (const { loop } of shard.faces) {
    for (let j = 2; j < loop.length; j++) triangles.push(loop[0], loop[j - 1], loop[j])
  }
  const hull = RAPIER.ColliderDesc.convexMesh(vertices, Uint32Array.from(triangles)) ?? RAPIER.ColliderDesc.convexHull(vertices)
  if (!hull) throw new Error('Cannot make convex obsidian shard')
  return hull.setTranslation(x, 0, z).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(0.85)
}

export class ObsidianField implements System {
  readonly group = new Group()
  private draw?: ObsidianDraw
  private sites: Site[] = []
  private loose: Site[] = []
  private obstaclesList: TerrainStaticObstacle[] = []
  private size = 0
  private reach = Infinity
  private moverCoords = new Float64Array(0)

  constructor(scene: Scene, private readonly world: RAPIER.World, private readonly camera: Camera) {
    this.group.name = 'Obsidian'
    freezeMatrix(this.group)
    scene.add(this.group)
  }

  get active() { return this.sites.length + this.loose.length > 0 }
  get stats() { return this.draw?.stats }
  obstacles(): readonly TerrainStaticObstacle[] { return this.obstaclesList }

  /** Time spent preparing this field, excluding the frames between slices. */
  readonly buildStats = { ms: 0, maxStep: 0, steps: 0 };

  *rebuildSteps(clusters: readonly BladeCluster[], shelves: readonly Shelf[], heightAt: Ground, size: number,
    heat?: GlassSources, changed?: GroundTiles | null) {
    const time = this.buildStats
    time.ms = time.maxStep = time.steps = 0
    const steps = this.prepare(clusters, shelves, heightAt, size, heat, changed)
    try {
      for (;;) {
        const start = performance.now()
        const done = steps.next().done
        const ms = performance.now() - start
        time.steps++
        time.ms += ms
        time.maxStep = Math.max(time.maxStep, ms)
        if (done) break
        yield
      }
    } finally {
      steps.return()
    }
  }

  private *prepare(clusters: readonly BladeCluster[], shelves: readonly Shelf[], heightAt: Ground, size: number,
    heat?: GlassSources, changed?: GroundTiles | null) {
    const sites: Site[] = [], shapes: BufferGeometry[][] = [], contacts: RAPIER.ColliderDesc[][] = []
    const reuse = changed && size === this.size ? this.draw : undefined
    // A build can filter either list, so match plans by position instead
    // of index. Retain the actual site, including its current world image.
    const before = new Map<string, Site>()
    const key = (x: number, z: number, loose: boolean) => (loose ? '/' : '') + x + '/' + z
    if (reuse) for (const site of [...this.sites, ...this.loose]) before.set(key(site.x, site.z, !!site.loose), site)
    const keep = (x: number, z: number, plan: Site['plan']) => {
      if (!reuse) return false
      const old = before.get(key(x, z, 'chips' in plan))
      if (!old || changed!.touches(x, z, old.radius) || !sameValue(old.plan, plan)) return false
      sites.push(old)
      shapes.push([])
      contacts.push([])
      return true
    }
    for (const c of clusters) {
      if (!c.blades.length || keep(c.x, c.z, c)) continue
      const shards = yield* clusterShardSteps(c, heightAt)
      yield
      const height = Math.max(...c.blades.map(b => b.height))
      let topY = -Infinity, bottom = Infinity
      const hulls: RAPIER.ColliderDesc[] = []
      for (const shard of shards) {
        if (hulls.length && hulls.length % 12 === 0) yield
        hulls.push(shardCollider(shard, c.x, c.z))
        for (const p of shard.points) {
          topY = Math.max(topY, p.y)
          bottom = Math.min(bottom, p.y)
        }
      }
      sites.push({ plan: c, x: c.x, z: c.z, radius: c.radius, topY, bottom, shelf: false, dx: 0, dz: 0, solids: [] })
      contacts.push(hulls)
      yield
      const near = yield* bladeGeometrySteps(shards)
      yield
      const mid = yield* bladeGeometrySteps(shards.filter(p => p.height > height * 0.055), false)
      yield
      const far = yield* bladeGeometrySteps(shards.filter(p => p.height > height * 0.18), false)
      shapes.push([near, mid, far])
      yield
    }
    for (const s of shelves) {
      if (keep(s.x, s.z, s)) continue
      const cap = shelfProfile(s, heightAt, heat?.cell)
      sites.push({ plan: s, x: s.x, z: s.z, radius: length2D(s.width / 2 + 6, s.length + 3),
        topY: s.ground + s.rise, bottom: s.ground - 2, shelf: true, dx: 0, dz: 0, solids: [] })
      contacts.push([capCollider(cap)])
      shapes.push([capGeometry([s], heightAt, cap), capGeometry([s], heightAt, distantCap(cap))])
      yield
    }

    if (heat) for (const [i, river] of heat.lava.rivers.entries()) {
      if (!river.glassLips?.length) continue
      for (const lip of river.glassLips) {
        const p = river.points[lip], q = river.points[lip + 1]
        if (!p || !q) continue
        const plan = { p, q, width: river.width }
        if (keep(p.x, p.z, plan)) continue
        const [fall] = glassFalls({ heightAt }, { ...river, glassLips: [lip] }, heat.sea, heat.rivers?.[i])
        if (!fall) continue
        const shards = glassSill(fall)
        const bounds = sillBounds(fall.p, fall.q, river.width)
        const { x, z } = bounds
        sites.push({ ...bounds, plan, fall, bottom: shards[0].foot, shelf: false, dx: 0, dz: 0, solids: [] })
        contacts.push(shards.map(shard => shardCollider(shard, x, z)))
        shapes.push([bladeGeometry(shards), bladeGeometry(shards, false)])
        yield
      }
    }

    // Loose chips share the opaque glass buffer but stay out of the
    // per-body collision and obstacle queries.
    const solidCount = sites.length
    if (heat?.scree) {
      const { data, banks } = heat.scree
      for (const patch of yield* layScree(data, heightAt, banks, heat.sea)) {
        const { x, z, chips } = patch
        if (keep(x, z, patch)) continue
        const shards = chips.map(c => flake(c, heightAt))
        let bottom = Infinity, topY = -Infinity
        for (const shard of shards) {
          bottom = Math.min(bottom, shard.foot - 2)
          topY = Math.max(topY, shard.foot + 2)
        }
        sites.push({ plan: patch, x, z, radius: screeRadius, bottom, topY,
          loose: true, shelf: false, dx: 0, dz: 0, solids: [] })
        contacts.push([])
        shapes.push([yield* bladeGeometrySteps(shards, false)])
        yield
      }
    }
    if (reuse && solidCount === this.sites.length && sites.length === solidCount + this.loose.length
      && sites.every((s, i) => s === (i < solidCount ? this.sites[i] : this.loose[i - solidCount]))) return
    const packed = sites.length ? yield* packObsidian(shapes, sites, size, heat) : undefined
    const fresh = sites.filter((_, i) => contacts[i].length)
    // Keep the previous terrain solid until its successor is complete.
    // A cancelled entry must leave no colliders in the physics world.
    // Build the materials separately from enabling all the new hulls.
    const staged = packed && !reuse ? new ObsidianDraw(sites, packed) : undefined
    let installed = false
    try {
      if (staged) yield
      for (let i = 0; i < sites.length; i++) {
        if (!contacts[i].length) continue
        const solids = sites[i].solids
        for (const desc of contacts[i]) {
          solids.push(this.world.createCollider(desc.setEnabled(false)))
          if (solids.length % 16 === 0) yield
        }
        yield
      }
      // Commit the local edits together. No previous collider or
      // visible range is touched if a newer stroke cancels these steps.
      const next = reuse && packed ? reuse.revise(sites, packed) : staged
      const attach = next !== this.draw
      if (attach) this.draw?.dispose()
      const live = new Set(sites)
      this.removeSolids(this.sites.filter(site => !live.has(site)))
      this.sites = sites.slice(0, solidCount)
      this.loose = sites.slice(solidCount)
      installed = true
      this.size = size
      this.obstaclesList = obsidianObstacles(clusters, shelves, heat?.lava.rivers)
      this.draw = next
      for (const site of fresh) for (const collider of site.solids) collider.setEnabled(true)
      if (next) {
        if (attach) {
          this.group.add(...next.meshes)
          markStaticCurveTree(this.group)
        }
        this.update(0)
      }
    } finally {
      if (!installed) {
        staged?.dispose()
        this.removeSolids(fresh)
      }
    }
  }

  setDrawDistance(metres: number) {
    this.reach = effectiveFarObjectCap(3000, metres)
  }

  update(dt = 0) {
    this.draw?.update(this.camera, this.size, Math.min(this.reach, qualityBudget().drawDistance), dt)
  }

  *precompileMeshes() {
    if (this.draw) yield* this.draw.meshes
  }

  precompileQualityMeshes() { return this.precompileMeshes() }

  /** Stand each fixed group in its nearest tile. A remote mover near the
   * seam may need the opposite tile while the player is far inland. */
  syncColliders(px: number, pz: number, others?: readonly RAPIER.RigidBody[]) {
    if (!this.active || !Number.isFinite(px + pz)) return
    let n = 0
    if (others) {
      if (this.moverCoords.length < 2 * others.length) this.moverCoords = new Float64Array(2 * others.length)
      for (const body of others) {
        if (!body.isValid()) continue
        const p = body.translation()
        this.moverCoords[n++] = p.x
        this.moverCoords[n++] = p.z
      }
    }
    for (const s of this.sites) {
      let x = nearestImage(s.x, px, this.size), z = nearestImage(s.z, pz, this.size)
      const reach = s.radius + 110
      if (n && (x - px) ** 2 + (z - pz) ** 2 > reach * reach) {
        for (let i = 0; i < n; i += 2) {
          const u = this.moverCoords[i], v = this.moverCoords[i + 1]
          const ax = nearestImage(s.x, u, this.size), az = nearestImage(s.z, v, this.size)
          if ((ax - u) ** 2 + (az - v) ** 2 > reach * reach) continue
          x = ax
          z = az
          break
        }
      }
      if (x === s.x + s.dx && z === s.z + s.dz) continue
      s.dx = x - s.x
      s.dz = z - s.z
      const position = { x: s.shelf ? s.dx : x, y: 0, z: s.shelf ? s.dz : z }
      for (const collider of s.solids) collider.setTranslation(position)
    }
  }

  /** A save may be read before the colliders have wrapped to its tile.
   * Query their current image at the corresponding local coordinates. */
  rocksNear(x: number, z: number, reach: number): RockShell[] {
    const out: RockShell[] = []
    for (const s of this.sites) {
      if (wrapDistance(x, z, s.x, s.z, this.size) > reach + s.radius) continue
      const dx = s.x - nearestImage(s.x, x, this.size), dz = s.z - nearestImage(s.z, z, this.size)
      const topAt = (u: number, v: number) => {
        const ray = new RAPIER.Ray({ x: u + dx + s.dx, y: s.topY + 2, z: v + dz + s.dz }, { x: 0, y: -1, z: 0 })
        let top = -Infinity
        for (const collider of s.solids) {
          const hit = collider.castRay(ray, s.topY + 4 - s.bottom, true)
          if (hit >= 0) top = Math.max(top, ray.origin.y - hit)
        }
        return top
      }
      out.push({ x: s.x, z: s.z, topAt, holds: (u, y, v) => {
        if (s.shelf) return y >= s.bottom && y < topAt(u, v)
        const p = { x: u + dx + s.dx, y, z: v + dz + s.dz }
        return s.solids.some(c => c.containsPoint(p))
      } })
    }
    return out
  }

  private removeSolids(sites: Site[]) {
    for (const site of sites) for (const collider of site.solids) {
      if (collider.isValid()) this.world.removeCollider(collider, false)
    }
  }

  private clear() {
    this.draw?.dispose()
    this.draw = undefined
    this.removeSolids(this.sites)
    this.obstaclesList = []
    this.sites = []
    this.loose = []
  }

  dispose() {
    this.clear()
    this.group.removeFromParent()
  }
}
