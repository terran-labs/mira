/**
 * Issue #829: a frozen stream runs out of a frozen lake at the lake's own level, on a ribbon that
 * begins well inside it. Drawn there, it showed as bare blue strips across the snow on the ice.
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { AlpineIceGround, STREAM_TUCK, tuckStreamIce } from '../../src/world/terrain/alpineIce'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { Volcanics } from '../../src/world/terrain/volcanics'
import { sharedTerrain } from '../world/sharedTerrain'

const saved = params.snapshot('all')
afterEach(() => {
  params.applySnapshot(saved)
  applyPlanet('volcanic', 1)
})

interface View { meshes: { mesh: THREE.Mesh }[]; seaIce: THREE.Material; riverIce: THREE.Material }

/** Stream ice that shows on a lake: triangle samples level with or above the lake's ice. */
function streamOnLake(volcanics: Volcanics) {
  const view = volcanics as unknown as View
  const of = (material: THREE.Material) => view.meshes.filter(m => m.mesh.material === material).map(m => m.mesh.geometry)
  const lakes = new AlpineIceGround()
  for (const g of of(view.seaIce)) lakes.add(g)
  let streams = 0, joined = 0, level = 0, buried = 0
  for (const g of of(view.riverIce)) {
    streams++
    const p = g.getAttribute('position'), index = g.getIndex()!
    let meets = false
    for (let i = 0; i < index.count; i += 3) {
      const at = [0, 1, 2].map(k => index.getX(i + k))
      const gaps = at.map(v => p.getY(v) - lakes.heightAt(p.getX(v), p.getZ(v)))
      const inside = gaps.filter(Number.isFinite)
      if (inside.length) meets = true
      // Within 0.3 m the stream belongs to the lake. Higher up it is a fall passing over it.
      if (inside.some(gap => gap > -STREAM_TUCK / 2 && gap <= 0.3)) level++
      if (inside.length === 3 && inside.every(gap => gap <= 0.3)) buried++
    }
    if (meets) joined++
  }
  return { streams, joined, level, buried }
}

describe('frozen streams at frozen lakes', () => {
  // 894493 is the reported tarn. On Alpine 4 a stream lies exactly level with its lake throughout.
  it.each([['alpine', 894493], ['alpine', 4], ['ice', 1], ['ice', 4]] as const)('ends every stream at the lake it meets on %s %i', (planet, seed) => {
    applyPlanet(planet, seed, { fresh: true, nameSeed: 1 })
    snapSeaLevel()
    const revision = planet === 'alpine' ? { alpineRevision: 2 } : {}
    const sampler = new HeightSampler(sharedTerrain(seed, { ...currentTerrainSettings(), ...revision }))
    const volcanics = new Volcanics(new THREE.Scene(), sampler, () => 1, () => 1, new THREE.PerspectiveCamera())
    try {
      const { streams, joined, level, buried } = streamOnLake(volcanics)
      expect(streams).toBeGreaterThan(0)
      expect(joined).toBeGreaterThan(0)
      expect(level).toBe(0)
      expect(buried).toBe(0)
    } finally { volcanics.dispose() }
  })

  const strip = (rows: [x: number, y: number][]) => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(rows.flatMap(([x, y]) => [x, y, -1, x, y, 1]), 3))
    g.setIndex(rows.slice(1).flatMap((_, i) => [2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2]))
    return g
  }
  const lake = new AlpineIceGround()
  const disc = new THREE.PlaneGeometry(20, 20).rotateX(-Math.PI / 2).translate(0, 5, 0)
  lake.add(disc)

  it('leaves the stream alone away from the lake, and a fall passing high over it', () => {
    const away = strip([[11, 5], [14, 4], [17, 3]]), over = strip([[-5, 8], [0, 7.5], [5, 7]])
    for (const g of [away, over]) {
      const before = [...g.getAttribute('position').array], index = [...g.getIndex()!.array]
      expect(tuckStreamIce(g, lake, 0.3)).toBe(true)
      expect([...g.getAttribute('position').array]).toEqual(before)
      expect([...g.getIndex()!.array]).toEqual(index)
    }
  })

  it('reports a stream that lies wholly on the lake as gone, so it gets no empty collider', () => {
    expect(tuckStreamIce(strip([[-4, 5], [0, 5], [4, 4.99]]), lake, 0.3)).toBe(false)
  })
})
