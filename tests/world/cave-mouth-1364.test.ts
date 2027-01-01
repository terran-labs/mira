import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { World } from '@dimforge/rapier3d-compat'
import { createWorld, initPhysics } from '../../src/core/physics'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { floorAt, samplePatch, toLocal } from '../../src/world/terrain/caves/cavernShape'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { createCaveRock, LAND_LIP, OUTER_ROCK_ISO } from '../../src/world/terrain/caves/rockMaterial'
import { generateTerrain } from '../../src/world/terrain/generate'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'

it('closes the Desert brow and keeps cave light off the shared terrain edge', () => {
  const data = generateTerrain(645987, settingsForRecipe(planetById('desert')!))
  sealSeam(data)
  const c = data.caverns!.find(v => Math.hypot(v.x - 617.8, v.z + 458.5) < 6)!
  data.caverns = [c]
  const skin = applyRealHoleOpenings(data)!.skins.get(0)!
  const look = createTerrainMaterial(), rock = createCaveRock(look)
  const clip = new THREE.MeshStandardNodeMaterial()
  const caves = new Caverns(new THREE.Scene(), {} as World, new HeightSampler(data),
    new THREE.PerspectiveCamera(), look, rock, true, false, () => clip)
  try {
    const meshes = [...caves.precompileMeshes()]
    const geometry = (name: string) => meshes.find(m => m.name.startsWith(name))!.geometry
    const ground = geometry('cavern-ground-')
    const idx = ground.getIndex()!
    const count = ground.getAttribute('position').count
    // Every edge produced by the cut must also belong to a triangle facing
    // the opening, with the opposite winding and identical vertex indices.
    const edges = new Set<number>()
    for (let i = 0; i < idx.count; i += 3) {
      const a = idx.getX(i), b = idx.getX(i + 1), d = idx.getX(i + 2)
      edges.add(a * count + b); edges.add(b * count + d); edges.add(d * count + a)
    }
    expect(skin.rimEdges.length).toBeGreaterThan(0)
    for (let i = 0; i < skin.rimEdges.length; i += 2) {
      const a = skin.rimEdges[i], b = skin.rimEdges[i + 1]
      expect(edges.has(a * count + b) && edges.has(b * count + a)).toBe(true)
    }

    // The lip starts with the slope its hill is drawn with. So must the hill's own cut edge: with the lip's raw slope there,
    // a strip of cliff with a dark crack ran round the mouth through level turf (#1842).
    const lipAt = geometry('cavern-outer-rock-').getAttribute('position'), lipFrame = geometry('cavern-outer-rock-').getAttribute('insetFrame'), cutFrame = ground.getAttribute('insetFrame'), cut = ground.getAttribute('position')
    // On the terrain's own triangles, as it is drawn: on a creased brow a smoothed surface lies half a metre off them.
    const g = c.ground!, hillY = (x: number, z: number) => samplePatch(g, g.heights, data.cell, data.size / 2, x + c.centreX, z + c.centreZ, true)
    let level = 0
    const torn: string[] = []
    for (const v of new Set(skin.rimEdges)) {
      const x = cut.getX(v), y = cut.getY(v), z = cut.getZ(v), e = data.cell
      let under = Infinity, near = 1.5, sill = false
      for (let i = 0; i < lipAt.count; i++) {
        const d = Math.hypot(lipAt.getX(i) - x, lipAt.getY(i) - y, lipAt.getZ(i) - z)
        if (d < near) { near = d; under = hillY(lipAt.getX(i), lipAt.getZ(i)) - lipAt.getY(i) }
        // Where the mouth's floor runs out, the lip is drawn level from the start, and the hill turns level with it.
        if (d < 1.5 && lipFrame.getY(i) > 0.75) sill = true
      }
      if (under > 0.15 || sill) continue
      const slope = new THREE.Vector3(hillY(x - e, z) - hillY(x + e, z), 2 * e, hillY(x, z - e) - hillY(x, z + e)).normalize()
      const turned = slope.angleTo(new THREE.Vector3(cutFrame.getX(v), cutFrame.getY(v), cutFrame.getZ(v))) * 180 / Math.PI
      level++
      if (!(turned < 20)) torn.push(`${turned.toFixed(0)} degrees at ${x.toFixed(1)}, ${z.toFixed(1)}: lip ${near.toFixed(2)} m away, ${under.toFixed(2)} m under the hill, hill's slope ${slope.toArray().map(n => n.toFixed(2))}, edge ${[0, 1, 2].map(k => cutFrame.getComponent(v, k).toFixed(2))}`)
    }
    expect(torn, `of ${level} edges the hill's slope is torn`).toEqual([])
    expect(level).toBeGreaterThan(5)

    const inner = geometry('cavern-rock-'), outer = geometry('cavern-outer-rock-')
    const key = (geo: THREE.BufferGeometry, i: number) => {
      const p = geo.getAttribute('position')
      return [p.getX(i), p.getY(i), p.getZ(i)].join(',')
    }
    const rim = new Map<string, number>()
    for (const i of outer.getIndex()!.array) rim.set(key(outer, i), i)
    // A missing triangle would blend the stone with whatever is visible
    // through the mountain. The terrain must cover exactly the fade.
    const coat = meshes.find(m => m.name.startsWith('cavern-paint-'))!
    expect(coat.material).toBe(clip)
    expect(coat.renderOrder).toBeLessThan(coat.parent!.renderOrder)
    const triangles = (geo: THREE.BufferGeometry, fading: boolean) => {
      const ids = geo.getIndex()!, keys: string[] = []
      for (let i = 0; i < Math.min(ids.count, geo.drawRange.count); i += 3) {
        const face = [ids.getX(i), ids.getX(i + 1), ids.getX(i + 2)]
        if (fading && !face.some(v => geo.getAttribute('cavernData').getX(v) > 0)) continue
        keys.push(face.map(v => key(geo, v)).join('/'))
      }
      return keys
    }
    expect(triangles(coat.geometry, false)).toEqual(triangles(inner, true))
    const frame = outer.getAttribute('insetFrame'), normal = inner.getAttribute('normal')
    let shared = 0, brightest = 0
    const edge: { s: number; light: number; floor: boolean }[] = [], stone: { s: number; light: number }[] = []
    const p = inner.getAttribute('position')
    for (const i of new Set(inner.getIndex()!.array)) {
      const s = (p.getX(i) + c.centreX - c.x) * c.dirX + (p.getZ(i) + c.centreZ - c.z) * c.dirZ
      expect(s).toBeGreaterThanOrEqual(c.portal)
      const fill = inner.getAttribute('caveFill').getX(i)
      brightest = Math.max(brightest, fill)
      const j = rim.get(key(inner, i)), light = inner.getAttribute('cavernData').getY(i)
      if (j === undefined) { stone.push({ s, light }); continue }
      shared++
      edge.push({ s, light, floor: normal.getY(i) > 0.8 })
      expect([normal.getX(i), normal.getY(i), normal.getZ(i)]).toEqual([frame.getX(j), frame.getY(j), frame.getZ(j)])
      // The inset packs shade in 255ths above its one-bit atlas share, below zero where the hill's ash and road hold.
      expect(Math.abs(inner.getAttribute('cavernData').getY(i) + frame.getW(j) / 510)).toBeLessThan(1 / 255)
      expect(fill).toBe(0)
      expect(inner.getAttribute('caveMouth').getX(i)).toBe(0)
    }
    expect(shared).toBeGreaterThan(0)
    // Daylight only falls on the way in. A darker value of its own on the edge drew a ring round the mouth, with the cave
    // lighter again behind it, and an edge at one depth drew a straight line across the floor (#1364).
    const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length
    const edgeAt = mean(edge.map(e => e.s)), behind = stone.filter(e => e.s > edgeAt + 1 && e.s < edgeAt + 5).map(e => e.light)
    expect(behind.length).toBeGreaterThan(0)
    expect(mean(edge.map(e => e.light))).toBeGreaterThan(mean(behind))
    const floor = edge.filter(e => e.floor).map(e => e.s)
    expect(floor.length).toBeGreaterThan(0)
    expect(Math.max(...floor) - Math.min(...floor)).toBeGreaterThan(1)
    // The mouth's floor crosses the hill's ground in front of it. Where the two lie together in the open they are one
    // surface: the hill's ash, light and slope on both, or the crossing shows as a stepped slab (#1383).
    const hill = new HeightSampler(data), op = outer.getAttribute('position'), local = { s: 0, t: 0 }
    let crossing = 0
    for (let i = 0; i < op.count; i++) {
      const w = frame.getW(i), x = op.getX(i) + c.centreX, z = op.getZ(i) + c.centreZ
      expect(w).toBeLessThan(0)
      if (Math.abs(hill.heightAt(x, z) - op.getY(i)) > 0.1 || frame.getY(i) < 0.8) continue
      if (op.getY(i) > floorAt(c, toLocal(c, x, z, local).s) + 1) continue
      crossing++
      expect(-w - 2 * Math.floor(-w / 2), `the hill's light on the floor at ${x.toFixed(1)}, ${z.toFixed(1)}`).toBeGreaterThan(0.95)
    }
    expect(crossing).toBeGreaterThan(0)
    expect(brightest).toBeGreaterThan(0)
  } finally {
    caves.dispose()
    clip.dispose()
    rock.dispose()
    look.dispose()
  }
})

it("ends a wide mouth's hill ground in one line, with no loose piece of it on the cave's walls or floor", async () => {
  // The border wandered faster than the way in and turned back on itself: a slab of dark hill rock stood in the pale snow of
  // this wall, and a spur of the hill's snow lay across the floor (#1364).
  await initPhysics()
  const data = generateTerrain(526290, settingsForRecipe(planetById('ice')!))
  sealSeam(data)
  const c = data.caverns!.find(v => Math.hypot(v.x - 646.9, v.z - 761.3) < 40)!, local = { s: 0, t: 0 }
  data.caverns = [c]
  applyRealHoleOpenings(data)
  const look = createTerrainMaterial(), rock = createCaveRock(look), clip = new THREE.MeshStandardNodeMaterial(), world = createWorld(9.81)
  const caves = new Caverns(new THREE.Scene(), world, new HeightSampler(data), undefined, look, rock, false, false, () => clip)
  try {
    const lip = [...caves.precompileMeshes()].find(m => m.name === 'cavern-outer-rock-1m')!.geometry, idx = lip.getIndex()!
    const piece = Array.from({ length: lip.getAttribute('position').count }, (_, i) => i)
    const root = (i: number): number => { while (piece[i] !== i) i = piece[i] = piece[piece[i]]; return i }
    for (let i = 0; i < idx.count; i += 3) for (const k of [1, 2]) piece[root(idx.getX(i + k))] = root(idx.getX(i))
    // Pieces wholly under the roof: the lip itself and what broke off it. The hill's face outside, at either end, has its own.
    const depth = (s: number) => c.through && c.exitPortal !== undefined ? Math.min(s - c.portal, c.exitPortal - s) : s - c.portal
    const p = lip.getAttribute('position'), behind = new Set(piece.map((_, i) => root(i)))
    piece.forEach((_, i) => { if (depth(toLocal(c, p.getX(i) + c.centreX, p.getZ(i) + c.centreZ, local).s) < 0.2) behind.delete(root(i)) })
    expect(behind.size).toBe(1)
  } finally {
    caves.dispose(); clip.dispose(); rock.dispose(); look.dispose(); world.free()
  }
})

it("lights the floor in front of the Yeti hall's mouth as open ground, and keeps the hall's shelter", async () => {
  // It kept the cave's share of the sky and the moon: a grey slab with a hard edge on the snow, by day and by night (#1844).
  await initPhysics()
  const data = generateTerrain(770247, settingsForRecipe(planetById('ice')!))
  sealSeam(data)
  const c = data.caverns!.find(v => v.yetiSanctuary)!, local = { s: 0, t: 0 }
  data.caverns = [c]
  applyRealHoleOpenings(data)
  const look = createTerrainMaterial(), rock = createCaveRock(look), clip = new THREE.MeshStandardNodeMaterial(), world = createWorld(9.81)
  const caves = new Caverns(new THREE.Scene(), world, new HeightSampler(data), undefined, look, rock, false, false, () => clip)
  try {
    for (const mesh of [...caves.precompileMeshes()].filter(m => m.name.startsWith('cavern-rock-'))) {
      const geo = mesh.geometry, p = geo.getAttribute('position'), n = geo.getAttribute('normal'), cave = geo.getAttribute('cavernData')
      let outdoors = 0, sheltered = 0
      for (let i = 0; i < p.count; i++) {
        toLocal(c, p.getX(i) + c.centreX, p.getZ(i) + c.centreZ, local)
        // The shader's own reading: the mark of the hall's stone, and what is left as its shelter.
        expect(cave.getW(i)).toBeGreaterThan(LAND_LIP * 1.5)
        if (cave.getW(i) - 2 * LAND_LIP < -0.5) sheltered++
        if (local.s > 0 || n.getY(i) < 0.75 || p.getY(i) > c.yetiSanctuary!.hearthY + 2) continue
        outdoors++
        expect(cave.getX(i)).toBeGreaterThanOrEqual(OUTER_ROCK_ISO - 1e-6)
        expect(cave.getY(i)).toBeCloseTo(1, 5)
      }
      expect(outdoors).toBeGreaterThan(10)
      expect(sheltered).toBeGreaterThan(100)
    }
  } finally {
    caves.dispose(); clip.dispose(); rock.dispose(); look.dispose(); world.free()
  }
}, 30_000)
