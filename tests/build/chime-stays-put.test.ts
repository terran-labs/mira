/**
 * The Chime and her plates through a brush stroke (#542, #1095).
 *
 * The bugs this catches: a stroke anywhere on Kalraith had every plate, and the singer, made again, which stopped the
 * picture while their shaders were built. Or it laid all the words out anew, so that the rows a driver knew stood
 * elsewhere. Or a plate stayed where it was drawn, hanging in the air or in the hill, and solid there. Or a saved world
 * opened with its plates drawn under the ground somebody had raised, and solid on top of it.
 */
import RAPIER from '@dimforge/rapier3d-compat'
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, expect, it } from 'vitest'
import type { Game } from '../../src/core/Game'
import { ChimePlates } from '../../src/world/chime/ChimePlates'
import { chimeSites, singerPlace } from '../../src/world/chime/sites'
import { stoneSolids } from '../../src/world/chime/stone'
import { mountChime } from '../../src/world/creatures/obsidianFauna/chimeSite'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain, type GenerateOptions, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { openGround } from './homeGround'
import { SCULPT, type SculptStamp } from '../../src/world/terrain/sculpt'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

const SEED = 7

/** How far the drawn plates are from where their places are, the farthest, m. */
const drawnOff = (plates: ChimePlates) => Math.max(...plates['standing'].map((s, i) => Math.max(...[s.plate.group.position.y, s.plate.group.matrix.elements[13]].map(y => Math.abs(y - plates['places'][i].y)))))

beforeAll(async () => { await RAPIER.init() })
afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

/** A Kalraith that is shaped the way the game shapes it: every shaped world holds the one that was made. */
function kalraith(seed: number) {
  applyPlanet('volcanic', seed, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const make = (how?: GenerateOptions) => { const data = generateTerrain(seed, currentTerrainSettings(), how); openGround(data); return data }
  const made = make(), told = new Set<() => void>()
  const terrain = { data: made, onRegenerate: (l: () => void) => { told.add(l); return () => told.delete(l) } }
  const shape = (...sculpt: SculptStamp[]): TerrainData => {
    terrain.data = make(sculpt.length ? { sculpt } as GenerateOptions : undefined)
    terrain.data.made = made
    for (const l of told) l()
    return terrain.data
  }
  return { made, terrain, shape }
}

it('keeps the words, the singer and every plate through strokes, and puts a row back when its ground is', () => {
  const { made, terrain, shape } = kalraith(SEED), rows = chimeSites(made), home = singerPlace(made)!
  expect(home, 'a singer to watch').toBeDefined()
  expect(rows.length, 'more words than hers').toBeGreaterThan(1)
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 }), scene = new THREE.Scene()
  const game = { scene, world, camera: new THREE.PerspectiveCamera(), isPaused: false, add() {}, remove() {} } as unknown as Game
  const plates = new ChimePlates(game, terrain)
  const bodies = () => { const out: THREE.Object3D[] = []; scene.traverse(o => { if ((o as THREE.Mesh).isMesh) out.push(o) }); return out }
  const was = bodies(), all = rows.flatMap((row, site) => row.plates.map((at, index) => ({ ...at, site, index })))
  // A court's drums stand on steps of their own above the glass, and its stones are solid as well.
  const glass = new HeightSampler(made), step = new Map(all.map(p => [`${p.site} ${p.index}`, p.y - glass.heightAt(p.x, p.z)]))
  const solidOf = rows.map(row => { let n = row.plates.length; if (row.sanctuary) stoneSolids(row, () => { n++ }); return n })
  const stands = (sites: number[], what: string) => {
    const ground = new HeightSampler(terrain.data), there = plates.sites
    expect(there.map(({ x, z, site, index }) => ({ x, z, site, index })), what).toEqual(all.filter(p => sites.includes(p.site)).map(({ x, z, site, index }) => ({ x, z, site, index })))
    for (const p of there) expect(p.y - ground.heightAt(p.x, p.z), what).toBeCloseTo(step.get(`${p.site} ${p.index}`)!, 6)
    expect(world.colliders.len(), `${what}: as many solid ones as stand`).toBe(sites.reduce((n, site) => n + solidOf[site], 0))
    expect(bodies(), `${what}: nothing was made again`).toEqual(was)
    expect(drawnOff(plates), `${what}: drawn where they are solid`).toBeLessThan(1e-6)
  }
  const everyRow = rows.map((_, i) => i), spoiled = everyRow.find(i => i !== home.site)!, { x, z } = rows[spoiled]
  expect(all.length).toBeGreaterThan(0)
  stands(everyRow, 'as the world was made')

  // A hill through one word: that one goes, and nothing else moves.
  const hill: SculptStamp = { t: SCULPT.raise, x, z, r: 10, a: 9 }
  shape(hill)
  stands(everyRow.filter(i => i !== spoiled), 'a hill through one word')
  expect(singerPlace(terrain.data)).toEqual(home)

  // A broad, low rise under it carries it up.
  shape({ t: SCULPT.raise, x, z, r: 60, a: 1.5 })
  stands(everyRow, 'a low rise under one word')
  expect(chimeSites(terrain.data)[spoiled].plates[0].y, 'it rode up').toBeGreaterThan(rows[spoiled].plates[0].y + 1)

  // Undone, it is back where it was.
  shape(hill)
  shape()
  stands(everyRow, 'undone')
  expect(chimeSites(terrain.data)).toEqual(rows)
  plates.dispose()
  world.free()
}, 60_000)

it('draws every plate on raised ground when a saved world opens, or its ground comes while they are being made', () => {
  const { made, terrain, shape } = kalraith(SEED), rows = chimeSites(made), lifted = rows.findIndex(r => !r.sanctuary), { x, z } = rows[lifted], rise: SculptStamp = { t: SCULPT.raise, x, z, r: 60, a: 1.5 }
  const open = (more: object = {}) => new ChimePlates({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), isPaused: false, add() {}, remove() {}, ...more } as unknown as Game, terrain)
  const right = (plates: ChimePlates, what: string) => {
    expect(plates['standing'].length, what).toBe(rows.reduce((n, row) => n + row.plates.length, 0))
    expect(plates.sites.find(p => p.site === lifted)!.y, `${what}: on the rise`).toBeGreaterThan(rows[lifted].plates[0].y + 1)
    expect(drawnOff(plates), `${what}: metres between a plate and where it is solid`).toBeLessThan(1e-6)
    plates.dispose()
  }
  shape(rise)
  right(open(), 'a saved world')
  shape()
  const late = open({ backend: 'webgpu' })
  expect(late['standing'], 'nothing is made yet').toHaveLength(0)
  shape(rise)
  late['build']!.now()
  right(late, 'ground that came later')
}, 60_000)

it('puts the singer away when her home is dug out, and back when it is filled', () => {
  const { made, terrain, shape } = kalraith(SEED), home = singerPlace(made)!
  expect(home, 'a singer to watch').toBeDefined()
  const game = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), isPaused: false, add() {}, remove() {} } as unknown as Game
  let ground = new HeightSampler(made)
  const singer = mountChime(game, { heightAt: (x, z) => ground.heightAt(x, z) }, made.size, home)
  const at = () => { ground = new HeightSampler(terrain.data); singer.settle(singerPlace(terrain.data)?.y); return singer.whereabouts('chime') }
  expect(at()).toMatchObject({ x: home.x, y: home.y, z: home.z })
  shape({ t: SCULPT.carve, x: home.x, z: home.z, r: 9, a: 9 })
  expect(at(), 'nobody sings in a pit').toBeUndefined()
  shape()
  expect(at()).toMatchObject({ x: home.x, y: home.y, z: home.z })
  singer.dispose()
}, 60_000)
