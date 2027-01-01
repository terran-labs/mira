import * as T from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { wrapDelta } from '../../shared/wrap'
import { drain } from '../../src/core/sliced'
import type { Game } from '../../src/core/Game'
import { qualityProfile } from '../../src/core/quality'
import { spaceBaseSolids } from '../../src/world/architecture/baseFootprint'
import { Arrival } from '../../src/world/creatures/arrival'
import { DRYLANDS_CAST } from '../../src/world/creatures/drylandFauna'
import { CYCLE, drylandPose, newFrame, SAND, TOWN, type Moment } from '../../src/world/creatures/drylandFauna/pose'
import { planDrylands } from '../../src/world/creatures/drylandFauna/plan'
import { disturbanceListeners } from '../../src/world/disturbance'
import { setWorldVehicles } from '../../src/world/people'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { SPAWN_FLAT_RADIUS } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { sharedTerrain } from './sharedTerrain'

const originalProfile = qualityProfile.value
afterEach(() => {
  params.set(qualityProfile.def.id,originalProfile)
  setWorldVehicles(() => [])
  setDayClock(() => Date.now()/1000)
})

it('lets a quiet visitor wake the fennec in stages without advancing her route', () => {
  const site = { seed:1,town:false,x:0,z:0,dx:0,dz:1,phase:0,floor:0 }
  const now: Moment = { ground:() => 0, visitors:[], size:4096, seconds:0, watch:14, hour:16, reach:.24 }
  const quiet = newFrame(), moving = newFrame(), alone = newFrame()
  const visitor = { id:1,x:-2,y:.55,z:6 }
  let front = false, back = false, stood = false
  for (let i=0;i<=16*30;i++) {
    now.seconds = i/30
    drylandPose(site,'fox',now,alone)
    drylandPose(site,'fox',{ ...now,visitors:[{ ...visitor,vx:5 }] },moving)
    drylandPose(site,'fox',{ ...now,visitors:i<8*30 ? [visitor] : [] },quiet)
    const p = quiet.look
    if (i===9) {
      expect(p.earLeft).not.toBe(alone.look.earLeft)
      expect(p.earRight).toBe(alone.look.earRight)
      expect(p.curl).toBe(1)
    }
    if (p.frontStretch>.5) front = true
    if (!back && p.backStretch>.5) {
      expect(front).toBe(true)
      back = true
    }
    if (!stood && p.recline===0) {
      expect(back).toBe(true)
      stood = true
    }
    expect(moving.look.recline).toBe(1)
    expect([quiet.x,quiet.y,quiet.z,quiet.yaw]).toEqual([alone.x,alone.y,alone.z,alone.yaw])
  }
  expect(stood).toBe(true)
  expect(quiet.look.curl).toBe(1)
  expect(quiet.look.blink).toBe(1)
})

/** Metres between the lowest point of an animal's skin and the drawn bank under it. */
function overMound(scene: T.Scene, name: string): number {
  scene.updateMatrixWorld(true)
  const skin = scene.getObjectByName(name+', near coat') as T.SkinnedMesh, bank = scene.getObjectByName('Burrow town, near') as T.Mesh
  const low = new T.Vector3(0,Infinity,0), p = new T.Vector3()
  for (let i=0;i<skin.geometry.attributes.position.count;i++) {
    skin.getVertexPosition(i,p).applyMatrix4(skin.matrixWorld)
    if (p.y<low.y) low.copy(p)
  }
  const [hit] = new T.Raycaster(p.copy(low).setY(low.y+1),new T.Vector3(0,-1,0)).intersectObject(bank)
  return low.y-hit.point.y
}

for (const biome of ['desert','badlands','ares']) describe.each([373048,1,4242,90210])(
  biome+' on seed %i', seed => {
    const recipe = PLANETS.find(r => r.id === biome)!
    const data = sharedTerrain(seed,settingsForRecipe(recipe))
    const sampler = new HeightSampler(data)
    const ground = (x: number,z: number) => sampler.heightAt(x,z)
    // As the game asks. Without a first view they may live round one pad only, and a base beside that pad leaves them no room.
    const arrival = () => new Arrival(data,sampler), built = (data.spaceBases ?? []).flatMap(spaceBaseSolids)
    // The small seas of Mars lie far below the others.
    const sea = biome === 'ares' ? Number(recipe.values['world.lavaAltitude']) : 0
    const plan = () => planDrylands({ data,sampler,arrival: arrival() },sea)

    it('keeps a whole round continuous on dry ground outside the roads, pads and buildings', () => {
      const site = plan()!, again = plan()!
      expect(site).toBeDefined()
      expect(site).toEqual(again)
      expect(planDrylands({ data,sampler,clear: () => false },sea)).toBeUndefined()
      const now: Moment = { ground, visitors: [], size: data.size, seconds: 0, watch: 10, hour: 0, reach: .24 }
      const hz = 30
      // The Badlands are a region of Mars, and nothing grows on Mars for a prairie dog to nibble (#1093).
      expect(site.town).toBe(biome !== 'desert')
      let nibbled = false
      for (const role of site.town ? TOWN : SAND) {
        const a = newFrame(), b = newFrame()
        for (let i=0;i<=CYCLE*hz;i++) {
          now.seconds = 1800000000+i/hz
          const beforeX = a.x, beforeY = a.y, beforeZ = a.z, beforeYaw = a.yaw
          drylandPose(site,role,now,a)
          drylandPose(again,role,now,b)
          const { x,y,z,yaw } = a
          if (!Number.isFinite(x+y+z+yaw+a.tilt) || !Object.values(a.look).every(Number.isFinite))
            throw Error(role+' has a non-finite pose at '+i)
          if (x!==b.x || y!==b.y || z!==b.z || yaw!==b.yaw || a.tilt!==b.tilt) throw Error(role+' diverged at '+i)
          for (const key of Object.keys(a.look) as (keyof typeof a.look)[]) {
            if (a.look[key]!==b.look[key]) throw Error(role+' diverged on '+key)
          }
          if (i && (Math.hypot(x-beforeX,y-beforeY,z-beforeZ) > 6/hz || Math.cos(yaw-beforeYaw)<.9))
            throw Error(role+' jumped at '+i)
          const h = ground(x,z)
          if ((role==='west' || role==='east') && a.look.pitch<-.01) nibbled = true
          if (role==='owl' && y-h>.3 && a.look.open<.99) throw Error('the owl rises on folded wings at '+i)
          if (y<h || h<=lavaSurfaceAt(data.lava,x,z,sea)) throw Error(role+' entered the ground or liquid')
          const ix = Math.round((x+data.size/2)/data.cell), iz = Math.round((z+data.size/2)/data.cell)
          if (data.roadDist[iz*data.resolution+ix] <= ROAD_FLAT_HALF) throw Error(role+' entered the road')
          for (const pad of data.layout.spawns) {
            if (Math.hypot(wrapDelta(x,pad.x,data.size),wrapDelta(z,pad.z,data.size)) <= SPAWN_FLAT_RADIUS)
              throw Error(role+' entered a pad')
          }
          // They may live in a base's yard, in sight of the start, and never where something stands.
          for (const part of built) {
            if (Math.hypot(wrapDelta(x,part.x,data.size),wrapDelta(z,part.z,data.size)) <= part.r)
              throw Error(role+' entered a building')
          }
        }
      }
      if (site.town) expect(nibbled,'a prairie dog puts its nose down to grass').toBe(biome === 'badlands')
    })

    it('mounts with the same poses across profiles, warms before play, freezes and releases its resources', () => {
      const sources = wildlifeSourceCount(), listeners = disturbanceListeners()
      let clock = 1800000000
      setDayClock(() => clock)
      function mount(profile: number) {
        params.set(qualityProfile.def.id,profile)
        const scene = new T.Scene(), camera = new T.PerspectiveCamera()
        camera.position.set(profile*123,profile*4,profile*84)
        const systems = new Set<{ precompileMeshes(): Iterable<T.Mesh> }>()
        const game = { scene, camera, isPaused: false, add: systems.add.bind(systems), remove: systems.delete.bind(systems) }
        const handle = drain(DRYLANDS_CAST.create({ data,sampler,arrival: arrival(),game: game as unknown as Game,liquidHeightAt: () => 0 }))
        // On Mars nobody is made until somebody comes near.
        if (handle.site!.barren) {
          expect(handle.animals).toHaveLength(0)
          const { site } = handle
          Object.assign(game,{ worldInView: true })
          camera.position.set(site!.x,site!.floor+1,site!.z)
          handle.update(.5)
        }
        function bones() {
          const matrices: number[] = []
          for (const a of handle.animals) a.root.traverse(o => {
            o.updateMatrix()
            matrices.push(...o.matrix.elements)
          })
          return matrices
        }
        return { handle, game, scene, camera, systems, bones }
      }
      const phone = mount(1), desktop = mount(2)
      try {
        expect(DRYLANDS_CAST.matches(data)).toBe(true)
        expect(DRYLANDS_CAST.matches({settings:{...data.settings,look:2}})).toBe(false)
        const { handle,camera,game,systems } = phone
        const site = handle.site!
        expect(site).toBeDefined()
        expect(handle.animals.length).toBeGreaterThan(0)
        expect(desktop.handle.site).toEqual(site)
        expect(desktop.bones()).toEqual(phone.bones())
        expect([...systems].flatMap(s => [...s.precompileMeshes()]).length).toBeGreaterThan(0)
        camera.position.set(site.x,site.floor+1,site.z)
        clock = CYCLE*(56000000-site.phase)+11
        handle.update(1)
        desktop.handle.update(1)
        expect(desktop.bones()).toEqual(phone.bones())
        // On a phone its shade is all that keeps an animal from seeming to hover, and the fennec had none.
        const shade = phone.scene.getObjectByName('Animal ground shade') as T.InstancedMesh, laid = new T.Matrix4()
        const patches = Array.from({ length: shade.count }, (_, i) => { shade.getMatrixAt(i,laid); return laid.determinant() ? new T.Vector3().setFromMatrixPosition(laid) : undefined })
        for (const { role, root } of handle.animals) if (root.visible && role !== 'owl')
          expect(patches.some(p => p && p.distanceTo(root.position) < .15),role + ' has a shade under it').toBe(true)
        if (site.town) {
          const pair = handle.animals.filter(a => a.role==='west' || a.role==='east')
          const noses = pair.map(a => a.nose.getWorldPosition(new T.Vector3()))
          expect(noses[0].distanceTo(noses[1])).toBeLessThan(.003)
        }
        // Those on a mound stand on the earth that is drawn, neither over it nor in it.
        if (site.town) for (const name of ['Prairie dog sentinel','Burrowing owl']) {
          const gap = overMound(phone.scene,name)
          expect(Math.abs(gap),name+' stands '+(100*gap).toFixed(1)+' cm over its mound').toBeLessThan(.015)
        }
        const held = phone.bones()
        clock += 8
        setWorldVehicles(() => [{ id: 4, x:site.x, y:site.floor+1, z:site.z }])
        handle.update(1)
        expect(phone.bones()).toEqual(held)
        game.isPaused = true
        handle.update(2)
        expect(phone.bones()).toEqual(held)
        game.isPaused = false
        handle.update(3)
        if (site.town) {
          const grazer = handle.animals.find(a => a.role==='east')!
          expect(grazer.frame.look.stand).toBeGreaterThan(0)
          setWorldVehicles(() => [])
          handle.update(4)
          expect(grazer.frame.look.stand).toBe(0)
        }
      } finally {
        phone.handle.dispose()
        desktop.handle.dispose()
      }
      for (const mounted of [phone,desktop]) {
        expect(mounted.scene.children).toHaveLength(0)
        expect(mounted.systems.size).toBe(0)
      }
      expect(wildlifeSourceCount()).toBe(sources)
      expect(disturbanceListeners()).toBe(listeners)
    })
  })
