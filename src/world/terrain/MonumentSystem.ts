/**
 * Draws the world's seed-driven procedural landmark (`data.monument`) and maintains its
 * primitive Rapier colliders. Zero external models or bitmaps: 1 solid opaque mesh plus
 * 1 restrained additive mote/shimmer layer, zero PointLights.
 *
 * The nine designs, one per world, are plain arrays built from the placement's seed by
 * monumentShapes.ts. They share one material and one vertex layout, so switching
 * `world.monumentVariant` swaps geometry and colliders only and compiles nothing.
 */
import * as THREE from 'three/webgpu'
import { attribute, float, fract, mix, mx_noise_float, positionLocal, sin, smoothstep, uniform, uv, vec2, vec3 } from 'three/tsl'
import type { System } from '../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { retire } from '../../core/retire'
import { params } from '../../../shared/params'
import { nearestImage } from '../../../shared/wrap'
import { applyCurve, overHorizon } from '../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import type { HeightSampler } from './sampler'
import { worldMonumentEffect, worldMonumentVariant, type MonumentPlacement } from './monumentLayout'
import { MONUMENT_ACCENT_HEX, buildMonumentShape, clampMonumentVariant } from './monumentShapes'

interface PlacedCollider {
  collider: RAPIER.Collider
  ox: number
  oy: number
  oz: number
}

function hash(i: number): number {
  let n = Math.imul(i + 1, 0x45d9f3b)
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b)
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296
}

/**
 * `?monumentVariant=-1..8` opens the visit on that landmark design (-1 the world's own). Read once at start and
 * nothing when absent; the parameter still changes it live afterwards.
 */
let queryRead = false
function readVariantQuery(): void {
  if (queryRead) return
  queryRead = true
  if (typeof location === 'undefined') return
  const raw = new URLSearchParams(location.search).get('monumentVariant')
  if (raw !== null && raw !== '') params.set(worldMonumentVariant.def.id, clampMonumentVariant(Number(raw)))
}

export class Monument implements System {
  private readonly group = new THREE.Group()
  private readonly solidMaterial = new THREE.MeshStandardNodeMaterial()
  private readonly clock = uniform(0)
  private readonly effect = uniform(1)
  private readonly fxColor = uniform(new THREE.Color(0x48e8d8))
  private readonly fxMaterial: THREE.SpriteNodeMaterial
  private solidMesh: THREE.Mesh | null = null
  private fxMesh: THREE.Mesh | null = null
  private placement: MonumentPlacement | null = null
  private colliders: PlacedCollider[] = []
  private colTileX = NaN
  private colTileZ = NaN
  private drawDistance = 1600
  private builtVariant = -1
  private height = 24

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera?: THREE.Camera,
  ) {
    this.group.name = 'monument'
    readVariantQuery()

    // Stone, drawn from position alone so a 40 m face is not flat paint: mottling, rain
    // streaks down the height and hairline masonry joints every 2.3 m. `surf` is (glow,
    // gloss, course): polished obsidian where gloss is high (it takes no streaks), joints
    // where course is, and a hairline inlay lit in the biome's accent where glow is.
    const surf = attribute('surf', 'vec3')
    const matt = float(1).sub(surf.y)
    const mottle = mx_noise_float(positionLocal.mul(0.4)).mul(0.11).add(mx_noise_float(positionLocal.mul(3.7)).mul(0.045))
    const streak = mx_noise_float(positionLocal.mul(vec3(1.1, 0.07, 1.1))).mul(0.14).mul(matt)
    const row = fract(positionLocal.y.div(2.3).add(mx_noise_float(positionLocal.mul(0.25)).mul(0.03)))
    const joint = float(1).sub(smoothstep(0.012, 0.028, row.sub(0.5).abs())).mul(surf.z).mul(0.4)
    const band = float(1).sub(smoothstep(0.02, 0.06, fract(positionLocal.y.div(5.8)).sub(0.5).abs())).mul(surf.z).mul(0.22)
    const groundAO = smoothstep(-0.8, 3.2, positionLocal.y).mul(0.28).add(0.72)
    const solid = this.solidMaterial
    solid.colorNode = attribute('color', 'vec3').mul(mottle.add(streak).add(1)).mul(float(1).sub(joint)).mul(float(1).sub(band)).mul(groundAO)
    solid.roughnessNode = mix(float(0.86), float(0.11), surf.y).add(mottle.mul(0.5))
    solid.metalnessNode = mix(float(0), float(0.62), surf.y)
    const breath = sin(this.clock.mul(0.7)).mul(0.1).add(0.9)
    const wave = sin(positionLocal.y.mul(0.26).sub(this.clock.mul(1.05))).mul(0.22).add(0.88)
    solid.emissiveNode = this.fxColor.mul(surf.x).mul(breath).mul(wave).mul(this.effect.min(1).mul(0.4).add(0.6)).mul(2.1)
    applyCurve(solid)

    const mSeed = attribute('moteSeed', 'vec3')
    const radiusAttr = attribute('moteRadius', 'float')
    const age = fract(this.clock.div(5.5).add(mSeed.x))
    const angle = mSeed.y.mul(Math.PI * 2).add(age.mul(2.1))
    const rad = radiusAttr.mul(mSeed.z.mul(0.55).add(0.15))
    const rise = float(0.8).add(age.mul(14.5))
    const fxMat = new THREE.SpriteNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
    fxMat.positionNode = vec3(angle.cos().mul(rad), rise, angle.sin().mul(rad))
    const sz = float(0.55).add(mSeed.z.mul(0.65))
    fxMat.scaleNode = vec2(sz, sz)
    const disc = float(1).sub(smoothstep(0.05, 0.5, uv().sub(0.5).length()))
    const fade = smoothstep(0, 0.18, age).mul(float(1).sub(smoothstep(0.55, 1, age)))
    fxMat.opacityNode = disc.mul(disc).mul(fade).mul(0.42).mul(this.effect)
    fxMat.colorNode = mix(this.fxColor, vec3(1, 1, 1), float(0.25))
    applyCurve(fxMat)
    this.fxMaterial = fxMat

    scene.add(this.group)
    this.rebuild()
  }

  setDrawDistance(metres: number): void {
    this.drawDistance = metres
  }

  private clear(): void {
    if (this.solidMesh) {
      this.group.remove(this.solidMesh)
      this.solidMesh.geometry.dispose()
      retire(this.solidMesh)
      this.solidMesh = null
    }
    if (this.fxMesh) {
      unregisterAcrossWater(this.fxMesh)
      this.group.remove(this.fxMesh)
      this.fxMesh.geometry.dispose()
      retire(this.fxMesh)
      this.fxMesh = null
    }
    for (const c of this.colliders) {
      if (c.collider.isValid()) this.world.removeCollider(c.collider, true)
    }
    this.colliders = []
    this.colTileX = NaN
    this.colTileZ = NaN
    this.placement = null
  }

  rebuild(): void {
    this.clear()
    const m = this.sampler.data.monument ?? null
    this.placement = m
    this.builtVariant = clampMonumentVariant(worldMonumentVariant.value)
    if (!m) {
      this.group.visible = false
      return
    }
    this.group.visible = true
    // The mesh turns about Y by `yaw`; the same turn places the paving's ground samples and
    // the colliders.
    const yaw = Math.atan2(m.dirX, m.dirZ)
    const sinY = Math.sin(yaw)
    const cosY = Math.cos(yaw)
    const shape = buildMonumentShape(m, this.builtVariant, (lx, lz) => {
      const x = lx * m.scale, z = lz * m.scale
      return (this.sampler.heightAt(m.x + x * cosY + z * sinY, m.z - x * sinY + z * cosY) - m.y) / m.scale
    })
    this.height = shape.height
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(shape.position, 3))
    geometry.setAttribute('normal', new THREE.BufferAttribute(shape.normal, 3))
    geometry.setAttribute('color', new THREE.BufferAttribute(shape.color, 3))
    geometry.setAttribute('surf', new THREE.BufferAttribute(shape.surf, 3))
    geometry.computeBoundingBox()
    geometry.computeBoundingSphere()
    const mesh = new THREE.Mesh(geometry, this.solidMaterial)
    mesh.castShadow = true
    mesh.receiveShadow = true
    mesh.name = 'monument-structure'
    mesh.rotation.y = yaw
    this.group.add(mesh)
    this.solidMesh = mesh

    // Subtle resonance motes floating through the portal/courtyard (28 sprites, 1 draw).
    const count = 28
    const seeds = new Float32Array(count * 3)
    const radii = new Float32Array(count)
    for (let i = 0; i < count; i++) {
      seeds[i * 3] = hash(m.seed + i * 3)
      seeds[i * 3 + 1] = hash(m.seed + i * 3 + 1)
      seeds[i * 3 + 2] = hash(m.seed + i * 3 + 2)
      radii[i] = Math.max(2.5, m.radius * 0.58)
    }
    const plane = new THREE.PlaneGeometry(1, 1)
    const fxGeom = new THREE.InstancedBufferGeometry().copy(plane as unknown as THREE.InstancedBufferGeometry)
    plane.dispose()
    fxGeom.instanceCount = count
    fxGeom.setAttribute('moteSeed', new THREE.InstancedBufferAttribute(seeds, 3))
    fxGeom.setAttribute('moteRadius', new THREE.InstancedBufferAttribute(radii, 1))
    this.fxColor.value.setHex(MONUMENT_ACCENT_HEX[m.kind] ?? 0x48e8d8)
    const fxMesh = new THREE.Mesh(fxGeom, this.fxMaterial)
    fxMesh.frustumCulled = false
    fxMesh.renderOrder = 2
    fxMesh.name = 'monument-resonance'
    registerAcrossWater(fxMesh, 'above')
    this.group.add(fxMesh)
    this.fxMesh = fxMesh

    // Static primitive colliders: each one's own rotation, then the landmark's turn about Y.
    const yawQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw)
    const q = new THREE.Quaternion()
    for (const spec of shape.colliders) {
      const [hx, hy, hz] = spec.h
      const desc = (spec.kind === 'cyl'
        ? RAPIER.ColliderDesc.cylinder(hy * m.scale, hx * m.scale)
        : RAPIER.ColliderDesc.cuboid(hx * m.scale, hy * m.scale, hz * m.scale)
      )
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setFriction(0.8)
      q.copy(yawQ)
      if (spec.q) q.multiply(new THREE.Quaternion(spec.q[0], spec.q[1], spec.q[2], spec.q[3]))
      desc.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      const lx = spec.p[0] * m.scale, lz = spec.p[2] * m.scale
      const ox = lx * cosY + lz * sinY
      const oz = -lx * sinY + lz * cosY
      const oy = spec.p[1] * m.scale
      desc.setTranslation(m.x + ox, m.y + oy, m.z + oz)
      this.colliders.push({ collider: this.world.createCollider(desc), ox, oy, oz })
    }
    this.colTileX = m.x
    this.colTileZ = m.z
    this.place()
  }

  /** Shift Rapier colliders to the tile image nearest the player (`keepSeam()`). */
  syncColliders(px: number, pz: number): void {
    const m = this.placement
    if (!m || !this.colliders.length) return
    const size = this.sampler.data.size
    const wx = nearestImage(m.x, px, size)
    const wz = nearestImage(m.z, pz, size)
    if (wx === this.colTileX && wz === this.colTileZ) return
    this.colTileX = wx
    this.colTileZ = wz
    for (const c of this.colliders) {
      if (c.collider.isValid()) c.collider.setTranslation({ x: wx + c.ox, y: m.y + c.oy, z: wz + c.oz })
    }
  }

  private place(): void {
    const m = this.placement
    if (!m || !this.camera) return
    const cam = this.camera.position
    const size = this.sampler.data.size
    const wx = nearestImage(m.x, cam.x, size)
    const wz = nearestImage(m.z, cam.z, size)
    this.group.position.set(wx, m.y, wz)
    const dist = Math.hypot(wx - cam.x, wz - cam.z)
    this.group.visible = dist <= this.drawDistance + m.radius && !overHorizon(wx, wz, m.radius + 6, m.y + this.height)
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (this.solidMesh) yield this.solidMesh
    if (this.fxMesh) yield this.fxMesh
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(dt: number): void {
    // A new design is new geometry and colliders on the same material: no shader is built.
    if (clampMonumentVariant(worldMonumentVariant.value) !== this.builtVariant) {
      const px = this.colTileX, pz = this.colTileZ
      this.rebuild()
      if (Number.isFinite(px) && Number.isFinite(pz)) this.syncColliders(px, pz)
    }
    this.clock.value += dt
    const eff = Math.max(0, Math.min(2, worldMonumentEffect.value))
    this.effect.value = eff
    if (this.fxMesh) this.fxMesh.visible = eff > 0.01
    this.place()
  }

  dispose(): void {
    this.clear()
    this.solidMaterial.dispose()
    this.fxMaterial.dispose()
    this.scene.remove(this.group)
  }
}
