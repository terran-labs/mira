/** Draws the Badlands' plants (#864): instanced, three discrete levels a species, nearest first within a budget. */
import * as THREE from 'three/webgpu'
import type { RAPIER } from '../../../core/physics'
import { drain, type SliceStep } from '../../../core/sliced'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { curveDrop, overHorizon } from '../../curve'
import { shadowQuality } from '../../sky/skyParams'
import { AstraFloraPhysics } from '../astraFloraPhysics'
import type { HeightSampler } from '../sampler'
import { paintAtlas } from './atlas'
import { badlandsFloraReach, badlandsFloraTriangles } from './params'
import { growPlant, type Tier } from './plants'
import { badlandsSiteSteps, KINDS, SHAPE, type Disc, type Kind, type PlantSite } from './sites'
import { outerDistanceFade } from '../mireFlora/reach'
import { createSurface } from './surface'

/** Metres to which a species is drawn at each level: beside the camera, across a clearing, far off. */
export const LEVELS: Readonly<Record<Kind, readonly [number, number, number]>> = {
  cottonwood: [44, 90, 620], juniper: [26, 80, 330], sage: [20, 52, 180], soapweed: [13, 40, 150], pear: [13, 24, 110],
}
/** The two shades a species' plants lie between, as multipliers on its own colours. */
const TONES: Readonly<Record<Kind, readonly [readonly [number, number, number], readonly [number, number, number]]>> = {
  cottonwood: [[1.02, .86, .72], [.96, 1.08, 1.02]], juniper: [[.86, .92, .98], [1.06, 1.06, .94]],
  sage: [[.86, .9, .92], [1.08, 1.06, .98]], soapweed: [[.9, .95, .98], [1.06, 1.04, .94]], pear: [[.92, .94, .98], [1.06, 1.05, .96]],
}
const CELL = 32
/** Metres past which even the widest shadow has left the screen's edge. */
const SHADOW_MARGIN = 9

export function plantMatrix(p: PlantSite, x: number, z: number, grow: number, out: THREE.Matrix4): THREE.Matrix4 {
  // The plant stands up and only its foot is cut to the slope, so no side of it is off the ground.
  up.set(p.leanX, Math.sqrt(Math.max(0, 1 - p.leanX * p.leanX - p.leanZ * p.leanZ)), p.leanZ)
  turn.setFromUnitVectors(UP, up).multiply(spin.setFromAxisAngle(UP, p.yaw))
  out.compose(place.set(x, p.y, z), turn, size3.set(p.girth * grow, p.scale * grow, p.girth * grow))
  const e = out.elements
  e[1] += e[0] * p.tiltX + e[2] * p.tiltZ
  e[9] += e[8] * p.tiltX + e[10] * p.tiltZ
  return out
}
const UP = new THREE.Vector3(0, 1, 0), up = new THREE.Vector3(), place = new THREE.Vector3(), size3 = new THREE.Vector3()
const turn = new THREE.Quaternion(), spin = new THREE.Quaternion()

interface Item { p: PlantSite; kind: number; colour: THREE.Color; d: number; x: number; z: number }

export function createGrove(scene: THREE.Scene, sampler: HeightSampler, keepOut: readonly Disc[] = [], world?: RAPIER.World) {
  const planted = drain(badlandsSiteSteps(sampler.data, sampler, keepOut)), { laid } = planted
  let { sites } = planted
  if (!sites.length) return null
  const size = sampler.data.size, atlas = paintAtlas(), surface = createSurface(atlas.texture)
  const group = new THREE.Group()
  group.name = 'Badlands flora (#864)'
  scene.add(group)

  const make = (geometry: THREE.BufferGeometry, capacity: number, name: string) => {
    const mesh = new THREE.InstancedMesh(geometry, surface.material, Math.max(1, capacity))
    mesh.name = name
    mesh.count = 0
    mesh.visible = false
    mesh.frustumCulled = false
    mesh.receiveShadow = true
    mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
    mesh.setColorAt(0, new THREE.Color(1, 1, 1))
    mesh.instanceColor!.setUsage(THREE.StreamDrawUsage)
    group.add(mesh)
    return mesh
  }
  const batches = KINDS.map(kind => {
    // Room for every plant the world was made with: ground put back as it was takes them all again.
    const n = laid.reduce((sum, p) => sum + (p.kind === kind ? 1 : 0), 0)
    return ([0, 1, 2] as const).map((tier: Tier) => {
      const mesh = make(growPlant(kind, tier), n, `Badlands ${kind} ${['near', 'mid', 'far'][tier]}`)
      return { mesh, cost: mesh.geometry.index!.count / 3 }
    })
  })

  // Tall plants are few and seen from far off, so each is looked at; low ones are found by cell.
  const tall: Item[] = [], cells = new Map<number, Item[]>(), side = Math.max(1, Math.round(size / CELL)), half = size / 2
  const key = (cx: number, cz: number) => (((cz % side) + side) % side) * side + (((cx % side) + side) % side)
  const physics = new AstraFloraPhysics(world, size)
  /** Plants and trunks where `sites` has them. */
  const stand = () => {
    tall.length = 0
    cells.clear()
    for (const p of sites) {
      const [a, b] = TONES[p.kind], t = p.tone
      const colour = new THREE.Color().setRGB(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, THREE.LinearSRGBColorSpace)
      const item: Item = { p, kind: KINDS.indexOf(p.kind), colour, d: 0, x: p.x, z: p.z }
      if (SHAPE[p.kind].tall) { tall.push(item); continue }
      const k = key(Math.floor((p.x + half) / (size / side)), Math.floor((p.z + half) / (size / side)))
      const bucket = cells.get(k)
      if (bucket) bucket.push(item)
      else cells.set(k, [item])
    }
    physics.setSites(size, sites.filter(p => p.trunkRadius > 0).map(p => {
      const close = batches[KINDS.indexOf(p.kind)][0].mesh.geometry
      if (!close.boundingBox) close.computeBoundingBox()
      const crownTop = close.boundingBox!.max.y * p.scale
      return { x: p.x, y: p.y, z: p.z, radius: p.trunkRadius, height: Math.min(crownTop, Math.max(1.55, p.trunkHeight)), crownTop }
    }), [])
  }
  stand()

  const order: Item[] = [], warm: THREE.InstancedMesh[] = []
  const matrix = new THREE.Matrix4(), frustum = new THREE.Frustum(), view = new THREE.Matrix4(), ball = new THREE.Sphere(), ahead = new THREE.Vector3()
  const lastPose = new THREE.Matrix4(), lastLens = new THREE.Matrix4()
  let lastReach = -1, lastBudget = -1, lastShadow = -1
  const stats = { total: sites.length, plants: 0, triangles: 0, draws: 0 }

  return {
    get sites() { return sites }, stats, material: surface.material, clocks: surface.clocks,
    /** The same plants on ground a player has shaped (#542). Those drawn stay as they are until every one has its new place. */
    *reseatSteps(sampler: HeightSampler, keepOut: readonly Disc[]): Generator<SliceStep, void> {
      const next = yield* badlandsSiteSteps(sampler.data, sampler, keepOut)
      sites = next.sites
      stats.total = sites.length
      stand()
      lastReach = -1
    },
    colliderCount: () => physics.activeTrunkColliderCount,
    syncColliders(px: number, pz: number) { physics.syncColliders(px, pz) },
    *precompileMeshes(camera: THREE.Camera): Iterable<THREE.Mesh> {
      if (!warm.length) for (const casts of [true, false]) {
        const mesh = make(batches[0][2].mesh.geometry, 1, 'Badlands flora warm-up')
        mesh.count = 1
        mesh.castShadow = casts
        warm.push(mesh)
      }
      for (const mesh of warm) {
        camera.getWorldDirection(ahead).multiplyScalar(4).add(camera.position)
        mesh.setMatrixAt(0, matrix.compose(ahead, turn.identity(), size3.setScalar(.001)))
        mesh.instanceMatrix.needsUpdate = true
        yield mesh
      }
    },
    update(dt: number, camera: THREE.Camera, coordinates: THREE.CoordinateSystem = camera.coordinateSystem) {
      surface.step(dt)
      camera.updateMatrixWorld()
      const reach = badlandsFloraReach.value, budget = badlandsFloraTriangles.value, shadow = shadowQuality.value
      if (reach === lastReach && budget === lastBudget && shadow === lastShadow && lastPose.equals(camera.matrixWorld) && lastLens.equals(camera.projectionMatrix)) return
      lastReach = reach; lastBudget = budget; lastShadow = shadow
      lastPose.copy(camera.matrixWorld); lastLens.copy(camera.projectionMatrix)
      frustum.setFromProjectionMatrix(view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), coordinates)
      const eye = camera.position
      order.length = 0
      const visit = (item: Item) => {
        const { p } = item, dx = p.x - eye.x, dz = p.z - eye.z
        item.x = p.x - size * Math.round(dx / size)
        item.z = p.z - size * Math.round(dz / size)
        const x = item.x - eye.x, z = item.z - eye.z, y = p.y - eye.y, tallness = SHAPE[p.kind].height * p.scale
        item.d = Math.sqrt(x * x + y * y + z * z)
        if (item.d > LEVELS[p.kind][2] * reach) return
        if (overHorizon(item.x, item.z, p.radius, p.y + tallness)) return
        // The planet falls away with distance, so test the plant where the curve puts it.
        ball.center.set(item.x, p.y + tallness * .5 - curveDrop(item.x, item.z), item.z)
        ball.radius = p.radius + tallness * .5 + (item.d < 90 ? SHADOW_MARGIN : 2)
        if (frustum.intersectsSphere(ball)) order.push(item)
      }
      for (const item of tall) visit(item)
      const lowReach = Math.max(LEVELS.sage[2], LEVELS.soapweed[2], LEVELS.pear[2]) * reach, span = Math.ceil(lowReach / (size / side)) + 1
      if (span * 2 + 1 >= side) for (const bucket of cells.values()) for (const item of bucket) visit(item)
      else {
        const cx = Math.floor((eye.x + half) / (size / side)), cz = Math.floor((eye.z + half) / (size / side))
        for (let j = -span; j <= span; j++) for (let i = -span; i <= span; i++) {
          const bucket = cells.get(key(cx + i, cz + j))
          if (bucket) for (const item of bucket) visit(item)
        }
      }
      order.sort((a, b) => a.d - b.d)

      for (const row of batches) for (const b of row) b.mesh.count = 0
      stats.plants = stats.triangles = stats.draws = 0
      for (const item of order) {
        const levels = LEVELS[item.p.kind], row = batches[item.kind], far = levels[2] * reach
        let tier = item.d < levels[0] * reach ? 0 : item.d < levels[1] * reach ? 1 : 2
        // Near plants may not spend what the rest of the view needs: past half the budget they step down.
        while (tier < 2 && stats.triangles + row[tier].cost > budget * (tier ? .75 : .5)) tier++
        const b = row[tier]
        if (stats.triangles + b.cost > budget) break
        stats.triangles += b.cost
        stats.plants++
        // Plants emerge smoothly over the outer ~22% of their reach, never popping in whole (#2108).
        const edge = outerDistanceFade(item.d, far)
        b.mesh.setColorAt(b.mesh.count, item.colour)
        b.mesh.setMatrixAt(b.mesh.count++, plantMatrix(item.p, item.x, item.z, Math.max(.02, edge), matrix))
      }
      for (const row of batches) for (const [tier, { mesh }] of row.entries()) {
        mesh.visible = mesh.count > 0
        // Every plant shades the ground beside the camera and across a clearing; none does far off.
        mesh.castShadow = shadow > 0 && tier < 2
        if (!mesh.visible) continue
        stats.draws++
        mesh.instanceMatrix.clearUpdateRanges()
        mesh.instanceMatrix.addUpdateRange(0, mesh.count * 16)
        mesh.instanceMatrix.needsUpdate = true
        mesh.instanceColor!.clearUpdateRanges()
        mesh.instanceColor!.addUpdateRange(0, mesh.count * 3)
        mesh.instanceColor!.needsUpdate = true
      }
    },
    dispose() {
      physics.dispose()
      for (const mesh of warm) mesh.dispose()
      for (const row of batches) for (const { mesh } of row) { mesh.dispose(); mesh.geometry.dispose() }
      group.removeFromParent()
      group.clear()
      surface.material.dispose()
      deferTextureDispose(atlas.texture)
    },
  }
}
