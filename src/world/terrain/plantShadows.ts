/**
 * The shadows of plants, drawn apart from the plants themselves (#1007).
 *
 * A plant on screen changes: it swaps shapes with distance, gives way to a flat picture, and is
 * left out when the camera looks past it. Its shadow used to be thrown by whichever of those was
 * drawn, so dark patches of ground came and went as the camera turned or a player drove toward a
 * tree. Here every plant that casts has one caster, always the same shape, on a layer only the
 * sun's shadow cameras draw. What casts is decided by how far the plant is and whether its shadow
 * can fall in view, never by whether the plant itself is on screen. Shadows dissolve toward
 * `light.plantShadowReach`, or further out for a kind whose own `PlantShadowReach` asks for it.
 *
 * A plant system registers its plants when it plants them, gives its drawn meshes no shadow, puts
 * `plantShadowMask(reach)` on its material and calls `update` each frame.
 */
import * as THREE from 'three/webgpu'
import { length, positionWorld, uniform } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { defineParam } from '../../../shared/params'
import { retire } from '../../core/retire'
import { shadowLight } from '../lowSunShadow'
import { shadowQuality } from '../sky/skyParams'
import { composeTiltedMatrix } from './astraFloraPhysics'
import { ditherThreshold } from './conifers/coniferImpostor'
import { shadowSlide, slidSphereInView } from './shadowInView'

/** Drawn by the sun's shadow cameras (Environment.ts) and by no other. */
export const PLANT_SHADOW_LAYER = 13

/** Each kind keeps its own reach where that is further. At 0 plants cast nothing. */
export const plantShadowReach = defineParam({
  id: 'light.plantShadowReach', label: 'Plant shadows reach at least, metres, 0 for none', group: 'Light', scope: 'client',
  default: 90, min: 0, max: 250, step: 5,
})
/** The last share of the reach, over which shadows dissolve. */
const FADE_SHARE = 0.25
/** Metres a frame the reach moves when the graphics level changes, so an Auto step never drops a ring of shadows at once. */
const GLIDE = 0.5
const CELL = 32
/** Numbers kept for each plant: x, y, z, yaw, girth, height, kind. */
const STRIDE = 7

/** How far one plant system's shadows go. `full`: metres they stay whole to at the least, whatever the setting says. */
export class PlantShadowReach {
  /** In the shadow pass `cameraPosition` is the light's, so the dissolve measures from this eye. */
  readonly eye = uniform(new THREE.Vector3())
  readonly far = uniform(1e9)
  readonly band = uniform(1)
  constructor(private readonly full: () => number) {}
  /** Where these shadows end while the sun casts any. */
  get value(): number {
    return plantShadowReach.value > 0 ? Math.max(plantShadowReach.value, this.full() / (1 - FADE_SHARE)) : 0
  }
}

/** For `maskShadowNode`: a shadow thins out toward the reach instead of ending in a line. */
export function plantShadowMask({ eye, far, band }: PlantShadowReach): Node<'bool'> {
  const out = length(positionWorld.sub(eye)).sub(far.sub(band)).div(band).clamp()
  return out.lessThanEqual(ditherThreshold())
}

interface Kind { name: string; geometry: THREE.BufferGeometry; material: THREE.Material; centerY: number; radius: number; count: number; mesh?: THREE.InstancedMesh; picked: number[] }

export class PlantShadows {
  private readonly kinds: Kind[] = []
  private readonly numbers: number[] = []
  private readonly tilts: (THREE.Quaternion | undefined)[] = []
  private readonly cells = new Map<number, number[]>()
  private cellsPerSide = 1
  private worldSize = 0
  private widest = 0
  private readonly frustum = new THREE.Frustum()
  private readonly projection = new THREE.Matrix4()
  private readonly lastProjection = new THREE.Matrix4()
  private readonly lastLight = new THREE.Vector3()
  private lastReach = -1
  private readonly sphere = new THREE.Sphere()
  private readonly slide = new THREE.Vector3()
  private readonly matrix = new THREE.Matrix4()
  /** What was handed to each shadow map at the last selection. */
  readonly stats = { casters: 0, triangles: 0, draws: 0 }

  constructor(private readonly parent: THREE.Object3D, readonly reach: PlantShadowReach) {}

  /** A shape that casts. Every plant of the kind casts this one, whatever is drawn on screen. */
  kind(name: string, geometry: THREE.BufferGeometry, material: THREE.Material): number {
    geometry.boundingBox ?? geometry.computeBoundingBox()
    const { min, max } = geometry.boundingBox!
    const radius = Math.hypot(Math.max(-min.x, max.x), Math.max(-min.z, max.z), (max.y - min.y) / 2)
    return this.kinds.push({ name, geometry, material, centerY: (min.y + max.y) / 2, radius, count: 0, picked: [] }) - 1
  }

  /** `tilt` is read live, so a plant pushed over takes its shadow with it. */
  plant(kind: number, x: number, y: number, z: number, yaw: number, girth: number, height: number, tilt?: THREE.Quaternion): void {
    this.numbers.push(x, y, z, yaw, girth, height, kind)
    this.tilts.push(tilt)
    const k = this.kinds[kind]
    k.count++
    this.widest = Math.max(this.widest, k.radius * Math.max(girth, height))
  }

  /** Refill the same kinds after a terrain stroke without replacing the casters. */
  replant(): void {
    for (const kind of this.kinds) {
      kind.count = kind.picked.length = 0
      if (kind.mesh) { kind.mesh.count = 0; kind.mesh.visible = false }
    }
    this.numbers.length = this.tilts.length = this.widest = 0
    this.cells.clear()
    this.lastReach = -1
    this.stats.casters = this.stats.triangles = this.stats.draws = 0
  }

  /** After the last plant: make the casters. */
  ready(worldSize: number, room = 0): void {
    this.worldSize = worldSize || 1e9 // a lab without a round world
    worldSize = this.worldSize
    this.cellsPerSide = Math.max(1, Math.round(worldSize / CELL))
    const half = worldSize / 2, n = this.tilts.length
    for (let i = 0; i < n; i++) {
      const key = this.cellKey(Math.floor((this.numbers[i * STRIDE] + half) / CELL), Math.floor((this.numbers[i * STRIDE + 2] + half) / CELL))
      const list = this.cells.get(key)
      if (list) list.push(i)
      else this.cells.set(key, [i])
    }
    for (const k of this.kinds) {
      if (!k.count || (k.mesh && k.mesh.instanceMatrix.count >= k.count)) continue
      if (k.mesh) { k.mesh.removeFromParent(); retire(k.mesh) }
      const mesh = k.mesh = new THREE.InstancedMesh(k.geometry, k.material, Math.max(k.count, room))
      mesh.name = `${k.name} shadow`
      mesh.layers.set(PLANT_SHADOW_LAYER)
      mesh.castShadow = mesh.receiveShadow = true
      mesh.frustumCulled = mesh.visible = false
      mesh.count = 0
      mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
      this.parent.add(mesh)
    }
    this.lastReach = -1
  }

  private cellKey(cx: number, cz: number): number {
    const n = this.cellsPerSide
    return ((cz % n) + n) % n * n + ((cx % n) + n) % n
  }

  /** Every caster, for the covered preparation: one with nothing to cast yet gets a speck to draw. */
  *warm(camera: THREE.Camera): Iterable<THREE.Mesh> {
    for (const { mesh } of this.kinds) {
      if (!mesh) continue
      if (!mesh.count) {
        const at = camera.getWorldDirection(this.sphere.center).multiplyScalar(4).add(camera.position)
        mesh.setMatrixAt(0, this.matrix.makeScale(0.001, 0.001, 0.001).setPosition(at))
        mesh.count = 1
        mesh.instanceMatrix.clearUpdateRanges()
        mesh.instanceMatrix.needsUpdate = true
        this.lastReach = -1
      }
      yield mesh
    }
  }

  /** Choose the casters for this camera and light. `on`: whether these plants cast at this level. `changed`: a plant moved. */
  update(camera: THREE.Camera, on = true, changed = false): void {
    const wanted = on && shadowQuality.value > 0 ? this.reach.value : 0, was = this.lastReach
    const reach = was > 0 && wanted > 0 ? was + Math.min(GLIDE, Math.max(-GLIDE, wanted - was)) : wanted
    camera.updateMatrixWorld()
    this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    if (!changed && reach === this.lastReach && this.lastProjection.equals(this.projection)
      && this.lastLight.distanceToSquared(shadowLight) < 1e-5) return
    this.lastReach = reach
    this.lastProjection.copy(this.projection)
    this.lastLight.copy(shadowLight)
    const { stats, worldSize: size } = this, eye = camera.position
    stats.casters = stats.triangles = stats.draws = 0
    for (const k of this.kinds) k.picked.length = 0
    if (reach > 0) {
      this.reach.eye.value.copy(eye)
      this.reach.far.value = reach
      this.reach.band.value = Math.max(1, reach * FADE_SHARE)
      this.frustum.setFromProjectionMatrix(this.projection, camera.coordinateSystem, camera.reversedDepth)
      const span = Math.ceil((reach + this.widest) / CELL)
      if (span * 2 + 1 >= this.cellsPerSide) for (const list of this.cells.values()) this.pick(list, eye, reach)
      else {
        const cx = Math.floor((eye.x + size / 2) / CELL), cz = Math.floor((eye.z + size / 2) / CELL)
        for (let z = -span; z <= span; z++) for (let x = -span; x <= span; x++) {
          const list = this.cells.get(this.cellKey(cx + x, cz + z))
          if (list) this.pick(list, eye, reach)
        }
      }
    }
    const d = this.numbers
    for (const { mesh, picked, geometry } of this.kinds) {
      if (!mesh) continue
      for (let slot = 0; slot < picked.length; slot++) {
        const i = picked[slot], o = i * STRIDE
        const x = d[o] - size * Math.round((d[o] - eye.x) / size), z = d[o + 2] - size * Math.round((d[o + 2] - eye.z) / size)
        mesh.setMatrixAt(slot, composeTiltedMatrix(this.matrix, x, d[o + 1], z, d[o + 3], d[o + 4], d[o + 5], d[o + 4], this.tilts[i]))
      }
      mesh.count = picked.length
      mesh.visible = picked.length > 0
      if (!mesh.visible) continue
      stats.draws++
      stats.casters += picked.length
      stats.triangles += picked.length * (geometry.index?.count ?? geometry.getAttribute('position').count) / 3
      mesh.instanceMatrix.clearUpdateRanges()
      mesh.instanceMatrix.addUpdateRange(0, picked.length * 16)
      mesh.instanceMatrix.needsUpdate = true
    }
  }

  private pick(list: number[], eye: THREE.Vector3, reach: number): void {
    const d = this.numbers, size = this.worldSize, { center } = this.sphere
    for (const i of list) {
      const o = i * STRIDE, kind = this.kinds[d[o + 6]], tilt = this.tilts[i]
      const height = kind.centerY * d[o + 5]
      const dx = d[o] - eye.x, dz = d[o + 2] - eye.z
      center.set(eye.x + dx - size * Math.round(dx / size), d[o + 1] + height, eye.z + dz - size * Math.round(dz / size))
      // A metre for wind and the round world, and as far as a plant pushed over has moved.
      this.sphere.radius = kind.radius * Math.max(d[o + 4], d[o + 5]) + 1 + (tilt ? 2 * Math.hypot(tilt.x, tilt.z) * Math.abs(height) : 0)
      if (center.distanceTo(eye) - this.sphere.radius >= reach) continue
      if (!slidSphereInView(this.frustum, this.sphere, shadowSlide(shadowLight, height, reach, this.slide))) continue
      kind.picked.push(i)
    }
  }

  /** Forget every plant and kind. Geometry and materials are the plant system's own. */
  clear(): void {
    for (const { mesh } of this.kinds) { mesh?.removeFromParent(); retire(mesh) }
    this.kinds.length = 0
    this.replant()
  }
}
