import { PerspectiveCamera, Scene, SkinnedMesh } from 'three/webgpu'
import { expect, it } from 'vitest'
import type { Game } from '../../src/core/Game'
import { createCast, reshapeCast } from '../../src/world/creatures/cast'
import { activeIceFauna, ICE_FAMILY } from '../../src/world/creatures/iceFauna'
import { bankPoint } from '../../src/world/creatures/iceFauna/walrus/site'
import { Keepsakes } from '../../src/world/creatures/keepsakes'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { changedGround, NotingSampler } from '../../src/world/terrain/groundTiles'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { homeGround } from './homeGround'
import { SCULPT, type SculptStamp } from '../../src/world/terrain/sculpt'
import { setSeaLeads } from '../../src/world/terrain/seaIce'
import { leadEdgeAt } from '../../src/world/terrain/seaLeads'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from '../world/sharedTerrain'

it('keeps the walruses on sound ice and moves the same bodies when a hill covers the bank', () => {
  const seed = 526290
  applyPlanet('ice', seed, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const { made, shape } = homeGround(sharedTerrain(seed, currentTerrainSettings()))
  const keeper = new LeadKeeper()
  keeper.sync(made, 1, true)
  const leads = keeper.plan
  const ground = new NotingSampler(made), scene = new Scene(), keep = new Keepsakes()
  const context = (sampler: NotingSampler, stage: Scene): WorldFaunaContext => ({
    game: { scene: stage, camera: new PerspectiveCamera() } as unknown as Game,
    sampler, data: sampler.data, leads,
    // On Glacial only the open leads offer liquid water. The rivers and lakes are ice.
    liquidHeightAt: (x, z) => leadEdgeAt(leads, x, z) < 0 ? leads.sea : -Infinity,
  })
  setSeaLeads(true, (x, z) => leadEdgeAt(leads, x, z), null, leads)
  let cast = createCast(context(ground, scene), [ICE_FAMILY], keep)!
  try {
    const ice = activeIceFauna()!
    const home = ice.walrusHome()!
    expect(home, 'the public herd').toBeTruthy()
    const bodies = () => scene.getObjectByName('Walrus haul out')!.children.filter(
      (mesh): mesh is SkinnedMesh => mesh instanceof SkinnedMesh && mesh.name.startsWith('Walrus '),
    )
    const before = bodies().map(mesh => ({ mesh, shape: mesh.geometry, paint: mesh.material }))
    expect(before.length).toBeGreaterThanOrEqual(4)
    const strokes: SculptStamp[] = []
    const stroke = (stamp?: SculptStamp) => {
      const was = ground.data
      if (stamp) strokes.push(stamp)
      else strokes.length = 0
      ground.data = stamp ? shape(strokes) : made
      const moved = changedGround(was, ground.data)!
      expect(moved.empty).toBe(false)
      cast = reshapeCast(cast, context(ground, scene), asked => !moved.meets(asked), keep)!
    }

    stroke({ t: SCULPT.raise, ...bankPoint(home, 320, 0), r: 18, a: 6 })
    expect(ice.walrusHome() === home).toBe(true)
    // Deepening the bed under flat ice leaves the herd and its clock alone.
    const bed = bankPoint(home, 6, 0)
    stroke({ t: SCULPT.carve, ...bed, r: 6, a: 1 })
    expect(ice.walrusHome() === home).toBe(true)

    stroke({ t: SCULPT.level, ...bed, r: 26, a: home.sea + 12 })
    expect(ground.heightAt(bed.x, bed.z)).toBeGreaterThan(home.sea)
    expect(ice.walrusHome()).toBeNull()
    expect(cast.whereabouts('walrus', 0)).toBeUndefined()
    cast.update(1)
    expect(ice.walrusHome()).toBeTruthy()
    const t = 1_800_000_000
    const moved = cast.whereabouts('walrus', t)!
    expect(moved.herd).toHaveLength(3)
    const after = bodies()
    expect(after).toHaveLength(before.length)
    for (const { mesh, shape, paint } of before) {
      expect(after.includes(mesh) && mesh.geometry === shape && mesh.material === paint, mesh.name).toBe(true)
    }

    const joined = createCast(context(new NotingSampler(ground.data), new Scene()), [ICE_FAMILY])!
    try {
      const there = joined.whereabouts('walrus', t)!
      expect([there.x, there.z, there.herd]).toEqual([moved.x, moved.z, moved.herd])
    } finally { joined.dispose() }

    // Undoing the hill must reach the herd even though it moved off those tiles.
    stroke()
    cast.update(2)
    const back = ice.walrusHome()
    expect([back?.x, back?.z]).toEqual([home.x, home.z])
  } finally {
    cast.dispose()
    keep.dispose()
    setSeaLeads(false, () => Infinity, null)
  }
}, 60_000)
