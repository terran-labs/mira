/** Grass and flowers grow between the parts of a space base, and none grow through its decks, on its roads or where anybody arrives (#542). */
import * as THREE from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { wrapCoord, wrapDistance } from '../../shared/wrap'
import { spaceBaseBare, spaceBaseDiscs } from '../../src/world/architecture/baseFootprint'
import { applyPlanet } from '../../src/world/planets'
import { SEA_LEVEL } from '../../src/world/terrain/generate'
import { GroundCover } from '../../src/world/terrain/groundcover'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

interface LayerView { allBatches: { shown: boolean; drawn: number; originArr: Float32Array; paramArr: Float32Array }[] }

const saved = params.snapshot('all')
afterEach(() => { params.applySnapshot(saved); applyPlanet('volcanic', 1) })

it('grows between the parts of a base and never through them', () => {
  applyPlanet('swamp', 562949, { fresh: true })
  const data = sharedTerrain(562949, currentTerrainSettings()), sampler = new HeightSampler(data), base = data.spaceBases![0]
  const held = spaceBaseBare(base), parts = spaceBaseDiscs(base), far = Math.max(base.footprintRadius, base.gradeRadius ?? 0)
  const apart = (x: number, z: number, d: { x: number; z: number }) => wrapDistance(x, z, d.x, d.z, data.size)
  // The most open dry place inside the base's own circle, to stand in and look down.
  let best = { x: 0, z: 0, room: 0 }
  for (let r = 30; r < far - 20; r += 10) for (let k = 0; k < 48; k++) {
    const x = wrapCoord(base.x + r * Math.cos(k * Math.PI / 24), data.size), z = wrapCoord(base.z + r * Math.sin(k * Math.PI / 24), data.size)
    if (sampler.heightAt(x, z) < SEA_LEVEL + 1) continue
    const room = Math.min(...held.map(d => apart(x, z, d) - d.r))
    if (room > best.room) best = { x, z, room }
  }
  expect(best.room, 'open ground inside the district, m').toBeGreaterThan(8)

  const camera = new THREE.PerspectiveCamera()
  camera.position.set(best.x, sampler.heightAt(best.x, best.z) + 2, best.z)
  const cover = new GroundCover(new THREE.Scene(), sampler, camera, () => 1, null, undefined, false)
  try {
    cover.setLevel(4)
    cover.sliceMs = Infinity
    cover.update(0.016)
    let open = 0, through = 0
    for (const { allBatches } of (cover as unknown as { layers: LayerView[] }).layers) for (const b of allBatches) {
      if (!b.shown) continue
      for (let i = 0; i < b.drawn; i++) {
        if (!(b.paramArr[i * 4 + 1] > .001)) continue
        const x = wrapCoord(b.originArr[i * 3], data.size), z = wrapCoord(b.originArr[i * 3 + 2], data.size)
        if (apart(x, z, best) < best.room) open++
        if (parts.some(d => apart(x, z, d) < d.r)) through++
      }
    }
    expect(open, `plants within ${best.room.toFixed(0)} m of ${best.x.toFixed(0)}, ${best.z.toFixed(0)}`).toBeGreaterThan(20)
    expect(through).toBe(0)
  } finally { cover.dispose() }
})
