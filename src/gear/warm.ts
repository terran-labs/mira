/**
 * No hitch on the first shot.
 *
 * The renderer builds a material's shader and pipeline the first time something using it is
 * drawn. For gear that used to be the moment a player first fired, or first saw a bot fire:
 * a stall of tens of milliseconds in the middle of play, once for each gear item and again
 * for every bot, because each bot's gear had its own copies of the materials.
 *
 * Two helpers fix that:
 *
 * - `sharedLook` gives every user of a gear item in one game the same materials and
 *   geometry, so a bot's Bungee costs nothing the player's has not already paid for.
 * - `warmGear` draws the gear's geometry and material pairs and exposes its empty batches
 *   during lobby and covered quality preparation.
 *
 * Measured by tests/gear/browser-gear-hitch.mjs.
 */
import * as THREE from 'three/webgpu'
import type { CoveredWarm, Game, System } from '../core/Game'
import { retire } from '../core/retire'
import { coverPose } from '../core/coveredFleet'
import { holdWaterHalves, mayHaveWaterSplit } from '../world/water/sideOfSurface'

/** Proxies sit at the camera, this small: inside the near plane, so nothing is rasterised. */
const SCALE = 1e-3

export type WarmPair = readonly [THREE.BufferGeometry, THREE.Material]
type WarmBatches = () => Iterable<THREE.Mesh>

interface ExposedBatch {
  mesh: THREE.Mesh
  visible: boolean
  drawStart: number
  drawCount: number
  instanced: THREE.InstancedBufferGeometry | null
  empty: boolean
  emptyMeshes: THREE.InstancedMesh[] | null
  hiddenChildren: THREE.Object3D[] | null
}

/** Submit the live buffer layout even when its pool is empty. Only draw metadata changes. */
function exposeBatch(mesh: THREE.Mesh, out: ExposedBatch[]): void {
  const visible = mesh.visible
  const geometry = mesh.geometry
  const { start, count } = geometry.drawRange
  const instanced = geometry instanceof THREE.InstancedBufferGeometry ? geometry : null
  const empty = instanced?.instanceCount === 0
  const water = mayHaveWaterSplit()
  // InstancedMesh controls its own native instance count. The two water halves
  // can share their entire geometry and instance matrix but each has its own count.
  let emptyMeshes: THREE.InstancedMesh[] | null = null
  const exposeInstance = (object: THREE.Object3D) => {
    if (object instanceof THREE.InstancedMesh && object.count === 0 && object.instanceMatrix.count > 0) {
      (emptyMeshes ??= []).push(object)
      object.count = 1
    }
  }
  let hiddenChildren: THREE.Object3D[] | null = null
  for (const child of mesh.children) {
    if (!water || !child.userData.splitAcrossWater) continue
    exposeInstance(child)
    if (!child.visible) {
      (hiddenChildren ??= []).push(child)
      child.visible = true
    }
  }
  // Some registrations include the far half itself. Its fragment weight is
  // zero on a lava world, including when gear preparation runs on the first live frame.
  mesh.visible = water || !(mesh.userData.splitAcrossWater && mesh.parent?.userData.splitAcrossWater)
  if (count === 0) geometry.setDrawRange(0, 3)
  if (instanced && empty) instanced.instanceCount = 1
  if (mesh.visible) exposeInstance(mesh)
  out.push({ mesh, visible, drawStart: start, drawCount: count, instanced, empty, emptyMeshes, hiddenChildren })
}

function restoreExposed(records: ExposedBatch[]): void {
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i]
    r.mesh.visible = r.visible
    if (r.emptyMeshes) for (const mesh of r.emptyMeshes) mesh.count = 0
    if (r.hiddenChildren) for (const child of r.hiddenChildren) child.visible = false
    if (r.drawCount === 0) r.mesh.geometry.setDrawRange(r.drawStart, r.drawCount)
    if (r.instanced && r.empty) r.instanced.instanceCount = 0
  }
  records.length = 0
}

interface GearLook {
  group: THREE.Group
  batches?: WarmBatches
  variant?: () => number
}

class GearWarm implements System {
  readonly warmInLobby = true
  readonly looks = new Set<GearLook>()
  left = 0
  stats = { armed: 0, frames: 0 }

  constructor(private readonly game: Game) {}

  add(pairs: readonly WarmPair[], batches?: WarmBatches): GearLook {
    const group = new THREE.Group()
    group.scale.setScalar(SCALE)
    for (const [geometry, material] of pairs) {
      const mesh = new THREE.Mesh(geometry, material)
      mesh.frustumCulled = false
      group.add(mesh)
    }
    const look = { group, batches }
    this.looks.add(look)
    this.left = 1
    this.stats.armed++
    return look
  }

  // The real gear layouts exist in the scene only during this synchronous covered draw.
  private draw(looks: Iterable<GearLook>, draw: (parts: THREE.Object3D[]) => void): void {
    const attached: THREE.Group[] = []
    const exposed: ExposedBatch[] = []
    holdWaterHalves(true)
    try {
      for (const look of looks) {
        if (look.group.children.length) {
          this.game.camera.getWorldPosition(look.group.position)
          this.game.scene.add(look.group)
          attached.push(look.group)
        }
        for (const mesh of look.batches?.() ?? []) exposeBatch(mesh, exposed)
      }
      draw([...attached, ...exposed.map(record => record.mesh)])
    } finally {
      holdWaterHalves(false)
      restoreExposed(exposed)
      for (const group of attached) group.removeFromParent()
    }
  }

  drawCoveredMinimal(draw: () => void): void { this.draw(this.looks, draw) }
  drawCoveredGear(draw: () => void): void { this.draw(this.looks, draw) }

  async warmCovered(warm: CoveredWarm): Promise<void> {
    for (const look of this.looks) {
      const batches = look.batches?.()
      let batchKey = ''
      if (batches) {
        const ids: number[] = []
        for (const mesh of batches) ids.push(mesh.id)
        batchKey = `:${ids.join(',')}`
        // Nothing of it is on this world, such as crab burrows on a frozen sea: a look without a draw can never be confirmed (#1477).
        if (!ids.length && !look.group.children.length) continue
      }
      const variant = look.variant ? `:${look.variant()}` : ''
      const key = `gear:${look.group.id}:${Number(mayHaveWaterSplit())}${batchKey}${variant}`
      if (warm.prepared?.(key)) continue
      await warm.yieldFrame('Preparing gear effects')
      if (!this.looks.has(look)) continue
      coverPose(warm, key, look, draw => {
        if (!this.looks.has(look)) return
        this.draw([look], parts => draw(undefined, undefined, key, parts))
        this.stats.frames++
      })
    }
    this.left = 0
  }

  warmClimbLooks(warm: CoveredWarm): Promise<void> { return this.warmCovered(warm) }

  dispose(): void {
    for (const look of this.looks) {
      look.group.removeFromParent()
      if (look.group.children.length) retire(look.group)
    }
    this.looks.clear()
  }
}

const warms = new WeakMap<Game, { system: GearWarm; users: number }>()

/**
 * Register the gear's own geometry, materials and live batches for covered draws.
 * The returned cleanup releases the registration.
 */
export function warmGear(game: Game, pairs: readonly WarmPair[], _each?: () => void, batches?: WarmBatches,
  variant?: () => number): () => void {
  // Unit tests build gear on a bare object with no systems and no renderer: nothing to warm.
  if (typeof game.add !== 'function' || !game.camera) return () => {}
  let entry = warms.get(game)
  if (!entry) {
    entry = { system: new GearWarm(game), users: 0 }
    warms.set(game, entry)
    game.add(entry.system, 'Gear warm-up')
  }
  const { system } = entry
  entry.users++
  const look = system.add(pairs, batches)
  look.variant = variant
  let done = false
  return () => {
    if (done) return
    done = true
    system.looks.delete(look)
    look.group.removeFromParent()
    if (look.group.children.length) retire(look.group)
    if (--entry.users === 0) { warms.delete(game); game.remove(system) }
  }
}

/** The warm-up's counters for this game, for automated checks; null if nothing was warmed. */
export function warmStats(game: Game): { armed: number; frames: number; left: number; proxies: number } | null {
  const s = warms.get(game)?.system
  return s ? { ...s.stats, left: s.left, proxies: [...s.looks].reduce((count, look) => count + look.group.children.length, 0) } : null
}

const looks = new WeakMap<Game, Map<string, { look: { dispose(): void }; users: number }>>()

/**
 * One look per game for each gear item, built by the first user and disposed with the last.
 * `release` must be called once by each caller.
 */
export function sharedLook<T extends { dispose(): void }>(game: Game, key: string, make: () => T): { look: T; release(): void } {
  let byKey = looks.get(game)
  if (!byKey) looks.set(game, byKey = new Map())
  let entry = byKey.get(key)
  if (!entry) byKey.set(key, entry = { look: make(), users: 0 })
  entry.users++
  const held = entry
  let done = false
  return {
    look: held.look as T,
    release: () => {
      if (done) return
      done = true
      if (--held.users > 0) return
      byKey.delete(key)
      held.look.dispose()
    },
  }
}
