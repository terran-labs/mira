/**
 * River stones across the edge of a wrapping world (#998).
 *
 * Bugs these catch:
 *   - crossing a wrapping world's 2,048 m edge carries the camera by +-worldSize and updates
 *     `seamShift` (#784), while `shadeLeanBed` (phones up to High) and `shadeRiverBed` (desktop
 *     and phones above High) previously read raw `positionWorld`, scrambling every gravel stone,
 *     breakup wave, cobble/boulder layer and caustic dapple at the moment of the wrap;
 *   - passing raw `p` instead of `shadeAt(p)` (or duplicating the shift instead of reusing
 *     terrain's `pN`) regresses either seam continuity or mobile shader cost;
 *   - compiled terrain shaders on mobile lean or desktop full tiers fail WGSL/GLSL scoping or
 *     exceed the 16-sampler WebGPU budget.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { carrySeamShift, resetSeamShift, seamShift } from '../../src/world/terrain/seamShift'
import { GRAVEL_SPAN, RIVER_STONE_LAYERS, RiverBed } from '../../src/world/water/riverBed'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => {
  resetSeamShift()
  params.set(qualityProfile.def.id, qualityProfile.def.default)
})

const WORLD_SIZE = 2048

function makeTerrainMesh(material: THREE.Material): THREE.Mesh {
  const geom = new THREE.PlaneGeometry(16, 16, 2, 2)
  geom.rotateX(-Math.PI / 2)
  const count = geom.attributes.position.count
  geom.setAttribute('volcanic', new THREE.BufferAttribute(new Float32Array(count), 1))
  geom.setAttribute('road', new THREE.BufferAttribute(new Float32Array(count).fill(100), 1))
  geom.setAttribute('cavity', new THREE.BufferAttribute(new Float32Array(count), 1))
  return new THREE.Mesh(geom, material)
}

/** Pure JS twin of `shadeLeanBed` pattern inputs at world (x, z) with the active seamShift. */
function leanBedPatterns(x: number, z: number, useShift: boolean) {
  const s = seamShift.value as THREE.Vector2
  const qx = useShift ? x + s.x : x
  const qz = useShift ? z + s.y : z
  const u = qx / GRAVEL_SPAN
  const v = qz / GRAVEL_SPAN
  const uvFracX = u - Math.floor(u)
  const uvFracZ = v - Math.floor(v)
  const patchU = u / 5.3 + 0.37
  const patchV = v / 5.3 + 0.37
  const drift = Math.sin(qx * 0.83 + Math.sin(qz * 0.61) * 1.7) * Math.sin(qz * 0.71 + Math.sin(qx * 0.47) * 1.9) * 0.5
  return { qx, qz, uvFracX, uvFracZ, patchU: patchU - Math.floor(patchU), patchV: patchV - Math.floor(patchV), drift }
}

/** Pure JS twin of `shadeRiverBed` stone layer cells at world (x, z) with the active seamShift. */
function fullBedStoneCells(x: number, z: number, useShift: boolean) {
  const s = seamShift.value as THREE.Vector2
  const qx = useShift ? x + s.x : x
  const qz = useShift ? z + s.y : z
  return RIVER_STONE_LAYERS.map(({ size, shift }) => ({
    cellX: Math.floor((qx + shift) / size - 0.5),
    cellZ: Math.floor((qz + shift) / size - 0.5),
    localX: ((qx + shift) / size) - Math.floor((qx + shift) / size),
    localZ: ((qz + shift) / size) - Math.floor((qz + shift) / size),
  }))
}

describe('river stones across the edge of a wrapping world (#998)', () => {
  it('keeps lean-mobile gravel, breakup patches, slow waves and full stone cells bit-exact across +-worldSize wraps', () => {
    resetSeamShift()
    const px = 1021.37
    const pz = -318.62
    const leanBefore = leanBedPatterns(px, pz, true)
    const fullBefore = fullBedStoneCells(px, pz, true)

    // Without seamShift, a 2,048 m wrap scrambles gravel UVs (5.04 m does not divide 2,048 m)
    // and every stone layer (0.085, 0.21, 0.47 m).
    const rawWrappedLean = leanBedPatterns(px - WORLD_SIZE, pz, false)
    expect(Math.abs(rawWrappedLean.uvFracX - leanBefore.uvFracX)).toBeGreaterThan(0.2)
    expect(Math.abs(rawWrappedLean.drift - leanBefore.drift)).toBeGreaterThan(0.05)
    const rawWrappedFull = fullBedStoneCells(px - WORLD_SIZE, pz, false)
    for (let i = 0; i < RIVER_STONE_LAYERS.length; i++) {
      expect(rawWrappedFull[i].cellX).not.toBe(fullBefore[i].cellX)
    }

    // With carrySeamShift across X, Z, and diagonal wraps, every stone and wave stays bit-exact.
    let x = px
    let z = pz
    for (const [dx, dz] of [
      [-WORLD_SIZE, 0],
      [0, WORLD_SIZE],
      [-WORLD_SIZE, -WORLD_SIZE],
      [WORLD_SIZE, 0],
      [WORLD_SIZE, 0],
    ] as const) {
      expect(carrySeamShift(dx, dz, WORLD_SIZE)).toBe(false)
      x += dx
      z += dz
      const leanAfter = leanBedPatterns(x, z, true)
      expect(leanAfter.qx).toBeCloseTo(leanBefore.qx, 10)
      expect(leanAfter.qz).toBeCloseTo(leanBefore.qz, 10)
      expect(leanAfter.uvFracX).toBeCloseTo(leanBefore.uvFracX, 10)
      expect(leanAfter.uvFracZ).toBeCloseTo(leanBefore.uvFracZ, 10)
      expect(leanAfter.patchU).toBeCloseTo(leanBefore.patchU, 10)
      expect(leanAfter.patchV).toBeCloseTo(leanBefore.patchV, 10)
      expect(leanAfter.drift).toBeCloseTo(leanBefore.drift, 10)
      const fullAfter = fullBedStoneCells(x, z, true)
      for (let i = 0; i < RIVER_STONE_LAYERS.length; i++) {
        expect(fullAfter[i].cellX).toBe(fullBefore[i].cellX)
        expect(fullAfter[i].cellZ).toBe(fullBefore[i].cellZ)
        expect(fullAfter[i].localX).toBeCloseTo(fullBefore[i].localX, 10)
        expect(fullAfter[i].localZ).toBeCloseTo(fullBefore[i].localZ, 10)
      }
    }
  })

  it('keeps the camera-centred RiverBed field continuous across a seam crossing', () => {
    const reaches = [{
      width: 10,
      points: [
        { x: 1000, y: 20, z: -20 },
        { x: 1048, y: 16, z: 20 },
      ],
    }]
    const bed = new RiverBed(reaches, WORLD_SIZE, 12)
    const sampleAt = (eyeX: number, eyeZ: number, wx: number, wz: number) => {
      bed.update(eyeX, eyeZ)
      const n = Math.sqrt(bed.rows.length - 1)
      const ox = bed.rows[0].x
      const oz = bed.rows[0].y
      const gx = Math.round((wx - ox) / 4)
      const gz = Math.round((wz - oz) / 4)
      return bed.rows[1 + gz * n + gx].clone()
    }
    const before = sampleAt(1024, 0, 1024, 0)
    expect(before.x).toBeGreaterThan(4)
    const afterX = sampleAt(1024 - WORLD_SIZE, 0, 1024 - WORLD_SIZE, 0)
    expect(afterX.x).toBeCloseTo(before.x, 6)
    expect(afterX.y).toBeCloseTo(before.y, 6)
    expect(afterX.z).toBeCloseTo(before.z, 6)
    expect(afterX.w).toBeCloseTo(before.w, 6)
  })

  it('reads every river-bed pattern and caustic dapple at the shifted coordinate while keeping bed lookup on raw p', () => {
    const riverBedSrc = readFileSync(resolve(import.meta.dirname, '../../src/world/water/riverBed.ts'), 'utf8')
    // Must import and default to shadeAt(p).
    expect(riverBedSrc).toMatch(/import\s*\{[^}]*\bshadeAt\b[^}]*\}\s*from\s*'\.\.\/terrain\/seamShift'/)
    expect(riverBedSrc).toContain('const q = view.shaded ?? shadeAt(p)')
    // River field lookup and water height stay on raw `p`.
    expect(riverBedSrc).toContain('const grid = p.xz.sub(origin.xy)')
    expect(riverBedSrc).toContain('const nominal = bed.y.sub(p.y)')
    // No pattern, gravel UV, slow wave, stone placement, or caustic dapple reads raw `p`.
    expect(riverBedSrc).not.toMatch(/uvAt\s*:\s*Node\s*=\s*p\.xz/)
    expect(riverBedSrc).not.toMatch(/sin\(p\.x\.mul\(0\.83\)/)
    expect(riverBedSrc).not.toMatch(/fastNoise3\(vec3\(p\.xz/)
    expect(riverBedSrc).not.toMatch(/const laid = p\.xz/)
    expect(riverBedSrc).not.toMatch(/causticWeb\(p\.xz/)

    // Terrain material reuses its already-computed `pN` (zero extra mobile GPU shift ALU).
    const materialSrc = readFileSync(resolve(import.meta.dirname, '../../src/world/terrain/material.ts'), 'utf8')
    expect(materialSrc).toMatch(/shadeRiverBed\(p,\s*out,\s*\{[\s\S]*?\bshaded:\s*pN\b/)

    // Both precision paths use the shared receiver for river and sea caustics.
    const receiver = readFileSync(resolve(import.meta.dirname, '../../src/world/water/underwater.ts'), 'utf8')
    expect(receiver).toContain('pXZ: shadeAt(p).xz')
    expect(receiver).toContain('const proj = shadeAt(p).xz.sub(causticSunShift')
  })

  it('compiles terrain with river bed cleanly in WGSL and GLSL on both mobile lean and desktop full tiers within sampler budget', () => {
    for (const [label, profile] of [
      ['mobile-lean (shadeLeanBed)', 1],
      ['desktop-full (shadeRiverBed)', 2],
    ] as const) {
      params.set(qualityProfile.def.id, profile)
      const terrain = createTerrainMaterial()
      terrain.setLook(2, false, false, 120)
      const mesh = makeTerrainMesh(terrain.material)
      try {
        for (const [Builder, lang] of [[THREE.WGSLNodeBuilder, 'wgsl'], [THREE.GLSLNodeBuilder, 'glsl']] as const) {
          const st = buildStages(mesh, Builder)
          expect(shaderScopeErrors(st.vertex, st.fragment, lang), `${label} (${lang})`).toEqual([])
          if (lang === 'wgsl') {
            const samplers = (st.fragment.match(/:\s*sampler\b/g) ?? []).length
            expect(samplers, `${label} WGSL samplers`).toBeLessThanOrEqual(16)
          }
        }
      } finally {
        mesh.geometry.dispose()
        terrain.dispose()
      }
    }
  })
})
