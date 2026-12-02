/**
 * Draws the sunken structures on an ocean world's bed (`buildSunkenLayout`) and keeps their
 * colliders. PROTOTYPE for issue #145. Zero models or bitmaps: each wreck is one mesh built
 * at run time from its site's seed (sunkenStructures.ts), and all of them share one material,
 * so a world with eight wrecks compiles the same shaders as a world with one.
 */
import * as THREE from 'three/webgpu'
import { attribute, float, mix, mx_noise_float, normalWorld, positionLocal, sin, smoothstep, uniform, vec3 } from 'three/tsl'
import type { System } from '../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { retire } from '../../core/retire'
import { nearestImage } from '../../../shared/wrap'
import { applyCurve, overHorizon } from '../curve'
import { seaLevel, seaSettled } from '../seaLevel'
import { solidGeometry } from './BenthicReef'
import type { HeightSampler } from './sampler'
import { worldSeaKind } from './settings'
import { SUNKEN_MARKER_COLOR, buildSunkenLayout, buildSunkenShape, type SunkenSite } from './sunkenStructures'

interface Placed {
  site: SunkenSite
  mesh: THREE.Mesh
  height: number
  colliders: { collider: RAPIER.Collider }[]
  tileX: number
  tileZ: number
}

export class SunkenStructures implements System {
  private readonly group = new THREE.Group()
  private readonly material = new THREE.MeshStandardNodeMaterial({ vertexColors: true })
  private readonly clock = uniform(0)
  private placed: Placed[] = []
  private built = false
  private builtSea = NaN
  private builtSeaKind = -1
  private drawDistance = 900

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera?: THREE.Camera,
  ) {
    this.group.name = 'sunken-structures'
    // Alloy that has been under the sea a long time. `surf` is (glow, gloss): polished plate
    // where gloss is high, and silt and growth settle on everything that faces up, more
    // where the plate is dull. Lit parts emit their own colour with a slow, uneven pulse.
    const surf = attribute('surf', 'vec2')
    const mottle = mx_noise_float(positionLocal.mul(0.55)).mul(0.14).add(mx_noise_float(positionLocal.mul(4.3)).mul(0.06))
    const patch = mx_noise_float(positionLocal.mul(0.23)).mul(0.5).add(0.5)
    const settled = smoothstep(0.15, 0.85, normalWorld.y).mul(0.75).add(patch.mul(0.35))
    const growth = smoothstep(0.35, 0.95, settled).mul(float(1).sub(surf.x)).mul(float(1).sub(surf.y.mul(0.5)))
    const base = attribute('color', 'vec3').mul(mottle.add(1))
    const mat = this.material
    // `colorNode` multiplies the vertex colour, so the growth tint is folded in as a ratio.
    mat.colorNode = mix(vec3(1, 1, 1), vec3(0.42, 0.95, 0.72).mul(0.55), growth).mul(mottle.add(1))
    mat.roughnessNode = mix(mix(float(0.82), float(0.3), surf.y), float(0.95), growth)
    mat.metalnessNode = mix(float(0.1), float(0.45), surf.y).mul(float(1).sub(growth))
    const pulse = sin(this.clock.mul(1.3).add(positionLocal.z.mul(0.35))).mul(0.18).add(0.82)
    mat.emissiveNode = base.mul(surf.x).mul(pulse).mul(6)
    applyCurve(mat)
    scene.add(this.group)
    this.rebuild()
  }

  setDrawDistance(metres: number): void {
    this.drawDistance = Math.max(200, metres)
  }

  /** Where the wrecks are, for the creator's map arrows. Empty unless this world has a sea of water. */
  sites(): readonly { x: number; z: number; color: string }[] {
    return this.placed.map(p => ({ x: p.site.x, z: p.site.z, color: SUNKEN_MARKER_COLOR }))
  }

  private clear(): void {
    for (const p of this.placed) {
      this.group.remove(p.mesh)
      p.mesh.geometry.dispose()
      retire(p.mesh)
      for (const c of p.colliders) if (c.collider.isValid()) this.world.removeCollider(c.collider, true)
    }
    this.placed = []
  }

  rebuild(): void {
    this.clear()
    const data = this.sampler.data
    const sea = seaLevel()
    const kind = worldSeaKind.value as number
    this.built = true
    this.builtSea = sea
    this.builtSeaKind = kind
    if (data.settings.dry > 0 || kind !== 1) return

    const scaled: number[] = []
    for (const site of buildSunkenLayout(data, sea)) {
      const shape = buildSunkenShape(site)
      const geometry = solidGeometry(shape)
      geometry.computeBoundingBox()
      geometry.computeBoundingSphere()
      const mesh = new THREE.Mesh(geometry, this.material)
      const yaw = Math.atan2(site.dirX, site.dirZ)
      mesh.rotation.y = yaw
      mesh.scale.setScalar(site.scale)
      mesh.castShadow = false
      mesh.receiveShadow = true
      mesh.name = 'sunken-structure'
      this.group.add(mesh)

      // Each convex wrap, scaled and turned as the mesh is.
      const rotation = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }
      const colliders: Placed['colliders'] = []
      for (const hull of shape.hulls) {
        scaled.length = 0
        for (let k = 0; k < hull.length; k++) scaled.push(hull[k] * site.scale)
        const desc = RAPIER.ColliderDesc.convexHull(new Float32Array(scaled))
        if (!desc) continue
        desc.setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
          .setFriction(0.7)
          .setRotation(rotation)
          .setTranslation(site.x, site.y, site.z)
        colliders.push({ collider: this.world.createCollider(desc) })
      }
      this.placed.push({ site, mesh, height: shape.top * site.scale, colliders, tileX: site.x, tileZ: site.z })
    }
    this.place()
  }

  /** Shift each wreck's colliders to the tile image nearest the player (`keepSeam()`). */
  syncColliders(px: number, pz: number): void {
    const size = this.sampler.data.size
    for (const p of this.placed) {
      const wx = nearestImage(p.site.x, px, size)
      const wz = nearestImage(p.site.z, pz, size)
      if (wx === p.tileX && wz === p.tileZ) continue
      p.tileX = wx
      p.tileZ = wz
      for (const c of p.colliders) if (c.collider.isValid()) c.collider.setTranslation({ x: wx, y: p.site.y, z: wz })
    }
  }

  private place(): void {
    if (!this.camera) return
    const cam = this.camera.position
    const size = this.sampler.data.size
    for (const p of this.placed) {
      const wx = nearestImage(p.site.x, cam.x, size)
      const wz = nearestImage(p.site.z, cam.z, size)
      p.mesh.position.set(wx, p.site.y, wz)
      const dist = Math.hypot(wx - cam.x, wz - cam.z)
      p.mesh.visible = dist <= this.drawDistance + p.site.radius && !overHorizon(wx, wz, p.site.radius + 6, p.site.y + p.height)
    }
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    // One material: the first wreck warms it for all of them.
    if (this.placed.length) yield this.placed[0].mesh
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(dt: number): void {
    const sea = seaLevel()
    const kind = worldSeaKind.value as number
    if (!this.built || kind !== this.builtSeaKind || (sea !== this.builtSea && seaSettled())) this.rebuild()
    this.clock.value += dt
    this.place()
  }

  dispose(): void {
    this.clear()
    this.material.dispose()
    this.scene.remove(this.group)
  }
}
