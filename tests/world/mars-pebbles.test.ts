/**
 * Mars pebbles and cobbles (issue 486, Phase 2). Bugs caught:
 *  - a stone floating with its underside showing, on flat ground, a slope, a hump, a bowl or a crease
 *  - a stone swallowed by the ground, drawn but never seen
 *  - the drawn ground parting from the height the stones are seated on, at any graphics level's
 *    clipmap spacing, within the stones' reach
 *  - stones that move between visits or differ between players (not a function of the cell)
 *  - stones on any world but Mars, or with the setting off
 *  - more stones drawn than the graphics level allows, or the near draw overflowing
 *  - a stone in plain view missing from the draws (it would pop in when found)
 *  - the draws missing from the covered preparation (a pipeline built in view)
 *  - new GPU buffers made as the camera crosses cells, or DynamicDrawUsage
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import {
  clipmapSpacing, marsPebbleBudget, marsPebbleReach, marsPebbleShare, microDisplacement, terrainMarsPebbles, terrainMarsRealism,
} from '../../shared/previewParams'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import { canonicalSeed } from '../../src/core/publicWorlds'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { plantMarsRocks } from '../../src/world/terrain/marsRockLayout'
import {
  PEBBLE_FLOATS, PEBBLE_MAX_PER_CELL, type PebbleField, createPebbleField, marsPebblesActive, pebbleToWorld, plantPebbleCell,
} from '../../src/world/terrain/marsPebbleLayout'
import { blendedVertex, buildPebbleGeometry } from '../../src/world/terrain/marsPebbleShapes'
import { FAR_CAPACITY, MarsPebbles, NEAR_CAPACITY } from '../../src/world/terrain/MarsPebbles'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { createClipmap } from '../../src/world/terrain/clipmap'
import { presetFor } from '../../src/core/quality'
import { createTerrainMaterial } from '../../src/world/terrain/material'

afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

let mars: TerrainData
let sampler: HeightSampler
let field: PebbleField
const OPTS = { density: 1, size: 1 }

beforeAll(() => {
  const seed = canonicalSeed('ares')
  applyPlanet('ares', seed)
  mars = generateTerrain(seed, currentTerrainSettings())
  sampler = new HeightSampler(mars)
  field = createPebbleField(mars, sampler, plantMarsRocks(mars, sampler))!
}, 60_000)

/** Cells round a point, wrapped indices. */
function cellsRound(f: PebbleField, x: number, z: number, radius: number): [number, number][] {
  const half = f.data.size / 2, ci = Math.floor((x + half) / f.cell), cj = Math.floor((z + half) / f.cell)
  const out: [number, number][] = []
  for (let i = -radius; i <= radius; i++) for (let j = -radius; j <= radius; j++) out.push([ci + i, cj + j])
  return out
}

/** A rocky stretch of the canonical world: the ground round its first solid boulder. */
const rockyPoint = (): [number, number] => {
  const r = plantMarsRocks(mars, sampler).find(b => b.solid)!
  return [r.x + 4, r.z]
}

describe('where the stones lie', () => {
  it('plants each cell the same every time, and the same on both sides of the world seam', () => {
    const [x, z] = rockyPoint()
    const a = new Float32Array(PEBBLE_MAX_PER_CELL * PEBBLE_FLOATS), b = new Float32Array(a.length)
    const again = createPebbleField(mars, sampler, plantMarsRocks(mars, sampler))!
    let stones = 0
    for (const [ci, cj] of cellsRound(field, x, z, 3)) {
      const n = plantPebbleCell(field, ci, cj, OPTS, a)
      expect(plantPebbleCell(again, ci, cj, OPTS, b)).toBe(n)
      expect(Array.from(b.subarray(0, n * PEBBLE_FLOATS))).toEqual(Array.from(a.subarray(0, n * PEBBLE_FLOATS)))
      expect(plantPebbleCell(field, ci + field.cellsPerSide, cj - field.cellsPerSide, OPTS, b)).toBe(n)
      expect(Array.from(b.subarray(0, n * PEBBLE_FLOATS))).toEqual(Array.from(a.subarray(0, n * PEBBLE_FLOATS)))
      stones += n
    }
    expect(stones).toBeGreaterThan(20)
  })

  it('gathers stones round the boulders and leaves the swept sand nearly bare', () => {
    // Round 1 strewed them over clean megaripple sand, the one place the wind keeps bare.
    const rocks = plantMarsRocks(mars, sampler)
    const normal = { x: 0, y: 1, z: 0 }
    const buf = new Float32Array(PEBBLE_MAX_PER_CELL * PEBBLE_FLOATS)
    const area = field.cell * field.cell
    let nearStones = 0, nearArea = 0, sandStones = 0, sandArea = 0
    const half = mars.size / 2, seen = new Set<number>()
    for (const r of rocks.filter(b => b.solid).slice(0, 60)) {
      for (const [ci, cj] of cellsRound(field, r.x, r.z, 4)) {
        const key = (((ci % field.cellsPerSide) + field.cellsPerSide) % field.cellsPerSide) * 65536 + (((cj % field.cellsPerSide) + field.cellsPerSide) % field.cellsPerSide)
        if (seen.has(key)) continue
        seen.add(key)
        const cx = -half + (ci + 0.5) * field.cell, cz = -half + (cj + 0.5) * field.cell
        sampler.heightAndNormalAt(cx, cz, normal)
        const nearest = Math.min(...rocks.map(b => Math.hypot(b.x - cx, b.z - cz) - b.radius))
        const n = plantPebbleCell(field, ci, cj, OPTS, buf)
        if (nearest < 5) { nearStones += n; nearArea += area }
        // Open, flat ground well away from any rock: the rippled sand.
        else if (nearest > 14 && 1 - normal.y < 0.04) { sandStones += n; sandArea += area }
      }
    }
    expect(nearArea).toBeGreaterThan(0)
    expect(sandArea).toBeGreaterThan(0)
    const nearDensity = nearStones / nearArea, sandDensity = sandStones / sandArea
    expect(nearDensity).toBeGreaterThan(10 * sandDensity)
    expect(sandDensity).toBeLessThan(0.02)
  })

  it('plants nothing on any world but Mars, or with the setting off', () => {
    for (const planet of PLANETS) {
      applyPlanet(planet.id, 7)
      const data = generateTerrain(7, currentTerrainSettings(), { resolution: 129 })
      const s = new HeightSampler(data)
      const isMars = Math.round(data.settings.look) === 9
      expect(createPebbleField(data, s, []) !== null, planet.id).toBe(isMars)
      expect(marsPebblesActive(data.settings.look, 1), planet.id).toBe(isMars)
      expect(marsPebblesActive(data.settings.look, 0), planet.id).toBe(false)
      params.set(terrainMarsPebbles.def.id, 1)
      const system = new MarsPebbles(new THREE.Scene(), s, new THREE.PerspectiveCamera())
      system.prepareCoveredDraw()
      expect(system.active, planet.id).toBe(isMars)
      if (!isMars) {
        expect(system.group.visible, planet.id).toBe(false)
        expect([...system.precompileMeshes()], planet.id).toEqual([])
        expect(system.near.count + system.far.count, planet.id).toBe(0)
      }
      system.dispose()
    }
    params.set(terrainMarsPebbles.def.id, 0)
    const off = new MarsPebbles(new THREE.Scene(), sampler, new THREE.PerspectiveCamera())
    off.prepareCoveredDraw()
    expect(off.active).toBe(false)
    expect(off.near.count + off.far.count).toBe(0)
    expect(off.near.mesh.visible || off.far.mesh.visible).toBe(false)
    // Still prepared on Mars, so turning the setting on in play builds nothing in view.
    expect([...off.precompileMeshes()]).toEqual([off.near.mesh, off.far.mesh])
    off.dispose()
  }, 60_000)
})

type Ground = { name: string; h: (x: number, z: number) => number }
const GROUNDS: Ground[] = [
  { name: 'flat', h: () => 20 },
  { name: 'slope', h: (x, z) => 20 + 0.38 * x - 0.12 * z },
  { name: 'hump', h: (x, z) => 20 + 3 * Math.cos(x * 0.35) * Math.cos(z * 0.3) },
  { name: 'bowl', h: (x, z) => 20 + 0.08 * ((x % 16) ** 2 + (z % 16) ** 2) * 0.25 },
  { name: 'crease', h: (x, z) => 20 + 0.3 * Math.abs(((x + z) % 6) - 3) },
]

/** A field whose ground is `h`, with the real world's other inputs (roads, pads, rocks). */
function analytic(h: Ground['h']): PebbleField {
  const e = 0.05
  const s = {
    data: mars,
    heightAt: h,
    heightAndNormalAt(x: number, z: number, out: { x: number; y: number; z: number }) {
      const dx = (h(x + e, z) - h(x - e, z)) / (2 * e), dz = (h(x, z + e) - h(x, z - e)) / (2 * e)
      const l = Math.hypot(dx, 1, dz)
      out.x = -dx / l; out.y = 1 / l; out.z = -dz / l
      return h(x, z)
    },
  } as unknown as HeightSampler
  return { ...field, sampler: s }
}

describe('how the stones sit', () => {
  const near = buildPebbleGeometry(1), far = buildPebbleGeometry(0)
  const p: [number, number, number] = [0, 0, 0], w: [number, number, number] = [0, 0, 0]

  /** Every stone's base ring under the ground, and its crown clear of it. */
  function seated(f: PebbleField, h: Ground['h'], label: string, x: number, z: number) {
    const buf = new Float32Array(PEBBLE_MAX_PER_CELL * PEBBLE_FLOATS)
    let checked = 0
    const floats: string[] = [], swallowed: string[] = []
    for (const [ci, cj] of cellsRound(f, x, z, 2)) {
      const n = plantPebbleCell(f, ci, cj, OPTS, buf)
      for (let k = 0; k < n; k++) {
        const o = k * PEBBLE_FLOATS
        const [ox, oy, oz, r] = [buf[o], buf[o + 1], buf[o + 2], buf[o + 3]]
        const [yaw, wb, ww, wp] = [buf[o + 4], buf[o + 5], buf[o + 6], buf[o + 7]]
        const [nx, nz, , kk] = [buf[o + 8], buf[o + 9], buf[o + 10], buf[o + 11]]
        const e = buf[o + 12]
        for (const g of [near, far]) {
          let top = -Infinity
          for (let i = 0; i < g.getAttribute('position').count; i++) {
            blendedVertex(g, i, wb, ww, wp, p)
            pebbleToWorld(p[0], p[1], p[2], r, kk, e, yaw, nx, nz, w)
            const gx = ox + w[0], gy = oy + w[1], gz = oz + w[2]
            const above = gy - h(gx, gz)
            if (p[1] <= 0.05 && above > 0.003) floats.push(`${label} stone ${k} r ${r.toFixed(3)} base ${(above * 100).toFixed(1)} cm up`)
            top = Math.max(top, above)
          }
          if (top < 0.5 * r * kk) swallowed.push(`${label} stone ${k}: crown ${(top * 100).toFixed(1)} cm`)
        }
        checked++
      }
    }
    return { checked, floats, swallowed }
  }

  it.each(GROUNDS)('every base under the ground and every crown clear of it on $name ground', ({ name, h }) => {
    const [x, z] = rockyPoint()
    const r = seated(analytic(h), h, name, x, z)
    expect(r.checked).toBeGreaterThan(20)
    expect(r.floats.slice(0, 5)).toEqual([])
    expect(r.swallowed.slice(0, 5)).toEqual([])
  })

  it('the same on the real Mars ground', () => {
    const [x, z] = rockyPoint()
    const r = seated(field, (gx, gz) => sampler.heightAt(gx, gz), 'mars', x, z)
    expect(r.checked).toBeGreaterThan(20)
    expect(r.floats.slice(0, 5)).toEqual([])
    expect(r.swallowed.slice(0, 5)).toEqual([])
  })

  it('draws the ground within a centimetre of the seats, at every level clipmap spacing, out to the reach', () => {
    // The micro relief is the clipmap's only other change in height; the vertex shader adds it.
    params.set(microDisplacement.def.id, 0)
    const [x, z] = rockyPoint()
    const buf = new Float32Array(PEBBLE_MAX_PER_CELL * PEBBLE_FLOATS)
    const seats: [number, number][] = []
    for (const [ci, cj] of cellsRound(field, x, z, 8)) {
      const n = plantPebbleCell(field, ci, cj, OPTS, buf)
      for (let k = 0; k < n; k++) seats.push([buf[k * PEBBLE_FLOATS], buf[k * PEBBLE_FLOATS + 2]])
    }
    expect(seats.length).toBeGreaterThan(200)
    for (const spacing of [4, 2, 1, 0.5]) {
      params.set(clipmapSpacing.def.id, spacing)
      const meshes = createClipmap(mars, new THREE.MeshBasicMaterial(), new ClipmapField())
      meshes.updateLod(new THREE.Vector3(x, sampler.heightAt(x, z) + 2, z))
      let worst = 0
      for (const [sx, sz] of seats) {
        if (Math.hypot(sx - x, sz - z) > 60) continue
        worst = Math.max(worst, Math.abs(meshes.heightAt(sx, sz) - sampler.heightAt(sx, sz)))
      }
      expect(worst, `spacing ${spacing}`).toBeLessThan(0.012)
      meshes.dispose()
    }
  }, 60_000)
})

describe('what is drawn', () => {
  const camAt = (x: number, z: number) => {
    const c = new THREE.PerspectiveCamera()
    c.position.set(x, sampler.heightAt(x, z) + 2, z)
    return c
  }
  const make = (camera: THREE.Camera) => {
    params.set(terrainMarsPebbles.def.id, 1)
    params.set(terrainMarsRealism.def.id, 1)
    return new MarsPebbles(new THREE.Scene(), sampler, camera)
  }

  it('never draws more than a level allows, and fits the near draw', () => {
    const [x, z] = rockyPoint()
    for (const profile of ['desktop', 'mobile'] as const) {
      for (let level = 0; level <= 5; level++) {
        const preset = presetFor(level as 0, profile)
        for (const id of [marsPebbleReach.def.id, marsPebbleShare.def.id, marsPebbleBudget.def.id]) params.set(id, preset[id] as number)
        const system = make(camAt(x, z))
        system.prepareCoveredDraw()
        const drawn = system.near.count + system.far.count
        expect(drawn, `${profile} level ${level}`).toBeLessThanOrEqual(Number(preset[marsPebbleBudget.def.id]))
        expect(system.near.count).toBeLessThanOrEqual(NEAR_CAPACITY)
        if (Number(preset[marsPebbleReach.def.id]) === 0) expect(drawn, `${profile} level ${level}`).toBe(0)
        system.dispose()
      }
    }
    params.set(marsPebbleBudget.def.id, 40)
    const tight = make(camAt(x, z))
    tight.prepareCoveredDraw()
    expect(tight.near.count + tight.far.count).toBe(40)
    tight.dispose()
  }, 60_000)

  it('draws every planted stone in reach, and the same ones for two players at one place', () => {
    const [x, z] = rockyPoint()
    params.set(marsPebbleBudget.def.id, FAR_CAPACITY)
    const a = make(camAt(x, z)), b = make(camAt(x, z))
    a.prepareCoveredDraw(); b.prepareCoveredDraw()
    const reach = marsPebbleReach.value
    // Count the stones a fresh planting puts within the full-size part of the reach.
    const buf = new Float32Array(PEBBLE_MAX_PER_CELL * PEBBLE_FLOATS)
    let inView = 0
    for (const [ci, cj] of cellsRound(field, x, z, Math.ceil(reach / field.cell) + 1)) {
      const n = plantPebbleCell(field, ci, cj, OPTS, buf)
      for (let k = 0; k < n; k++) if (Math.hypot(buf[k * PEBBLE_FLOATS] - x, buf[k * PEBBLE_FLOATS + 2] - z) < reach * 0.8) inView++
    }
    const drawnNear = (s: MarsPebbles) => {
      let c = 0
      for (const d of [s.near, s.far]) for (let i = 0; i < d.count; i++) {
        if (Math.hypot(d.data[i * PEBBLE_FLOATS] - x, d.data[i * PEBBLE_FLOATS + 2] - z) < reach * 0.8) c++
      }
      return c
    }
    expect(inView).toBeGreaterThan(50)
    expect(drawnNear(a)).toBe(inView)
    expect(Array.from(a.far.data.subarray(0, a.far.count * PEBBLE_FLOATS))).toEqual(Array.from(b.far.data.subarray(0, b.far.count * PEBBLE_FLOATS)))
    a.dispose(); b.dispose()
  }, 60_000)

  it('is in the prepared set, and crossing cells makes no new buffers', () => {
    const [x, z] = rockyPoint()
    const camera = camAt(x, z)
    const system = make(camera)
    system.prepareCoveredDraw()
    expect([...system.precompileMeshes()]).toEqual([system.near.mesh, system.far.mesh])
    const before = [system.near, system.far].map(d => Object.values(d.geometry.attributes))
    const arrays = [system.near, system.far].map(d => d.data)
    for (const d of [system.near, system.far]) {
      for (const a of Object.values(d.geometry.attributes)) {
        const buffer = (a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute ? (a as THREE.InterleavedBufferAttribute).data : a as THREE.BufferAttribute
        expect(buffer.usage).not.toBe(THREE.DynamicDrawUsage)
      }
    }
    // Drive 200 m across the plain, a frame at a time.
    for (let i = 0; i < 600; i++) {
      camera.position.x = x + i / 3
      camera.position.y = sampler.heightAt(camera.position.x, z) + 2
      system.update(1 / 60)
    }
    expect(system.near.count + system.far.count).toBeGreaterThan(0)
    const after = [system.near, system.far].map(d => Object.values(d.geometry.attributes))
    expect(after[0]).toHaveLength(before[0].length)
    after.forEach((list, i) => list.forEach((a, j) => expect(a).toBe(before[i][j])))
    ;[system.near, system.far].forEach((d, i) => expect(d.data).toBe(arrays[i]))
    system.dispose()
  }, 60_000)
})

describe('the shader', () => {
  it('needs no more vertex buffers than WebGPU allows, for both draws', () => {
    // WebGPU fails the pipeline above 8 vertex buffers and draws nothing (#486 round 1: 12).
    // The pipeline takes one buffer for each distinct buffer behind the attributes the vertex
    // stage reads (three's WebGPUPipelineUtils groups interleaved attributes by their buffer).
    params.set(terrainMarsPebbles.def.id, 1)
    const look = createTerrainMaterial()
    look.setLook(9, false, false, 1e6)
    const system = new MarsPebbles(new THREE.Scene(), sampler, new THREE.PerspectiveCamera(), look)
    for (const draw of [system.near, system.far]) {
      const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
      Object.assign(renderer, { _bindings: undefined })
      renderer.hasFeature = () => false
      const b = new THREE.WGSLNodeBuilder(draw.mesh, renderer) as unknown as { camera: THREE.Camera; scene: THREE.Scene; build(): void; attributes: { name: string }[] }
      b.camera = new THREE.PerspectiveCamera()
      b.scene = new THREE.Scene()
      b.build()
      const buffers = new Set<unknown>()
      for (const { name } of b.attributes) {
        const a = draw.geometry.getAttribute(name) as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined
        if (a) buffers.add((a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute ? (a as THREE.InterleavedBufferAttribute).data : a)
      }
      expect(b.attributes.map(a => a.name)).toEqual(expect.arrayContaining(['aStone0', 'aStone3', 'aBlockP', 'aPlateN']))
      expect(buffers.size, draw.mesh.name).toBeLessThanOrEqual(8)
      // Headroom for what the curve, shadows or a later change may add.
      expect(buffers.size, draw.mesh.name).toBeLessThanOrEqual(4)
    }
    system.dispose()
    look.dispose()
  })

  it('builds for WebGPU and WebGL 2, reading every shape target and stone attribute', () => {
    params.set(terrainMarsPebbles.def.id, 1)
    // With the terrain's own material, as in play: the dust takes the ground's colour at the foot.
    const look = createTerrainMaterial()
    look.setLook(9, false, false, 1e6)
    const system = new MarsPebbles(new THREE.Scene(), sampler, new THREE.PerspectiveCamera(), look)
    for (const Builder of [THREE.WGSLNodeBuilder, THREE.GLSLNodeBuilder]) {
      const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
      Object.assign(renderer, { _bindings: undefined })
      renderer.hasFeature = () => false
      const b = new Builder(system.far.mesh, renderer) as unknown as { camera: THREE.Camera; scene: THREE.Scene; build(): void; vertexShader: string }
      b.camera = new THREE.PerspectiveCamera()
      b.scene = new THREE.Scene()
      b.build()
      for (const name of ['aStone0', 'aStone1', 'aStone2', 'aStone3', 'aBlockP', 'aWedgeN', 'aPlateP']) expect(b.vertexShader, name).toContain(name)
    }
    system.dispose()
    look.dispose()
  })
})
