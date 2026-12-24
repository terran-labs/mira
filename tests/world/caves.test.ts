/**
 * Issue 288: the cave foundation. What must stay true, each named for the bug it holds off.
 *
 *  - Production is untouched: with `terrain.caves` off a world is exactly the world it was.
 *  - The portal cut only ever lowers ground, keeps a level floor a vehicle can drive, and is
 *    the same on every machine (host and guest build the same cavern).
 *  - The meshed rock is a valid, smooth, outward-facing skin with no hole a wheel could find,
 *    and nothing of it stands in the way along the drive from the slope to the chamber.
 *  - No edge of drawn rock shows above the ground it joins: the hill's surface over a cavern
 *    dives under the terrain at its rim, and a welded spring hood ends under the slope.
 *  - A rebuild leaves no mesh or collider behind.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import '../../src/world/terrain/settings'
import '../../src/core/quality'
import { createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { TERRAIN_PARAM_IDS, currentTerrainSettings } from '../../src/world/terrain/settings'
import { defaultPasses, generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { sharedTerrain } from './sharedTerrain'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { SpringCaves } from '../../src/world/terrain/SpringCaves'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { createClipmap } from '../../src/world/terrain/clipmap'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { cavernPass, nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { CAVERN_REACH, FLOOR_LIFT, centreline, chamberCentreS, floorAt, planDistance, toLocal, toWorld } from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { buildSpringHood } from '../../src/world/terrain/caves/hoodVolume'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { surfaceNets } from '../../src/world/terrain/caves/surfaceNets'

/** The cave level meshes precompileMeshes() yields, without the one-triangle crystal warm meshes (#724, #726). */
function caveLevelMeshes(caverns: { precompileMeshes(): Iterable<THREE.Mesh> }): THREE.Mesh[] {
  return [...caverns.precompileMeshes()].filter(m => m.name !== 'cave-finds-warm' && m.name !== 'cave-crystals-warm')
}

beforeAll(initPhysics)
afterEach(() => { applyPlanet('volcanic', 1, { nameSeed: 0 }); params.set(terrainCaves.def.id, terrainCaves.def.default) })

const built = new Map<string, { data: ReturnType<typeof generateTerrain>, ground: HeightSampler }>()
/** A planet's world with the cave foundation on or off, generated once per file. Shared: read, never write. */
function world(planet: string, seed: number, caves: number) {
  const key = `${planet}|${seed}|${caves}`
  if (built.has(key)) return built.get(key)!
  applyPlanet(planet, seed, { nameSeed: 1 })
  params.set(terrainCaves.def.id, caves)
  const data = sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
  const out = { data, ground: new HeightSampler(data) }
  built.set(key, out)
  return out
}

/** Share of triangles whose face looks the way their vertex normals do, and whether every index is in range. */
function meshHealth(positions: Float32Array, normals: Float32Array, indices: Uint32Array) {
  let agree = 0, inRange = true
  const count = positions.length / 3
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3
    if (indices[i] >= count || indices[i + 1] >= count || indices[i + 2] >= count) inRange = false
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2]
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2]
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx
    if (fx * (normals[a] + normals[b] + normals[c]) + fy * (normals[a + 1] + normals[b + 1] + normals[c + 1]) + fz * (normals[a + 2] + normals[b + 2] + normals[c + 2]) > 0) agree++
  }
  return { agree: agree / (indices.length / 3), inRange, finite: positions.every(Number.isFinite) && normals.every(Number.isFinite) }
}

describe('the setting', () => {
  it('is enabled by default, and is a world setting that regenerates the ground', () => {
    expect(terrainCaves.def).toMatchObject({ id: 'terrain.caves', scope: 'world', default: 1 })
    expect(TERRAIN_PARAM_IDS.has('terrain.caves')).toBe(true)
  })

  it('off, a world is exactly the world without the cave pass', () => {
    for (const [planet, seed] of [['volcanic', 3], ['badlands', 3], ['alpine', 1]] as const) {
      const off = world(planet, seed, 0).data
      const without = generateTerrain(seed, off.settings, { passes: defaultPasses().filter(p => p !== cavernPass) }); sealSeam(without)
      expect(off.caverns).toEqual([])
      expect(terrainChecksum(off)).toBe(terrainChecksum(without))
      expect(Array.from(off.trees)).toEqual(Array.from(without.trees))
      expect(off.volcanic.every((v, i) => v === without.volcanic[i])).toBe(true)
    }
  })

  it('on, Moon gains regolith lava-tube burrows while Alpine gains multi-biome caverns and hillside burrows (#662, #705)', () => {
    const moonOff = world('moon', 1, 0).data, moonOn = world('moon', 1, 1).data
    expect(moonOff.caverns).toEqual([])
    expect(moonOn.caverns!.length).toBeGreaterThanOrEqual(1)
    expect(moonOn.caverns!.every(c => c.kind === 'burrow')).toBe(true)
    const alpineOn = world('alpine', 1, 1).data
    expect(alpineOn.caverns!.length).toBeGreaterThanOrEqual(4)
  })
})

describe('the portal cut', () => {
  it('places caverns deterministically, the same on every build of the world', () => {
    const { data } = world('volcanic', 3, 1)
    expect(data.caverns!.length).toBeGreaterThanOrEqual(1)
    const again = generateTerrain(3, data.settings); sealSeam(again)
    expect(terrainChecksum(again)).toBe(terrainChecksum(data))
    expect(again.caverns!.length).toBe(data.caverns!.length)
    for (let i = 0; i < data.caverns!.length; i++) {
      const { ground: _a, ...first } = data.caverns![i], { ground: _b, ...second } = again.caverns![i]
      expect(second).toEqual(first)
    }
  })

  it('only lowers ground, only near a cavern, and never under a road', () => {
    const on = world('volcanic', 3, 1).data, off = world('volcanic', 3, 0).data
    const caverns = on.caverns!, local = { s: 0, t: 0 }
    const n = on.resolution, half = on.size / 2
    let changed = 0
    for (let i = 0; i < on.heights.length; i++) {
      if (on.heights[i] === off.heights[i]) continue
      changed++
      expect(on.heights[i]).toBeLessThan(off.heights[i])
      const wx = -half + (i % n) * on.cell, wz = -half + Math.floor(i / n) * on.cell
      let minDist = Infinity
      for (const c of caverns) {
        toLocal(c, wx, wz, local)
        const d = planDistance(c, local.s, local.t)
        if (d < minDist) minDist = d
      }
      expect(minDist).toBeLessThan(CAVERN_REACH)
      expect(on.roadDist[i]).toBeGreaterThan(20)
    }
    expect(changed).toBeGreaterThan(200)
  })

  it('leaves a level floor from the slope to the back of the chamber', () => {
    const { data, ground } = world('volcanic', 3, 1)
    const c = data.caverns![0], w = { x: 0, z: 0 }
    for (let s = c.portal; s <= chamberCentreS(c) + c.chamberLong - 3; s += 2) {
      for (const t of [-3, 0, 3]) {
        toWorld(c, s, centreline(c, s) + t, w)
        expect(Math.abs(ground.heightAt(w.x, w.z) - floorAt(c, s))).toBeLessThan(0.01)
      }
    }
    if (c.descent) {
      // Along a curved rear descent on the 4 m heightfield grid, triangle interpolation stays
      // strictly under FLOOR_LIFT (6 cm) so the driven ground never pokes through the rock floor.
      for (let s = c.descent.startS; s <= c.length; s += 2) {
        for (const t of [-3, 0, 3]) {
          toWorld(c, s, centreline(c, s) + t, w)
          expect(Math.abs(ground.heightAt(w.x, w.z) - floorAt(c, s))).toBeLessThan(FLOOR_LIFT)
        }
      }
    }
    // In front of the portal the ground is the slope it was, or lower: nothing to climb over.
    const before = world('volcanic', 3, 0).ground
    for (let s = -c.apron; s < c.portal; s += 2) {
      toWorld(c, s, 0, w)
      expect(ground.heightAt(w.x, w.z)).toBeLessThanOrEqual(Math.min(before.heightAt(w.x, w.z), floorAt(c, s)) + 0.01)
    }
  })

  it('places headlights in shelter inside the chamber, with daylight above it and before the portal', () => {
    const { data, ground } = world('volcanic', 3, 1)
    const c = data.caverns![0], w = { x: 0, z: 0 }
    toWorld(c, c.length, centreline(c, c.length), w)
    const lampY = ground.heightAt(w.x, w.z) + 1
    expect(nearCavern(data, w.x, w.z, 0, lampY)).toBe(true)
    expect(nearCavern(data, w.x + data.size, w.z, 0, lampY)).toBe(true)
    expect(nearCavern(data, w.x, w.z, 0, lampY + 1000)).toBe(false)
    toWorld(c, c.portal - 2, centreline(c, c.portal - 2), w)
    expect(nearCavern(data, w.x, w.z, 0, ground.heightAt(w.x, w.z) + 1)).toBe(false)
  })

  it('keeps the clipmap on the carved floor through the mouth and into the chamber', () => {
    const { data, ground } = world('volcanic', 3, 1)
    const c = data.caverns![0]
    const field = new ClipmapField()
    const material = new THREE.MeshBasicMaterial()
    const meshes = createClipmap(data, material, field)
    try {
      const w = { x: 0, z: 0 }
      for (let s = -c.apron; s < c.length; s += 1.7) {
        toWorld(c, s, centreline(c, s), w)
        meshes.updateLod(new THREE.Vector3(w.x-9, c.y+3, w.z-9))
        expect(meshes.heightAt(w.x, w.z)).toBeCloseTo(ground.heightAt(w.x, w.z), 5)
      }
    } finally {
      meshes.dispose()
      material.dispose()
    }
  })

  it('keeps trees and built things off the cavern', () => {
    const { data } = world('volcanic', 3, 1)
    for (let i = 0; i < data.trees.length; i += 4) expect(nearCavern(data, data.trees[i], data.trees[i + 2], 16)).toBe(false)
    const c = data.caverns![0]
    for (const a of data.architectures ?? []) expect(Math.hypot(a.x - c.centreX, a.z - c.centreZ)).toBeGreaterThan(c.clearRadius)
    if (data.monument) expect(Math.hypot(data.monument.x - c.centreX, data.monument.z - c.centreZ)).toBeGreaterThan(c.clearRadius)
  })
})

describe('the mesher', () => {
  it('meshes a ball as one closed skin facing out', () => {
    const n = 20, field = new Float32Array(n * n * n)
    for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      field[(z * n + y) * n + x] = 6.3 - Math.hypot(x - 9.4, y - 9.7, z - 9.2)
    }
    const net = surfaceNets(field, n, n, n)
    // Closed: every edge is shared by exactly two triangles. Outward: positive enclosed volume.
    const edges = new Map<number, number>()
    let volume = 0
    const P = net.positions
    for (let i = 0; i < net.indices.length; i += 3) {
      const t = [net.indices[i], net.indices[i + 1], net.indices[i + 2]]
      for (let k = 0; k < 3; k++) {
        const a = Math.min(t[k], t[(k + 1) % 3]), b = Math.max(t[k], t[(k + 1) % 3])
        edges.set(a * 1e6 + b, (edges.get(a * 1e6 + b) ?? 0) + 1)
      }
      const [a, b, c] = t.map(v => v * 3)
      volume += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6
    }
    expect([...edges.values()].every(count => count === 2)).toBe(true)
    expect(volume).toBeGreaterThan(0.9 * (4 / 3) * Math.PI * 6.3 ** 3)
    expect(volume).toBeLessThan(1.1 * (4 / 3) * Math.PI * 6.3 ** 3)
  })
})

describe('the cavern volume', () => {
  for (const [planet, seed] of [['volcanic', 3], ['badlands', 3]] as const) {
    it(`${planet} ${seed}: valid smooth rock, a clear drive, and a roof whose rim is under the ground`, () => {
      const { data, ground } = world(planet, seed, 1)
      const c = data.caverns![0]
      const v = buildCavernVolume(data, c)
      const rock = meshHealth(v.rock.positions, v.rock.normals, v.rock.indices)
      const hill = meshHealth(v.ground.positions, v.ground.normals, v.ground.indices)
      expect(rock.finite && hill.finite && rock.inRange && hill.inRange).toBe(true)
      // Smooth normals that agree with the faces everywhere: a flipped or faceted patch would not.
      expect(rock.agree).toBeGreaterThan(0.995)
      expect(hill.agree).toBeGreaterThan(0.995)
      expect(v.collider.indices.every(i => i < v.collider.vertices.length / 3)).toBe(true)
      expect(v.rock.indices.length / 3).toBeGreaterThan(2000)
      // The far level is the same cavern with far fewer triangles.
      const far = buildCavernVolume(data, c, 2)
      expect(far.rock.indices.length).toBeLessThan(v.rock.indices.length * 0.4)

      // The drive: no collider triangle between axle and roof height along the centreline.
      const V = v.collider.vertices, I = v.collider.indices, w = { x: 0, z: 0 }
      const blocked = (px: number, y0: number, y1: number, pz: number): boolean => {
        for (let i = 0; i < I.length; i += 3) {
          const a = I[i] * 3, b = I[i + 1] * 3, d = I[i + 2] * 3
          // The vertical segment crosses the triangle when (px, pz) is inside it in plan and its height there is in range.
          const ax = V[a] - px, az = V[a + 2] - pz, bx = V[b] - px, bz = V[b + 2] - pz, dx = V[d] - px, dz = V[d + 2] - pz
          const w0 = bx * dz - bz * dx, w1 = dx * az - dz * ax, w2 = ax * bz - az * bx
          if ((w0 < 0 || w1 < 0 || w2 < 0) && (w0 > 0 || w1 > 0 || w2 > 0)) continue
          const sum = w0 + w1 + w2
          if (Math.abs(sum) < 1e-9) continue
          const y = (w0 * V[a + 1] + w1 * V[b + 1] + w2 * V[d + 1]) / sum
          if (y > y0 && y < y1) return true
        }
        return false
      }
      for (let s = -c.apron; s <= c.length - 2; s += 3) {
        for (const t of [-2.5, 0, 2.5]) {
          toWorld(c, s, centreline(c, s) + t, w)
          const floor = ground.heightAt(w.x, w.z)
          expect(blocked(w.x - c.centreX, floor + 0.35, floor + 3.6, w.z - c.centreZ), `blocked at s=${s} t=${t}`).toBe(false)
        }
      }
      // And a roof over the chamber: rock above the driven floor at its centre.
      const cs = chamberCentreS(c)
      toWorld(c, cs, centreline(c, cs), w)
      expect(blocked(w.x - c.centreX, ground.heightAt(w.x, w.z) + 4, ground.heightAt(w.x, w.z) + 60, w.z - c.centreZ)).toBe(true)

      // The hill's surface: over the pit it stands above the carved ground, and at its rim it is under it.
      const local = { s: 0, t: 0 }, G = v.ground.positions
      let rim = 0, over = 0
      for (let i = 0; i < G.length; i += 3) {
        const x = G[i] + c.centreX, z = G[i + 2] + c.centreZ
        toLocal(c, x, z, local)
        const d = planDistance(c, local.s, local.t), terrain = ground.heightAt(x, z)
        if (d > CAVERN_REACH - 3) { rim++; expect(G[i + 1]).toBeLessThan(terrain - 0.05) }
        else if (d > 1 && d < 6 && local.s > c.portal + 8 && G[i + 1] > terrain + 4) over++
      }
      expect(rim).toBeGreaterThan(20)
      expect(over).toBeGreaterThan(20)
    })
  }
})

describe('spring caves welded into their slope', () => {
  it('every hood is valid rock whose edge ends under the ground it joins', () => {
    let hoods = 0
    for (const [planet, seed] of [['volcanic', 1], ['volcanic', 3], ['alpine', 1], ['archipelago', 1]] as const) {
      const { data, ground } = world(planet, seed, 1)
      for (const cave of data.caves ?? []) {
        const hood = buildSpringHood(data, ground, cave)
        const health = meshHealth(hood.positions, hood.normals, hood.indices)
        expect(health.finite && health.inRange).toBe(true)
        expect(health.agree).toBeGreaterThan(0.99)
        expect(hood.indices.length / 3).toBeGreaterThan(300)
        // Where the hood has become the hill it is on the heightfield's own surface and then
        // put under it: no edge of rock in the air, on a cliff face either.
        expect(hood.joinGap).toBeLessThan(-0.05)
        for (let i = 0; i < hood.skin.length; i++) {
          if (hood.skin[i] < 0.9999) continue
          expect(hood.positions[i * 3 + 1]).toBeLessThan(ground.heightAt(hood.positions[i * 3] + cave.x, hood.positions[i * 3 + 2] + cave.z))
        }
        hoods++
      }
    }
    expect(hoods).toBeGreaterThan(3)
  })
})

describe('rebuilds', () => {
  it('a cavern and a welded hood leave nothing behind when rebuilt or disposed', () => {
    const { data, ground } = world('volcanic', 3, 1)
    const scene = new THREE.Scene(), physics = createWorld(9.81)
    const look = createTerrainMaterial(), rock = createCaveRock(look)
    const before = physics.colliders.len()
    const caverns = new Caverns(scene, physics, ground, undefined, look, rock)
    const springs = new SpringCaves(scene, physics, ground, undefined, look, rock)
    const count = () => ({ colliders: physics.colliders.len(), meshes: scene.children.reduce((sum, group) => sum + group.children.length, 0) })
    const first = count()
    const cavernCount = data.caverns?.length ?? 0
    expect(cavernCount).toBeGreaterThanOrEqual(1)
    expect(first.colliders).toBe(before + cavernCount + (data.caves?.length ?? 0))
    expect(caverns.stats).toMatchObject({ count: cavernCount })
    expect(caveLevelMeshes(caverns)).toHaveLength(cavernCount * 4)
    for (let i = 0; i < 3; i++) { caverns.rebuild(); springs.rebuild() }
    expect(count()).toEqual(first)
    caverns.dispose(); springs.dispose()
    expect(physics.colliders.len()).toBe(before)
    expect(scene.children).toHaveLength(0)
    rock.dispose(); look.dispose(); physics.free()
  })
})

// #602: the cavity fill lights only cavern rock past its portal. Anything without cavern data
// (arches, spring caves, the hill's skin, open ground in front of the mouth) must read level 0,
// or the open world would brighten under it.
describe('the cavity fill', () => {
  // The fill once shared the mask's vertex value and was unpacked with floor(); blended across
  // triangles, that drew stepped contour lines on the cave walls even with the fill off.
  it('reads 0 where no cavern baked one, and leaves the volcanic mask untouched', async () => {
    const { caveRockGeometry } = await import('../../src/world/terrain/caves/rockMaterial')
    const mask = new Float32Array([0, 0.25, 0.5, 1])
    const base = {
      positions: new Float32Array(12), normals: new Float32Array(12), volcanic: mask,
      skin: new Float32Array(4), light: new Float32Array(4), glow: new Float32Array(4), indices: new Uint32Array([0, 1, 2, 2, 1, 3]),
    }
    const spring = caveRockGeometry('spring', base)
    expect([...spring.getAttribute('caveFill').array]).toEqual([0, 0, 0, 0])
    const cavern = caveRockGeometry('cavern', { ...base, fill: new Float32Array([0, 0.5, 1, 2]) })
    expect([...cavern.getAttribute('caveFill').array]).toEqual([0, 0.5, 1, 1])
    const w = (g: typeof cavern) => Array.from({ length: 4 }, (_, i) => g.getAttribute('cavernData').getW(i))
    expect(w(cavern)).toEqual([...mask])
    expect(w(spring)).toEqual([...mask])
  })
  // #644: the mouth's sky reaches the lip of the portal's rock but never the open ground.
  it('puts the mouth sky on the mouth rock only, never the open ground', () => {
    const { data } = world('volcanic', 3, 1)
    const c = data.caverns![0]
    const v = buildCavernVolume(data, c)
    const P = v.rock.positions, local = { s: 0, t: 0 }
    let lip = 0
    for (let i = 0; i < v.rock.mouth.length; i++) {
      const m = v.rock.mouth[i]
      expect(m >= 0 && m <= 1).toBe(true)
      if (v.rock.skin[i] >= 1) expect(m).toBe(0)
      toLocal(c, P[i * 3] + c.centreX, P[i * 3 + 2] + c.centreZ, local)
      if (local.s < c.portal - 8) expect(m).toBe(0)
      if (local.s < c.portal - 3 && m > 0.05) lip++
    }
    expect(lip).toBeGreaterThan(0)
  })
  // What must stay true: no bounce on anything outside the cave (in front of the portal, or the
  // hill's own skin, which is the open ground), and the floor inside does get it.
  // Production keeps the fill off: then the sun share must cost nothing, and with it on the
  // cavern's meshes carry a share the material can read.
  // #644: production keeps the mouth sky off, and then no cavern mesh carries a mouth colour.
  it('puts the mouth sky on the meshes only while it is on', async () => {
    const { caveMouthSky } = await import('../../src/world/terrain/caves/caveBounce')
    const { horizonSky } = await import('../../src/world/sky/horizonSky')
    const { ground } = world('volcanic', 3, 1)
    const scene = new THREE.Scene(), physics = createWorld(9.81)
    const look = createTerrainMaterial(), rock = createCaveRock(look)
    const caverns = new Caverns(scene, physics, ground, undefined, look, rock)
    caverns.rebuild()
    const meshes = caveLevelMeshes(caverns)
    const was = caveMouthSky.value
    try {
      horizonSky.valid = true; horizonSky.toward = [1, 0.6, 0.3]; horizonSky.away = [0.2, 0.3, 0.6]; horizonSky.side = [0.5, 0.5, 0.5]
      params.set(caveMouthSky.def.id, 0)
      for (const m of meshes) expect(m.userData.caveMouthSky).toBeUndefined()
      params.set(caveMouthSky.def.id, 1)
      caverns.setMouthSky()
      for (const m of meshes) expect((m.userData.caveMouthSky as number[]).length).toBe(3)
    } finally {
      params.set(caveMouthSky.def.id, was); horizonSky.valid = false
      caverns.dispose(); rock.dispose(); look.dispose(); physics.free()
    }
  })
  it('works out the sun share only while the fill is on', async () => {
    const { caveBounce } = await import('../../src/world/terrain/caves/caveBounce')
    const { ground } = world('volcanic', 3, 1)
    const scene = new THREE.Scene(), physics = createWorld(9.81)
    const look = createTerrainMaterial(), rock = createCaveRock(look)
    const caverns = new Caverns(scene, physics, ground, undefined, look, rock)
    caverns.rebuild()
    const meshes = caveLevelMeshes(caverns)
    const was = caveBounce.value
    try {
      params.set(caveBounce.def.id, 0)
      caverns.setSun({ x: 0, y: 1, z: 0 })
      for (const m of meshes) expect(m.userData.caveSunShare).toBeUndefined()
      params.set(caveBounce.def.id, 1.5)
      caverns.setSun({ x: 0, y: 1, z: 0 })
      for (const m of meshes) expect(m.userData.caveSunShare).toBeGreaterThanOrEqual(0)
    } finally {
      params.set(caveBounce.def.id, was)
      caverns.dispose(); rock.dispose(); look.dispose(); physics.free()
    }
  })
  // The fill is judged per cavern from how much of its floor the sun reaches (sunReach.ts).
  it('measures the sun reaching a cavern floor: none at night, some down the mouth', async () => {
    const { cavernSunShare } = await import('../../src/world/terrain/caves/sunReach')
    const { data } = world('volcanic', 3, 1)
    const c = data.caverns![0]
    expect(cavernSunShare(data, c, { x: 0, y: -1, z: 0 })).toBe(0)
    // A low sun straight down the tunnel, behind a viewer standing in the mouth, reaches the floor.
    const intoMouth = cavernSunShare(data, c, { x: -c.dirX, y: Math.tan(8 * Math.PI / 180), z: -c.dirZ })
    expect(intoMouth).toBeGreaterThan(0)
    for (const sun of [{ x: 0, y: 1, z: 0 }, { x: c.dirX, y: 0.3, z: c.dirZ }, { x: 0.6, y: 0.5, z: -0.6 }]) {
      const share = cavernSunShare(data, c, sun)
      expect(share >= 0 && share <= 1).toBe(true)
    }
  })
  it('is zero in front of the portal and on the open ground, and lights the floor inside', () => {
    const { data } = world('volcanic', 3, 1)
    const c = data.caverns![0]
    const v = buildCavernVolume(data, c)
    const P = v.rock.positions, local = { s: 0, t: 0 }
    let inside = 0
    for (let i = 0; i < v.rock.fill.length; i++) {
      const f = v.rock.fill[i]
      expect(f >= 0 && f <= 1).toBe(true)
      toLocal(c, P[i * 3] + c.centreX, P[i * 3 + 2] + c.centreZ, local)
      if (local.s < c.portal - 3) expect(f).toBe(0)
      if (v.rock.skin[i] >= 1) expect(f).toBe(0)
      if (local.s > c.portal + 18 && f > 0.9) inside++
    }
    expect(inside).toBeGreaterThan(20)
  })
})
