/**
 * Blocking invariants for the owner-locked Fleet-Wide Tire Standard (Option A Hybrid,
 * 10 December 2026, #451; AGENTS.md, docs/ART-STYLE.md, src/vehicles/PATTERN.md Rule 10):
 *   - Never double-stack 3D crown tread lugs on top of the unified procedural `tyre` TSL shader.
 *   - Road/standard tires (Buggy, Omega Standard/Leviathan, Cyber Standard) use a smooth carcass
 *     plus the unified procedural `tyre` shader.
 *   - Heavy off-road tires (Omega Behemoth, Cyber Behemoth/Leviathan) add macro 3D outer-shoulder
 *     buttress lugs strictly on the outer sidewall shoulder while keeping a smooth crown.
 *   - Distant LOD1 and LOD2 builds drop all lug geometry to plain smooth wheels or cylinders.
 */
import { stockOmegaBase } from '../../src/vehicles/omega/stockBase'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { distantBuggyBody, smoothBuggyWheel } from '../../src/vehicles/skins/buggyGeometry'
import { mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'
import { roleOf, setRole, setTyreBumpScale, tyreBumpScale } from '../../src/vehicles/skins/showroom'
import { OmegaBody } from '../../src/vehicles/omega/omegaBody'
import { OmegaWheels } from '../../src/vehicles/omega/omegaWheels'
import { CYBER_WHEELS } from '../../src/vehicles/cyber/Cyber'
import { stockCyberBase } from '../../src/vehicles/cyber/stockBase'
import { CyberSkin, cyberDeltaGlbUrl, cyberWheelKind } from '../../src/vehicles/cyber/CyberSkin'
import { buildAeroWheel, buildBajaWheel } from '../../src/vehicles/cyber/cyberWheels'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { CYBER_SHAPE } from '../../src/vehicles/cyber/shape'

const PUBLIC_ROOT = path.resolve(__dirname, '../../public')
const loader = new GLTFLoader()

function parseGlb(publicUrl: string): Promise<GLTF> {
  const filePath = path.join(PUBLIC_ROOT, publicUrl.replace(/^\//, ''))
  const buf = fs.readFileSync(filePath)
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
  return new Promise((resolve, reject) => loader.parse(ab, '', resolve, reject))
}

interface TyreStats {
  triangles: number
  maxX: number
  maxR: number
  crownCount: number
  crownSpread: number
  shoulderCount: number
}

/** Measure tyre-rubber vertices in wheel frame (axle along X). */
function measureTyre(root: THREE.Object3D, includeMesh: (mesh: THREE.Mesh) => boolean): TyreStats {
  root.updateMatrixWorld(true)
  let triangles = 0
  let maxX = 0
  let maxR = 0
  const pts: [number, number][] = []
  const v = new THREE.Vector3()
  root.traverse(o => {
    if (!(o instanceof THREE.Mesh) || !includeMesh(o)) return
    const g = o.geometry
    const pos = g.attributes.position
    const sid = g.attributes.surfaceId
    const surfaces = mergedSurfaces.get(o.material as THREE.Material)
    const tyreSurfaceIdx = surfaces ? surfaces.findIndex(m => roleOf(m) === 'tyre') : -1
    if (surfaces && tyreSurfaceIdx < 0) return

    if (surfaces && sid) {
      // Count only triangles belonging to the tyre surface inside a merged mesh.
      const idx = g.index
      const triCount = (idx ? idx.count : pos.count) / 3
      for (let t = 0; t < triCount; t++) {
        const a = idx ? idx.getX(t * 3) : t * 3
        if (Math.round(sid.getX(a)) === tyreSurfaceIdx) triangles++
      }
      for (let i = 0; i < pos.count; i++) {
        if (Math.round(sid.getX(i)) !== tyreSurfaceIdx) continue
        v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld)
        const r = Math.hypot(v.y, v.z)
        const ax = Math.abs(v.x)
        if (ax > maxX) maxX = ax
        if (r > maxR) maxR = r
        pts.push([ax, r])
      }
      return
    }

    triangles += (g.index ? g.index.count : pos.count) / 3
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld)
      const r = Math.hypot(v.y, v.z)
      const ax = Math.abs(v.x)
      if (ax > maxX) maxX = ax
      if (r > maxR) maxR = r
      pts.push([ax, r])
    }
  })

  // Any vertex strictly inside the tread crown band (|x| <= 0.65 * maxX, r >= 0.85 * maxR)
  // must sit on a smooth carcass with zero protruding 3D crown lug blocks.
  const crown = pts.filter(([ax, r]) => ax <= maxX * 0.65 && r >= maxR * 0.85)
  let crownSpread = 0
  if (crown.length > 0) {
    let minR = Infinity, maxCrownR = -Infinity
    for (const [, r] of crown) {
      if (r < minR) minR = r
      if (r > maxCrownR) maxCrownR = r
    }
    crownSpread = maxCrownR - minR
  }
  const shoulderCount = pts.filter(([ax, r]) => ax > maxX * 0.72 && r >= maxR * 0.78).length
  return { triangles: Math.round(triangles), maxX, maxR, crownCount: crown.length, crownSpread, shoulderCount }
}

function countTriangles(root: THREE.Object3D): number {
  let n = 0
  root.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return
    n += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3
  })
  return Math.round(n)
}

describe('Fleet-Wide Tire Standard (Option A Hybrid)', () => {
  it('enables unified procedural tyre tread relief by default across all wheeled vehicles', () => {
    // Bug caught: tyreBumpScale accidentally left at 0 disables procedural tread across the fleet.
    expect(tyreBumpScale.value).toBe(1)
    setTyreBumpScale(0.5)
    expect(tyreBumpScale.value).toBe(0.5)
    setTyreBumpScale(1)
    expect(tyreBumpScale.value).toBe(1)

    // Every wheeled vehicle maps its rubber material to the shared 'tyre' showroom role.
    const buggyWheel = smoothBuggyWheel(16)
    const buggyMesh = buggyWheel.children[0] as THREE.Mesh
    const buggySources = mergedSurfaces.get(buggyMesh.material as THREE.Material)!
    expect(buggySources.some(m => roleOf(m) === 'tyre')).toBe(true)

    const omegaBody = new OmegaBody()
    expect(roleOf(omegaBody.glbMaterial('tyre')!)).toBe('tyre')
    omegaBody.dispose()

    const cyberSkin = new CyberSkin(CYBER_WHEELS, CYBER_SHAPE, CYBER_CONFIG.standard)
    expect(roleOf(cyberSkin.mapGlbMaterial('CyberTyre'))).toBe('tyre')
    cyberSkin.dispose()
  })

  it('keeps Buggy road tires smooth with zero 3D crown lugs at LOD0, LOD1, and LOD2', () => {
    // Bug caught: 3D crown lugs added to Buggy wheels double-stack with the unified `tyre` bump shader.
    const lod0 = measureTyre(smoothBuggyWheel(16), () => true)
    const lod1 = measureTyre(smoothBuggyWheel(12), () => true)
    expect(lod0.triangles).toBeGreaterThan(0)
    expect(lod0.crownSpread).toBeLessThanOrEqual(0.001)
    expect(lod1.crownSpread).toBeLessThanOrEqual(0.001)
    expect(lod1.triangles).toBeLessThan(lod0.triangles)

    const farBody = distantBuggyBody(new THREE.Color(0x4488cc), new THREE.Color(0xffaa22), true)
    expect(countTriangles(farBody)).toBeLessThanOrEqual(500)
  })

  it('enforces Option A Hybrid on shipped Omega GLB wheels (smooth Standard, macro-shoulder Behemoth, lug-free LODs)', async () => {
    const [baseGltf, offroadGltf] = await Promise.all([
      { scene: stockOmegaBase() },
      parseGlb('/models/vehicles/omega-delta-offroad.glb'),
    ])
    const roadWheel = baseGltf.scene.getObjectByName('omega-wheel')!
    const hybridWheel = offroadGltf.scene.getObjectByName('omega-wheel')!
    const isTyre = (m: THREE.Mesh) => (m.material as THREE.Material)?.name === 'tyre'

    const road = measureTyre(roadWheel, isTyre)
    const hybrid = measureTyre(hybridWheel, isTyre)

    // Bug caught: 3D crown lugs exported onto Omega road or Behemoth wheel double-stack with procedural tread.
    expect(road.triangles).toBeGreaterThan(0)
    expect(road.crownSpread).toBeLessThanOrEqual(0.002)
    expect(hybrid.crownSpread).toBeLessThanOrEqual(0.002)

    // Bug caught: Behemoth off-road wheel loses its macro 3D outer-shoulder buttress lugs.
    expect(hybrid.triangles).toBeGreaterThan(road.triangles)
    expect(hybrid.shoulderCount).toBeGreaterThan(road.shoulderCount * 2)

    // Bug caught: Omega LOD1/LOD2 carry heavy tire lug geometry instead of plain cylinders.
    expect(countTriangles(offroadGltf.scene.getObjectByName('omega-lod1')!)).toBeLessThanOrEqual(3000)
    expect(countTriangles(offroadGltf.scene.getObjectByName('omega-lod2')!)).toBeLessThanOrEqual(750)
  })

  it('enforces Option A Hybrid on shipped Cyber GLB wheels (smooth Standard, macro-shoulder Behemoth & Leviathan, plain LODs)', async () => {
    expect(cyberWheelKind(CYBER_CONFIG.standard)).toBe('aero')
    expect(cyberWheelKind(CYBER_CONFIG.knobby)).toBe('baja')
    expect(cyberWheelKind(CYBER_CONFIG.leviathan)).toBe('baja')

    const [baseGltf, behemothGltf] = await Promise.all([
      { scene: stockCyberBase() },
      parseGlb(cyberDeltaGlbUrl(CYBER_CONFIG.knobby)!),
    ])
    const roadWheel = baseGltf.scene.getObjectByName('Wheel_Spin')!
    const hybridWheel = behemothGltf.scene.getObjectByName('Wheel_Spin')!
    const isTyre = (m: THREE.Mesh) => (m.material as THREE.Material)?.name === 'CyberTyre'

    const road = measureTyre(roadWheel, isTyre)
    const hybrid = measureTyre(hybridWheel, isTyre)

    // Bug caught: 3D crown lugs exported onto Cyber road or hybrid wheel double-stack with procedural tread.
    expect(road.triangles).toBeGreaterThan(0)
    expect(road.crownSpread).toBeLessThanOrEqual(0.002)
    expect(hybrid.crownSpread).toBeLessThanOrEqual(0.002)

    // Bug caught: Cyber Behemoth/Leviathan wheel loses its macro 3D outer-shoulder buttress lugs.
    expect(hybrid.triangles).toBeGreaterThan(road.triangles)
    expect(hybrid.shoulderCount).toBeGreaterThan(road.shoulderCount * 2)

    // Bug caught: Cyber LOD1/LOD2 keep full-detail wheels visible or blow their triangle budgets.
    const skin = new CyberSkin(CYBER_WHEELS, CYBER_SHAPE, CYBER_CONFIG.knobby)
    skin.attachGlbAssets(baseGltf.scene, behemothGltf.scene, behemothGltf.scene)
    const lod1 = skin.object.getObjectByName('cyber-lod1')!
    const lod2 = skin.object.getObjectByName('cyber-lod2')!
    expect(countTriangles(lod1)).toBeLessThanOrEqual(3000)
    expect(countTriangles(lod2)).toBeLessThanOrEqual(750)
    skin.dispose()
  })

  it('keeps Omega and Cyber procedural fallback wheels compliant with Option A Hybrid (zero 3D crown lugs)', () => {
    const omegaRoad = new OmegaWheels('road', 4)
    const omegaOffroad = new OmegaWheels('offroad', 4)
    const isOmegaRubber = (m: THREE.Mesh) => roleOf(m.material as THREE.Material) === 'tyre'
    const oRoad = measureTyre(omegaRoad.object, isOmegaRubber)
    const oOff = measureTyre(omegaOffroad.object, isOmegaRubber)
    expect(oRoad.crownSpread).toBeLessThanOrEqual(0.002)
    expect(oOff.crownSpread).toBeLessThanOrEqual(0.002)
    expect(oOff.triangles).toBeGreaterThan(oRoad.triangles)
    expect(oOff.shoulderCount).toBeGreaterThan(oRoad.shoulderCount)

    const mats = {
      steel: setRole(new THREE.MeshStandardMaterial({ color: 0xc8cfd6 }), 'chrome'),
      frame: setRole(new THREE.MeshStandardMaterial({ color: 0x171a1f }), 'frame'),
      darkAlloy: setRole(new THREE.MeshStandardMaterial({ color: 0x20242a }), 'frame'),
      accent: setRole(new THREE.MeshStandardMaterial({ color: 0xb81a18 }), 'accent'),
      tyre: setRole(new THREE.MeshStandardMaterial({ color: 0x0b0c0e }), 'tyre'),
      track: setRole(new THREE.MeshStandardMaterial({ color: 0x17191d }), 'track'),
    }
    const cRoadCorner = buildAeroWheel(0.45, 0.152, 1, mats)
    const cBajaCorner = buildBajaWheel(0.45, 0.175, 1, mats)
    const cRoad = measureTyre(cRoadCorner.spinner, () => true)
    const cBaja = measureTyre(cBajaCorner.spinner, () => true)
    // Aero wheel has a subtle 1.2% center profile groove; zero protruding 3D crown lugs on either wheel.
    expect(cRoad.crownSpread).toBeLessThanOrEqual(0.45 * 0.02)
    expect(cBaja.crownSpread).toBeLessThanOrEqual(0.002)
    expect(cBaja.triangles).toBeGreaterThan(cRoad.triangles)
    expect(cBaja.shoulderCount).toBeGreaterThan(cRoad.shoulderCount)
    for (const g of [...cRoadCorner.owned, ...cBajaCorner.owned]) g.dispose()
    for (const m of Object.values(mats)) m.dispose()
  })
})
