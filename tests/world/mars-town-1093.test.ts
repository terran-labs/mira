/**
 * The prairie dog town on Mars (#1093). It is out of the first picture and made late, off the tumblers' ground and clear of
 * every stone, whole as far as the ship gate asks (src/world/AGENTS.md), and still while the game is paused (#1694).
 */
import * as T from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapDelta } from '../../shared/wrap'
import type { Game, System } from '../../src/core/Game'
import { qualityProfile } from '../../src/core/quality'
import { Arrival } from '../../src/world/creatures/arrival'
import { aresKeepOut } from '../../src/world/creatures/aresFauna'
import { drain } from '../../src/core/sliced'
import { planAresSteps } from '../../src/world/creatures/aresFauna/plan'
import { CAST, createCast } from '../../src/world/creatures/cast'
import type { DrylandsHandle } from '../../src/world/creatures/drylandFauna'
import { CLEARING } from '../../src/world/creatures/drylandFauna/plan'
import { CYCLE, drylandPose, newFrame, TOWN, type Moment } from '../../src/world/creatures/drylandFauna/pose'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { plantMarsRocks } from '../../src/world/terrain/marsRockLayout'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { forEachWildlife } from '../../src/world/wildlifeRegistry'
import { sharedTerrain } from './sharedTerrain'

const recipe = PLANETS.find(r => r.id === 'ares')!, sea = Number(recipe.values['world.lavaAltitude'])
const family = CAST.filter(({ id }) => id === 'ares-cast' || id === 'drylands-cast')
const profile = qualityProfile.value
const ticks = (n = 6) => new Promise<void>(resolve => { const step = () => { if (--n <= 0) resolve(); else setTimeout(step,4) }; step() })

afterEach(() => {
  params.set(qualityProfile.def.id,profile)
  setDayClock(() => Date.now()/1000)
})

function mars(seed: number) {
  const data = sharedTerrain(seed,settingsForRecipe(recipe)), sampler = new HeightSampler(data)
  const rocks = plantMarsRocks(data,sampler), size = data.size
  const off = (x: number, z: number, r: number, list: readonly { x: number; z: number; radius: number }[]) =>
    list.every(o => Math.hypot(wrapDelta(x,o.x,size),wrapDelta(z,o.z,size)) >= o.radius+r)
  const solid = rocks.filter(r => r.solid).map(r => ({ x: r.x, z: r.z, radius: r.radius+.45 }))
  const clear = (x: number, z: number, r: number) => off(x,z,r,solid), bare = (x: number, z: number, r: number) => clear(x,z,r) && off(x,z,r,rocks)
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(), systems = new Set<System>()
  const game = {
    scene, camera, backend: 'webgpu', worldInView: false, landingSettled: false, isPaused: false, renderer: { initTexture: vi.fn() },
    add: systems.add.bind(systems), remove: systems.delete.bind(systems), pendingResumes: () => [], warmHiddenMeshes: () => () => {},
  }
  const arrival = new Arrival(data,sampler,clear)
  camera.position.set(arrival.x,sampler.heightAt(arrival.x,arrival.z)+3,arrival.z)
  const liquid = (x: number, z: number) => lavaSurfaceAt(data.lava,x,z,sea)
  const cast = createCast({ data, sampler, clear, bare, arrival, game: game as unknown as Game, liquidHeightAt: liquid, stillWater: liquid },family)!
  const town = cast.living.find(one => one.family.id === 'drylands-cast')!.member as DrylandsHandle
  return { data, sampler, rocks, clear, arrival, liquid, scene, camera, systems, game, cast, town, size }
}

/** The nearest shape of the banks, and the height of their earth over a place. */
function bank(scene: T.Scene) {
  scene.updateMatrixWorld(true)
  const mesh = scene.getObjectByName('Burrow town, near') as T.Mesh, ray = new T.Raycaster(), down = new T.Vector3(0,-1,0)
  return { mesh, height(x: number, z: number) {
    ray.set(new T.Vector3(x,mesh.getWorldPosition(new T.Vector3()).y+20,z),down)
    return ray.intersectObject(mesh)[0]?.point.y ?? -Infinity
  } }
}

describe('where the town of Mars lies', () => {
  it.each([canonicalSeed('ares'), 373048, 1, 7, 42, 4242, 5309, 90210, 463380, 894493, 100028, 526290])('on seed %i', seed => {
    const world = mars(seed), { data, sampler, rocks, clear, arrival, liquid, cast, size } = world
    try {
      const site = world.town.site!, tumblers = cast.tumblers!.plan
      expect(site,'there is a town').toBeDefined()
      const from = (p: { x: number; z: number }) => Math.hypot(wrapDelta(p.x,site.x,size),wrapDelta(p.z,site.z,size))
      console.log(`Mars ${seed}: town ${Math.round(from(arrival))} m from the start, ${tumblers ? Math.round(from(tumblers.site)-tumblers.site.radius) : '-'} m from the tumblers' ground`)
      // Nobody is drawn further off than 126 m, or begun to be made 60 m before that, and the chase camera stands 10 m behind the start.
      expect(from(arrival)).toBeGreaterThan(196+CLEARING)
      expect(cast.arrival.taken?.family).not.toBe('drylands')
      if (tumblers) expect(from(tumblers.site)).toBeGreaterThan(tumblers.site.radius+CLEARING)
      // The tumblers live where they lived before the town came.
      const alone = drain(planAresSteps({
        seed: data.seed, ground: (x,z) => sampler.heightAt(x,z), liquid,
        clear: aresKeepOut(data,(x,z,r) => arrival.open(x,z,r) && clear(x,z,r)), windX: data.layout.windX, windZ: data.layout.windZ,
      },arrival))
      expect(tumblers?.site).toEqual(alone?.site)
      // No step of anybody's round touches a stone or leaves the town's own clear ground.
      const now: Moment = { ground: (x,z) => sampler.heightAt(x,z), visitors: [], size, seconds: 0, watch: 14, hour: 12, reach: .24 }
      const near = rocks.filter(r => from(r) < 12+r.radius), at = newFrame()
      for (const role of TOWN) for (let i=0; i<CYCLE*10; i++) {
        now.seconds = i/10
        drylandPose(site,role,now,at)
        if (from(at) > CLEARING) throw Error(`${role} leaves the town at ${i/10} s`)
        for (const r of near) if (Math.hypot(wrapDelta(at.x,r.x,size),wrapDelta(at.z,r.z,size)) < r.radius+.25) throw Error(`${role} walks into a stone at ${i/10} s`)
        if (at.y < sampler.heightAt(at.x,at.z)-1e-6) throw Error(`${role} stands in the ground at ${i/10} s`)
      }
      // The pale heaps lie round the town's own clear ground, no higher than a tyre hides, and nobody walks through one.
      const { mesh, height } = bank(world.scene), { position } = mesh.geometry.attributes, p = new T.Vector3()
      let highest = 0
      for (let i=0; i<position.count; i++) {
        p.fromBufferAttribute(position,i)
        if (Math.hypot(p.x,p.z) > CLEARING+.5) throw Error('a heap leaves the town')
        highest = Math.max(highest,p.y+site.floor-sampler.heightAt(site.x+p.x,site.z+p.z))
      }
      expect(highest,'metres of earth').toBeLessThan(.21)
      for (const role of ['west','east'] as const) for (let i=0; i<CYCLE*4; i++) {
        now.seconds = i/4
        drylandPose(site,role,now,at)
        const nose = .25, c = Math.cos(at.yaw), d = -Math.sin(at.yaw)
        for (const along of [-nose,0,nose]) {
          const x = at.x+c*along, z = at.z+d*along, over = height(x,z)-sampler.heightAt(x,z)
          if (over > .02) throw Error(`${role} walks through ${over.toFixed(3)} m of earth at ${i/4} s`)
        }
      }
    } finally { cast.dispose() }
  },60_000)
})

describe.each([1,2])('the town of Mars at quality profile %i', level => {
  const bodies = (scene: T.Scene) => {
    const out: T.SkinnedMesh[] = []
    scene.traverse(o => { if (o instanceof T.SkinnedMesh && /^(Prairie dog|Burrowing owl)/.test(o.name)) out.push(o) })
    return out
  }

  it('comes after the landing, out of sight, whole to 25 m, and holds still while paused', async () => {
    params.set(qualityProfile.def.id,level)
    const said = vi.spyOn(console,'error')
    let clock = 1_800_000_000
    setDayClock(() => clock)
    const { scene, camera, systems, game, cast, town } = mars(canonicalSeed('ares')), site = town.site!
    try {
      for (const s of systems) await s.warmCpuDuringBatch?.(async () => {})
      expect(bodies(scene),'nobody is made under the cover').toHaveLength(0)
      // The map and Search know them all the same.
      const seen: string[] = []
      forEachWildlife((_x,_y,_z,_r,_h,_id,name) => { if (/^(Prairie dog|Burrowing owl)/.test(String(name))) seen.push(String(name)) })
      expect(seen).toHaveLength(4)
      game.worldInView = true
      for (let i=1; i<=20; i++) cast.update(i/60)
      await ticks()
      expect(bodies(scene),'nor in the first second').toHaveLength(0)
      game.landingSettled = true
      cast.update(1)
      await expect.poll(() => { cast.update(1); return town.animals.length },{ timeout: 15_000, interval: 10 }).toBe(4)
      expect(said.mock.calls.filter(([text]) => String(text).includes('bones'))).toEqual([])
      expect(bodies(scene).some(mesh => { let on = true; mesh.traverseAncestors(o => { on &&= o.visible }); return on && mesh.visible }),'and nobody sees them come').toBe(false)

      const shown = (name: string) => bodies(scene).filter(m => m.visible && m.name.startsWith(name)).map(m => m.name)
      let t = 2
      const stand = (metres: number) => {
        const [watched] = town.animals
        camera.position.set(site.x+metres,site.floor+1,site.z)
        cast.update(t += .01)
        camera.position.copy(watched.root.position).add({ x: metres, y: 0, z: 0 })
        for (let i=0; i<80; i++) { clock += .02; cast.update(t += .02) }
        return shown(names[0])
      }
      const names = ['Prairie dog sentinel']
      for (const metres of [1.5,8,16,24.5]) {
        const on = stand(metres)
        expect(on.length,`somebody at ${metres} m`).toBeGreaterThan(0)
        expect(on.every(name => name.includes(', near ')),`the whole shape at ${metres} m: ${on}`).toBe(true)
      }

      const pose = () => town.animals.map(a => { const out: number[] = []; a.root.traverse(o => { o.updateMatrix(); out.push(...o.matrix.elements) }); return out })
      const held = pose()
      game.isPaused = true
      for (let i=0; i<30; i++) { clock += .5; cast.update(t += .5) }
      expect(pose(),'paused').toEqual(held)
      game.isPaused = false
      clock += .5; cast.update(t += .02)
      expect(pose(),'and on they go').not.toEqual(held)
    } finally { cast.dispose(); said.mockRestore() }
    expect(scene.children).toHaveLength(0)
  },60_000)

  it('is announced by its mounds from 150 m, and not from the start', () => {
    params.set(qualityProfile.def.id,level)
    const { scene, camera, game, cast, town } = mars(canonicalSeed('ares')), site = town.site!
    const earth = () => ['near','middle','far'].filter(name => {
      const mesh = scene.getObjectByName('Burrow town, '+name)!
      let on = mesh.visible
      mesh.traverseAncestors(o => { on &&= o.visible })
      return on
    })
    try {
      game.worldInView = true
      let t = .1
      cast.update(t)
      expect(earth(),'from the start').toEqual([])
      const at = (metres: number) => { camera.position.set(site.x+metres,site.floor+2,site.z); cast.update(t += .1); return earth() }
      expect(at(190)).toEqual([])
      expect(at(150)).toEqual(['far'])
      expect(at(60)).toEqual(['far'])
      expect(at(24)).toEqual(['near'])
    } finally { cast.dispose() }
  })

  it('is whole before anybody drives into sight of it', () => {
    params.set(qualityProfile.def.id,level)
    const { camera, game, cast, town } = mars(canonicalSeed('ares')), site = town.site!
    try {
      game.worldInView = true
      cast.update(.1)
      expect(town.animals).toHaveLength(0)
      camera.position.set(site.x+20,site.floor+2,site.z)
      cast.update(.2)
      expect(town.animals).toHaveLength(4)
    } finally { cast.dispose() }
  })
})
