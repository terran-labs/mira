/**
 * Far terrain as static, error-bounded RTIN chunks (#762, rtin/).
 *  - Every grid node in a chunk lies within its level's bound of the mesh. (A far silhouette off by
 *    tens of metres, the owner's "hills change shape as I drive".)
 *  - Every surface triangle faces up. (Far terrain drawn inside out, or not at all.)
 *  - The same terrain builds the same chunks, and the chunks tile the world exactly. (Gaps; two
 *    players seeing different far shapes.)
 * Reports build time and memory.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { mkdirSync, writeFileSync } from 'node:fs'
import { params } from '../../shared/params'
import { presetCell, QualityGovernor } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import '../../src/world/terrain/settings'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import type { TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { sharedTerrain } from './sharedTerrain'
import { CHUNK_CELLS, MAX_FINEST_CELLS, RTIN_LEVELS, buildRtinChunks } from '../../src/world/terrain/rtin/rtinMesh'
import { RtinTerrain, imageRange } from '../../src/world/terrain/rtin/RtinTerrain'
import { rtinDrawn, rtinFinest, rtinOn, rtinPixels } from '../../src/world/terrain/rtin/rtinParams'
import { createClipmap } from '../../src/world/terrain/clipmap'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { snapRing } from '../../src/world/terrain/clipmapGrid'
import { curveParam, updateCurve } from '../../src/world/curve'
import { sierraBasinFrame } from '../../src/world/terrain/glacialBasinFrame'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

function world(planet: string, seed: number): TerrainData {
  applyPlanet(planet, seed, { nameSeed: 1, fresh: true })
  return sharedTerrain(seed, { ...currentTerrainSettings(), alpineRevision: 1 }, { sealed: true })
}

describe('far terrain RTIN chunks (#762)', () => {
  const report: string[] = []
  afterAll(() => { mkdirSync('/tmp/mira762-lod', { recursive: true }); writeFileSync('/tmp/mira762-lod/rtin-report.txt', report.join('\n') + '\n') })

  for (const [planet, seed] of [['alpine', 373048], ['alpine', 1], ['volcanic', 1]] as const) {
    it(`holds every level's bound and faces up on ${planet} ${seed}`, () => {
      const data = world(planet, seed)
      const build = buildRtinChunks(data)
      const s = new HeightSampler(data)
      report.push(`${planet} ${seed}: ${build.chunks.length} chunks, all levels ${(build.bytes / 1048576).toFixed(1)} MiB, build ${build.ms.toFixed(0)} ms; triangles over the tile by bound: ${RTIN_LEVELS.map((b, k) => `${b} m ${Math.round(build.chunks.reduce((a, c) => a + c.levels[k].triangles, 0) / 1000)}k`).join(', ')}`)
      const span = CHUNK_CELLS * data.cell
      // The chunks tile the world exactly.
      expect(build.chunks.length * span * span).toBe(data.size * data.size)
      for (const chunk of build.chunks.filter((_, i) => i % 9 === 0)) {
        for (const level of chunk.levels) {
          const p = level.positions, idx = level.indices
          let surface = 0
          for (let t = 0; t < idx.length; t += 3) {
            const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3
            const ux = p[b] - p[a], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vz = p[c + 2] - p[a + 2]
            const ny = uz * vx - ux * vz
            if (Math.abs(ux * vz - uz * vx) < 1e-6) continue // a skirt: vertical, no area in plan
            surface++
            expect(ny, `chunk ${chunk.ci},${chunk.cj} ${level.bound} m triangle ${t / 3} faces up`).toBeGreaterThan(0)
            // Every grid node inside the triangle (in plan) lies within the bound of it.
            const xs = [p[a], p[b], p[c]], zs = [p[a + 2], p[b + 2], p[c + 2]]
            const det = (zs[1] - zs[2]) * (xs[0] - xs[2]) + (xs[2] - xs[1]) * (zs[0] - zs[2])
            for (let x = Math.min(...xs); x <= Math.max(...xs); x += data.cell) {
              for (let z = Math.min(...zs); z <= Math.max(...zs); z += data.cell) {
                const l1 = ((zs[1] - zs[2]) * (x - xs[2]) + (xs[2] - xs[1]) * (z - zs[2])) / det
                const l2 = ((zs[2] - zs[0]) * (x - xs[2]) + (xs[0] - xs[2]) * (z - zs[2])) / det
                const l3 = 1 - l1 - l2
                if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue
                const y = l1 * p[a + 1] + l2 * p[b + 1] + l3 * p[c + 1]
                expect(Math.abs(y - s.heightAt(chunk.x0 + x, chunk.z0 + z))).toBeLessThanOrEqual(level.bound + 1e-3)
              }
            }
          }
          expect(surface).toBeGreaterThan(0)
        }
      }
      const again = buildRtinChunks(data)
      expect(again.chunks[5].levels[1].indices).toEqual(build.chunks[5].levels[1].indices)
    })
  }

  it('produces a conforming mesh with zero interior T-junction edges at every level (#762)', () => {
    const data = world('alpine', 373048)
    const build = buildRtinChunks(data)
    const span = CHUNK_CELLS * data.cell
    for (const chunk of build.chunks) {
      for (const level of chunk.levels) {
        const p = level.positions, idx = level.indices
        const edges = new Set<string>()
        for (let t = 0; t < idx.length; t += 3) {
          const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3
          const area = Math.abs((p[b] - p[a]) * (p[c + 2] - p[a + 2]) - (p[b + 2] - p[a + 2]) * (p[c] - p[a]))
          if (area < 1e-6) continue
          const pts = [[p[a], p[a + 2]], [p[b], p[b + 2]], [p[c], p[c + 2]]]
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
        expect(unmatched, `chunk ${chunk.ci},${chunk.cj} bound ${level.bound}m interior T-junctions`).toBe(0)
      }
    }
  })

  it('draws a chunk image over every point of the camera\'s half-tile square, across the wrap', () => {
    // The tile's chunk grid along one axis; any eye; every point of [eye - size/2, eye + size/2]
    // lies in some drawn image, and no two images of one chunk are drawn at the same place.
    const size = 2048, span = 256, starts = Array.from({ length: size / span }, (_, i) => -size / 2 + i * span)
    for (let t = 0; t < 400; t++) {
      const eye = (t * 37.31) % (3 * size) - 1.5 * size
      const drawn: [number, number][] = []
      for (const x0 of starts) {
        const [k0, k1] = imageRange(x0, span, size, eye)
        expect(k1 - k0 + 1).toBeLessThanOrEqual(2)
        for (let k = k0; k <= k1; k++) drawn.push([x0 + k * size, x0 + k * size + span])
      }
      for (let x = eye - size / 2; x <= eye + size / 2; x += 3.7) {
        expect(drawn.some(([a, b]) => x >= a && x <= b), `eye ${eye.toFixed(1)}: ${x.toFixed(1)} uncovered`).toBe(true)
      }
    }
  })

  it('leaves out exactly the cells an inset draws itself, at every level (caves never doubled)', () => {
    const data = world('alpine', 1)
    const n = data.resolution - 1, cell = data.cell, half = data.size / 2
    // Holes like cave mouths: one inside a chunk, one across a chunk border, one across the tile's wrap.
    const holes = new Uint8Array(n * n)
    const blob = (i0: number, j0: number, w: number, h: number) => {
      for (let j = j0; j < j0 + h; j++) for (let i = i0; i < i0 + w; i++) holes[((j + n) % n) * n + ((i + n) % n)] = 1
    }
    blob(100, 140, 7, 5); blob(CHUNK_CELLS * 3 - 3, CHUNK_CELLS * 2 + 10, 6, 9); blob(n - 2, 30, 5, 4)
    const build = buildRtinChunks(data, RTIN_LEVELS, holes)
    for (const chunk of build.chunks) {
      const ci0 = Math.round((chunk.x0 + half) / cell), cj0 = Math.round((chunk.z0 + half) / cell)
      let holeCells = 0
      for (let y = 0; y < CHUNK_CELLS; y++) for (let x = 0; x < CHUNK_CELLS; x++) holeCells += holes[(cj0 + y) * n + ci0 + x]
      for (const level of chunk.levels) {
        const p = level.positions, idx = level.indices
        let area = 0
        for (let t = 0; t < idx.length; t += 3) {
          const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3
          const plan = Math.abs((p[b] - p[a]) * (p[c + 2] - p[a + 2]) - (p[b + 2] - p[a + 2]) * (p[c] - p[a])) / 2
          if (plan < 1e-6) continue
          area += plan
          const gx = Math.floor((p[a] + p[b] + p[c]) / 3 / cell), gz = Math.floor((p[a + 2] + p[b + 2] + p[c + 2]) / 3 / cell)
          expect(holes[(cj0 + gz) * n + ci0 + gx], `chunk ${chunk.ci},${chunk.cj} ${level.bound} m covers a hole cell`).toBe(0)
        }
        // Everything else is still covered: no gap opens round a hole.
        expect(area).toBeCloseTo((CHUNK_CELLS * CHUNK_CELLS - holeCells) * cell * cell, 1)
      }
    }
  })

  it('caps finest-level triangle span to MAX_FINEST_CELLS so deferred farSink never pulls exterior cliffs (#762)', () => {
    const data = world('alpine', 373048)
    const maxSpan = MAX_FINEST_CELLS * data.cell
    for (const levels of [[8, 4], [8, 4, 2], RTIN_LEVELS] as const) {
      const build = buildRtinChunks(data, levels)
      for (const chunk of build.chunks) {
        const finest = chunk.levels[chunk.levels.length - 1]
        const p = finest.positions, idx = finest.indices
        for (let t = 0; t < idx.length; t += 3) {
          const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3
          const area = Math.abs((p[b] - p[a]) * (p[c + 2] - p[a + 2]) - (p[b + 2] - p[a + 2]) * (p[c] - p[a]))
          if (area < 1e-6) continue
          const dx = Math.max(p[a], p[b], p[c]) - Math.min(p[a], p[b], p[c])
          const dz = Math.max(p[a + 2], p[b + 2], p[c + 2]) - Math.min(p[a + 2], p[b + 2], p[c + 2])
          expect(dx, `chunk ${chunk.ci},${chunk.cj} finest ${finest.bound}m dx`).toBeLessThanOrEqual(maxSpan + 1e-4)
          expect(dz, `chunk ${chunk.ci},${chunk.cj} finest ${finest.bound}m dz`).toBeLessThanOrEqual(maxSpan + 1e-4)
        }
      }
    }
  })

  it('keeps each far square stable across render scales but responds to resize, quality and distance (#1022)', () => {
    const data = world('alpine', 373048)
    const { eye, dirX, dirZ } = sierraBasinFrame(data).view
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const mat = new THREE.MeshBasicMaterial()
    const cam = new THREE.PerspectiveCamera(62, 1.6, 0.5, 6000)
    const governor = new QualityGovernor({ level: 4, devicePixelRatio: 1 })
    // At a tall viewport the whole tile fits inside the finest level's distance.
    const fullHeight = 420
    let height = fullHeight, scale = 1
    const renderer = {
      getSize: (v: THREE.Vector2) => v.set(height * cam.aspect, height),
      getPixelRatio: () => scale,
      domElement: { get height() { return Math.floor(height * scale) } },
    }
    const quality = { governor, isUltraCapturing: false }
    const rtin = new RtinTerrain(scene, sampler, cam, () => mat, () => 0, { renderer, quality })
    const saved = [rtinOn, rtinFinest, rtinPixels, curveParam].map(p => [p.def.id, p.value] as const)
    const levels = () => {
      cam.updateMatrixWorld(true)
      updateCurve(cam.position, data.size)
      rtin.update()
      return new Map(scene.getObjectByName('terrain-rtin')!.children.filter(m => m.visible)
        .map(m => [`${m.position.x},${m.position.z}`, m.name]))
    }
    try {
      params.set(rtinOn.def.id, 1)
      params.set(rtinFinest.def.id, 1)
      params.set(rtinPixels.def.id, Number(presetCell(rtinPixels.def.id, governor.level)))
      params.set(curveParam.def.id, 0.03)
      rtin.rebuild()
      const y = sampler.heightAt(eye.x, eye.z) + 40
      cam.position.set(eye.x, y, eye.z)
      cam.lookAt(eye.x + dirX * 500, y, eye.z + dirZ * 500)
      const full = levels()
      expect(new Set(full.values()).size).toBeGreaterThan(1)
      const rungs = governor.ladder.map((_, i) => i)
      for (const rung of [...rungs, ...rungs.reverse()]) {
        governor.rung = rung
        scale = governor.settings.pixelRatio
        expect(levels()).toEqual(full)
      }
      scale = 0.55
      expect(levels()).toEqual(full)
      scale = 1
      expect(levels()).toEqual(full)

      // A different set of visible squares alone does not count as a level change.
      const changed = () => [...levels()].some(([key, name]) => full.has(key) && full.get(key) !== name)
      height = fullHeight / 2
      expect(changed()).toBe(true)
      height = fullHeight
      expect(levels()).toEqual(full)
      governor.setManualLevel(0)
      params.set(rtinPixels.def.id, Number(presetCell(rtinPixels.def.id, governor.level)))
      expect(changed()).toBe(true)
      governor.setManualLevel(4)
      params.set(rtinPixels.def.id, Number(presetCell(rtinPixels.def.id, governor.level)))
      expect(levels()).toEqual(full)
      cam.position.set(eye.x + dirX * 600, y, eye.z + dirZ * 600)
      expect(changed()).toBe(true)
    } finally {
      for (const [id, value] of saved) params.set(id, value)
      rtin.dispose()
      mat.dispose()
    }
  })

  it('culls over-the-horizon chunks on a curved planet, holds LOD hysteresis, and aligns clipmap farBox (#762)', () => {
    const data = world('alpine', 373048)
    const frame = sierraBasinFrame(data)
    const s = new HeightSampler(data)
    const scene = new THREE.Scene()
    const mat = new THREE.MeshBasicMaterial()
    const cam = new THREE.PerspectiveCamera(62, 1.6, 0.5, 6000)
    const prevCurve = curveParam.value
    const prevFinest = rtinFinest.value
    const prevPixels = rtinPixels.value
    const prevOn = rtinOn.value
    const field = new ClipmapField()
    const clip = createClipmap(data, mat, field)
    const rtin = new RtinTerrain(scene, s, cam, () => mat, () => field.farReach.value)
    try {
      params.set(rtinOn.def.id, 1)
      params.set(rtinFinest.def.id, 1)
      params.set(rtinPixels.def.id, 1.5)
      rtin.rebuild()
      const eye = frame.view.eye
      const eyeY = s.heightAt(eye.x, eye.z) + 4
      cam.position.set(eye.x, eyeY, eye.z)
      cam.lookAt(eye.x + frame.view.dirX * 500, eyeY + 60, eye.z + frame.view.dirZ * 500)
      cam.updateMatrixWorld(true)

      // Exact snapped farBox alignment across positive/negative camera positions.
      expect(rtinDrawn.ready).toBe(true)
      clip.updateLod(cam.position)
      const r = Number(clip.group.userData.radius)
      const ox = snapRing(cam.position.x, data.cell), oz = snapRing(cam.position.z, data.cell)
      expect(field.farBox.value.x).toBe(ox - r * data.cell)
      expect(field.farBox.value.y).toBe(oz - r * data.cell)
      expect(field.farBox.value.z).toBe(ox + r * data.cell)
      expect(field.farBox.value.w).toBe(oz + r * data.cell)

      // Spherical horizon culling reduces drawn chunks & triangles at world.curve = 0.75 vs 0.03.
      params.set(curveParam.def.id, 0.03)
      updateCurve(cam.position, data.size)
      rtin.update()
      const flatDrawn = rtin.stats.drawn, flatTris = rtin.stats.triangles

      params.set(curveParam.def.id, 0.75)
      updateCurve(cam.position, data.size)
      rtin.update()
      const curvedDrawn = rtin.stats.drawn, curvedTris = rtin.stats.triangles
      expect(curvedDrawn).toBeGreaterThan(0)
      expect(curvedDrawn).toBeLessThan(flatDrawn)
      expect(curvedTris).toBeLessThan(flatTris)

      // Hysteresis: stepping forward to refine then backing up slightly does not immediately coarsen.
      params.set(rtinPixels.def.id, 3.0)
      params.set(curveParam.def.id, 0.03)
      updateCurve(cam.position, data.size)
      rtin.update()
      // Move 25 m forward then 12 m back; fine chunks refined on approach stay refined within hysteresis.
      cam.position.set(eye.x + frame.view.dirX * 25, eyeY, eye.z + frame.view.dirZ * 25)
      cam.updateMatrixWorld(true)
      updateCurve(cam.position, data.size)
      clip.updateLod(cam.position)
      rtin.update()
      const fineCountAtForward = rtin.stats.byBound['1'] ?? 0
      cam.position.set(eye.x + frame.view.dirX * 13, eyeY, eye.z + frame.view.dirZ * 13)
      cam.updateMatrixWorld(true)
      updateCurve(cam.position, data.size)
      clip.updateLod(cam.position)
      rtin.update()
      const fineCountAfterSmallRetreat = rtin.stats.byBound['1'] ?? 0
      expect(fineCountAfterSmallRetreat).toBeGreaterThanOrEqual(fineCountAtForward - 1)
    } finally {
      params.set(curveParam.def.id, prevCurve)
      params.set(rtinFinest.def.id, prevFinest)
      params.set(rtinPixels.def.id, prevPixels)
      params.set(rtinOn.def.id, prevOn)
      rtin.dispose()
      clip.dispose()
      mat.dispose()
    }
  })
})
