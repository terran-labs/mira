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

interface Ground { heightAt(x: number, z: number): number }

/**
 * Longest stretch of bare ground, in metres, down the middle of a stream near a lake, and the longest
 * row of its ribbon there. The ribbon keeps its vertices where its triangles were dropped.
 */
function bareMouth(stream: THREE.BufferGeometry, lake: THREE.BufferGeometry, ice: AlpineIceGround, ground: Ground) {
  const p = stream.getAttribute('position'), uv = stream.getAttribute('uv')
  lake.computeBoundingSphere()
  const { center, radius } = lake.boundingSphere!
  const line = Array.from({ length: p.count }, (_, i) => i).filter(i => Math.abs(uv.getX(i)) < 1e-4)
    .sort((a, b) => uv.getY(a) - uv.getY(b))
  let bare = 0, gap = 0, row = 0
  for (let k = 1; k < line.length; k++) {
    const x = p.getX(line[k - 1]), z = p.getZ(line[k - 1])
    const dx = p.getX(line[k]) - x, dz = p.getZ(line[k]) - z, length = Math.hypot(dx, dz)
    if (Math.hypot(x - center.x, z - center.z) > radius + 6 || Math.abs(p.getY(line[k]) - center.y) > 2) { bare = 0; continue }
    row = Math.max(row, length)
    for (let t = 0; t < 1; t += 0.05) {
      const px = x + dx * t, pz = z + dz * t
      bare = ice.heightAt(px, pz) < ground.heightAt(px, pz) ? bare + length * 0.05 : 0
      gap = Math.max(gap, bare)
    }
  }
  return { gap, row }
}

/** Stream ice that shows on a lake: triangle corners level with or above the lake's ice. */
function streamOnLake(volcanics: Volcanics, ground: Ground) {
  const view = volcanics as unknown as View
  const of = (material: THREE.Material) => view.meshes.filter(m => m.mesh.material === material).map(m => m.mesh.geometry)
  const lakes = new AlpineIceGround(), ice = new AlpineIceGround()
  for (const g of of(view.seaIce)) { lakes.add(g); ice.add(g) }
  for (const g of of(view.riverIce)) ice.add(g)
  let streams = 0, joined = 0, level = 0, buried = 0, bare = 0
  for (const g of of(view.riverIce)) {
    streams++
    const p = g.getAttribute('position'), index = g.getIndex()!
    let meets = false
    for (let i = 0; i < index.count; i += 3) {
      const at = [0, 1, 2].map(k => index.getX(i + k))
      // Under its banks a lake's ice runs on below the ground, where the stream is still ashore.
      const gaps = at.map(v => {
        const top = lakes.heightAt(p.getX(v), p.getZ(v))
        return ground.heightAt(p.getX(v), p.getZ(v)) > top ? Infinity : p.getY(v) - top
      })
      const inside = gaps.filter(Number.isFinite)
      if (inside.length) meets = true
      // Within 0.3 m the stream belongs to the lake. Higher up it is a fall passing over it.
      if (inside.some(gap => gap > -STREAM_TUCK / 2 && gap <= 0.3)) level++
      if (inside.length === 3 && inside.every(gap => gap <= 0.3)) buried++
    }
    if (meets) joined++
    for (const lake of of(view.seaIce)) {
      const { gap, row } = bareMouth(g, lake, ice, ground)
      if (gap > row) bare++
    }
  }
  return { streams, joined, level, buried, bare }
}

describe('frozen streams at frozen lakes', () => {
  // 894493 is the reported tarn. On Alpine 4 a stream lies exactly level with its lake throughout.
  it.each([['alpine', 894493], ['alpine', 4], ['ice', 1]] as const)('ends every stream at the lake it meets on %s %i', (planet, seed) => {
    applyPlanet(planet, seed, { fresh: true, nameSeed: 1 })
    snapSeaLevel()
    const revision = planet === 'alpine' ? { alpineRevision: 2 } : {}
    const sampler = new HeightSampler(sharedTerrain(seed, { ...currentTerrainSettings(), ...revision }))
    const volcanics = new Volcanics(new THREE.Scene(), sampler, () => 1, () => 1, new THREE.PerspectiveCamera())
    try {
      const { streams, joined, level, buried, bare } = streamOnLake(volcanics, sampler)
      expect(streams).toBeGreaterThan(0)
      expect(joined).toBeGreaterThan(0)
      expect(level).toBe(0)
      expect(buried).toBe(0)
      expect(bare).toBe(0)
    } finally { volcanics.dispose() }
  })

  // The pool a stream starts in is no lake. Its ice and the stream's are one sheet (#1383): in a lake's ice, with the
  // stream's cut away under it, the pool lay across its own stream as a white slab with straight sides.
  it.each([4, 526290])('runs a frozen spring on into its stream as one sheet on ice %i', (seed) => {
    applyPlanet('ice', seed, { fresh: true, nameSeed: 1 })
    snapSeaLevel()
    const data = sharedTerrain(seed, currentTerrainSettings()), ground = new HeightSampler(data)
    const volcanics = new Volcanics(new THREE.Scene(), ground, () => 1, () => 1, new THREE.PerspectiveCamera())
    try {
      const view = volcanics as unknown as View, lakes = new AlpineIceGround(), ice = new AlpineIceGround()
      for (const m of view.meshes) if (m.mesh.material === view.seaIce) lakes.add(m.mesh.geometry); else if (m.mesh.material === view.riverIce) ice.add(m.mesh.geometry)
      let springs = 0
      for (const { source, headwater } of data.lava.rivers) {
        if (!source || !headwater || ice.heightAt(source.x, source.z) === -Infinity) continue
        springs++
        expect(lakes.heightAt(source.x, source.z)).toBe(-Infinity)
        for (let k = 0; k < source.radius + 2; k += 0.5) {
          const x = source.x + headwater.dirX * k, z = source.z + headwater.dirZ * k
          expect(ice.heightAt(x, z), `${k} m from the pool's middle`).toBeCloseTo(source.surface, 1)
          expect(ice.heightAt(x, z)).toBeGreaterThan(ground.heightAt(x, z))
        }
      }
      expect(springs).toBeGreaterThan(0)
    } finally { volcanics.dispose() }
  })

  const strip = (rows: [x: number, y: number][]) => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(rows.flatMap(([x, y]) => [x, y, -1, x, y, 1]), 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(rows.flatMap(([x]) => [-1, x, 1, x]), 2))
    g.setIndex(rows.slice(1).flatMap((_, i) => [2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2]))
    return g
  }
  const lake = new AlpineIceGround()
  const disc = new THREE.PlaneGeometry(20, 20).rotateX(-Math.PI / 2).translate(0, 5, 0)
  lake.add(disc)
  const deep = { heightAt: () => 0 }

  it('leaves the stream alone away from the lake, and a fall passing high over it', () => {
    const away = strip([[11, 5], [14, 4], [17, 3]]), over = strip([[-5, 8], [0, 7.5], [5, 7]])
    for (const g of [away, over]) {
      const before = [...g.getAttribute('position').array], index = [...g.getIndex()!.array]
      expect(tuckStreamIce(g, lake, deep, 0.3)).toBe(true)
      expect([...g.getAttribute('position').array]).toEqual(before)
      expect([...g.getIndex()!.array]).toEqual(index)
    }
  })

  it.each([0.02, 0.1, 0.5])('keeps the ice down to the real shore of a bank inside the lake disc, grade %f', grade => {
    // The shore is at x = 4; the lake's disc runs on under the bank to x = 10.
    const bank = { heightAt: (x: number) => 5 + (x - 4) * grade }
    const rows: [number, number][] = []
    for (let x = 14; x >= -4; x -= 0.6) rows.push([x, Math.max(5, bank.heightAt(x) + 0.1)])
    const stream = new THREE.BufferGeometry(), wide = [-1, 0, 1]
    stream.setAttribute('position', new THREE.Float32BufferAttribute(rows.flatMap(([x, y]) => wide.flatMap(z => [x, y, z])), 3))
    stream.setAttribute('uv', new THREE.Float32BufferAttribute(rows.flatMap(([x]) => wide.flatMap(z => [z, 14 - x])), 2))
    stream.setIndex(rows.slice(1).flatMap((_, i) => [0, 1].flatMap(j => {
      const a = 3 * i + j
      return [a, a + 1, a + 3, a + 1, a + 4, a + 3]
    })))
    expect(tuckStreamIce(stream, lake, bank, 0.3)).toBe(true)
    const ice = new AlpineIceGround()
    ice.add(disc)
    ice.add(stream)
    const { gap, row } = bareMouth(stream, disc, ice, bank)
    expect(row).toBeCloseTo(0.6)
    expect(gap).toBeLessThanOrEqual(row)
  })

  it('reports a stream that lies wholly on the lake as gone, so it gets no empty collider', () => {
    expect(tuckStreamIce(strip([[-4, 5], [0, 5], [4, 4.99]]), lake, deep, 0.3)).toBe(false)
  })
})
