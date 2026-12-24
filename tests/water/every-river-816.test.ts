/**
 * Every river of two whole Alpine worlds, not one bend (#816): the owner's stream was repaired first,
 * and the next river along still had the same dark straight edge, metres short of its bank.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import '../../src/core/quality'
import { applyWorldLink } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { Volcanics } from '../../src/world/terrain/volcanics'
import { RIVER_WIDEN } from '../../src/world/water/falls'

// Taken as each river is built: later the ice line may cut a river's mesh in two.
const built = vi.hoisted(() => [] as import('three/webgpu').BufferGeometry[])
vi.mock('../../src/world/water/surface', async (original) => {
  const surface = await original<typeof import('../../src/world/water/surface')>()
  return { ...surface, riverSurfaceSteps: function* (...args: Parameters<typeof surface.riverSurfaceSteps>) {
    const g = yield* surface.riverSurfaceSteps(...args)
    built.push(g.clone())
    return g
  } }
})

const COLS = 13
/** The tucked edge starts this far outside the water, metres. */
const SKIRT = 1.25

describe.each([894493, 7])('rivers of Alpine %i', (seed) => {
  let ground: HeightSampler, half = 0
  const rivers: THREE.BufferGeometry[] = []
  beforeAll(() => {
    applyWorldLink(`alpine.${seed}~terrain.alpineRevision=2,terrain.alpineAscent=1,terrain.alpineGeomorph=1,terrain.alpineRelief=4`)
    const data = generateTerrain(seed, currentTerrainSettings())
    sealSeam(data)
    ground = new HeightSampler(data)
    half = Math.min(...data.lava.rivers.map(r => r.width)) / 2
    built.length = 0
    new Volcanics(new THREE.Scene(), ground)
    rivers.push(...built)
  }, 240_000)

  it('has rivers', () => expect(rivers.length).toBeGreaterThan(2))

  it('covers every bend once', () => {
    for (const g of rivers) {
      const p = g.getAttribute('position'), e = g.getAttribute('edge'), index = g.getIndex()!
      // Water drawn over itself, by 4 m square. Slivers in the last few centimetres at the edge cannot be seen.
      const folds = new Map<string, number>()
      for (let t = 0; t < index.count; t += 3) {
        const [i, j, k] = [index.getX(t), index.getX(t + 1), index.getX(t + 2)]
        const area = ((p.getX(j) - p.getX(i)) * (p.getZ(k) - p.getZ(i)) - (p.getX(k) - p.getX(i)) * (p.getZ(j) - p.getZ(i))) / 2
        if (area <= 0 || Math.max(e.getX(i), e.getX(j), e.getX(k)) <= 0) continue
        const x = (p.getX(i) + p.getX(j) + p.getX(k)) / 3, y = (p.getY(i) + p.getY(j) + p.getY(k)) / 3, z = (p.getZ(i) + p.getZ(j) + p.getZ(k)) / 3
        if (y - ground.heightAt(x, z) < 0.4) continue
        const at = `${Math.round(x / 4) * 4}, ${Math.round(z / 4) * 4}`
        folds.set(at, (folds.get(at) ?? 0) + area)
      }
      expect([...folds].filter(([, area]) => area > 1)).toEqual([])
    }
  })

  it('reaches its bank wherever there is one within reach', () => {
    const mid = (COLS - 1) / 2
    for (const g of rivers) {
      const p = g.getAttribute('position'), blend = g.getAttribute('confluence'), rows = p.count / COLS
      for (const [skirt, inner] of [[0, 1], [COLS - 1, COLS - 2]]) {
        let short = 0, worst = 0, at = ''
        for (let r = 1; r < rows; r++) {
          const c = r * COLS + mid, o = r * COLS + skirt, i = r * COLS + inner
          const x = p.getX(c), y = p.getY(c), z = p.getZ(c)
          // Its side dives to the bed in open water.
          let fault = blend.getX(c) < 0.01 && p.getY(o) < y - 0.4 && ground.heightAt(p.getX(o), p.getZ(o)) < y - 0.4
          if (fault) {
            const dx = p.getX(i) - x, dz = p.getZ(i) - z, l = Math.hypot(dx, dz) || 1
            fault = false
            for (let d = 1; d <= half + RIVER_WIDEN + SKIRT && !fault; d += 0.25) fault = ground.heightAt(x + dx / l * d, z + dz / l * d) >= y + 0.1
          }
          short = fault ? short + Math.hypot(x - p.getX(c - COLS), z - p.getZ(c - COLS)) : 0
          if (short > worst) { worst = short; at = `${x.toFixed(0)}, ${y.toFixed(0)}, ${z.toFixed(0)}` }
        }
        // A ledge may pinch it for a few metres, never for longer than the river is wide.
        expect(worst, at).toBeLessThan(half * 2)
      }
    }
  })
})
