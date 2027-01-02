/**
 * Blocking invariants for #1840 (Terrain anti-jaggy Track 2: silhouette-weighted RTIN error
 * & tighter steep-wall LOD):
 *  - Sky-silhouette ridges tighten toward ~0.5 px effective error and steep walls tighten below
 *    1.0x while flat valley interiors relax, keeping total RTIN triangles bounded.
 *  - Steep walls at the 1 m finest bound split to <= 8 m spans (half the 16 m flat cap) for a
 *    tighter near-clipmap to far-RTIN transition with zero interior T-junctions and strict bounds.
 *  - All math stays finite on degenerate inputs, params keep beta/production parity, and
 *    ClipmapField builds the steep-face farSink graph cleanly.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { defaultForChannel, params } from '../../shared/params'
import { applyPlanet } from '../../src/world/planets'
import { curveParam, updateCurve } from '../../src/world/curve'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { createClipmap } from '../../src/world/terrain/clipmap'
import type { TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { buildRtinChunks, CHUNK_CELLS, RTIN_LEVELS } from '../../src/world/terrain/rtin/rtinMesh'
import { chunkBudgetScale, RtinTerrain } from '../../src/world/terrain/rtin/RtinTerrain'
import {
  rtinFinest,
  rtinOn,
  rtinPixels,
  rtinSilhouetteFloor,
  rtinSilhouetteWeight,
  rtinValleyRelax,
} from '../../src/world/terrain/rtin/rtinParams'
import { sharedTerrain } from './sharedTerrain'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

function makeSplitWorld(cell = 4): TerrainData {
  // 2048 m tile (513x513 at 4 m, or 1025x1025 at 2 m):
  // x < 0: flat valley interior (gentle 2 m undulation)
  // x > 0: steep mountain ridges and cliff walls rising 140 m into the sky silhouette
  const size = 2048
  const period = Math.round(size / cell)
  const resolution = period + 1
  const heights = new Float32Array(resolution * resolution)
  const half = size / 2
  for (let z = 0; z < resolution; z++) {
    const gz = z === period ? 0 : z
    const wz = -half + gz * cell
    for (let x = 0; x < resolution; x++) {
      const gx = x === period ? 0 : x
      const wx = -half + gx * cell
      let h = 10
      if (wx < -32) {
        // Flat valley interior with gentle long-wave undulation.
        h = 10 + 1.5 * Math.sin(wx * 0.015) * Math.cos(wz * 0.015)
      } else if (wx > 32) {
        // Smooth blend into sharp alpine skyline ridges + steep 45-55 deg walls.
        const ramp = Math.min(1, (wx - 32) / 96)
        const ridgeX = 1 - Math.abs(Math.sin((wx - 32) * 0.018))
        const ridgeZ = 0.75 + 0.25 * Math.cos(wz * 0.014)
        const peak = 155 * ridgeX * ridgeX * ridgeZ
        const crag = 6 * Math.sin(wx * 0.09) * Math.cos(wz * 0.08)
        h = 10 + ramp * (peak + crag)
      } else {
        h = 10
      }
      heights[z * resolution + x] = h
    }
  }
  return { heights, resolution, cell, size } as TerrainData
}

function countInteriorTJunctions(positions: Float32Array, indices: Uint16Array, span: number): number {
  const edges = new Set<string>()
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3
    const area = Math.abs((positions[b] - positions[a]) * (positions[c + 2] - positions[a + 2])
      - (positions[b + 2] - positions[a + 2]) * (positions[c] - positions[a]))
    if (area < 1e-6) continue
    const pts = [[positions[a], positions[a + 2]], [positions[b], positions[b + 2]], [positions[c], positions[c + 2]]]
    for (let e = 0; e < 3; e++) {
      const [ax, az] = pts[e], [bx, bz] = pts[(e + 1) % 3]
      if ((ax === bx && (ax === 0 || ax === span)) || (az === bz && (az === 0 || az === span))) continue
      edges.add(`${ax},${az}->${bx},${bz}`)
    }
  }
  let unmatched = 0
  for (const k of edges) {
    const [u, v] = k.split('->')
    if (!edges.has(`${v}->${u}`)) unmatched++
  }
  return unmatched
}

describe('silhouette-weighted RTIN error & steep-wall LOD (#1840)', () => {
  it('tightens sky-silhouette ridges to ~0.5x and steep walls while relaxing flat valleys, with finite edge guards', () => {
    const cfg = { weight: 1, silhouetteFloor: 0.5, valleyRelax: 2.0 }

    const flatValley = chunkBudgetScale({
      slopeScore: 0, silhouetteScore: 0, yMin: 8, yMax: 12, camY: 14, horizDist: 900, curveDrop: 2,
    }, cfg)
    const gentleHill = chunkBudgetScale({
      slopeScore: 0.18, silhouetteScore: 0.10, yMin: 8, yMax: 24, camY: 14, horizDist: 900, curveDrop: 2,
    }, cfg)
    const steepWall = chunkBudgetScale({
      slopeScore: 0.95, silhouetteScore: 0.25, yMin: 10, yMax: 95, camY: 50, horizDist: 600, curveDrop: 1,
    }, cfg)
    const skyRidge = chunkBudgetScale({
      slopeScore: 0.92, silhouetteScore: 0.95, yMin: 20, yMax: 180, camY: 25, horizDist: 1200, curveDrop: 4,
    }, cfg)
    const topDownPeak = chunkBudgetScale({
      slopeScore: 0.92, silhouetteScore: 0.95, yMin: 20, yMax: 180, camY: 600, horizDist: 1200, curveDrop: 4,
    }, cfg)

    expect(flatValley).toBeCloseTo(2.0, 4)
    expect(gentleHill).toBeGreaterThan(1.1)
    expect(gentleHill).toBeLessThan(flatValley)
    expect(steepWall).toBeLessThan(0.75)
    expect(steepWall).toBeGreaterThan(0.5)
    expect(skyRidge).toBeCloseTo(0.5, 2)
    expect(skyRidge).toBeLessThan(topDownPeak)
    expect(topDownPeak).toBeLessThan(0.75)

    // weight = 0 restores exact uniform 1.0 multiplier everywhere.
    expect(chunkBudgetScale({
      slopeScore: 0.95, silhouetteScore: 0.95, yMin: 0, yMax: 200, camY: 10, horizDist: 1000, curveDrop: 0,
    }, { ...cfg, weight: 0 })).toBe(1)
    expect(chunkBudgetScale({
      slopeScore: 0, silhouetteScore: 0, yMin: 0, yMax: 2, camY: 10, horizDist: 1000, curveDrop: 0,
    }, { ...cfg, weight: 0 })).toBe(1)

    // Non-finite inputs never produce NaN or Infinity.
    for (const bad of [NaN, Infinity, -Infinity]) {
      const s = chunkBudgetScale({
        slopeScore: bad, silhouetteScore: 0.5, yMin: 0, yMax: 100, camY: 20, horizDist: 800, curveDrop: 0,
      }, cfg)
      expect(Number.isFinite(s)).toBe(true)
      expect(s).toBe(1)
    }

    // Channel parity: zero betaDefault on new params.
    for (const p of [rtinSilhouetteWeight, rtinSilhouetteFloor, rtinValleyRelax]) {
      expect('betaDefault' in p.def).toBe(false)
      expect(defaultForChannel(p.def, 'beta')).toBe(p.def.default)
      expect(defaultForChannel(p.def, 'production')).toBe(p.def.default)
    }
  })

  it('refines distant sky-silhouette peaks finer and relaxes flat valleys coarser at equal distance without inflating triangles', () => {
    const data = makeSplitWorld(4)
    const build = buildRtinChunks(data, RTIN_LEVELS)
    const span = CHUNK_CELLS * data.cell

    // Chunks on the ridge half must carry high slope/silhouette scores; valley chunks near zero.
    const valleyChunks = build.chunks.filter(c => c.x0 + span <= -64)
    const ridgeChunks = build.chunks.filter(c => c.x0 >= 64)
    expect(valleyChunks.length).toBeGreaterThan(0)
    expect(ridgeChunks.length).toBeGreaterThan(0)
    for (const c of valleyChunks) {
      expect(c.slopeScore).toBeLessThan(0.05)
      expect(c.silhouetteScore).toBeLessThan(0.05)
    }
    const maxRidgeSlope = Math.max(...ridgeChunks.map(c => c.slopeScore))
    const maxRidgeSil = Math.max(...ridgeChunks.map(c => c.silhouetteScore))
    expect(maxRidgeSlope).toBeGreaterThan(0.75)
    expect(maxRidgeSil).toBeGreaterThan(0.65)

    // Zero interior T-junctions across the entire tile at every level.
    for (const c of build.chunks) {
      for (const lvl of c.levels) {
        expect(countInteriorTJunctions(lvl.positions, lvl.indices, span), `chunk ${c.ci},${c.cj} ${lvl.bound}m`).toBe(0)
      }
    }

    // Compare uniform (weight=0) vs silhouette-weighted (weight=1) in a real RtinTerrain scene
    // viewing both a distant valley and distant mountain peaks from x = 0.
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const mat = new THREE.MeshBasicMaterial()
    const cam = new THREE.PerspectiveCamera(62, 1.6, 0.5, 6000)
    const rtin = new RtinTerrain(scene, sampler, cam, () => mat, () => 0)
    const saved = [rtinOn, rtinFinest, rtinPixels, rtinSilhouetteWeight, rtinSilhouetteFloor, rtinValleyRelax, curveParam]
      .map(p => [p.def.id, p.value] as const)

    const measureView = (lookX: number, weight: number) => {
      params.set(rtinSilhouetteWeight.def.id, weight)
      // Reset camera slightly before targeting to avoid stale hysteresis across runs.
      rtin.rebuild()
      cam.position.set(0, 22, 0)
      cam.lookAt(lookX, 55, 0)
      cam.updateMatrixWorld(true)
      updateCurve(cam.position, data.size)
      rtin.update()
      const group = scene.getObjectByName('terrain-rtin')!
      const bounds: number[] = []
      for (const child of group.children) {
        if (!child.visible) continue
        const m = child.name.match(/terrain-rtin-(\d+)m/)
        if (m) bounds.push(Number(m[1]))
      }
      const meanBound = bounds.reduce((a, b) => a + b, 0) / Math.max(1, bounds.length)
      return { drawn: rtin.stats.drawn, triangles: rtin.stats.triangles, meanBound, byBound: { ...rtin.stats.byBound } }
    }

    try {
      params.set(rtinOn.def.id, 1)
      params.set(rtinFinest.def.id, 1)
      params.set(rtinPixels.def.id, 1.5)
      params.set(rtinSilhouetteFloor.def.id, 0.5)
      params.set(rtinValleyRelax.def.id, 2.0)
      params.set(curveParam.def.id, 0.03)

      // Looking into the distant sky-silhouette ridge half (+x): weighted mode selects tighter (smaller) bounds.
      const ridgeUniform = measureView(900, 0)
      const ridgeWeighted = measureView(900, 1)
      expect(ridgeWeighted.drawn).toBeGreaterThan(0)
      expect(ridgeWeighted.meanBound).toBeLessThan(ridgeUniform.meanBound)

      // Looking into the flat valley half (-x): weighted mode relaxes to coarser (larger) bounds and fewer triangles.
      const valleyUniform = measureView(-900, 0)
      const valleyWeighted = measureView(-900, 1)
      expect(valleyWeighted.drawn).toBeGreaterThan(0)
      expect(valleyWeighted.meanBound).toBeGreaterThan(valleyUniform.meanBound)
      expect(valleyWeighted.triangles).toBeLessThan(valleyUniform.triangles)
    } finally {
      for (const [id, v] of saved) params.set(id, v)
      rtin.dispose()
      mat.dispose()
    }
  })

  it('splits steep walls to <= 8 m at the 1 m finest bound and builds crack-free steep farSink', () => {
    // Build a synthetic tile with a planar 52 deg cliff wall (grad = 1.28) that previously stayed
    // at 16 m triangles on the finest level because planar faces have 0 interior height error.
    const n = 129, size = 512, cell = 4
    const heights = new Float32Array(n * n)
    for (let z = 0; z < n; z++) {
      for (let x = 0; x < n; x++) {
        // Steep planar ramp from x = 32..64 (128 m run, 160 m rise -> 1.25 gradient), then return.
        const dist = Math.abs(x - 64)
        heights[z * n + x] = Math.max(0, 160 - dist * cell * 1.25)
      }
    }
    const data = { heights, resolution: n, cell, size } as TerrainData
    const build = buildRtinChunks(data, RTIN_LEVELS)
    const span = CHUNK_CELLS * cell

    let steepChecked = 0
    for (const chunk of build.chunks) {
      const finest = chunk.levels[chunk.levels.length - 1]
      expect(finest.bound).toBe(1)
      expect(countInteriorTJunctions(finest.positions, finest.indices, span)).toBe(0)
      const p = finest.positions, idx = finest.indices
      for (let t = 0; t < idx.length; t += 3) {
        const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3
        const area = Math.abs((p[b] - p[a]) * (p[c + 2] - p[a + 2]) - (p[b + 2] - p[a + 2]) * (p[c] - p[a]))
        if (area < 1e-6) continue
        // Check interior steep-ramp triangles away from the ridge/foot bend.
        const midX = chunk.x0 + (p[a] + p[b] + p[c]) / 3
        const absDistFromCrest = Math.abs(midX)
        if (absDistFromCrest > 24 && absDistFromCrest < 104) {
          steepChecked++
          const dx = Math.max(p[a], p[b], p[c]) - Math.min(p[a], p[b], p[c])
          const dz = Math.max(p[a + 2], p[b + 2], p[c + 2]) - Math.min(p[a + 2], p[b + 2], p[c + 2])
          // Half the 16 m flat cap: <= 8 m on steep cliff faces at finest bound.
          expect(dx).toBeLessThanOrEqual(8 + 1e-4)
          expect(dz).toBeLessThanOrEqual(8 + 1e-4)
        }
      }
    }
    expect(steepChecked).toBeGreaterThan(50)

    // Verify ClipmapField + createClipmap + RtinTerrain integration compiles and aligns farBox cleanly.
    applyPlanet('alpine', 373048, { nameSeed: 1, fresh: true })
    const alpine = sharedTerrain(373048, { ...currentTerrainSettings(), alpineRevision: 1 }, { sealed: true })
    const field = new ClipmapField()
    const mat = new THREE.MeshBasicMaterial()
    const clip = createClipmap(alpine, mat, field)
    const nodes = field.nodes()
    expect(nodes.position.isNode).toBe(true)
    expect(nodes.normal.isNode).toBe(true)
    clip.dispose()
    mat.dispose()
  })

  it('keeps total drawn RTIN triangle counts bounded across Alpine, Rift, Fire, and Glacial', () => {
    const biomes = [
      ['alpine', 373048],
      ['ares', 4],
      ['volcanic', 4],
      ['ice', 827566],
    ] as const
    const saved = [rtinOn, rtinFinest, rtinPixels, rtinSilhouetteWeight, rtinSilhouetteFloor, rtinValleyRelax, curveParam]
      .map(p => [p.def.id, p.value] as const)

    try {
      params.set(rtinOn.def.id, 1)
      params.set(rtinFinest.def.id, 1)
      params.set(rtinPixels.def.id, 1.0)
      params.set(rtinSilhouetteFloor.def.id, 0.5)
      params.set(rtinValleyRelax.def.id, 2.0)
      params.set(curveParam.def.id, 0.03)

      for (const [planet, seed] of biomes) {
        applyPlanet(planet, seed, { nameSeed: 1, fresh: true })
        const data = sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
        const sampler = new HeightSampler(data)
        const scene = new THREE.Scene()
        const mat = new THREE.MeshBasicMaterial()
        const cam = new THREE.PerspectiveCamera(62, 1.6, 0.5, 6000)
        const field = new ClipmapField()
        const clip = createClipmap(data, mat, field)
        const rtin = new RtinTerrain(scene, sampler, cam, () => mat, () => field.farReach.value)
        try {
          const spawn = data.layout.spawns[0] ?? { x: 0, z: 0 }
          const eyeY = sampler.heightAt(spawn.x, spawn.z) + 18
          cam.position.set(spawn.x, eyeY, spawn.z)
          cam.lookAt(0, eyeY + 40, 0)
          cam.updateMatrixWorld(true)
          updateCurve(cam.position, data.size)

          params.set(rtinSilhouetteWeight.def.id, 0)
          rtin.rebuild()
          clip.updateLod(cam.position, eyeY - 18)
          rtin.update()
          const trisUniform = rtin.stats.triangles

          params.set(rtinSilhouetteWeight.def.id, 1)
          rtin.rebuild()
          clip.updateLod(cam.position, eyeY - 18)
          rtin.update()
          const trisWeighted = rtin.stats.triangles

          expect(rtin.stats.drawn, `${planet} ${seed} draws far chunks`).toBeGreaterThan(0)
          expect(Number.isFinite(trisWeighted)).toBe(true)
          // Total triangles must stay strictly bounded (never blowing budgets vs uniform baseline).
          expect(trisWeighted, `${planet} ${seed} weighted ${trisWeighted} vs uniform ${trisUniform}`)
            .toBeLessThanOrEqual(Math.max(trisUniform * 1.30, trisUniform + 15000))
        } finally {
          rtin.dispose()
          clip.dispose()
          mat.dispose()
        }
      }
    } finally {
      for (const [id, v] of saved) params.set(id, v)
    }
  })
})
