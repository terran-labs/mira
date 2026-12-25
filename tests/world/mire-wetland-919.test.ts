/**
 * The Mire's wetland look (#919, terrain.mireWetland): what must stay true whatever it is tuned to.
 *
 *  - Off is the Mire as shipped. A failure means a saved Mire world would draw differently before
 *    the owner has signed the look off.
 *  - On or off, the ground is generated from the same settings. A failure means a saved Mire
 *    world's ground would move under a parked vehicle.
 *  - The reeds stay under the tallest plant a vehicle may pass through with no collider, and are the
 *    only Mire plant let past the ground cover's own height cap. They keep a cheaper shape for the
 *    distance and stand only along the water.
 *  - The sedge tussocks keep the cover's own height cap, draw a far cheaper shape in the distance and
 *    stop at the top of their band. A failure means a shore view that costs many times its budget,
 *    or a plant a vehicle should have met standing in its way.
 *  - When the sea moves, the reeds are planted again along the new shore. A failure means a player who
 *    raises the Mire's water sees its reed beds drowned where the old shore was, and none at the new one.
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { params, worldLavaAltitude } from '../../shared/params'
import { mireReedHeight, mireWetland } from '../../shared/previewParams'
import { applyPlanet } from '../../src/world/planets'
import { FLORA, MIRE_REED_BAND, MIRE_REED_SLOTS, MIRE_TUSSOCK_BAND, MIRE_TUSSOCK_SLOTS, TUSSOCK, mireTussock, type Ground, type Plant } from '../../src/world/terrain/flora'
import { GroundCover, layerShapes } from '../../src/world/terrain/groundcover'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { sharedTerrain } from './sharedTerrain'

const saved = params.snapshot('all')
afterEach(() => { params.applySnapshot(saved); snapSeaLevel() })

const triangles = (g: { index: { count: number } | null; getAttribute(name: string): { count: number } }) =>
  (g.index ? g.index.count : g.getAttribute('position').count) / 3

describe('the Mire wetland look (#919)', () => {
  it('is off by default on every channel and leaves the shipped layers alone', () => {
    expect(mireWetland.def.default).toBe(0)
    expect('betaDefault' in mireWetland.def && (mireWetland.def as { betaDefault?: unknown }).betaDefault !== undefined).toBe(false)
    applyPlanet('swamp', 373048, { source: 'preset' })
    expect(mireWetland.value).toBe(0)
    expect(FLORA[8].layers(100).length).toBe(4)
  })

  it('generates the same ground with the look on', () => {
    applyPlanet('swamp', 373048, { source: 'preset' })
    const off = JSON.stringify(currentTerrainSettings())
    params.set(mireWetland.def.id, 1, 'preset')
    expect(JSON.stringify(currentTerrainSettings())).toBe(off)
  })

  it('adds one reed bed layer along the water, with a cheaper far shape and a fixed slot count', () => {
    applyPlanet('swamp', 373048, { source: 'preset' })
    params.set(mireWetland.def.id, 1, 'preset')
    const layers = FLORA[8].layers(100)
    expect(layers.length).toBe(6)
    const beds = layers[4]
    expect(beds.n).toBe(MIRE_REED_SLOTS)
    const [shape] = layerShapes(beds)
    expect(shape.far).toBeDefined()
    expect(triangles(shape.far!)).toBeLessThan(triangles(shape.geometry) * 0.5)
    const out: Plant = { scale: 0, r: 1, g: 1, b: 1, lx: 0, lz: 0, shape: 0 }
    const ground = (rise: number, pocket: number): Ground => ({
      x: 0, z: 0, y: seaLevel() + rise, patch: 0.5, region: 0.5, rock: 0, flow: 1, clumpD: 0, clump: 0.5, outX: 1, outZ: 0, treeLine: 100, pocket,
    })
    let grown = 0
    for (let h = 0; h < 4000; h++) {
      const hash = (h * 2654435761) >>> 0
      out.scale = 0
      beds.grow(ground(0.2, 0.8), hash, out)
      expect(Number.isFinite(out.scale)).toBe(true)
      if (out.scale > 0) grown++
      // Nothing above the band, however favourable the ground.
      out.scale = 0
      beds.grow(ground(MIRE_REED_BAND.top + 0.5, 0.8), hash, out)
      expect(out.scale).toBe(0)
    }
    // At the water's edge in the middle of a stand, the bed closes up.
    expect(grown).toBeGreaterThan(2000)
  })

  it('never lets a reed stand taller than a vehicle may pass through', () => {
    // tests/world/vegetation-contact.test.ts: over 1 m a plant needs a stem or spring to meet a vehicle.
    expect(mireReedHeight.def.max).toBeLessThanOrEqual(1)
    expect(mireReedHeight.def.default).toBeLessThanOrEqual(mireReedHeight.def.max!)
    applyPlanet('swamp', 373048, { source: 'preset' })
    params.set(mireWetland.def.id, 1, 'preset')
    params.set(mireReedHeight.def.id, mireReedHeight.def.max!, 'preset')
    const layers = FLORA[8].layers(100)
    expect(layers[4].heightCap).toBeLessThanOrEqual(1)
    // Grass and flowers keep the cover's own cap: the reeds are the one exception.
    for (const other of [...layers.slice(0, 4), layers[5]]) expect(other.heightCap).toBeUndefined()
  })

  it('adds one layer of sedge tussocks with a far cheaper shape, ending at the top of its band', () => {
    applyPlanet('swamp', 373048, { source: 'preset' })
    params.set(mireWetland.def.id, 1, 'preset')
    const stands = FLORA[8].layers(100)[5]
    expect(stands.n).toBe(MIRE_TUSSOCK_SLOTS)
    const [shape] = layerShapes(stands)
    expect(shape.far).toBeDefined()
    expect(triangles(shape.far!)).toBeLessThan(triangles(shape.geometry) * 0.2)
    const out: Plant = { scale: 0, r: 1, g: 1, b: 1, lx: 0, lz: 0, shape: 0 }
    const ground = (rise: number): Ground => ({
      x: 0, z: 0, y: seaLevel() + rise, patch: 0.5, region: 0.5, rock: 0, flow: 1, clumpD: 0, clump: 0.5, outX: 1, outZ: 0, treeLine: 100, pocket: 0.9,
    })
    let grown = 0
    for (let h = 0; h < 4000; h++) {
      const hash = (h * 2654435761) >>> 0
      out.scale = 0
      stands.grow(ground(1.5), hash, out)
      expect(Number.isFinite(out.scale)).toBe(true)
      if (out.scale > 0) grown++
      out.scale = 0
      stands.grow(ground(MIRE_TUSSOCK_BAND.top + 0.5), hash, out)
      expect(out.scale).toBe(0)
    }
    // Inside a stand some cells hold a tussock and some are bare mud.
    expect(grown).toBeGreaterThan(400)
    expect(grown).toBeLessThan(3600)
  })

  it('roots every leaf of a tussock in its mound at a width a phone can draw', () => {
    // The leaves began as points on the mound, thinner than a phone's pixel, and whole tufts hung in the air.
    const g = mireTussock(), at = g.getAttribute('position'), own = g.getAttribute('aShape'), CROWN = 0.08
    let leaves = 0, narrowest = Infinity
    for (let i = 0; i < at.count; i += 3) {
      const t = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(at, i + k)).sort((a, b) => a.y - b.y)
      if (t[0].y > 0 || t[2].y < 0.15) continue
      const [p, q] = [1, 2].map((k) => t[0].clone().lerp(t[k], (CROWN - t[0].y) / (t[k].y - t[0].y)))
      narrowest = Math.min(narrowest, p.distanceTo(q))
      leaves++
      // The buried end keeps the leaf's own colour, or its foot would be the pale mud's.
      for (let k = 0; k < 3; k++) expect(own.getW(i + k)).toBe(1)
    }
    expect(leaves).toBe(TUSSOCK.leaves)
    expect(narrowest).toBeGreaterThan(0.008)
  })

  it('plants the reeds again along the new shore when the sea moves', () => {
    applyPlanet('swamp', 1, { source: 'preset' })
    params.set(mireWetland.def.id, 1, 'preset')
    snapSeaLevel()
    const data = sharedTerrain(1, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const RISE = 1
    const before = seaLevel(), after = before + RISE
    // A camera on a flat with plenty of ground in the reeds' band at both water levels.
    const n = data.resolution, half = data.size / 2, reach = Math.max(1, Math.round(30 / data.cell))
    const inBand = (y: number, sea: number) => y > sea - MIRE_REED_BAND.wade && y < sea + MIRE_REED_BAND.top
    let best = 0, eye = { x: 0, z: 0 }
    for (let iz = reach; iz < n - reach; iz += reach) for (let ix = reach; ix < n - reach; ix += reach) {
      let low = 0, high = 0
      for (let dz = -reach; dz <= reach; dz += 2) for (let dx = -reach; dx <= reach; dx += 2) {
        const y = data.heights[(iz + dz) * n + ix + dx]
        if (inBand(y, before)) low++
        if (inBand(y, after)) high++
      }
      if (Math.min(low, high) > best) { best = Math.min(low, high); eye = { x: ix * data.cell - half, z: iz * data.cell - half } }
    }
    expect(best).toBeGreaterThan(0)
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    camera.position.set(eye.x, before + 2, eye.z)
    const cover = new GroundCover(scene, sampler, camera)
    cover.setLevel(2)
    cover.sliceMs = Infinity
    /** The height of every reed tussock drawn round the camera. */
    const reeds = (): number[] => {
      for (let i = 0; i < 200; i++) { cover.update(); if (cover.stats().settled) break }
      const beds = (cover as unknown as { layers: { meshes: THREE.Mesh[] }[] }).layers[4]
      const out: number[] = []
      for (const mesh of beds.meshes) {
        const g = mesh.geometry as THREE.InstancedBufferGeometry
        const o = g.getAttribute('aOrigin'), p = g.getAttribute('aParam')
        for (let k = 0; k < g.instanceCount; k++) if (p.getY(k) > 0) out.push(o.getY(k))
      }
      return out
    }
    const first = reeds()
    expect(first.length).toBeGreaterThan(0)
    for (const y of first) expect(inBand(y, before - 0.1) || inBand(y, before + 0.1)).toBe(true)
    params.set(worldLavaAltitude.def.id, after, 'preset')
    snapSeaLevel()
    const second = reeds()
    expect(second.length).toBeGreaterThan(0)
    // None is left standing where the old shore was, now deep under the water.
    for (const y of second) expect(inBand(y, after - 0.1) || inBand(y, after + 0.1)).toBe(true)
    cover.dispose()
  })
})
