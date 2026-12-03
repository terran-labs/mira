/**
 * Draws the sunken structures on an ocean world's bed (`buildSunkenLayout`), their deep glow
 * signal beams, and keeps their Rapier colliders. Zero models or bitmaps: each wreck and beam
 * column is built at run time from its site's seed (sunkenStructures.ts), and all structures share
 * one solid material plus one additive beam material so shader work compiles once at startup.
 */
import * as THREE from 'three/webgpu'
import {
  attribute, float, mix, modelPosition, mx_noise_float, normalWorld, positionGeometry, positionLocal, positionWorld, sin, smoothstep, uniform, uv, vec3,
} from 'three/tsl'
import type { System } from '../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { retire } from '../../core/retire'
import { nearestImage } from '../../../shared/wrap'
import { applyCurve, markStaticCurveTree, overHorizon } from '../curve'
import { seaLevel, seaSettled } from '../seaLevel'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { solidGeometry } from './BenthicReef'
import { conduitGlow, nightVisNode, wakeFlare } from './bioGlow'
import { MONUMENT_ACCENT_HEX } from './monumentShapes'
import type { HeightSampler } from './sampler'
import { worldSeaKind } from './settings'
import {
  SUNKEN_KIND, SUNKEN_MARKER_COLOR, buildSunkenLayout, buildSunkenShape, starshipRearTunnel, worldSunkenGlow,
  type SunkenSite,
} from './sunkenStructures'

interface Placed {
  site: SunkenSite
  mesh: THREE.Mesh
  beam: THREE.Mesh | null
  tunnel: { center: readonly [number, number, number]; along: readonly [number, number, number] } | null
  height: number
  colliders: { collider: RAPIER.Collider }[]
  tileX: number
  tileZ: number
}

function beamGeometry(site: SunkenSite, sea: number): THREE.BufferGeometry {
  const pos: number[] = []
  const uvs: number[] = []
  const col: number[] = []
  const alpha: number[] = []

  const pushColor = (c: THREE.Color, a: number): void => {
    col.push(c.r, c.g, c.b)
    alpha.push(a)
  }

  const addRibbon = (cx: number, y0: number, cz: number, height: number, w0: number, w1: number, ang: number, c: THREE.Color, a: number): void => {
    const dx = Math.cos(ang), dz = Math.sin(ang)
    const x0a = cx - dx * w0, z0a = cz - dz * w0
    const x0b = cx + dx * w0, z0b = cz + dz * w0
    const x1a = cx - dx * w1, z1a = cz - dz * w1
    const x1b = cx + dx * w1, z1b = cz + dz * w1
    const y1 = y0 + height
    pos.push(x0a, y0, z0a, x0b, y0, z0b, x1b, y1, z1b)
    pos.push(x0a, y0, z0a, x1b, y1, z1b, x1a, y1, z1a)
    uvs.push(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1)
    for (let k = 0; k < 6; k++) pushColor(c, a)
  }

  const s = site.scale
  let color = new THREE.Color(0x4ef2ff)
  let baseStrength = 0.24
  let cx = 0, cz = 0, baseY = 6 * s, height = 24, w0 = 3.2 * s, w1 = 6.4 * s

  if (site.kind === SUNKEN_KIND.beacon) {
    color = new THREE.Color(0xffb84d)
    baseY = 15.6 * s
    cx = 0; cz = 0
    height = site.breaching ? 20 : Math.max(12, Math.min(46, (sea - site.y) - baseY + 0.5))
    w0 = 2.6 * s
    w1 = site.breaching ? 6.8 * s : 7.8 * s
    baseStrength = site.breaching ? 0.34 : 0.42
  } else if (site.kind === SUNKEN_KIND.ringGate) {
    color = new THREE.Color(MONUMENT_ACCENT_HEX[site.look] ?? 0x48e8d8)
    baseY = 4.6 * s
    cx = 0; cz = 0
    height = Math.max(16, Math.min(40, (sea - site.y) - baseY - 0.5))
    w0 = 4.6 * s
    w1 = 9.0 * s
    baseStrength = 0.34
    // Translucent crossed bore curtain shimmering inside the gate ring.
    const r = 11.2 * s
    addRibbon(0, baseY - r, 0, r * 2, r, r, 0, color, 0.16)
    addRibbon(0, baseY - r, 0, r * 2, r, r, Math.PI * 0.5, color, 0.12)
  } else if (site.kind === SUNKEN_KIND.starship) {
    const t = starshipRearTunnel(site)
    cx = t.center[0] * s; baseY = (t.center[1] + 4.8) * s; cz = t.center[2] * s
    height = Math.max(12, Math.min(26, (sea - site.y) - baseY - 0.5))
    w0 = 3.0 * s; w1 = 5.6 * s
    baseStrength = 0.22
  } else if (site.kind === SUNKEN_KIND.sunkenTemple) {
    color = new THREE.Color(MONUMENT_ACCENT_HEX[site.look] ?? 0x48e8d8)
    cx = 0; baseY = 9.0 * s; cz = 0
    height = Math.max(14, Math.min(30, (sea - site.y) - baseY - 0.5))
    w0 = 3.0 * s; w1 = 6.6 * s
    baseStrength = 0.30
  } else if (site.kind === SUNKEN_KIND.hydroObservatory) {
    color = new THREE.Color(0x7ef7ff)
    cx = 0; baseY = 12.0 * s; cz = 0
    height = Math.max(14, Math.min(34, (sea - site.y) - baseY - 0.5))
    w0 = 3.2 * s; w1 = 7.4 * s
    baseStrength = 0.34
  } else if (site.kind === SUNKEN_KIND.sporeSpire) {
    color = new THREE.Color(MONUMENT_ACCENT_HEX[site.look] ?? 0x52ff9a)
    cx = 0; baseY = 10.0 * s; cz = 0
    height = Math.max(14, Math.min(34, (sea - site.y) - baseY - 0.5))
    w0 = 3.4 * s; w1 = 7.6 * s
    baseStrength = 0.36
  } else {
    cx = 0; baseY = 7.6 * s; cz = 0
    height = Math.max(12, Math.min(26, (sea - site.y) - baseY - 0.5))
    w0 = 3.4 * s; w1 = 6.2 * s
    baseStrength = 0.24
  }

  for (let i = 0; i < 4; i++) addRibbon(cx, baseY, cz, height, w0, w1, (i * Math.PI) / 4, color, baseStrength)

  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  g.setAttribute('beamAlpha', new THREE.Float32BufferAttribute(alpha, 1))
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

export class SunkenStructures implements System {
  private readonly group = new THREE.Group()
  private readonly material = new THREE.MeshStandardNodeMaterial({ vertexColors: true })
  private readonly beamMaterial: THREE.MeshBasicNodeMaterial
  private readonly clock = uniform(0)
  private readonly glowScale = uniform(1)
  private readonly seaUniform = uniform(0)
  private readonly growthTintVec = new THREE.Vector3(0.27, 0.72, 0.60)
  private readonly growthTint = uniform(this.growthTintVec)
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
    // Alloy & monolith stone under the sea: silt and underwater growth fade above `seaLevel()`.
    const surf = attribute('surf', 'vec2')
    const mottle = mx_noise_float(positionLocal.mul(0.55)).mul(0.14).add(mx_noise_float(positionLocal.mul(4.3)).mul(0.06))
    const patch = mx_noise_float(positionLocal.mul(0.23)).mul(0.5).add(0.5)
    const submerged = float(1).sub(smoothstep(this.seaUniform.sub(0.8), this.seaUniform.add(0.4), positionWorld.y))
    const settled = smoothstep(0.15, 0.85, normalWorld.y).mul(0.75).add(patch.mul(0.35))
    const growth = smoothstep(0.35, 0.95, settled).mul(float(1).sub(surf.x)).mul(float(1).sub(surf.y.mul(0.5))).mul(submerged)
    const base = attribute('color', 'vec3').mul(mottle.add(1))
    const mat = this.material
    mat.colorNode = mix(vec3(1, 1, 1), this.growthTint.mul(0.62), growth).mul(mottle.add(1))
    mat.roughnessNode = mix(mix(float(0.82), float(0.3), surf.y), float(0.95), growth)
    mat.metalnessNode = mix(float(0.1), float(0.45), surf.y).mul(float(1).sub(growth))
    // Made light, not living light: segmented inlays that change in steps (`conduitGlow`), in the
    // structure's own metres so the segments stay put on it. A vehicle within 16 m wakes them.
    mat.emissiveNode = conduitGlow({
      color: base,
      mask: surf.x,
      pos: positionGeometry,
      site: modelPosition.x.mul(0.0131).add(modelPosition.z.mul(0.0173)).fract(),
      near: wakeFlare(positionWorld, 16).toVarying('vSunkenNear'),
    }).mul(6.8).mul(this.glowScale)
    applyCurve(mat)

    // One shared additive beam material for deep wreck beacons & alien gate resonance columns.
    const beamMat = new THREE.MeshBasicNodeMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    })
    const uEdge = smoothstep(float(0), float(0.5), uv().x).mul(smoothstep(float(1), float(0.5), uv().x))
    const vFade = smoothstep(float(0), float(0.08), uv().y).mul(float(1).sub(smoothstep(float(0.18), float(1), uv().y)).pow(1.4))
    const beamPulse = sin(this.clock.mul(1.25).sub(uv().y.mul(2.4))).mul(0.16).add(0.84)
    beamMat.colorNode = attribute('color', 'vec3')
    beamMat.opacityNode = uEdge.pow(1.4).mul(vFade).mul(beamPulse).mul(attribute('beamAlpha', 'float')).mul(this.glowScale).mul(float(1).add(nightVisNode.mul(0.85)))
    applyCurve(beamMat)
    this.beamMaterial = beamMat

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
      if (p.beam) {
        unregisterAcrossWater(p.beam)
        this.group.remove(p.beam)
        p.beam.geometry.dispose()
        retire(p.beam)
      }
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
    this.seaUniform.value = Number.isFinite(sea) ? sea : 0
    const look = Math.max(0, Math.min(8, Math.round(data.settings.look)))
    const tintHex = look === 8 ? 0x72d85a : look === 2 || look === 4 ? 0x58c4d8 : look === 3 ? 0x42e096 : look === 6 || look === 1 ? 0xd48e48 : 0x46b89a
    const c = new THREE.Color(tintHex)
    this.growthTintVec.set(c.r, c.g, c.b)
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
      mesh.castShadow = site.breaching
      mesh.receiveShadow = true
      mesh.name = 'sunken-structure'
      this.group.add(mesh)

      const bGeom = beamGeometry(site, sea)
      const beamMesh = new THREE.Mesh(bGeom, this.beamMaterial)
      beamMesh.rotation.y = yaw
      beamMesh.renderOrder = 2
      beamMesh.name = 'sunken-beam'
      registerAcrossWater(beamMesh, site.breaching ? 'above' : 'below')
      this.group.add(beamMesh)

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
      const tunnel = site.kind === SUNKEN_KIND.starship ? starshipRearTunnel(site) : null
      this.placed.push({ site, mesh, beam: beamMesh, tunnel, height: shape.top * site.scale, colliders, tileX: site.x, tileZ: site.z })
    }
    markStaticCurveTree(this.group)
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
    const glowActive = this.glowScale.value > 0.01
    for (const p of this.placed) {
      const wx = nearestImage(p.site.x, cam.x, size)
      const wz = nearestImage(p.site.z, cam.z, size)
      p.mesh.position.set(wx, p.site.y, wz)
      const dist = Math.hypot(wx - cam.x, wz - cam.z)
      const vis = dist <= this.drawDistance + p.site.radius && !overHorizon(wx, wz, p.site.radius + 6, p.site.y + Math.max(p.height, 42))
      p.mesh.visible = vis
      if (p.beam) {
        p.beam.position.set(wx, p.site.y, wz)
        p.beam.visible = vis && glowActive
      }
    }
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    // One material per kind: warm one shadow-caster (if any), one non-caster, and one beam mesh.
    let warmedCaster = false
    let warmedPlain = false
    let warmedBeam = false
    for (const p of this.placed) {
      if (p.mesh.castShadow && !warmedCaster) { warmedCaster = true; yield p.mesh }
      else if (!p.mesh.castShadow && !warmedPlain) { warmedPlain = true; yield p.mesh }
      if (p.beam && !warmedBeam) { warmedBeam = true; yield p.beam }
      if (warmedCaster && warmedPlain && warmedBeam) break
    }
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(dt: number): void {
    const sea = seaLevel()
    const kind = worldSeaKind.value as number
    if (!this.built || kind !== this.builtSeaKind || (sea !== this.builtSea && seaSettled())) this.rebuild()
    this.clock.value += dt
    this.glowScale.value = Math.max(0, Math.min(2, worldSunkenGlow.value))
    if (Number.isFinite(sea)) this.seaUniform.value = sea
    this.place()
  }

  dispose(): void {
    this.clear()
    this.material.dispose()
    this.beamMaterial.dispose()
    this.scene.remove(this.group)
  }
}
