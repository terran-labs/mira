import { describe, expect, it } from 'vitest'
import { Mesh, OrthographicCamera, PerspectiveCamera, Scene, SkinnedMesh, StandardDrawingPipeline, Vector3 } from 'three/webgpu'
import { curveOffset, syncCurveObject, updateCurve } from '../../src/world/curve'
import type { Game, System } from '../../src/core/Game'
import { initPhysics, createWorld } from '../../src/core/physics'
import { ChimePlates } from '../../src/world/chime/ChimePlates'
import { Choir } from '../../src/world/chime/choir'
import { GRID, drumMotion } from '../../src/world/chime/drum'
import { ASH_REACH, energyAt, figureFor, grainHomes, plateTuning, settleGrains } from '../../src/world/chime/figure'
import { chimeSites, chimeObstacles, singerPlace, TABLE_HEIGHT } from '../../src/world/chime/sites'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { GameAudio } from '../../src/audio'
import { chimeStage } from '../../src/audio/song/chimeStage'
import { mountChime } from '../../src/world/creatures/obsidianFauna/chimeSite'
import { forEachWildlifeMark } from '../../src/world/wildlifeMarks'
import { forEachWildlife } from '../../src/world/wildlifeRegistry'
import { wrapDistance } from '../../shared/wrap'
import { setVehicleDeflector, setWorldPeople, setWorldVehicles } from '../../src/world/people'
import { chimeCue } from '../../src/world/creatures/obsidianFauna/chimeEncounter'
import { validateShaderMesh } from '../lib/shaderScope'
import { wearsSame } from '../../src/core/unseenShaders'

/** What of a mesh's own data its shader's text depends on. */
const layout = ({ geometry: g, receiveShadow }: Mesh) =>
  [!!g.index, receiveShadow, ...Object.entries(g.attributes).map(([name, a]) => `${name} ${a.itemSize} ${a.array.constructor.name}`).sort()].join()

const settings = (id: string) => settingsForRecipe(PLANETS.find(p => p.id === id)!)

describe('Chime sanctuary', () => {
  it('writes three distinct outer notes, with grains settling on the same still lines seen from afar', () => {
    const seed = 982014, data = generateTerrain(seed, settings('volcanic'))
    const index = singerPlace(data)!.site, site = chimeSites(data)[index]
    const song = new Choir(site, data.size, seed, index)
    const camera = new PerspectiveCamera(), scene = new Scene()
    camera.position.set(site.x, site.y+6, site.z)
    const game = { scene, camera, add() {}, remove() {} } as unknown as Game
    let now = 29
    const plates = new ChimePlates(game, { data }, { roomTime: () => now })
    try {
      plates.update(.02)
      now = 48
      plates.update(.02)
      const groups = scene.getObjectByName('chime-plates')!.children
      const tuning = plateTuning(seed), homes = grainHomes(300, seed)
      const signs = new Set<string>()
      for (const [i, place] of site.plates.entries()) {
        const mesh = groups.find(g => g.position.x === place.x && g.position.z === place.z && g.getObjectByName('chime-plate'))!
        const { figures, meta } = mesh.getObjectByName('chime-plate')!.userData.chime
        expect(meta.z).toBe(1)
        if (i === 3) {
          // The large table keeps its original chord.
          expect(figures[8].x).toBeGreaterThan(0)
          continue
        }
        const pitch = song.chord[i]
        const skin = { ...tuning, drum: { index: i, pitch } }
        const note = figureFor(skin, [{ hz: pitch, gain: 1 }])
        expect(figures[8].x).toBeLessThan(0)
        expect(figures[12].toArray()).toEqual([...note.data.slice(4,8)])
        expect(figureFor(skin, []).count).toBe(0)
        expect(figureFor(skin, [{ hz: pitch * 1.2, gain: 1 }]).data).not.toEqual(note.data)
        const rest = settleGrains(note, homes)
        const energy = (u: number, v: number) => energyAt(note, (u+1)/2, (v+1)/2)
        let before = 0, after = 0
        for (let j = 0; j < 300; j++) {
          before += energy(homes[j*4], homes[j*4+1])
          after += energy(rest[j*3], rest[j*3+1])
        }
        expect(after).toBeLessThan(before)
        expect(energy(1, 0)).toBe(0)
        signs.add(JSON.stringify(rest))
      }
      expect(signs.size).toBe(3)
    } finally { plates.dispose() }
  })

  it('separates seven petals on the high drum instead of tracing one pointed ring', () => {
    const drum = { index: 2, pitch: 440 }
    const note = figureFor({ ...plateTuning(1), drum }, [{ hz: drum.pitch, gain: 1 }])
    // Walk a circle through the petals. Each entry crosses a still line.
    let petals = 0, inside = false
    for (let i = 0; i <= 84; i++) {
      const angle = 2 * Math.PI * i / 84
      const x = Math.round(GRID * (.5 + .3 * Math.cos(angle)))
      const y = Math.round(GRID * (.5 + .3 * Math.sin(angle)))
      const up = drumMotion(note.data, y * (GRID + 1) + x) > 0
      if (i > 0 && up && !inside) petals++
      inside = up
    }
    expect(petals).toBe(7)
  })

  it('draws all five singers again after the court goes over the horizon', () => {
    // A small planet puts the horizon inside the normal draw distance.
    const size = 128, home = { x:0, y:0, z:0, yaw:0, site:0 }
    const seats = (['adult','elder','adult','child','child'] as const).map((age,i) => ({ ...home, x:i*3, age }))
    const choir = new Choir({ ...home, plates:[], sanctuary:{ stones:[], choir:seats } }, size, 982014, 0)
    const scene = new Scene(), camera = new PerspectiveCamera()
    const game = { scene, camera, add() {}, remove() {} } as unknown as Game
    const cast = mountChime(game, { heightAt: () => 0 }, size, home, { choir })
    function drawn(z: number, time: number) {
      camera.position.set(0,1,z)
      updateCurve(camera.position,size)
      cast.update(time)
      const nearby = scene.children.filter(o => o.name.startsWith('Chime ') && o.visible)
      expect(nearby).toHaveLength(5) // Still in range, even behind the curve.
      return nearby.filter(o => o.children.some(m => m instanceof SkinnedMesh && m.visible)).length
    }
    try {
      expect(drawn(8,1)).toBe(5)
      expect(drawn(60,2)).toBe(0)
      expect(drawn(8,3)).toBe(5)
    } finally {
      cast.dispose()
      updateCurve(new Vector3(),0)
    }
  })

  it('drops the court from the back view only and turns back into the same live note', () => {
    const data = generateTerrain(982014, settings('volcanic')), home = singerPlace(data)!
    const site = chimeSites(data)[home.site], choir = new Choir(site, data.size, data.seed, home.site)
    // The two opposing portrait views from the Pixel drive, relative to the court.
    const camera = new PerspectiveCamera(88, 369/717, .1, 1000), scene = new Scene()
    const centre = new Vector3(site.x, site.y+1.5, site.z)
    camera.position.copy(centre).add(new Vector3(16.47,13.13,20.14))
    const page = { camera, scene, worldInView:true, add() {}, remove() {} }
    const game = page as unknown as Game
    const cast = mountChime(game, new HeightSampler(data), data.size, home, { choir, seed:data.seed })
    let now = 29
    const drums = new ChimePlates(game, { data }, { roomTime: () => now })
    // Use Three's actual projection and render-list admission, without a GPU.
    const pipeline = new StandardDrawingPipeline()
    pipeline.renderer = { sortObjects:false } as typeof pipeline.renderer
    function draws(view: PerspectiveCamera | OrthographicCamera) {
      const singers = new Set<number>(), plates = new Set<number>()
      view.updateMatrixWorld()
      pipeline.begin(view, {})
      pipeline.project(scene, view, 0, { push(mesh: Mesh) {
        const parent = mesh.parent!
        if (mesh instanceof SkinnedMesh) singers.add(parent.id)
        if (mesh.name.startsWith('chime-plate') && parent.position.distanceTo(centre) < 20) plates.add(parent.id)
      } }, null!)
      return [singers.size, plates.size]
    }
    try {
      updateCurve(camera.position, data.size)
      camera.lookAt(centre)
      cast.update(now)
      drums.update(.02)
      syncCurveObject(scene, true)
      const caller = scene.getObjectByName('Chime by the ash word')!.getObjectByName('Crest')!
      const before = caller.getWorldPosition(new Vector3())
      expect(draws(camera)).toEqual([5,4])
      camera.lookAt(2*camera.position.x-site.x, centre.y, 2*camera.position.z-site.z)
      now = 39
      cast.update(now)
      drums.update(.02)
      expect(draws(camera)).toEqual([0,0])
      expect(chimeStage.part?.cue?.plate).toBe(2)
      const crest = caller.getWorldPosition(new Vector3())
      expect(crest.distanceTo(before)).toBeGreaterThan(0)
      const high = site.plates[2]
      const group = scene.getObjectByName('chime-plates')!.children.find(g => g.position.x === high.x && g.position.z === high.z)!
      const { meta } = group.getObjectByName('chime-plate')!.userData.chime
      expect(meta.z).toBe(1)
      expect(meta.x).toBeGreaterThan(0)
      expect(meta.x).toBeLessThan(1)
      const sun = new OrthographicCamera(-30,30,30,-30,.1,150)
      sun.position.copy(centre).add(new Vector3(30,60,0))
      sun.lookAt(centre)
      expect(draws(sun)).toEqual([5,4])
      page.worldInView = false
      expect(draws(camera)).toEqual([5,4]) // Covered shader preparation.
      page.worldInView = true
      camera.lookAt(centre)
      expect(draws(camera)).toEqual([5,4]) // No update or rebuild between passes.

      const bend = new Vector3()
      curveOffset(crest.x, crest.y, crest.z, bend)
      camera.lookAt(crest.add(bend))
      const half = Math.atan(camera.aspect * Math.tan(camera.fov * Math.PI/360))
      camera.rotateY(half - .0001)
      expect(draws(camera)).toEqual([5,4])
      expect(crest.project(camera).x).toBeCloseTo(1, 3)
    } finally {
      drums.dispose()
      cast.dispose()
      updateCurve(new Vector3(), 0)
    }
  })

  it('never builds a sanctuary or a tribe on Alpine or Glacial', () => {
    for (const id of ['alpine','ice']) {
      const data = generateTerrain(1, settings(id))
      expect(chimeSites(data)).toHaveLength(0)
      expect(singerPlace(data)).toBeUndefined()
    }
  })

  it('keeps the distant court solid and searchable, and covers a saved arrival before the camera catches up', async () => {
    await initPhysics()
    const data = generateTerrain(982014, settings('volcanic'))
    const home = singerPlace(data)!, site = chimeSites(data)[home.site]
    const choir = new Choir(site, data.size, data.seed, home.site)
    const camera = new PerspectiveCamera(), scene = new Scene(), world = createWorld(9.81)
    let prepare!: () => void, companions!: () => Promise<void>
    const game = {
      backend: 'webgpu', scene, world, camera, worldInView: false,
      add(system: { prepareCoveredDraw(): void; warmCpuDuringBatch(frame: () => Promise<void>): Promise<void> }) {
        prepare = system.prepareCoveredDraw
        companions = () => system.warmCpuDuringBatch(async () => {})
      },
      remove() {},
    } as unknown as Game
    const cast = mountChime(game, new HeightSampler(data), data.size, home, { choir })
    const drums = new ChimePlates(game, { data })
    try {
      const grid = [-.4,-.2,0,.2,.4].map(n => n * data.size)
      const far = grid.flatMap(x => grid.map(z => ({x,z}))).find(p =>
        drums.sites.every(s => wrapDistance(p.x,p.z,s.x,s.z,data.size) > 450))!
      camera.position.set(far.x, 0, far.z)
      prepare()
      drums.prepareCoveredDraw()
      await companions()
      expect([...drums.precompileMeshes()]).toHaveLength(0)
      expect(cast.singer).toBeUndefined()
      expect(world.colliders.len()).toBeGreaterThan(drums.sites.length)
      expect(cast.whereabouts('chime')).toMatchObject({x:home.x, z:home.z})
      const names: string[] = []
      forEachWildlife((_x,_y,_z,_r,_b,id,label) => { if (id === 'fire-chime' && label) names.push(label) })
      expect(names).toContain('Chime Sanctuary')
      const marks: string[] = []
      forEachWildlifeMark(mark => marks.push(mark.kind))
      expect(marks).toContain('chime')
      setWorldPeople(() => [{ id: 1, x: home.x, y: home.y, z: home.z }])
      prepare()
      drums.prepareCoveredDraw()
      expect(cast.singer).toBeDefined()
      await companions()
      expect(scene.children.filter(o => o.name.startsWith('Chime '))).toHaveLength(choir.seats.length)
      expect(scene.getObjectByName('Chime Sanctuary')).toBeDefined()
      expect([...drums.precompileMeshes()].length).toBeGreaterThan(0)
    } finally {
      setWorldPeople(() => [])
      drums.dispose()
      cast.dispose()
      world.free()
    }
  })

  it.each([200, 600])('covers both Chime skins at %i m without sculpting the hidden choir or warming twice', async distance => {
    const data = generateTerrain(982014, settings('volcanic'))
    const home = singerPlace(data)!, site = chimeSites(data)[home.site]
    const choir = new Choir(site, data.size, data.seed, home.site)
    const camera = new PerspectiveCamera(), scene = new Scene()
    camera.position.set(home.x+distance, home.y, home.z)
    let cover!: Required<Pick<System, 'prepareCoveredDraw' | 'precompileMeshes' | 'warmCpuDuringBatch' | 'queueLateShaders'>>
    const queued: Mesh[] = []
    const game = {
      backend: 'webgpu', scene, camera, worldInView: false,
      add(system: typeof cover) { cover = system }, remove() {},
      warmHiddenMeshes(meshes: Mesh[]) { queued.push(...meshes); return () => {} },
    }
    const cast = mountChime(game as unknown as Game, new HeightSampler(data), data.size, home, { choir, seed: data.seed })
    try {
      cover.prepareCoveredDraw()
      const warm = [...cover.precompileMeshes()]
      await cover.warmCpuDuringBatch(async () => {})
      if (distance > 240) expect(cast.singer).toBeUndefined()
      expect(warm).toHaveLength(2)
      for (const mesh of warm) {
        expect(scene.getObjectById(mesh.id)).toBe(mesh)
        expect(mesh.visible).toBe(false)
      }
      cover.queueLateShaders(() => { throw new Error('Chime skins already covered') })
      expect(scene.getObjectByName('Chime child')).toBeUndefined()
      game.worldInView = true
      cast.update(1)
      if (distance < 240) expect(chimeStage.part?.choir).toBe(choir)
      await expect.poll(() => scene.children.filter(o => o.name.startsWith('Chime ')).length,
        { timeout: 3000 }).toBe(choir.seats.length)
      expect(queued).toHaveLength(0)
      for (const mesh of cast.singer!.warmMeshes(camera)) {
        const covered = warm.find(m => wearsSame(m, mesh)) as SkinnedMesh
        expect(covered).toBeDefined()
        expect(layout(covered)).toEqual(layout(mesh))
        expect(covered.skeleton.bones.length).toBe(cast.singer!.boneCount)
      }
      camera.position.set(home.x, home.y, home.z)
      cast.update(2)
      expect(scene.getObjectByName('Chime child')?.visible).toBe(true)
    } finally {
      cast.dispose()
    }
  })

  it('has the shaders of a distant court written under the cover, and shows no plate before they are there (#1477)', async () => {
    const data = generateTerrain(982014, settings('volcanic'))
    const site = chimeSites(data)[singerPlace(data)!.site]
    const scene = new Scene(), camera = new PerspectiveCamera(), inPlay: Mesh[] = []
    const far = [-.4,-.2,0,.2,.4].flatMap(x => [-.4,-.2,0,.2,.4].map(z => new Vector3(x*data.size,0,z*data.size)))
      .find(p => chimeSites(data).every(s => wrapDistance(p.x,p.z,s.x,s.z,data.size) > 450))!
    camera.position.copy(far)
    const game = { backend: 'webgpu', scene, camera, worldInView: false, add() {}, remove() {},
      warmHiddenMeshes(meshes: Mesh[]) { inPlay.push(...meshes); return () => {} } }
    const drums = new ChimePlates(game as unknown as Game, { data })
    try {
      drums.prepareCoveredDraw()
      const asked: Mesh[] = []
      let ready!: () => void, reach!: (eye: Vector3, mesh: Mesh) => number
      drums.queueLateShaders((meshes, done, metres) => { asked.push(...meshes); ready = done!; reach = metres!; return () => {} })
      expect(asked.map(m => m.name)).toEqual(['chime-plate', 'chime-plate-far', 'chime-ash-grains'])
      expect(reach(far, asked[0])).toBeGreaterThan(0)
      expect(reach(new Vector3(site.x,0,site.z), asked[0])).toBeLessThan(0)
      // A later draw under the same cover must not leave the one made ahead standing alone in the picture.
      drums.prepareCoveredDraw()
      expect(asked[0].parent!.visible).toBe(false)

      game.worldInView = true
      camera.position.set(site.x, site.plates[0].y + 5, site.z)
      drums.update(.02)
      await expect.poll(() => drums['build']?.done, { timeout: 5000 }).toBe(true)
      expect(scene.getObjectByName('Chime Sanctuary')).toBeDefined()
      const root = scene.getObjectByName('chime-plates')!, shown = () => root.children.filter(o => o.visible).length
      expect(root.children.filter(o => o.getObjectByName('chime-plate'))).toHaveLength(chimeSites(data).reduce((n, s) => n + s.plates.length, 0))
      expect(inPlay).toHaveLength(0)
      for (const mesh of drums.precompileMeshes())
        expect(asked.some(other => wearsSame(other, mesh) && layout(other) === layout(mesh)), mesh.name).toBe(true)
      drums.update(.02)
      expect(shown()).toBe(0)
      ready()
      drums.update(.02)
      expect(shown()).toBeGreaterThan(0)

      // A jump to the court under a new cover, before their shaders are there: that cover draws them all itself.
      drums.rebuild()
      drums.queueLateShaders(() => () => {})
      drums.prepareCoveredDraw()
      const plates = root.children.filter(o => o.getObjectByName('chime-plate'))
      expect(plates.every(o => o.visible)).toBe(true)
      camera.position.copy(far)
      drums.update(.02)
      expect(shown()).toBe(0)
    } finally { drums.dispose() }
  })

  it('withdraws hidden pipeline requests when a distant court is replaced', async () => {
    const data = generateTerrain(28, settings('volcanic'))
    const home = singerPlace(data)!, site = chimeSites(data)[home.site]
    const scene = new Scene(), camera = new PerspectiveCamera(), queued = new Set<Mesh>()
    const game = {
      backend: 'webgpu', scene, camera, worldInView: true, add() {}, remove() {},
      warmHiddenMeshes(meshes: Mesh[]) {
        for (const mesh of meshes) queued.add(mesh)
        return () => { for (const mesh of meshes) queued.delete(mesh) }
      },
    } as unknown as Game
    const cast = mountChime(game, new HeightSampler(data), data.size, home,
      { choir: new Choir(site, data.size, data.seed, home.site) })
    const drums = new ChimePlates(game, { data })
    try {
      drums.update(.02)
      cast.update(1)
      await expect.poll(() => scene.children.some(o => o.name === 'Chime child') &&
        !!scene.getObjectByName('Chime Sanctuary'), { timeout: 3000 }).toBe(true)
      expect(queued.size).toBeGreaterThan(0)
      for (const mesh of queued) expect(scene.getObjectById(mesh.id)).toBe(mesh)
      drums.rebuild()
      drums.update(.02)
    } finally {
      drums.dispose()
      cast.dispose()
    }
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(queued.size).toBe(0)
    expect(scene.getObjectByName('Chime Sanctuary')).toBeUndefined()
  })

  it('leaves a parked driver alone for an entire song and answers a remote horn without audio', () => {
    const data = generateTerrain(982014, settings('volcanic'))
    const place = singerPlace(data)!
    const site = chimeSites(data)[place.site]
    const choir = new Choir(site, data.size, data.seed, place.site)
    const ground = new HeightSampler(data)
    const x = site.x + 5 * Math.sin(site.yaw), z = site.z + 5 * Math.cos(site.yaw)
    const car = { id: 7, x, y: ground.heightAt(x,z) + 1, z, vx: 0, vz: 0, radius: 1.5 }
    const camera = new PerspectiveCamera()
    camera.position.set(x,car.y,z)
    const game = { scene: new Scene(), camera, add() {}, remove() {} } as unknown as Game
    const cast = mountChime(game, ground, data.size, place, { seed: data.seed, choir })
    let now = 49
    const drums = new ChimePlates(game, { data }, { roomTime: () => now })
    const hits: number[] = []
    setWorldVehicles(() => [car])
    setVehicleDeflector(id => { hits.push(id); return true })
    try {
      for (let frame = 0; frame <= 30 * 30; frame++) cast.update(frame / 30)
      expect(hits).toEqual([])
      expect(chimeStage.part?.choir).toBe(choir)
      // A honk just after the rest begins used to leave the table blank
      // for the entire reply, even though the choir was singing.
      drums.update(.02)
      now = 52
      drums.update(.02)
      choir.horn(52.2, car, 392)
      choir.horn(53.4, car, 440)
      const answer = choir.perform(55.1,[car])
      expect(answer?.gain).toBeGreaterThan(0)
      now = 55.1
      drums.update(.02)
      const master = drums.sites.find(d => d.site === place.site && d.index === 3)!
      const bed = game.scene.getObjectByName('chime-plates')!.children.find(g => g.position.x === master.x &&
        g.position.z === master.z && g.getObjectByName('chime-plate'))!
      const meta = bed.getObjectByName('chime-plate')!.userData.chime.meta
      expect(meta.z).toBe(1)
      expect(meta.x).toBeGreaterThan(.9)
      choir.perform(57, [car])
      const silent = Object.create(GameAudio.prototype) as GameAudio
      silent.remoteHornDown(car.id, () => car, 392)
      expect(choir.pitches).toEqual([196, 490, 588])
    } finally {
      setWorldVehicles(() => [])
      setVehicleDeflector(() => false)
      drums.dispose()
      cast.dispose()
    }
  })

  it.each([1,4,982014])('supports every level ash bed and leaves an open drive through the forks on Fire %i', async seed => {
    await initPhysics()
    const data = generateTerrain(seed, settings('volcanic'))
    const sampler = new HeightSampler(data), scene = new Scene(), world = createWorld(9.81)
    const plates = new ChimePlates({scene, world} as Game, {data})
    try {
      const sites = chimeSites(data), site = sites.find(s => s.sanctuary)!
      expect(sites.filter(s => s.sanctuary)).toHaveLength(1)
      const { choir, stones } = site.sanctuary!
      expect(choir.length).toBeGreaterThanOrEqual(4)
      expect(choir.length).toBeLessThanOrEqual(7)
      expect(new Set(choir.map(s => s.age))).toEqual(new Set(['child','adult','elder']))
      const obstacles = chimeObstacles(data,'steer')
      expect(obstacles.length).toBe(sites.flatMap(s => s.plates).length + stones.length)
      const collisions = [] as {x:number; y:number; z:number; radius:number}[]
      world.forEachCollider(c => collisions.push({...c.translation(),radius:c.radius()}))
      for (const p of obstacles) expect(collisions.some(c => Math.hypot(p.x-c.x,p.z-c.z) < .001 && Math.abs(p.radius-c.radius) < .001)).toBe(true)
      for (let v = 5; v <= 17; v++) {
        const x = site.x+Math.sin(site.yaw)*v, z = site.z+Math.cos(site.yaw)*v
        for (const p of obstacles) expect(Math.hypot(x-p.x,z-p.z)-p.radius).toBeGreaterThan(2)
      }
      scene.updateMatrixWorld(true)
      const groups = scene.getObjectByName('chime-plates')!.children.filter(g => g.getObjectByName('chime-plate'))
      const drums = sites.flatMap(s => s.plates)
      expect(groups).toHaveLength(drums.length)
      for (const [i,group] of groups.entries()) {
        const grain = group.getObjectByName('chime-ash-grains')!
        expect(new Vector3(0,1,0).transformDirection(grain.matrixWorld).y).toBeGreaterThanOrEqual(.9999)
        for (const name of ['chime-plate','chime-plate-far']) {
          const mesh = group.getObjectByName(name) as Mesh
          const {position,uv} = mesh.geometry.attributes
          let face = 0, foot = 0
          for (let j = 0; j < position.count; j++) {
            const p = new Vector3().fromBufferAttribute(position,j).applyMatrix4(mesh.matrixWorld)
            if (Math.hypot(uv.getX(j),uv.getY(j)) <= ASH_REACH + 1e-6) {
              face++
              if (Math.abs(p.y - drums[i].y - TABLE_HEIGHT) > .00001) throw Error('Tilted ash bed')
            }
            if (position.getY(j) < 0) {
              foot++
              if (p.y >= sampler.heightAt(p.x,p.z)) throw Error('Unsupported plinth')
            }
          }
          expect(face).toBeGreaterThan(3)
          expect(foot).toBeGreaterThan(3)
        }
      }

      const song = new Choir(site,data.size,seed,singerPlace(data)!.site)
      const writing = (time:number) => figureFor(plateTuning(seed),song.writing(time).notes.map(hz => ({ hz, gain: 1 })))
      expect(writing(1).key).not.toBe(writing(5).key)
      expect(writing(13).count).toBeGreaterThan(1)
      expect(new Set(song.chord.map((_,i) => song.seatFor(i,12))).size).toBe(3)
      const before = writing(13).key
      song.horn(12,{...site,x:site.x+100},392)
      expect(writing(14).key).toBe(before)
      song.horn(12,site,392)
      song.horn(13.2,site,440)
      expect(song.writing(14).notes).toEqual([196,490,588])
      const answer = song.perform(14,[],chimeCue(10.58,14,3))
      expect(answer?.gain).toBeGreaterThan(0)
      expect(writing(14).key).not.toBe(before)
      expect(writing(14).data.every(Number.isFinite)).toBe(true)
      song.horn(16,site,440)
      expect(song.writing(18).notes).toEqual([220,550,660])
      const car = {...site,id:7,vx:0,vz:0}
      song.perform(23,[car])
      expect(song.perform(25,[car])?.plate).toBe(3)
      expect(writing(27).count).toBeGreaterThan(1)

      // One shader for drums, stone and brass: another material, attribute or shadow flag is another to build at every landing (#1477).
      const worn = ['chime-plate','chime-plate-far','chime-court-stone','chime-court-brass'].map(name => scene.getObjectByName(name) as Mesh)
      expect(new Set(worn.map(m => m.material)).size).toBe(1)
      expect(worn.map(m => m.receiveShadow)).toEqual([true,true,true,true])
      for (const mesh of worn) {
        expect(Object.keys(mesh.geometry.attributes)).toEqual(['position','normal','uv'])
        for (const {array} of Object.values(mesh.geometry.attributes)) expect(array.every(Number.isFinite)).toBe(true)
        expect(validateShaderMesh(mesh)).toEqual([])
      }

      const materials = () => scene.getObjectByName('Chime Sanctuary')!.children.map(m => (m as Mesh).material)
      const original = materials()
      plates.rebuild()
      materials().forEach((material,i) => expect(material).toBe(original[i]))
    } finally {
      plates.dispose()
      expect(world.colliders.len()).toBe(0)
      world.free()
    }
  })
})
