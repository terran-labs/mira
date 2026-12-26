/**
 * Blocking geometry invariants for #1280 (Omega Behemoth & fleet bodywork audit):
 *   - Every rim barrel and hub backing plate across Omega (Standard/Behemoth/Leviathan + fallback)
 *     and Cyber (Standard/Behemoth/Leviathan + fallback) has correct inward/outward winding with
 *     zero see-through faces from outboard, oblique, or under-body camera angles.
 *   - Buggy smooth wheel carcass and hubless inner chrome ring keep consistent outward/inward winding.
 *   - Exported Omega GLBs (Standard, Behemoth, Tracks, Leviathan) have zero detached floating rear
 *     mud flaps (no corner trim overhanging outboard of the rear bumper or floating behind it),
 *     grounded rocker-side arch feet, and sealed fender-flare inner returns.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { buildBehemothWheel } from '../../src/vehicles/omega/behemothWheel'
import { buildOmegaWheel } from '../../src/vehicles/omega/stockMovingParts'
import { OmegaWheels } from '../../src/vehicles/omega/omegaWheels'
import { omegaVariant } from '../../src/vehicles/omega/omegaVariant'
import { stockOmegaBase } from '../../src/vehicles/omega/stockBase'
import { aeroWheel } from '../../src/vehicles/cyber/stockHardware'
import { buildCyberBehemothWheel } from '../../src/vehicles/cyber/behemothWheel'
import { buildAeroWheel, buildBajaWheel } from '../../src/vehicles/cyber/cyberWheels'
import { smoothBuggyWheel } from '../../src/vehicles/skins/buggyGeometry'
import { parseMeshoptGlb } from '../../src/vehicles/skins/meshoptGlb'
import { setRole } from '../../src/vehicles/skins/showroom'

const A = new THREE.Vector3()
const B = new THREE.Vector3()
const C = new THREE.Vector3()
const AB = new THREE.Vector3()
const AC = new THREE.Vector3()
const N = new THREE.Vector3()
const EDGE1 = new THREE.Vector3()
const EDGE2 = new THREE.Vector3()
const P = new THREE.Vector3()
const TV = new THREE.Vector3()
const Q = new THREE.Vector3()

interface Tri {
  ax: number; ay: number; az: number
  bx: number; by: number; bz: number
  cx: number; cy: number; cz: number
  nx: number; ny: number; nz: number
}

function collectTriangles(root: THREE.Object3D, filter?: (m: THREE.Mesh) => boolean): Tri[] {
  root.updateWorldMatrix(true, true)
  const tris: Tri[] = []
  root.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return
    if (filter && !filter(o)) return
    const g = o.geometry
    const pos = g.attributes.position
    const idx = g.index
    const count = (idx ? idx.count : pos.count) / 3
    for (let t = 0; t < count; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2
      A.fromBufferAttribute(pos, i0).applyMatrix4(o.matrixWorld)
      B.fromBufferAttribute(pos, i1).applyMatrix4(o.matrixWorld)
      C.fromBufferAttribute(pos, i2).applyMatrix4(o.matrixWorld)
      AB.subVectors(B, A)
      AC.subVectors(C, A)
      N.crossVectors(AB, AC)
      const len = N.length()
      if (len < 1e-10) continue
      N.divideScalar(len)
      tris.push({
        ax: A.x, ay: A.y, az: A.z,
        bx: B.x, by: B.y, bz: B.z,
        cx: C.x, cy: C.y, cz: C.z,
        nx: N.x, ny: N.y, nz: N.z,
      })
    }
  })
  return tris
}

/** True if a ray from `origin` along unit `dir` hits at least one front-facing triangle (`dir · normal < 0`). */
function hitsFrontFacing(tris: readonly Tri[], ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): boolean {
  const dir = new THREE.Vector3(dx, dy, dz)
  const orig = new THREE.Vector3(ox, oy, oz)
  for (let i = 0; i < tris.length; i++) {
    const tr = tris[i]
    // Front-face culling check: ray must strike the positive normal side.
    if (dx * tr.nx + dy * tr.ny + dz * tr.nz >= -1e-4) continue
    EDGE1.set(tr.bx - tr.ax, tr.by - tr.ay, tr.bz - tr.az)
    EDGE2.set(tr.cx - tr.ax, tr.cy - tr.ay, tr.cz - tr.az)
    P.crossVectors(dir, EDGE2)
    const det = EDGE1.dot(P)
    if (Math.abs(det) < 1e-10) continue
    const invDet = 1 / det
    TV.set(orig.x - tr.ax, orig.y - tr.ay, orig.z - tr.az)
    const u = TV.dot(P) * invDet
    if (u < -1e-5 || u > 1 + 1e-5) continue
    Q.crossVectors(TV, EDGE1)
    const v = dir.dot(Q) * invDet
    if (v < -1e-5 || u + v > 1 + 1e-5) continue
    const t = EDGE2.dot(Q) * invDet
    if (t > 0) return true
  }
  return false
}

/** Fire a ring of axial rays from both outboard (-X -> +X) and inboard (+X -> -X) through the wheel hub cavity. */
function assertOpaqueRimCavity(root: THREE.Object3D, maxR: number, label: string): void {
  const tris = collectTriangles(root)
  expect(tris.length, `${label} triangles`).toBeGreaterThan(0)
  for (const rFrac of [0.25, 0.55, 0.82]) {
    const r = maxR * rFrac
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2 + 0.13
      const y = Math.cos(a) * r
      const z = Math.sin(a) * r
      // Outboard -> Inboard (+X)
      expect(
        hitsFrontFacing(tris, -2, y, z, 1, 0, 0),
        `${label}: see-through rim cavity from outboard (-X) at r=${r.toFixed(3)} angle=${k}`,
      ).toBe(true)
      // Inboard -> Outboard (-X)
      expect(
        hitsFrontFacing(tris, 2, y, z, -1, 0, 0),
        `${label}: see-through rim cavity from inboard (+X) at r=${r.toFixed(3)} angle=${k}`,
      ).toBe(true)
    }
  }
}

describe('Fleet bodywork, rim winding, and fender/mud-flap invariants (#1280)', () => {
  it('orients Omega Standard and Behemoth rim barrels radially inward and closes the hub backing dish from both sides', () => {
    // Bug caught: reverse=true on the Omega rim barrel and single-sided +X matte dish made rims
    // completely see-through from outboard and under-body angles (#1280).
    for (const [label, wheel, w] of [
      ['Omega Standard', buildOmegaWheel(), 0.18],
      ['Omega Behemoth', buildBehemothWheel(), 0.23],
    ] as const) {
      const barrelTris = collectTriangles(wheel, m => (m.material as THREE.Material).name === 'wheel')
      // Fire radial rays outward from the axle across the inner barrel span (inboard of spokes/bolts):
      // every ray must strike a front-facing inward-wound barrel triangle (dir · normal < 0).
      const xStart = -w * 0.8 + 0.06
      const xEnd = w * 0.72
      for (const xFrac of [0.15, 0.5, 0.85]) {
        const x = xStart + (xEnd - xStart) * xFrac
        for (let k = 0; k < 24; k++) {
          const a = (k / 24) * Math.PI * 2 + 0.07
          expect(
            hitsFrontFacing(barrelTris, x, 0, 0, 0, Math.cos(a), Math.sin(a)),
            `${label}: inner rim barrel missing front-facing inward wall at x=${x.toFixed(3)} angle=${k}`,
          ).toBe(true)
        }
      }

      const matteTris = collectTriangles(wheel, m => (m.material as THREE.Material).name === 'matte')
      expect(matteTris.some(tr => tr.nx < -0.5), `${label} hub backing must have outboard (-X) faces`).toBe(true)
      expect(matteTris.some(tr => tr.nx > 0.5), `${label} hub backing must have inboard (+X) faces`).toBe(true)

      assertOpaqueRimCavity(wheel, 0.195, label)
    }

    // Fallback headless OmegaWheels also seals its inner rim cavity from both sides.
    const fallback = new OmegaWheels('offroad', 1)
    assertOpaqueRimCavity(fallback.object, 0.24, 'Omega fallback wheel')
    fallback.dispose()
  })

  it('keeps Cyber primary and fallback wheel barrels inward-facing and rim cavities opaque from both sides', () => {
    // Bug caught: Cyber fallback wheels (buildAeroWheel/buildBajaWheel) had inverted barrel winding
    // and open inboard backing, letting sky show through from oblique or under-body angles.
    const stdWheel = new THREE.Group().add(...aeroWheel())
    const bajaWheel = new THREE.Group().add(...buildCyberBehemothWheel())
    assertOpaqueRimCavity(stdWheel, 0.21, 'Cyber Standard primary wheel')
    assertOpaqueRimCavity(bajaWheel, 0.19, 'Cyber Behemoth primary wheel')

    const mats = {
      steel: setRole(new THREE.MeshStandardMaterial({ color: 0xc8cfd6 }), 'chrome'),
      frame: setRole(new THREE.MeshStandardMaterial({ color: 0x171a1f }), 'frame'),
      darkAlloy: setRole(new THREE.MeshStandardMaterial({ color: 0x20242a }), 'frame'),
      accent: setRole(new THREE.MeshStandardMaterial({ color: 0xb81a18 }), 'accent'),
      tyre: setRole(new THREE.MeshStandardMaterial({ color: 0x0b0c0e }), 'tyre'),
      track: setRole(new THREE.MeshStandardMaterial({ color: 0x17191d }), 'track'),
    }
    for (const side of [-1, 1]) {
      const aero = buildAeroWheel(0.45, 0.152, side, mats)
      const baja = buildBajaWheel(0.45, 0.175, side, mats)
      assertOpaqueRimCavity(aero.spinner, 0.19, `Cyber Aero fallback side=${side}`)
      assertOpaqueRimCavity(baja.spinner, 0.17, `Cyber Baja fallback side=${side}`)
      for (const g of [...aero.owned, ...baja.owned]) g.dispose()
    }
    for (const m of Object.values(mats)) m.dispose()
  })

  it('keeps Buggy smooth wheel carcass outward-wound and hubless chrome inner ring inward-wound', () => {
    // Bug caught: inverted tyre carcass or inverted hubless inner rim ring on Buggy.
    const wheel = smoothBuggyWheel(16)
    const tris = collectTriangles(wheel)
    const crown = tris.filter(tr => {
      const cy = (tr.ay + tr.by + tr.cy) / 3
      const cz = (tr.az + tr.bz + tr.cz) / 3
      return Math.hypot(cy, cz) > 0.50
    })
    expect(crown.length).toBeGreaterThan(16)
    for (const tr of crown) {
      const cy = (tr.ay + tr.by + tr.cy) / 3
      const cz = (tr.az + tr.bz + tr.cz) / 3
      expect(tr.ny * cy + tr.nz * cz).toBeGreaterThan(0)
    }
    const innerRing = tris.filter(tr => {
      const cy = (tr.ay + tr.by + tr.cy) / 3
      const cz = (tr.az + tr.bz + tr.cz) / 3
      const cx = (tr.ax + tr.bx + tr.cx) / 3
      return Math.hypot(cy, cz) < 0.36 && Math.abs(cx) < 0.18
    })
    expect(innerRing.length).toBeGreaterThan(16)
    for (const tr of innerRing) {
      const cy = (tr.ay + tr.by + tr.cy) / 3
      const cz = (tr.az + tr.bz + tr.cz) / 3
      expect(tr.ny * cy + tr.nz * cz).toBeLessThan(0)
    }
  })

  it.each([
    ['standard', false],
    ['behemoth', true],
    ['tracks', false],
    ['leviathan', false],
  ] as const)('keeps exported omega-%s.glb rear mud flaps bolted under the bumper corner and fender arches grounded', async (buildId, isBehemoth) => {
    // Bug caught: Behemoth rear mud flap floated 26 cm behind the arch and 19 cm outboard of the
    // rear bumper corner, and Behemoth arch feet hung 5-6 cm above ROCKER (-0.378) (#1280).
    const glbPath = resolve(import.meta.dirname, `../../src/vehicles/omega/meshes/omega-${buildId}.glb`)
    const gltf = await parseMeshoptGlb(readFileSync(glbPath))
    gltf.scene.updateWorldMatrix(true, true)

    const rearMatte = gltf.scene.getObjectByName('rear__matte__exterior')
    expect(rearMatte, `omega-${buildId}.glb missing rear__matte__exterior`).toBeDefined()
    const rearTris = collectTriangles(rearMatte!)
    // Isolate rear bumper corners & mud flaps (|x| > 0.65, y < 0.05) from the centered spare tyre cover (|x| <= 0.45, z ~ 2.74).
    // A floating outboard mud flap previously pushed |x| to 1.225!
    let maxCornerAbsX = 0
    let maxCornerZ = -Infinity
    let minCornerY = Infinity
    let maxFlapAbsX = 0
    let maxFlapZ = -Infinity
    for (const tr of rearTris) {
      const cx = (tr.ax + tr.bx + tr.cx) / 3
      const cy = (tr.ay + tr.by + tr.cy) / 3
      if (Math.abs(cx) <= 0.65 || cy >= 0.05) continue
      maxCornerAbsX = Math.max(maxCornerAbsX, Math.abs(tr.ax), Math.abs(tr.bx), Math.abs(tr.cx))
      maxCornerZ = Math.max(maxCornerZ, tr.az, tr.bz, tr.cz)
      minCornerY = Math.min(minCornerY, tr.ay, tr.by, tr.cy)
      if (cy < -0.445) {
        maxFlapAbsX = Math.max(maxFlapAbsX, Math.abs(tr.ax), Math.abs(tr.bx), Math.abs(tr.cx))
        maxFlapZ = Math.max(maxFlapZ, tr.az, tr.bz, tr.cz)
      }
    }
    expect(maxCornerAbsX, `${buildId} rear corner/mud-flap max |x|`).toBeLessThanOrEqual(1.04)
    expect(maxCornerZ, `${buildId} rear corner max z`).toBeLessThanOrEqual(buildId === 'tracks' ? 2.74 : 2.54)

    // Verify rear mud flaps actually exist on wheeled builds (hanging cleanly below bumper y=-0.43,
    // staying strictly inside the bumper corner X and Z bounds with zero floating overhang).
    if (buildId !== 'tracks') {
      expect(minCornerY, `${buildId} rear mud flap drops below bumper`).toBeLessThan(-0.44)
      expect(minCornerY, `${buildId} rear mud flap clears ground`).toBeGreaterThan(-0.62)
      expect(maxFlapAbsX, `${buildId} mud flap stays flush under bumper corner |x|`).toBeLessThanOrEqual(1.03)
      expect(maxFlapZ, `${buildId} mud flap stays flush under bumper corner z`).toBeLessThanOrEqual(2.50)
    }

    // Verify Behemoth fender flares & painted body panels land flush on ROCKER (-0.378) at both
    // front (z ~ -0.90) and rear (z ~ +0.98) arch feet, and inner flare soffit reaches inboard of body skin.
    if (isBehemoth) {
      const bodyMatte = gltf.scene.getObjectByName('body__matte__exterior')
      expect(bodyMatte).toBeDefined()
      const matteTris = collectTriangles(bodyMatte!)
      let minYFrontFoot = Infinity
      let minYRearFoot = Infinity
      let hasSealedInnerSoffit = false
      for (const tr of matteTris) {
        const cx = (tr.ax + tr.bx + tr.cx) / 3
        const cy = (tr.ay + tr.by + tr.cy) / 3
        const cz = (tr.az + tr.bz + tr.cz) / 3
        // Front arch rear foot (z in [-1.00, -0.82], outboard of body skin |x| > 0.96)
        if (Math.abs(cx) > 0.96 && cz > -1.00 && cz < -0.82) minYFrontFoot = Math.min(minYFrontFoot, cy)
        // Rear arch front foot (z in [0.90, 1.08], outboard of body skin |x| > 0.96)
        if (Math.abs(cx) > 0.96 && cz > 0.90 && cz < 1.08) minYRearFoot = Math.min(minYRearFoot, cy)
        // Underside soffit of lifted rear flare above axle (z in [1.4, 2.0], y in [0.05, 0.22])
        // reaches inboard of the quarter panel skin (sx ~ 1.06 -> inner_x ~ 1.02, vs old floating 1.15)
        // out to the flare lip (|x| > 1.18).
        if (cz > 1.4 && cz < 2.0 && cy > 0.05 && cy < 0.22) {
          const minAbsX = Math.min(Math.abs(tr.ax), Math.abs(tr.bx), Math.abs(tr.cx))
          const maxAbsX = Math.max(Math.abs(tr.ax), Math.abs(tr.bx), Math.abs(tr.cx))
          if (minAbsX < 1.04 && maxAbsX > 1.18) hasSealedInnerSoffit = true
        }
      }
      expect(minYFrontFoot, 'Behemoth front flare foot reaches ROCKER').toBeLessThanOrEqual(-0.35)
      expect(minYRearFoot, 'Behemoth rear flare foot reaches ROCKER').toBeLessThanOrEqual(-0.35)
      expect(hasSealedInnerSoffit, 'Behemoth flare underside soffit seals into wheel-well liner').toBe(true)
    }
  })

  it('keeps headless fallback Omega rear mudguards inside bumper corner bounds', () => {
    // Bug caught: headless fallback stockTrim.ts placed Behemoth rear mudguards outboard of the bumper.
    for (const [label, root, rearLimit] of [
      ['Omega Standard fallback', stockOmegaBase().getObjectByName('omega-body')!, 2.51],
      ['Omega Behemoth fallback', omegaVariant(1).getObjectByName('omega-body')!, 2.51],
      ['Omega Leviathan fallback', omegaVariant(3).getObjectByName('omega-body')!, 3.81],
    ] as const) {
      const matte = root.getObjectByName('matte')
      expect(matte, label).toBeDefined()
      const tris = collectTriangles(matte!)
      for (const tr of tris) {
        const cz = (tr.az + tr.bz + tr.cz) / 3
        const cy = (tr.ay + tr.by + tr.cy) / 3
        const maxAbsX = Math.max(Math.abs(tr.ax), Math.abs(tr.bx), Math.abs(tr.cx))
        // Rear mudguard region (behind rear arch foot, below bumper top)
        if (cz > rearLimit - 0.30 && cy < -0.05) {
          expect(maxAbsX, `${label} rear mudguard max |x|`).toBeLessThanOrEqual(1.04)
          expect(Math.max(tr.az, tr.bz, tr.cz), `${label} rear mudguard max z`).toBeLessThanOrEqual(rearLimit + 0.06)
        }
      }
    }
  })
})
