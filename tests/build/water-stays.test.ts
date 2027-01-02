/**
 * A brush stroke by a stream leaves the lakes and streams elsewhere as they are (#542, src/world/terrain/volcanics.ts).
 *
 * The bugs this catches: water that kept too much, drawn along its old bed or frozen where nobody can stand on it; and
 * water that kept too little. One stroke by one stream made every lake, stream and sheet of ice on Glacial again, which
 * stopped the picture for a seventh of a second. On Kalraith it drew the whole map of the lava's banks again, for longer.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, worldGravity } from '../../shared/params'
import { RAPIER, initPhysics } from '../../src/core/physics'
import { qualityLevel } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { sharedTerrain } from '../world/sharedTerrain'
import { changedGround } from '../../src/world/terrain/groundTiles'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { type PlayerPaths, traceCourse } from '../../src/world/terrain/playerPaths'
import type { LavaBankField } from '../../src/world/terrain/lavaBanks'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { MIN_POND, pondRefusal, SCULPT, type SculptStamp } from '../../src/world/terrain/sculpt'
import { setSeaLeads } from '../../src/world/terrain/seaIce'
import { leadEdgeAt, leadWallTiles, shelfGeometry } from '../../src/world/terrain/seaLeads'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { Volcanics } from '../../src/world/terrain/volcanics'
import { setRiverBed } from '../../src/world/water/riverBed'

vi.mock('../../src/world/water/riverBed', async original => {
  const real = await original<typeof import('../../src/world/water/riverBed')>()
  return { ...real, setRiverBed: vi.fn(real.setRiverBed) }
})

interface Body { mesh: THREE.Mesh; body: string; x: number; z: number; radius: number; collider?: RAPIER.Collider }
interface Surface { setBed(bed: unknown): void }
interface View {
  scene: THREE.Scene; bodyLevel: number; replacement?: object; pendingInland: object | null; advanceReplacement(): void
  meshes: Body[]; bed: unknown; group: THREE.Group; leadClip: { group: THREE.Group } | null
  newSea: Surface; newRiver: Surface; lavaSea: Surface; lavaRiver: Surface; calmLake: Surface | null; ascentLake: Surface | null; leadWater?: Surface
}
const inside = (v: Volcanics) => v as unknown as View
const camera = new THREE.PerspectiveCamera()

const digest = (a: ArrayLike<number>): number => {
  let h = 2166136261
  for (let i = 0; i < a.length; i++) h = Math.imul(h ^ Math.round(a[i] * 1000), 16777619)
  return h >>> 0
}
/** Everything the water draws, with all that its shaders read, and every solid thing: as text, in no order. */
function standing(v: Volcanics, physics: RAPIER.World): string[] {
  const out: string[] = []
  inside(v).group.traverse(o => {
    const m = o as THREE.Mesh
    if (!m.isMesh || !m.visible && m.name.endsWith('-warm')) return
    const g = m.geometry, stones = (m as THREE.InstancedMesh).isInstancedMesh ? (m as THREE.InstancedMesh).count : 0
    // Of what each stone has its own of, only those that draw: the room kept for more is nothing anybody sees.
    const seen = (a: THREE.BufferAttribute) => (a as THREE.InstancedBufferAttribute).isInstancedBufferAttribute ? a.array.subarray(0, stones * a.itemSize) : a.array
    const read = Object.keys(g.attributes).sort().map(k => `${k} ${digest(seen(g.getAttribute(k) as THREE.BufferAttribute))}`)
    out.push([m.name, (m.material as THREE.Material).name, m.renderOrder, m.receiveShadow, digest(m.matrixWorld.elements), digest(g.getIndex()?.array ?? []), ...read].join(' '))
  })
  physics.forEachCollider(c => out.push(`solid ${digest(c.vertices())} ${digest(c.indices() ?? [])}`))
  out.push(`stones ${JSON.stringify(vi.mocked(setRiverBed).mock.calls.filter(([scene]) => scene === inside(v).scene).at(-1)?.slice(1))}`)
  return out.sort()
}
/** `inPlay`: as the game makes it, which lays another picture quality a body a frame. */
const build = (data: TerrainData, inPlay = false) => {
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 }), ground = new HeightSampler(data)
  const water = new Volcanics(new THREE.Scene(), ground, () => 1, () => 1, camera, undefined, physics, inPlay)
  water.rebuild()
  water.update()
  return { physics, ground, water, done: () => { water.dispose(); physics.free() } }
}

/** The map of the lava's banks, as somebody at (x, z) sees it, and the texels that took. */
function banksSeen(v: Volcanics, { x, z }: { x: number; z: number }): { texels: Buffer; written: number } {
  const { banks } = v as unknown as { banks: LavaBankField }, written = banks.update(x, z, 1), data = banks.texture.image.data as Uint16Array
  return { texels: Buffer.from(data.buffer, data.byteOffset, data.byteLength), written }
}

/** What the player has made by hand, and the picture quality they see it at. */
interface Edit { sculpt?: SculptStamp[]; paths?: PlayerPaths; level?: number }
/** Places round (x, z), nearest first. */
function* round(x: number, z: number, reaches: readonly number[]): Generator<{ x: number; z: number }> {
  for (const r of reaches) for (let k = 0; k < 8; k++) yield { x: x + Math.cos(k * Math.PI / 4) * r, z: z + Math.sin(k * Math.PI / 4) * r }
}
/** A pond that this world will hold, as near to a stream as it takes one. */
function pondBeside(data: TerrainData): SculptStamp | undefined {
  for (const reach of [30, 60, 100, 150]) for (const { points } of data.lava.rivers) for (let i = 0; i < points.length; i += 8) {
    for (const { x, z } of round(points[i].x, points[i].z, [reach])) if (!pondRefusal(data, x, z, MIN_POND)) return { t: SCULPT.pond, x, z, r: MIN_POND, a: 0 }
  }
}
/** Springs whose stream runs into a lake or a pool of this world, then springs whose stream makes a pool of its own. */
function* springs(data: TerrainData): Generator<PlayerPaths> {
  const pools = [...(data.lava.lake ? [data.lava.lake] : []), ...data.lava.pools]
  for (const end of ['water', 'pond']) for (const p of pools) for (const { x, z } of round(p.x, p.z, [p.radius + 40, p.radius + 90])) {
    if (traceCourse(data, x, z).end === end) yield { v: 1, r: [], s: [[x, z]] }
  }
}

const saved = params.snapshot('all')
beforeAll(async () => { await initPhysics() })
afterAll(() => { setSeaLeads(false, () => Infinity, null); params.applySnapshot(saved); applyPlanet('volcanic', 1); snapSeaLevel() })

describe.each([['ice', 6], ['swamp', 5], ['alpine', 6], ['volcanic', 7]] as const)('water on %s, seed %i', (planet, seed) => {
  let made: TerrainData, edits: Edit[], dug: { x: number; z: number }
  const world = ({ sculpt = [], paths }: Edit): TerrainData => {
    const edited = sculpt.length > 0 || !!paths
    if (!edited && made) return made
    const data = edited
      ? generateTerrain(seed, currentTerrainSettings(), { sculpt, paths, made: false })
      : structuredClone(sharedTerrain(seed, currentTerrainSettings()))
    for (const d of data.made ? [data, data.made] : [data]) { sealSeam(d); applyRealHoleOpenings(d) }
    if (edited) data.made = made
    return data
  }
  beforeAll(() => {
    applyPlanet(planet, seed, { fresh: true })
    snapSeaLevel()
    made = world({})
    const { rivers } = made.lava, spots = rivers.filter(r => r.points.length > 4).slice(0, 2).map(r => ({ ...r.points[Math.floor(r.points.length / 2)], width: r.width }))
    expect(spots.length, 'a stream to dig at').toBeGreaterThan(0)
    // Fire's 22 m spillway holds its entire bed and another 5 m on either side.
    // Reach past that protected bank so the quality change interrupts a real stroke.
    const dig = (p: typeof spots[number]): SculptStamp => ({
      t: SCULPT.carve, x: p.x, z: p.z, r: Math.max(14, p.width / 2 + 5 + 2 * made.cell), a: 3,
    })
    const [first, second = first] = spots, one = [dig(first)], two = [...one, { ...dig(second), t: SCULPT.raise }]
    dug = first
    const pond = pondBeside(made)
    expect(pond, 'ground beside a stream that holds a pond').toBeDefined()
    let poured: PlayerPaths | undefined
    for (const paths of springs(made)) if (world({ paths }).lava.rivers.length > rivers.length) { poured = paths; break }
    expect(poured, 'a spring that runs into standing water').toBeDefined()
    edits = [
      // A stroke by a stream, a second by another, both undone one at a time, and the first made again.
      { sculpt: one }, { sculpt: two }, { sculpt: one }, {}, { sculpt: one },
      // Another picture quality lays all the water by itself, and the next stroke keeps what that laid.
      { sculpt: two, level: 1 },
      // A pond by a stream and a stream into a lake or a pool, each poured and taken away.
      { sculpt: [pond!], level: 1 }, { level: 1 }, { paths: poured, level: 1 }, { level: 1 },
    ]
  }, 60_000)

  it('is what a newcomer would find after a stroke, an undo and a redo, and keeps what no stroke touched', () => {
    if (planet === 'ice') {
      const keeper = new LeadKeeper()
      keeper.sync(made, 1, true)
      const { plan, tops } = keeper
      setSeaLeads(true, (x, z) => leadEdgeAt(plan, x, z), shelfGeometry(made, plan, tops!), plan, leadWallTiles(plan))
    } else setSeaLeads(false, () => Infinity, null)
    const mine = build(made), view = inside(mine.water), quality = qualityLevel.value
    if (planet === 'ice') expect(view.leadClip, 'open leads').not.toBeNull()
    const freed = new Map<THREE.BufferGeometry, number>()
    const watch = () => { for (const { mesh: { geometry } } of view.meshes) if (!freed.has(geometry)) { freed.set(geometry, 0); geometry.addEventListener('dispose', () => freed.set(geometry, freed.get(geometry)! + 1)) } }
    let now = made, most = 0
    const count: number[] = []
    banksSeen(mine.water, dug)
    for (const [step, edit] of edits.entries()) {
      if (edit.level !== undefined && edit.level !== qualityLevel.value) {
        watch()
        qualityLevel.value = edit.level
        mine.water.update()
      }
      const next = world(edit), changed = changedGround(now, next)!, before = [...view.meshes], leads = view.leadClip
      watch()
      if (step === 0) expect(changed.lowest, 'the brush reached movable ground').toBeLessThan(Infinity)
      const surfaces = [view.newSea, view.newRiver, view.lavaSea, view.lavaRiver, view.calmLake, view.ascentLake, view.leadWater].filter(w => !!w)
      const beds = surfaces.map(w => vi.spyOn(w, 'setBed'))
      mine.ground.data = now = next
      // Between two pieces the old water stands, all of it, and its ice bears. The fifth time it is given up half way first.
      let pieces = 0
      for (const giveUp of step === 4 ? [true, false] : [false]) {
        const job = mine.water.reshapeSteps(changed)
        while (!job.next().done) {
          pieces++
          expect(view.meshes.length === before.length && view.meshes.every((m, i) => m === before[i]), `step ${step}: the old water stands`).toBe(true)
          expect(before.every(m => m.mesh.parent === view.group && (m.collider?.isEnabled() ?? true)), `step ${step}: drawn and solid`).toBe(true)
          if (giveUp && pieces === 6) job.return(false)
        }
      }
      most = Math.max(most, pieces)
      count.push(pieces)
      for (const bed of beds) { expect(bed.mock.lastCall?.[0], `step ${step}: every surface lies over the new bed`).toBe(view.bed); bed.mockRestore() }
      const fresh = build(next)
      expect(standing(mine.water, mine.physics), `step ${step}`).toEqual(standing(fresh.water, fresh.physics))
      const map = banksSeen(mine.water, dug)
      expect(map.written, `step ${step}: texels of the lava's banks written away from the stroke`).toBe(0)
      expect(map.texels.equals(banksSeen(fresh.water, dug).texels), `step ${step}: the map of the lava's banks`).toBe(true)
      // Where wheels stand on the ice, asked at the corners of everything drawn.
      for (const { mesh } of inside(fresh.water).meshes) {
        const p = mesh.geometry.getAttribute('position')
        for (let i = 0; i < p.count; i += 7) expect(mine.water.inlandIceHeightAt(p.getX(i), p.getZ(i))).toBe(fresh.water.inlandIceHeightAt(p.getX(i), p.getZ(i)))
      }
      const still = new Set(view.meshes.map(m => m.mesh))
      if (new Set(before.map(m => m.body)).size > 3) expect(before.filter(m => still.has(m.mesh)).length, `step ${step}: bodies kept`).toBeGreaterThan(0)
      for (const m of before) {
        expect(freed.get(m.mesh.geometry), `step ${step}: ${m.body} is freed once if it went, and not if it stayed`).toBe(still.has(m.mesh) ? 0 : 1)
        if (m.collider) expect(m.collider.isValid(), `step ${step}: the ice of ${m.body}`).toBe(still.has(m.mesh))
      }
      if (planet === 'ice') expect(view.leadClip, 'the open leads stand').toBe(leads)
      fresh.done()
    }
    expect(most, 'a stroke across a stream comes in pieces').toBeGreaterThan(4)
    // The game lowers its own picture quality in play. In the middle of a stroke that waits for the stroke's water, which
    // keeps the quality it began with; then the other comes a body a frame. Before its first body, half way, and at a cover.
    const played = build(now, true), { water } = played, game = inside(water)
    for (const [step, level, covered] of [[0, 2, false], [1, 0, false], [2, 3, true]] as const) {
      const next = world(edits[step]), job = water.reshapeSteps(changedGround(now, next)), stood = [...game.meshes], began = game.bodyLevel
      const piece = step === 0 ? 1 : Math.floor(count[step] / 2), say = `quality ${level} at piece ${piece} of ${count[step]}`
      played.ground.data = now = next
      for (let i = 0; i < piece; i++) expect(job.next().done, say).toBe(false)
      qualityLevel.value = level
      if (covered) {
        water.prepareClimb(true)
        expect([game.bodyLevel, game.replacement, game.pendingInland], say).toEqual([level, undefined, null])
        while (!job.next().done) { /* what was left of the stroke */ }
      } else {
        do {
          water.update()
          expect([game.bodyLevel, game.meshes.length === stood.length && game.meshes.every((m, i) => m === stood[i])], say).toEqual([began, true])
        } while (!job.next().done)
        water.update()
        let frames = 0
        for (; game.replacement; frames++) game.advanceReplacement()
        expect(frames, `${say}: the other quality comes in pieces`).toBeGreaterThan(1)
      }
      const newcomer = build(next, true)
      if (covered) newcomer.water.prepareClimb(true)
      expect(game.bodyLevel, say).toBe(level)
      expect(standing(water, played.physics), say).toEqual(standing(newcomer.water, newcomer.physics))
      expect(banksSeen(water, dug).texels.equals(banksSeen(newcomer.water, dug).texels), `${say}: the map of the lava's banks`).toBe(true)
      newcomer.done()
    }
    played.done()
    // Nothing of it stays once the water itself runs otherwise.
    const before = view.meshes.map(m => m.mesh), gravity = worldGravity.value
    qualityLevel.value = view.bodyLevel
    worldGravity.value = gravity * 0.5
    try {
      mine.water.rebuild(changedGround(mine.ground.data, mine.ground.data))
      expect(view.meshes.filter(m => before.includes(m.mesh)).length, 'kept under another gravity').toBe(0)
    } finally { worldGravity.value = gravity; qualityLevel.value = quality }
    mine.done()
  }, 60_000)
})
