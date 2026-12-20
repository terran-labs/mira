/**
 * Far terrain as static, error-bounded RTIN chunks (#762, rtin/).
 *  - Every grid node in a chunk lies within its level's bound of the mesh. (A far silhouette off by
 *    tens of metres, the owner's "hills change shape as I drive".)
 *  - Every surface triangle faces up. (Far terrain drawn inside out, or not at all.)
 *  - The same terrain builds the same chunks, and the chunks tile the world exactly. (Gaps; two
 *    players seeing different far shapes.)
 * Reports build time, memory and the triangles and draws from the lake's opening view.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { writeFileSync } from 'node:fs'
import { applyPlanet } from '../../src/world/planets'
import '../../src/world/terrain/settings'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { CHUNK_CELLS, RTIN_LEVELS, buildRtinChunks } from '../../src/world/terrain/rtin/rtinMesh'
import { sierraBasinFrame } from '../../src/world/terrain/sierraBasinFrame'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

function world(planet: string, seed: number): TerrainData {
  applyPlanet(planet, seed, { nameSeed: 1, fresh: true })
  const data = generateTerrain(seed, { ...currentTerrainSettings(), alpineRevision: 1 })
  sealSeam(data)
  return data
}

describe('far terrain RTIN chunks (#762)', () => {
  const report: string[] = []
  afterAll(() => writeFileSync('/tmp/mira762-lod/rtin-report.txt', report.join('\n') + '\n'))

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

  it('reports what the opening view draws on desktop High and phone Medium', async () => {
    const data = world('alpine', 373048)
    const frame = sierraBasinFrame(data)
    const s = new HeightSampler(data)
    for (const [label, viewH, aspect, levels, pixels] of [['desktop High', 900, 1.6, RTIN_LEVELS, 1.5], ['phone Medium', 759, 351 / 759, [8, 4, 2], 1.5], ['phone Medium 3 px', 759, 351 / 759, [8, 4, 2], 3]] as const) {
      const build = buildRtinChunks(data, levels)
      const cam = new THREE.PerspectiveCamera(62, aspect, 0.5, 6000)
      const eye = frame.view.eye
      cam.position.set(eye.x, s.heightAt(eye.x, eye.z) + 4, eye.z)
      cam.lookAt(eye.x + frame.view.dirX * 500, s.heightAt(eye.x, eye.z) + 60, eye.z + frame.view.dirZ * 500)
      cam.updateMatrixWorld(true)
      const fr = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse))
      const span = CHUNK_CELLS * data.cell, size = data.size
      const perPixel = 2 * Math.tan((62 * Math.PI) / 360) / viewH
      let drawn = 0, tris = 0
      const by: Record<string, number> = {}
      for (const c of build.chunks) {
        const ix = c.x0 - size * Math.round((c.x0 + span / 2 - cam.position.x) / size)
        const iz = c.z0 - size * Math.round((c.z0 + span / 2 - cam.position.z) / size)
        const box = new THREE.Box3(new THREE.Vector3(ix, c.yMin - 20, iz), new THREE.Vector3(ix + span, c.yMax, iz + span))
        if (!fr.intersectsBox(box)) continue
        const dx = Math.max(ix - cam.position.x, 0, cam.position.x - ix - span), dz = Math.max(iz - cam.position.z, 0, cam.position.z - iz - span)
        const dy = Math.max(c.yMin - cam.position.y, 0, cam.position.y - c.yMax)
        const allowed = pixels * perPixel * Math.hypot(dx, dy, dz)
        let k = c.levels.length - 1
        for (let j = 0; j < c.levels.length; j++) if (c.levels[j].bound <= allowed) { k = j; break }
        drawn++; tris += c.levels[k].triangles; by[`${c.levels[k].bound}`] = (by[`${c.levels[k].bound}`] ?? 0) + 1
      }
      report.push(`opening view, ${label} (${pixels} px): ${drawn} chunks drawn (draw calls), ${Math.round(tris / 1000)}k triangles, levels ${JSON.stringify(by)}; held ${(build.bytes / 1048576).toFixed(1)} MiB, build ${build.ms.toFixed(0)} ms`)
    }
  })
})
