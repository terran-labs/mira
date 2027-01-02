/**
 * Fire tree fern glowing spiral & frond-gap LOD continuity (#2103).
 *
 * Tree fern fiddlehead curls are 5 to 11 cm thick, only 0.7 to 1.3 texels in the 128-px Fire
 * impostor atlas, so 4x4 soft baking and multi-view blending dropped them below alphaTest = 0.5
 * into broken specks while filling narrow gaps between overlapping feathery fronds into a solid
 * dark clump around the ~31 m phone Medium hand-off.
 *
 * Invariants held here:
 * - `growFernSpirals(1)` matches the `mid` fern's three glowing spirals vertex-for-vertex, stays
 *   compact, and carries full warm emissive heat;
 * - `growFernCrown(802)` omits the spirals from the impostor bake without removing fronds or
 *   trunk, freeing crown texels and preventing ghosted spiral specks behind the 3D topper;
 * - `fireFernSpiralReach` / `fireFernSpiralShare` keep the 3D spirals intact across the entire
 *   mid-to-far cross-fade on phone and desktop and dither them out smoothly once sub-pixel;
 * - `FIRE_FERN_LEAF_OPEN` opens soft-baked fern frond gaps while keeping fern trunks, conifers,
 *   and cycads at full coverage, and both shaders compile cleanly on desktop and mobile.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { attribute } from 'three/tsl'
import { frameBasis, hemiOctDecode, impostorGeometry, type ImpostorAtlas } from '../../src/world/terrain/conifers/coniferImpostor'
import {
  FIRE_FERN_LEAF_OPEN,
  fireImpostorLeafScale,
  fireImpostorMaterial,
  fireImpostorThreeWeights,
} from '../../src/world/terrain/fireFlora/fireImpostor'
import {
  fireFernSpiralReach,
  fireFernSpiralShare,
  fireFloraReachesFor,
} from '../../src/world/terrain/fireFlora/FireFlora'
import { grow, growFernCrown, growFernSpirals, seatFireTree } from '../../src/world/terrain/fireFlora/plants'
import { FIRE_FLORA_NIGHT_BOUNCE, fireSurface } from '../../src/world/terrain/fireFlora/surface'
import { lodDitherKeep, lodFadeValue } from '../../src/world/lod/lodFadeNode'
import { lodLevelMesh } from '../../src/world/lod/lodInstances'
import { lodHysteresis } from '../../src/world/lod/lodTransitions'
import { validateShaderMesh } from '../lib/shaderScope'

function rasterizeFernView(geo: THREE.BufferGeometry, d: THREE.Vector3, centerY: number, radius: number, frame = 128, ss = 2) {
  const S = frame * ss
  const alpha = new Float32Array(S * S), leaf = new Float32Array(S * S), zb = new Float32Array(S * S).fill(-Infinity)
  const { right, up } = frameBasis(d)
  const pos = geo.getAttribute('position'), lw = geo.getAttribute('leafWarmth'), idx = geo.index!
  const px = new Float32Array(pos.count), py = new Float32Array(pos.count), pz = new Float32Array(pos.count)
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i) - centerY, z = pos.getZ(i)
    px[i] = ((x * right.x + y * right.y + z * right.z) / (2 * radius) + 0.5) * S
    py[i] = ((x * up.x + y * up.y + z * up.z) / (2 * radius) + 0.5) * S
    pz[i] = x * d.x + y * d.y + z * d.z
  }
  for (let t = 0; t < idx.count; t += 3) {
    const i0 = idx.getX(t), i1 = idx.getX(t + 1), i2 = idx.getX(t + 2)
    const ax = px[i0], ay = py[i0], az = pz[i0], bx = px[i1], by = py[i1], bz = pz[i1], cx = px[i2], cy = py[i2], cz = pz[i2]
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    if (Math.abs(area) < 1e-9) continue
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(S - 1, Math.floor(Math.max(ax, bx, cx)))
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(S - 1, Math.floor(Math.max(ay, by, cy)))
    const isLeaf = lw.getX(i0) > 0.5
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - ax, dy = y + 0.5 - ay
      const w1 = (dx * (cy - ay) - dy * (cx - ax)) / area
      const w2 = (dy * (bx - ax) - dx * (by - ay)) / area
      const w0 = 1 - w1 - w2
      if (w0 < 0 || w1 < 0 || w2 < 0) continue
      const z = w0 * az + w1 * bz + w2 * cz, k = y * S + x
      if (z <= zb[k]) continue
      zb[k] = z
      alpha[k] = 1
      leaf[k] = isLeaf ? 1 : 0
    }
  }
  const outA = new Float32Array(frame * frame), outL = new Float32Array(frame * frame)
  const inv = 1 / (ss * ss)
  for (let y = 0; y < frame; y++) for (let x = 0; x < frame; x++) {
    let sa = 0, sl = 0
    for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
      const k = (y * ss + sy) * S + (x * ss + sx)
      sa += alpha[k]
      sl += leaf[k]
    }
    outA[y * frame + x] = sa * inv
    outL[y * frame + x] = sl * inv
  }
  return { outA, outL }
}

describe('Fire tree fern spiral and frond-gap LOD continuity (#2103)', () => {
  it('builds 3D far fern spirals matching mid geometry vertex-for-vertex with warm emissive curls', () => {
    const mid = grow('fern', 1, 802)
    const spirals = growFernSpirals(1)
    try {
      const sPos = spirals.getAttribute('position')
      const sLw = spirals.getAttribute('leafWarmth')
      const mPos = mid.getAttribute('position')
      const mLw = mid.getAttribute('leafWarmth')
      const tris = spirals.index!.count / 3
      expect(tris).toBeGreaterThan(0)
      expect(tris).toBeLessThanOrEqual(250)

      // Mid fern appends its 3 spirals at the tail of the vertex buffer, so every spiral vertex
      // must match the mid fern's corresponding vertex exactly for a zero-pop crossfade.
      const offset = mPos.count - sPos.count
      expect(offset).toBeGreaterThan(0)
      let curlVerts = 0, stalkVerts = 0, maxY = -Infinity
      for (let i = 0; i < sPos.count; i++) {
        expect(sPos.getX(i)).toBeCloseTo(mPos.getX(offset + i), 5)
        expect(sPos.getY(i)).toBeCloseTo(mPos.getY(offset + i), 5)
        expect(sPos.getZ(i)).toBeCloseTo(mPos.getZ(offset + i), 5)
        expect(sLw.getX(i)).toBe(0)
        expect(sLw.getY(i)).toBeCloseTo(mLw.getY(offset + i), 5)
        if (sLw.getY(i) > 0.1) curlVerts++
        else if (sLw.getY(i) > 0) stalkVerts++
        if (sPos.getY(i) > maxY) maxY = sPos.getY(i)
      }
      expect(curlVerts, 'emissive curl vertices').toBeGreaterThan(0)
      expect(stalkVerts, 'stalk vertices').toBeGreaterThan(0)
      expect(maxY, 'spirals stand above the crown').toBeGreaterThan(8.0)
      for (const a of Object.values(spirals.attributes)) expect(a.array.every(Number.isFinite)).toBe(true)
    } finally {
      mid.dispose()
      spirals.dispose()
    }
  })

  it('omits spirals from the fern impostor bake without removing fronds or shrinking hero meshes', () => {
    const hero = grow('fern', 0, 802)
    const crown = growFernCrown(802)
    try {
      const hLw = hero.getAttribute('leafWarmth')
      const cLw = crown.getAttribute('leafWarmth')
      let heroLeaves = 0, crownLeaves = 0, heroWarm = 0, crownWarm = 0
      for (let i = 0; i < hLw.count; i++) {
        if (hLw.getX(i) > 0.5) heroLeaves++
        if (hLw.getY(i) > 0) heroWarm++
      }
      for (let i = 0; i < cLw.count; i++) {
        if (cLw.getX(i) > 0.5) crownLeaves++
        if (cLw.getY(i) > 0) crownWarm++
      }
      expect(heroWarm, 'hero fern keeps its glowing spirals').toBeGreaterThan(0)
      expect(crownWarm, 'bake-only crown omits spirals so no ghosted specks bake into the atlas').toBe(0)
      expect(crownLeaves, 'bake-only crown retains every frond leaflet').toBe(heroLeaves)

      seatFireTree(hero)
      seatFireTree(crown)
      hero.computeBoundingBox()
      crown.computeBoundingBox()
      const radiusOf = (g: THREE.BufferGeometry) => {
        const b = g.boundingBox!, cy = (b.min.y + b.max.y) / 2, p = g.getAttribute('position')
        let r = 0
        for (let i = 0; i < p.count; i++) r = Math.max(r, Math.hypot(p.getX(i), p.getY(i) - cy, p.getZ(i)))
        return r
      }
      expect(radiusOf(crown)).toBeLessThan(radiusOf(hero))
    } finally {
      hero.dispose()
      crown.dispose()
    }
  })

  it('keeps the 3D spiral topper intact through the mid-to-far hand-off on phone and desktop', () => {
    const margin = lodHysteresis.value
    for (const small of [true, false]) {
      for (const detail of [0.5, 0.75, 0.9, 1]) {
        const [, farSwitch] = fireFloraReachesFor(small, detail)
        const spiralReach = fireFernSpiralReach(small, detail)
        // Must stay comfortably inside the un-faded inner 85% of spiralReach at the impostor switch.
        expect(spiralReach * 0.85, `small=${small} detail=${detail}`).toBeGreaterThan(farSwitch * (1 + margin))
        const atSwitch = farSwitch * (1 + margin)
        for (const mix of [0.25, 0.5, 0.85, 1]) {
          const arriving = lodFadeValue(mix, false, 1)
          const leaving = lodFadeValue(mix, true, 1)
          expect(fireFernSpiralShare(atSwitch, spiralReach, 7, arriving)).toBeCloseTo(arriving, 6)
          expect(fireFernSpiralShare(atSwitch, spiralReach, 7, leaving)).toBeCloseTo(leaving, 6)
        }
        // Smoothly fades to 0 past outer reach so distant background ferns cost zero extra triangles.
        expect(fireFernSpiralShare(spiralReach * 1.05, spiralReach, 7, 1)).toBe(0)
        const nearEdge = fireFernSpiralShare(spiralReach * 0.95, spiralReach, 7, 1)
        expect(nearEdge).toBeGreaterThan(0)
        expect(nearEdge).toBeLessThan(1)
      }
    }
  })

  it('opens soft-baked fern frond gaps via leaf-only scaling while keeping trunks solid and desktop 3-view weights C1-sharp', () => {
    expect(FIRE_FERN_LEAF_OPEN).toBeGreaterThan(0.55)
    expect(FIRE_FERN_LEAF_OPEN).toBeLessThan(0.95)
    // Fern trunk (leaf=0) stays at 1.0; conifers and cycads (open=1) stay at 1.0; fern leaves scale to FIRE_FERN_LEAF_OPEN.
    expect(fireImpostorLeafScale(0, FIRE_FERN_LEAF_OPEN)).toBe(1)
    expect(fireImpostorLeafScale(1, FIRE_FERN_LEAF_OPEN)).toBeCloseTo(FIRE_FERN_LEAF_OPEN, 6)
    expect(fireImpostorLeafScale(1, 1)).toBe(1)

    // Desktop 3-view sharpening preserves vertices, edges, 3-way tie, and unit sum while sharpening dominant views.
    const [v0, v1, v2] = fireImpostorThreeWeights(1, 0, 0)
    expect([v0, v1, v2]).toEqual([1, 0, 0])
    const [e0, e1, e2] = fireImpostorThreeWeights(0.5, 0.5, 0)
    expect(e0).toBeCloseTo(0.5, 6)
    expect(e1).toBeCloseTo(0.5, 6)
    expect(e2).toBe(0)
    const [t0, t1, t2] = fireImpostorThreeWeights(1 / 3, 1 / 3, 1 / 3)
    expect(t0).toBeCloseTo(1 / 3, 6)
    expect(t1).toBeCloseTo(1 / 3, 6)
    expect(t2).toBeCloseTo(1 / 3, 6)
    const [d0, d1, d2] = fireImpostorThreeWeights(0.7, 0.2, 0.1)
    expect(d0 + d1 + d2).toBeCloseTo(1, 6)
    expect(d0).toBeGreaterThan(0.8)

    // Verify leaf-only openness actually increases crown frond-gap porosity on the baked fern crown
    // under 50/50 2-view blending while keeping 100% of the trunk pixels intact.
    const crown = growFernCrown(802)
    seatFireTree(crown)
    crown.computeBoundingBox()
    const box = crown.boundingBox!, centerY = (box.min.y + box.max.y) / 2
    const pos = crown.getAttribute('position')
    let radius = 0
    for (let i = 0; i < pos.count; i++) radius = Math.max(radius, Math.hypot(pos.getX(i), pos.getY(i) - centerY, pos.getZ(i)))
    try {
      const a = rasterizeFernView(crown, hemiOctDecode(2 / 7, 0), centerY, radius, 96, 2)
      const b = rasterizeFernView(crown, hemiOctDecode(3 / 7, 0), centerY, radius, 96, 2)
      let unscaledLeaf = 0, openedLeaf = 0, unscaledTrunk = 0, openedTrunk = 0
      for (let i = 0; i < a.outA.length; i++) {
        const cov = 0.5 * a.outA[i] + 0.5 * b.outA[i]
        const leaf = (0.5 * a.outL[i] + 0.5 * b.outL[i]) / Math.max(cov, 1 / 255)
        const scale = fireImpostorLeafScale(leaf, FIRE_FERN_LEAF_OPEN)
        if (leaf > 0.7) {
          if (cov >= 0.5) unscaledLeaf++
          if (cov * scale >= 0.5) openedLeaf++
        } else if (leaf < 0.1) {
          if (cov >= 0.5) unscaledTrunk++
          if (cov * scale >= 0.5) openedTrunk++
        }
      }
      expect(openedLeaf, 'leaf openness trims partial-alpha gaps between fronds').toBeLessThan(unscaledLeaf)
      expect(openedLeaf, 'crown remains substantial, not eroded').toBeGreaterThan(unscaledLeaf * 0.65)
      expect(openedTrunk, 'trunk wood stays solid').toBeGreaterThanOrEqual(Math.floor(unscaledTrunk * 0.98))
    } finally {
      crown.dispose()
    }
  })

  it('compiles far fern spirals and open-crown impostor materials cleanly on desktop and mobile', () => {
    const map = new THREE.DataTexture(new Uint8Array([40, 210, 165, 255]), 1, 1)
    const spirals = growFernSpirals(1)
    try {
      for (const mobile of [false, true]) {
        const { material, flatLight } = fireSurface(map, mobile, new THREE.Vector3(0.4, 0.7, 0.5).normalize())
        const { mesh: spiralMesh } = lodLevelMesh(spirals, material, 1, 'Fire fern spirals', { tinted: false })
        spiralMesh.count = 1
        expect(validateShaderMesh(spiralMesh), `spirals mobile=${mobile}`).toEqual([])

        const baked = {
          color: map,
          normal: map,
          variants: [
            { radius: 7.1, halfWidth: 7.1, centerY: 5.35, col: 0, row: 0 },
            { radius: 4.94, halfWidth: 4.94, centerY: 3.53, col: 1, row: 0, open: FIRE_FERN_LEAF_OPEN },
            { radius: 2.32, halfWidth: 2.32, centerY: 1.17, col: 2, row: 0 },
          ],
          cols: 3,
          rows: 1,
          frame: 128,
        } as unknown as ImpostorAtlas
        const farGeo = lodLevelMesh(impostorGeometry(1), material, 1, 'far', { tinted: false }).mesh.geometry
        const uniforms = { near: { value: 0 }, band: { value: 1 }, worldSize: { value: 2048 }, far: { value: 900 } }
        const keep = lodDitherKeep(attribute<'float'>('lodFade', 'float'))
        const farMat = fireImpostorMaterial(baked, uniforms, mobile ? 2 : 3, keep, flatLight, {
          bounce: FIRE_FLORA_NIGHT_BOUNCE,
          leafFill: 0.8,
        })
        expect(validateShaderMesh(new THREE.Mesh(farGeo, farMat)), `impostor mobile=${mobile}`).toEqual([])
        farMat.dispose()
        farGeo.dispose()
        material.dispose()
      }
    } finally {
      spirals.dispose()
      map.dispose()
    }
  })
})
