/**
 * A brush stroke by a stream leaves the lakes and streams elsewhere as they are (#542, src/world/terrain/volcanics.ts).
 *
 * The bugs this catches: water that kept too much, drawn along its old bed or frozen where nobody can stand on it; and
 * water that kept too little. One stroke by one stream made every lake, stream and sheet of ice on Glacial again, which
 * stopped the picture for a seventh of a second.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, worldGravity } from '../../shared/params'
import { RAPIER, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { changedGround } from '../../src/world/terrain/groundTiles'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { SCULPT, type SculptStamp } from '../../src/world/terrain/sculpt'
import { setSeaLeads } from '../../src/world/terrain/seaIce'
import { leadEdgeAt, leadWallTiles, shelfGeometry } from '../../src/world/terrain/seaLeads'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { Volcanics } from '../../src/world/terrain/volcanics'

interface Body { mesh: THREE.Mesh; body: string; x: number; z: number; radius: number; collider?: RAPIER.Collider }
interface Surface { setBed(bed: unknown): void }
interface View {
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
    const g = m.geometry, read = Object.keys(g.attributes).sort().map(k => `${k} ${digest(g.getAttribute(k).array)}`)
    out.push([m.name, (m.material as THREE.Material).name, m.renderOrder, m.receiveShadow, digest(m.matrixWorld.elements), digest(g.getIndex()?.array ?? []), ...read].join(' '))
  })
  physics.forEachCollider(c => out.push(`solid ${digest(c.vertices())} ${digest(c.indices() ?? [])}`))
  return out.sort()
}
const build = (data: TerrainData) => {
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 }), ground = new HeightSampler(data)
  const water = new Volcanics(new THREE.Scene(), ground, () => 1, () => 1, camera, undefined, physics)
  water.rebuild()
  return { physics, ground, water, done: () => { water.dispose(); physics.free() } }
}

const saved = params.snapshot('all')
beforeAll(async () => { await initPhysics() })
afterAll(() => { setSeaLeads(false, () => Infinity, null); params.applySnapshot(saved); applyPlanet('volcanic', 1); snapSeaLevel() })

describe.each([['ice', 6], ['swamp', 5], ['alpine', 6], ['volcanic', 7]] as const)('water on %s, seed %i', (planet, seed) => {
  let made: TerrainData, strokes: SculptStamp[][]
  const world = (sculpt: readonly SculptStamp[]): TerrainData => {
    const data = generateTerrain(seed, currentTerrainSettings(), sculpt.length ? { sculpt, made: false } : undefined)
    for (const d of data.made ? [data, data.made] : [data]) { sealSeam(d); applyRealHoleOpenings(d) }
    if (sculpt.length) data.made = made
    return data
  }
  beforeAll(() => {
    applyPlanet(planet, seed, { fresh: true })
    snapSeaLevel()
    made = world([])
    const { rivers } = made.lava, spots = rivers.filter(r => r.points.length > 4).slice(0, 2).map(r => r.points[Math.floor(r.points.length / 2)])
    expect(spots.length, 'a stream to dig at').toBeGreaterThan(0)
    const dig = (p: { x: number; z: number }): SculptStamp => ({ t: SCULPT.carve, x: p.x, z: p.z, r: 14, a: 3 })
    // A stroke by a stream, a second by another, both undone one at a time, and the first made again.
    const [first, second = first] = spots
    strokes = [[dig(first)], [dig(first), { ...dig(second), t: SCULPT.raise }], [dig(first)], [], [dig(first)]]
  })

  it('is what a newcomer would find after a stroke, an undo and a redo, and keeps what no stroke touched', () => {
    if (planet === 'ice') {
      const keeper = new LeadKeeper()
      keeper.sync(made, 1, true)
      const { plan, tops } = keeper
      setSeaLeads(true, (x, z) => leadEdgeAt(plan, x, z), shelfGeometry(made, plan, tops!), plan, leadWallTiles(plan))
    } else setSeaLeads(false, () => Infinity, null)
    const mine = build(made), view = inside(mine.water)
    if (planet === 'ice') expect(view.leadClip, 'open leads').not.toBeNull()
    const freed = new Map<THREE.BufferGeometry, number>()
    const watch = () => { for (const { mesh: { geometry } } of view.meshes) if (!freed.has(geometry)) { freed.set(geometry, 0); geometry.addEventListener('dispose', () => freed.set(geometry, freed.get(geometry)! + 1)) } }
    let now = made, kept = 0
    for (const [step, sculpt] of strokes.entries()) {
      const next = sculpt.length ? world(sculpt) : made, changed = changedGround(now, next)!, before = [...view.meshes], leads = view.leadClip
      watch()
      const surfaces = [view.newSea, view.newRiver, view.lavaSea, view.lavaRiver, view.calmLake, view.ascentLake, view.leadWater].filter(w => !!w)
      const beds = surfaces.map(w => vi.spyOn(w, 'setBed'))
      mine.ground.data = now = next
      mine.water.rebuild(changed)
      for (const bed of beds) { expect(bed.mock.lastCall?.[0], `step ${step}: every surface lies over the new bed`).toBe(view.bed); bed.mockRestore() }
      const fresh = build(next)
      expect(standing(mine.water, mine.physics), `step ${step}`).toEqual(standing(fresh.water, fresh.physics))
      // Where wheels stand on the ice, asked at the corners of everything drawn.
      for (const { mesh } of inside(fresh.water).meshes) {
        const p = mesh.geometry.getAttribute('position')
        for (let i = 0; i < p.count; i += 7) expect(mine.water.inlandIceHeightAt(p.getX(i), p.getZ(i))).toBe(fresh.water.inlandIceHeightAt(p.getX(i), p.getZ(i)))
      }
      const still = new Set(view.meshes.map(m => m.mesh))
      kept += before.filter(m => still.has(m.mesh)).length
      for (const m of before) {
        expect(freed.get(m.mesh.geometry), `step ${step}: ${m.body} is freed once if it went, and not if it stayed`).toBe(still.has(m.mesh) ? 0 : 1)
        if (m.collider) expect(m.collider.isValid(), `step ${step}: the ice of ${m.body}`).toBe(still.has(m.mesh))
      }
      if (planet === 'ice') expect(view.leadClip, 'the open leads stand').toBe(leads)
      fresh.done()
    }
    if (new Set(view.meshes.map(m => m.body)).size > 3) expect(kept, 'bodies kept over five steps').toBeGreaterThan(5)
    // Nothing of it stays once the water itself runs otherwise.
    const before = view.meshes.map(m => m.mesh), gravity = worldGravity.value
    worldGravity.value = gravity * 0.5
    try {
      mine.water.rebuild(changedGround(now, now))
      expect(view.meshes.filter(m => before.includes(m.mesh)).length, 'kept under another gravity').toBe(0)
    } finally { worldGravity.value = gravity }
    mine.done()
  }, 60_000)
})
