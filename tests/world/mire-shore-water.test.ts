import * as T from 'three/webgpu'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { params, worldLavaAltitude, worldSeed } from '../../shared/params'
import { wrapDistance } from '../../shared/wrap'
import type { Game, System } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { composeTiltedMatrix } from '../../src/world/terrain/astraFloraPhysics'
import { structuralOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { fanCount } from '../../src/world/terrain/mireFlora/geckoCompany'
import { danceFloorRadius } from '../../src/world/terrain/mireFlora/geckoSites'
import type { MireFamily } from '../../src/world/creatures/mireFauna'
import { ROUND } from '../../src/world/creatures/mireFauna/motion'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { forEachWildlife } from '../../src/world/wildlifeRegistry'
import { createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, seaSettled, setSeaClock, snapSeaLevel } from '../../src/world/seaLevel'
import { lodWarmers } from '../../src/world/lod/lodWarm'
import { MIRE_PHONE_REACH } from '../../src/world/terrain/mireFlora/reach'
import { stem } from '../../src/world/terrain/mireFlora/sites'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { createStarBlooms } from '../../src/world/terrain/starBloom/StarBlooms'
import { sharedTerrain } from './sharedTerrain'

/**
 * Bugs caught: somebody moves the water of the Mire. The host keeps the plants of the old level, so the star-blooms stand
 * under water and the pads vanish, while a friend who joins afterwards gets another forest and drives through trees that
 * the host sees.
 */
let clock = 100
beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
  setDayClock(() => Date.now()/1000)
  snapSeaLevel(); setSeaClock(); vi.restoreAllMocks()
})

function build() {
  const systems: System[] = []
  const game = {
    scene: new T.Scene(), camera: new T.PerspectiveCamera(60, 1, .1, 20000), world: createWorld(9.81), canvas: {}, input: { state: emptyInput() },
    renderer: { toneMappingExposure: 1, backend: {} }, time: 0, tick: 0, coveredIdle: false, worldDrawDue: () => false,
    add<S extends System>(s: S) { systems.push(s); return s },
    remove(s: System) { const i = systems.indexOf(s); if (i >= 0) systems.splice(i, 1); s.dispose?.() },
  } as unknown as Game
  return { terrain: new ProceduralTerrain(game, worldSeed.value), systems }
}

const at = ({ x, y, z }: { x: number; y: number; z: number }) => [x, y, z]
/** What grows there now. The plants come with the next picture, so ask for one first. */
async function planted({ terrain, systems }: ReturnType<typeof build>) {
  for (const s of systems) (s as { prepareCoveredDraw?: () => void }).prepareCoveredDraw?.()
  const flora = terrain['mireFlora']
  await vi.waitUntil(() => flora['grove'], { timeout: 20_000 })
  const grove = flora['grove']!, blooms = terrain['starBlooms']
  const {size,seed} = terrain.data
  const structures = structuralOccupancy(terrain.data)
  const bands = grove.geckos.sites
  for (const site of bands) {
    if (site.kind === 'reef') expect(structures.overlaps(site.x,site.z,danceFloorRadius)).toBe(false)
  }
  // Check the capybaras' whole walk, even if the family is asleep this frame.
  const fauna = terrain['fauna'], lawn = fauna?.arrival.taken
  const gap = (p: {x:number; z:number}) => Math.min(...bands.map(b =>
    wrapDistance(b.x,b.z,p.x,p.z,size)-danceFloorRadius))
  const lawnGap = lawn?.family === 'capybaras' ? gap(lawn)-lawn.room : undefined
  if (lawnGap !== undefined) expect(lawnGap).toBeGreaterThan(0)
  if (!seaLevel()) {
    let closest = Infinity
    for (let t=0;t<ROUND;t++) {
      const adult = fauna?.whereabouts('capybara',t)
      if (adult) for (const p of [adult,...(adult.herd ?? [])]) closest = Math.min(closest,gap(p))
    }
    console.log('Mire seed',seed,'lawn clearance',lawnGap ?? 'no lawn','nearest capybara centre',closest)
  }
  const plants = grove.sites.map(({ kind, scale, yaw, floating, ...p }) => ({ kind, scale, yaw, floating, at: at(p) }))
  return {
    trees: plants.filter(p => !p.floating),
    lobes: (grove.cups?.items ?? []).map(({ p }) => ({ kind: p.kind, at: at(p) })),
    mushrooms: terrain['grottos'].layout().flatMap(g => g.plants.map(at)),
    pads: plants.filter(p => p.floating),
    blooms: (blooms?.sites ?? []).map(p => ({ scale: p.scale, yaw: p.yaw, at: at(p) })),
    bands: terrain.geckoRaves?.map(at),
    animals: terrain['faunaSea'],
  }
}

it('keeps every tree of the Mire where it stands, and gives a player who was there and one who joins the same shore', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 25, 11))
  setSeaClock(() => clock)
  applyPlanet('swamp', 1); snapSeaLevel()
  const host = build(), before = await planted(host)
  for (const some of [before.trees, before.lobes, before.mushrooms, before.pads, before.blooms]) expect(some.length).toBeGreaterThan(0)
  for (const level of [2, -1]) {
    params.set(worldLavaAltitude.def.id, level)
    clock += 10
    expect(seaSettled()).toBe(true)
    expect(seaLevel()).toBe(level)
    const there = await planted(host), guest = build(), joined = await planted(guest)
    guest.terrain.dispose()
    expect(joined).toEqual(there)
    const { trees, lobes, mushrooms, pads, blooms } = there
    expect({ trees, lobes, mushrooms }).toEqual({ trees: before.trees, lobes: before.lobes, mushrooms: before.mushrooms })
    expect(pads.length).toBeGreaterThan(0)
    expect(blooms.length).toBeGreaterThan(0)
    const { size } = host.terrain.data
    for (const b of blooms) {
      expect(host.terrain['openWaterIn'](b.at[0], b.at[2], host.terrain.data) - b.at[1]).toBeLessThan(.8)
      for (const p of trees) expect(wrapDistance(b.at[0], b.at[2], p.at[0], p.at[2], size)).toBeGreaterThan(stem(p.kind, p.scale))
    }
  }
  params.set(worldLavaAltitude.def.id, 0)
  clock += 10
  expect(seaSettled()).toBe(true)
  expect(await planted(host)).toEqual(before)
  host.terrain.dispose()
}, 120_000)

it.each([2,3])('keeps the capybara lawn and roads clear of bands on Mire seed %i', async seed => {
  applyPlanet('swamp',seed)
  snapSeaLevel()
  const world = build()
  try { await planted(world) } finally { world.terrain.dispose() }
},60_000)

// A camera-dependent height once sent two friends to different concerts.
it('shares the public Mire floors across cameras and keeps the music clear of plants as water settles', async () => {
  setSeaClock(() => clock)
  async function visit(phone: boolean) {
    applyPlanet('swamp', 562949)
    params.set(qualityProfile.def.id,phone ? 1 : 2)
    params.set(qualityLevel.def.id,phone ? 2 : 3)
    snapSeaLevel()
    const world = build(), { terrain } = world
    const results = []
    try {
      for (const level of [0,2,-1]) {
        params.set(worldLavaAltitude.def.id,level)
        clock += 10
        expect(seaSettled()).toBe(true)
        expect(seaLevel()).toBe(level)
        const camera = terrain['game'].camera
        camera.position.set(phone ? -820 : 600,8,phone ? -850 : 120)
        terrain['meshes'].updateLod(camera.position)
        await planted(world)
        const grove = terrain['mireFlora']['grove']!
        const {sites,climbs} = grove.geckos
        const reefs = sites.filter(s => s.kind === 'reef')
        const caves = sites.length-reefs.length
        // The bank family is already standing when the grove arrives. On
        // its next update it can claim pads, without moving any band.
        const family: MireFamily | undefined = terrain['game'].scene.getObjectByName('Mire wildlife')?.userData.fauna
        let bank = 0
        forEachWildlife((_x,_y,_z,_r,_buffer,id) => { if (id === 'mire-frog') bank++ })
        const floors = sites.map(s => [s.kind,...at(s)])
        let frogs = 0, clearance = Infinity
        if (family?.plan) {
          // Half a cycle apart, each frog has traded one resting leaf for the other.
          const start = 1800000000-family.plan.offset
          for (const t of [1.5,11.5]) {
            setDayClock(() => start+t)
            family.update(t)
            frogs = 0
            forEachWildlife((x,_y,z,r,_buffer,id) => {
              if (id !== 'mire-frog') return
              frogs++
              for (const s of sites) clearance = Math.min(clearance,
                wrapDistance(s.x,s.z,x,z,terrain.data.size)-danceFloorRadius-r)
            })
            expect(frogs).toBeGreaterThanOrEqual(bank)
          }
          expect(clearance).toBeGreaterThan(0)
          expect(grove.geckos.sites.map(s => [s.kind,...at(s)])).toEqual(floors)
        }
        console.log('Public Mire',phone ? 'phone' : 'desktop',level,'m',reefs.length,'reefs',caves,'caves',
          bank,'bank frogs',frogs,'total frogs',clearance,'m clear of floors')
        if (!level) {
          expect(bank).toBeGreaterThan(0)
          expect(frogs).toBeGreaterThan(bank)
          expect(reefs.length).toBeGreaterThan(0)
          expect(caves).toBeGreaterThan(0)
        }
        const obstacles = [
          ...grove.sites.map(p => ({...p,radius:stem(p.kind,p.scale)})),
          ...(grove.cups?.items ?? []).map(item => item.p),
          ...(terrain['starBlooms']?.sites ?? []).map(p => ({...p,radius:1.31})),
        ]
        for (const site of reefs) {
          expect(site.y).toBe(terrain['sampler'].heightAt(site.x,site.z))
          const nearest = Math.min(...obstacles.map(p =>
            wrapDistance(site.x,site.z,p.x,p.z,terrain.data.size)-p.radius))
          expect(nearest).toBeGreaterThanOrEqual(danceFloorRadius)
        }
        for (const {host,perch} of climbs) {
          const transform = new T.Matrix4()
          if (host) {
            const {x,y,z,yaw,scale} = host.p
            composeTiltedMatrix(transform,x,y,z,yaw,scale,scale,scale,host.tilt)
          }
          for (const t of [0,.5,1]) {
            const p = new T.Vector3().lerpVectors(perch.start,perch.end,t).applyMatrix4(transform)
            expect(p.y).toBeGreaterThan(terrain['openWaterIn'](p.x,p.z,terrain.data))
          }
        }
        const parties = grove.geckos.stages.map(({site,fans,hanging})=>{
          for (const f of fans) {
            expect(site.canStand?.(site.x+f.x,site.z+f.z,.9*f.size)).toBe(true)
            expect(f.friends.length).toBeGreaterThan(0)
          }
          console.log('Mire party',site.kind,level,phone?'phone':'desktop',fans.length,'floor',Number(!!hanging),'perched')
          return fans.filter(f=>f.id<fanCount(true)).map(({resident,feet,...plan})=>plan)
        })
        results.push({
          parties,
          floors, bank, frogs,
          climbers: climbs.map(({host,perch,phase}) => [host?.p.kind,...at(host?.p ?? perch.start),phase]),
        })
      }
    } finally { terrain.dispose() }
    return results
  }
  expect(await visit(true)).toEqual(await visit(false))
},120_000)

it('withdraws pending plant draws when the shore moves and shows each new root once', async () => {
  setSeaClock(() => clock)
  applyPlanet('swamp', 1)
  params.set(qualityProfile.def.id, 1)
  snapSeaLevel()
  const host = build(), { terrain } = host, { scene } = terrain['game']
  const waiting = new Set<() => void>()
  const previous: T.Mesh[] = []
  lodWarmers.set(scene, { worldInView: true, warmHiddenMeshes(meshes, ready) {
    expect(meshes.every(m => !m.visible)).toBe(true)
    previous.push(...meshes)
    waiting.add(ready)
    return () => waiting.delete(ready)
  } })
  try {
    for (const level of [0, 2]) {
      params.set(worldLavaAltitude.def.id, level)
      clock += 10
      expect(seaSettled()).toBe(true)
      await planted(host)
      expect(waiting.size).toBe(0)
      expect(previous.every(m => !m.parent)).toBe(true)
      const grove = terrain['mireFlora']['grove']!, blooms = terrain['starBlooms']!
      const roots = [grove.sites.find(p => p.floating)!, grove.cups!.items[0].p, blooms.sites[0]]
      const draw = () => {
        for (const p of roots) {
          const eye = new T.Vector3(p.x, p.y, p.z + MIRE_PHONE_REACH * .99)
          grove.update(.016, eye, 1)
          blooms.update(.016, eye, undefined, 1)
          const copies: boolean[] = []
          scene.traverseVisible(m => {
            if (!(m instanceof T.InstancedMesh) || !/^Mire (flora |star-bloom |.* base)/.test(m.name)) return
            const a = m.instanceMatrix.array
            for (let i = 0; i < m.count * 16; i += 16) {
              if (Math.hypot(a[i + 12] - p.x, a[i + 14] - p.z) < .001) copies.push(m.name.endsWith(' edge'))
            }
          })
          expect(copies).toEqual([waiting.size === 0])
        }
      }
      draw()
      expect(waiting.size).toBeGreaterThan(0)
      if (level === 0) continue // Change the water with all three rings still waiting.
      for (const ready of waiting) ready()
      waiting.clear()
      draw()
    }
  } finally { terrain.dispose() }
}, 30_000)

it('lets a vehicle drive out of a star-bloom that came up under it, and is solid after that', () => {
  applyPlanet('swamp', 1); snapSeaLevel()
  const sampler = new HeightSampler(sharedTerrain(1, currentTerrainSettings()))
  const world = createWorld(9.81), car = { x: 0, z: 0 }
  const blooms = (parked?: (x: number, z: number, radius: number) => boolean) =>
    createStarBlooms(new T.Scene(), sampler, () => 0, [], () => new T.Texture(), world, undefined, parked)!
  const open = blooms(), p = open.sites[0]
  const solid = (b: typeof open) => {
    let met = false
    b.physics.syncColliders(p.x, p.z)
    b.physics.forEachSolidTrunkNear(p.x, p.z, .1, () => { met = true })
    return met
  }
  expect(solid(open)).toBe(true)
  open.dispose()
  Object.assign(car, { x: p.x + 2, z: p.z })
  const under = blooms((x, z, radius) => Math.hypot(x - car.x, z - car.z) < radius)
  // It stands there for everybody, but does not hold the car.
  expect(under.sites.map(at)).toEqual(open.sites.map(at))
  expect(solid(under)).toBe(false)
  under.update(.016, p, { x: car.x, y: 0, z: car.z }, 1)
  expect(solid(under)).toBe(false)
  car.x += 40
  under.update(.016, p, { x: car.x, y: 0, z: car.z }, 1)
  expect(solid(under)).toBe(true)
  // Driving back does not make it soft again.
  car.x -= 40
  under.update(.016, p, { x: car.x, y: 0, z: car.z }, 1)
  expect(solid(under)).toBe(true)
  under.dispose()
  world.free()
})
