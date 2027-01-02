/** The water that falls in a great cave comes out of an opening in its wall, passes through no rock and ends in its pool (#1999). */
import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { toLocal, toWorld } from '../../src/world/terrain/caves/cavernShape'
import { DeepFalls, fallMesh, fallNearness } from '../../src/world/terrain/caves/deep/deepFalls'
import { deepCavern } from '../../src/world/terrain/caves/deep/deepPlacement'
import { poolDepth, raisePlan } from '../../src/world/terrain/caves/deep/deepPlan'
import { deepCavity, THROAT } from '../../src/world/terrain/caves/deep/deepRock'
import { deepSystem } from '../../src/world/terrain/caves/deep/deepSystem'

const studyRock = [255104, 151831, 397952, 982014].map(seed => seed ^ 0x1999)
it.each([1, 2, 77, 4711, ...studyRock])('falls clear of the rock into the pool, in rock %s', seed => {
  const c = deepCavern(raisePlan(deepSystem('water'), 52), { x: 300, z: -120, dirX: 0.6, dirZ: -0.8 }, seed, () => 64), plan = c.deep!
  const f = plan.falls[0], pool = plan.pools[0], made = fallMesh(c, f)!, P = made.geometry.getAttribute('position'), flight = made.geometry.getAttribute('flight'), at = { s: 0, t: 0 }
  const inRock: string[] = []
  const clock = made.geometry.getAttribute('uv'), crest = new Map<number, number>(), landing: number[] = []
  let back = 0
  for (let i = 0; i < P.count; i++) {
    const y = P.getY(i); toLocal(c, P.getX(i) + c.centreX, P.getZ(i) + c.centreZ, at)
    expect(Number.isFinite(at.s + at.t + y)).toBe(true)
    // The mesh of the rock has corners a metre apart: a hand's breadth is not seen.
    if (y > pool.surface + 1 && deepCavity(plan, c.seed, at.s, at.t, y) > 0.3) inRock.push(`${at.s.toFixed(1)}, ${at.t.toFixed(1)}, ${(y - f.foot).toFixed(1)}`)
    const across = (at.s - f.s) * f.dirS + (at.t - f.t) * f.dirT
    if (clock.getY(i) === 0) {
      crest.set(i, across)
      expect(y).toBeCloseTo(f.lip)
      // Directly below the crest there must be stone. A short step towards
      // the pool at that height must already have cleared the shelf.
      const below = y - THROAT.bed - 0.3
      expect(deepCavity(plan, seed, at.s, at.t, below)).toBeGreaterThanOrEqual(-0.001)
      expect(deepCavity(plan, seed, at.s - 0.25 * f.dirT, at.t + 0.25 * f.dirS, below)).toBeLessThan(0.001)
    }
    if (flight.getX(i) === 1) {
      expect(y).toBeCloseTo(pool.surface)
      expect(poolDepth(pool, at.s, at.t)).toBeGreaterThan(0)
      landing.push(across)
    }
    back = Math.max(back, (at.s - f.s) * f.dirT - (at.t - f.t) * f.dirS)
  }
  expect(inRock).toEqual([])
  // Every edge of the crest joins a triangle on the bed to one on the drop.
  const edges = new Map<string, number>(), index = made.geometry.getIndex()!.array
  for (let i = 0; i < index.length; i += 3) {
    const face = [index[i], index[i + 1], index[i + 2]]
    const lip = face.filter(v => crest.has(v))
    if (lip.length !== 2) continue
    const key = lip.sort((a, b) => a - b).join(',')
    const other = face.find(v => !crest.has(v))!
    edges.set(key, (edges.get(key) ?? 0) | (clock.getY(other) < 0 ? 1 : 2))
  }
  expect(edges.size).toBe(crest.size - 1)
  for (const sides of edges.values()) expect(sides).toBe(3)
  expect(Math.max(...landing) - Math.min(...landing)).toBeGreaterThan(Math.max(...crest.values()) - Math.min(...crest.values()))
  const foot = { x: 0, z: 0 }
  toWorld(c, f.s, f.t, foot)
  expect(made.fall).toMatchObject({ ...foot, y: f.foot, width: f.width })
  expect(back).toBeGreaterThan(13)
  made.geometry.dispose()
})

it('is drawn only with its cave, and asks for no new shader when the cave is made again', () => {
  const c = deepCavern(raisePlan(deepSystem('water'), 52), { x: 0, z: 0, dirX: 1, dirZ: 0 }, 5, () => 64), group = new THREE.Group(), falls = new DeepFalls(group)
  const first = falls.set(c, 2048), material = first[0].material
  expect(first[0].visible).toBe(false)
  falls.place(true, 10, 20); expect(first[0].visible).toBe(true); expect(first[0].position.x).toBe(10)
  falls.clear(); expect(first[0].visible).toBe(false); expect(group.children.includes(first[0])).toBe(false)
  const again = falls.set(c, 2048)
  expect(again[0]).toBe(first[0]); expect(again[0].material).toBe(material)
  falls.dispose()
})

it('is heard in the gallery before the hall and from the ledge, over the seam of the world, and not on the hill above', () => {
  const size = 2048, land = 64, c = deepCavern(raisePlan(deepSystem('water'), 52), { x: 980, z: -120, dirX: 1, dirZ: 0 }, 5, () => land), f = c.deep!.falls[0], at = { x: 0, z: 0 }
  const near = (s: number, t: number, y: number, over = land) => { toWorld(c, s, t, at); return fallNearness([c], { x: at.x > size / 2 ? at.x - size : at.x, y, z: at.z }, size, over) }
  const ledge = c.deep!.ledges[0], foot = near(f.s, f.t, f.foot + 1), first = near(ledge.s, ledge.t, ledge.y + 2)
  expect(foot).toBeGreaterThan(0.95)
  expect(near(f.s, f.t, f.lip)).toBeGreaterThan(0.95)
  expect(first).toBeGreaterThan(0.2); expect(first).toBeLessThan(foot)
  expect(near(ledge.s - 50, ledge.t, ledge.y + 2)).toBeGreaterThan(0); expect(near(ledge.s - 50, ledge.t, ledge.y + 2)).toBeLessThan(first)
  expect(near(f.s, f.t, land + 1)).toBe(0)
  expect(near(f.s, f.t + 400, f.foot)).toBe(0)
  expect(fallNearness([{ ...c, deep: undefined }], { x: at.x, y: f.foot, z: at.z }, size, land)).toBe(0)
})
