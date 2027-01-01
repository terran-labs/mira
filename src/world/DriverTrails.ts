import * as T from 'three/webgpu'
import { Fn, attribute, cameraPosition, length, positionWorld, smoothstep, uniform, vec3 } from 'three/tsl'
import { readTrails, TRAIL_BUCKET_MS, TRAIL_DAY, TRAIL_GAP, trailWorld, type DriverTrail } from '../../shared/driverTrails'
import { driverTrailReach, driverTrails, worldSeed } from '../../shared/params'
import { nearestImage } from '../../shared/wrap'
import { flashSwitches } from '../core/flashSwitches'
import { applyCurve } from './curve'
import type { Terrain } from './Terrain'
import { terrainLook } from './terrain/settings'
import { registerAcrossWater, unregisterAcrossWater } from './water/acrossSurface'
import { airTo } from './weather/atmosphere'

type Ground = Pick<Terrain, 'heightAt' | 'liquidLevelAt' | 'liquidHeightAt' | 'version' | 'ready' | 'wrapSize'>
type Eye = Pick<T.Vector3, 'x' | 'z'>
const world = () => trailWorld(worldSeed.value, terrainLook.value)

/** Three samples across the tread. A wet or missing row breaks the strip,
 * including when both waypoints are dry but there is water in between. */
export function trailGeometry(lines: DriverTrail[], ground: Ground, eye: Eye, epoch: number): T.BufferGeometry {
  const positions: number[] = [], light: number[] = [], index: number[] = []
  const size = ground.wrapSize ?? 0
  const liquid = ground.liquidLevelAt ?? ground.liquidHeightAt
  for (const { xz, bucket } of lines) {
    let prev = -1
    const shiftX = size ? nearestImage(xz[0], eye.x, size) - xz[0] : 0
    const shiftZ = size ? nearestImage(xz[1], eye.z, size) - xz[1] : 0
    for (let i = 2; i < xz.length; i += 2) {
      const dx = xz[i] - xz[i - 2], dz = xz[i + 1] - xz[i - 1]
      const distance = Math.hypot(dx, dz)
      if (!(distance > 0 && distance <= TRAIL_GAP)) { prev = -1; continue }
      const steps = Math.ceil(distance)
      for (let j = i === 2 ? 0 : 1; j <= steps; ++j) {
        const t = j / steps
        const x = xz[i - 2] + shiftX + dx * t, z = xz[i - 1] + shiftZ + dz * t
        const end = Math.min(1, (i - 2) / 2 + t, (xz.length - i) / 2 - t)
        const width = .62 * (.4 + .6 * end) / distance
        const row = positions.length / 3
        for (let side = -1; side <= 1; ++side) {
          const a = x - side * dz * width, b = z + side * dx * width
          const h = ground.heightAt(a, b)
          if (!Number.isFinite(h) || h <= (liquid?.call(ground, a, b, h) ?? -Infinity)) break
          positions.push(a, h + .055, b)
          light.push(side, end, bucket - epoch)
        }
        if (positions.length !== 3 * (row + 3)) {
          positions.length = light.length = 3 * row
          prev = -1
          continue
        }
        if (prev >= 0) for (let k = 0; k < 2; k++) {
          index.push(prev + k, prev + k + 1, row + k, prev + k + 1, row + k + 1, row + k)
        }
        prev = row
      }
    }
  }
  // Keep the same indexed vertex layout for the covered draw in a cold room.
  if (!index.length) {
    positions.length = light.length = 0
    positions.push(0, 0, 0)
    light.push(0, 0, 0)
    index.push(0, 0, 0)
  }
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('trailLight', new T.Float32BufferAttribute(light, 3))
  geometry.setIndex(index)
  return geometry
}

export class DriverTrails {
  private readonly reach = uniform(1)
  private readonly elapsed = uniform(0)
  private readonly mesh: T.Mesh<T.BufferGeometry, T.MeshBasicNodeMaterial>
  private routes: DriverTrail[] = []
  private key = ''
  private epoch = 0
  private version?: number
  private built = false
  private readonly origin = { x: 0, z: 0 }

  constructor(scene: T.Scene, private readonly ground: Ground, private readonly eye: Eye,
    private readonly now = Date.now, private readonly filming = flashSwitches.capture) {
    const material = new T.MeshBasicNodeMaterial()
    material.name = 'Driver trails'
    material.transparent = true
    material.blending = T.AdditiveBlending
    material.depthWrite = material.fog = false
    material.polygonOffset = true
    material.polygonOffsetFactor = material.polygonOffsetUnits = -1
    material.colorNode = Fn(() => {
      const trace = attribute('trailLight', 'vec3')
      const age = this.elapsed.sub(trace.z).div(TRAIL_DAY).clamp(0, 1)
      const distance = length(positionWorld.sub(cameraPosition))
      const near = smoothstep(this.reach.mul(.42), this.reach, distance).oneMinus()
      const edge = smoothstep(0, 1, trace.x.abs()).oneMinus()
      const glow = edge.mul(edge).mul(trace.y).mul(age.oneMinus()).mul(near)
      // Additive light takes transmission only. The terrain already drew the air.
      return vec3(.095, .23, .24).mul(glow).mul(airTo(scene.fogNode).transmit)
    })()
    applyCurve(material)
    const mesh = this.mesh = new T.Mesh(trailGeometry([], ground, eye, 0), material)
    mesh.name = material.name
    mesh.visible = false
    registerAcrossWater(mesh, 'above')
    scene.add(mesh)
  }

  /** Also used by local scene studies. No synthetic paths in ordinary play. */
  receive(raw: unknown, key = world()): void {
    this.clear()
    const now = this.now()
    this.epoch = Math.floor(now / TRAIL_BUCKET_MS)
    this.routes = readTrails(raw, now)
    this.key = key
  }

  clear(): void {
    this.routes = []
    this.mesh.visible = false
    if (this.built) {
      this.mesh.geometry.dispose()
      this.mesh.geometry = trailGeometry([], this.ground, this.eye, 0)
      this.built = false
    }
  }

  update(): void {
    if (!this.routes.length) return
    if (this.key !== world()) { this.clear(); return }
    const now = this.now()
    if (this.routes.some(r => now >= (r.bucket + TRAIL_DAY) * TRAIL_BUCKET_MS)) {
      this.receive(this.routes, this.key)
      if (!this.routes.length) return
    }
    const reach = driverTrailReach.value
    if (this.filming || !driverTrails.value || reach <= 0 || this.ground.ready === false) {
      this.mesh.visible = false
      return
    }
    const size = this.ground.wrapSize
    if (!this.built || this.version !== this.ground.version ||
        (size && Math.max(Math.abs(this.eye.x - this.origin.x), Math.abs(this.eye.z - this.origin.z)) > size / 3)) {
      this.mesh.geometry.dispose()
      this.mesh.geometry = trailGeometry(this.routes, this.ground, this.eye, this.epoch)
      this.origin.x = this.eye.x
      this.origin.z = this.eye.z
      this.version = this.ground.version
      this.built = true
    }
    this.elapsed.value = now / TRAIL_BUCKET_MS - this.epoch
    this.reach.value = reach
    this.mesh.visible = this.mesh.geometry.index!.count > 3
  }

  precompileMeshes(): Iterable<T.Mesh> { return [this.mesh] }
  precompileQualityMeshes(): Iterable<T.Mesh> { return [this.mesh] }

  dispose(): void {
    unregisterAcrossWater(this.mesh)
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
  }
}
