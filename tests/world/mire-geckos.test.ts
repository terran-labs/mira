import * as T from 'three/webgpu'
import { animalShader } from '../lib/animalShader'
import { afterEach, expect, it, vi } from 'vitest'
import { flashSwitches } from '../../src/core/flashSwitches'
import { bellies, isBelly, mouth, pulse, roles, scores, voiceKey } from '../../src/audio/geckoJam'
import { placeFinds, searchFinds } from '../../src/world/guide/worldIndex'
import { applyPlanet } from '../../src/world/planets'
import { lodFadeSeconds } from '../../src/world/lod/lodTransitions'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { planetHourFor, readLinkStart, settleGeckoView } from '../../src/world/linkStart'
import { VisualDayClock } from '../../src/world/sky/visualDayClock'
import { geckoVisit } from '../../src/world/terrain/mireFlora/geckoMeet'
import { createGrove, prepareGrove } from '../../src/world/terrain/mireFlora/grove'
import { secondsPerBeat } from '../../src/world/terrain/mireFlora/geckoDance'
import { createGeckos, performanceAt } from '../../src/world/terrain/mireFlora/geckos'
import { fanCount } from '../../src/world/terrain/mireFlora/geckoCompany'
import { circleSteps, type Circle } from '../../src/world/terrain/mireFlora/geckoSites'
import { attachments } from '../../src/world/terrain/mireFlora/tidalRock'
import { club } from '../../src/world/terrain/caves/tidalClub'
import { drain } from '../../src/core/sliced'
import { meetReply } from '../../src/world/creatures/meet'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'
import { validateShaderMesh } from '../lib/shaderScope'
import { GeckoConcert } from '../../src/audio/GeckoBand'
import { forEachWildlifeMark, wildlifeMarkSourceCount } from '../../src/world/wildlifeMarks'
import { forEachWildlife, wildlifeCompanyAt, wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { mossWave } from '../../src/world/terrain/mireFlora/geckoMoss'
import { skyAccessLight } from '../../src/world/terrain/caves/skyAccessNodes'

const [song] = scores
const { notes: score, step } = song

function terrain(id: 'swamp' | 'alpine' | 'ice') {
  applyPlanet(id, 1)
  snapSeaLevel()
  return new HeightSampler(sharedTerrain(1, currentTerrainSettings()))
}
afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

it.each(['alpine', 'ice'] as const)('does not create geckos or moss materials on %s', id => {
  const scene = new T.Scene()
  expect(createGrove(scene, terrain(id), () => 0, [])).toBeNull()
  expect(scene.children).toHaveLength(0)
})

it('anchors climbers to actual plants and cave rock and makes the single Tidal Cathedral searchable', () => {
  const sources = wildlifeSourceCount(), marks = wildlifeMarkSourceCount()
  const scene = new T.Scene(), sampler = terrain('swamp')
  const game = { scene, isPaused: false }
  const caves = { watchInterior: () => () => {} }
  const grove = createGrove(scene, sampler, () => 0, [], undefined, caves, undefined, game as import('../../src/core/Game').Game)!
  const { climbs, sites, stages } = grove.geckos
  let registered = 0, mapped = 0
  forEachWildlife((_x,_y,_z,r,buffer,id) => {
    if (id === 'mire-gecko' && r > 0 && buffer) registered++
  })
  forEachWildlifeMark(mark => { if (mark.kind === 'gecko') mapped++ })
  expect(registered).toBe(climbs.length + fanCount(false))
  expect(mapped).toBe(sites.length)
  expect(climbs.some(c => c.host)).toBe(true)
  for (const c of climbs) {
    expect(c.host.tiers[0].mesh.geometry.userData.perches).toContain(c.perch)
  }
  // Every Mire world exposes exactly one vaulted Tidal Cathedral rave and zero bare-beach reef raves (#1680).
  expect(sites).toHaveLength(1)
  expect(sites[0].kind).toBe('cave')
  expect(sites[0].tidal).toBeDefined()
  const site = sites[0]
  const c = site.tidal!
  const out = new T.Vector3(-c.dirZ,0,c.dirX)
  const rock = new T.Mesh(new T.PlaneGeometry(10, 10), new T.MeshBasicMaterial({ side: T.DoubleSide }))
  rock.position.set(c.centreX + sampler.data.size, 0, c.centreZ)
  rock.geometry.lookAt(out)
  rock.geometry.translate(site.x - c.centreX - 4 * out.x, site.y + 2, site.z - c.centreZ - 4 * out.z)
  rock.updateMatrixWorld()
  const {perches}=drain(attachments(site,rock))
  expect(perches.length).toBeGreaterThan(0)
  for (const perch of perches) {
    expect(perch.point.x).toBeCloseTo(-4,3)
    expect(perch.normal.x).toBeCloseTo(1,3)
    expect(perch.supportsFeet()).toBe(true)
  }
  rock.geometry.dispose()
  rock.material.dispose()
  const size = sampler.data.size
  const finds = placeFinds({ size, heightAt: (x, z) => sampler.heightAt(x, z), geckoRaves: sites })
  expect(stages).toHaveLength(1)
  expect(stages[0].players.map(p => p.role)).toEqual(roles)
  expect(site.ground(site.x, site.z)).toBe(site.y)
  for (const query of ['Geckos', 'Gecko Rave', 'Tidal Cathedral', 'dj']) {
    const result = searchFinds(finds, query, site, size)
    expect(result[0]).toMatchObject({ name: 'Gecko Rave', kind: 'Tidal Cathedral', x: site.x, y: site.y, z: site.z })
  }
  expect(validateShaderMesh(stages[0].pads)).toEqual([])
  grove.dispose()

  // Verify pause/resume and belly inflation on two synthetic circles (list order must never steal the active stage).
  const flat: Circle['ground'] = () => 0
  const synth = createGrove(scene, sampler, () => 0, [], undefined, undefined, {
    sites: [], lobes: [], laid: { plants: [], lobes: [] }, enabled: true, searchMs: 0,
    circles: [{ kind: 'reef', x: 12, y: 0, z: 0, ground: flat }, { kind: 'reef', x: 0, y: 0, z: 0, ground: flat }],
  }, game as import('../../src/core/Game').Game)!
  const [first, second] = synth.geckos.stages
  const { concert, cast } = synth.geckos
  const opening = song.notes.find(h=>h.role==='low')!.at
  let seconds = opening + 2*song.step
  concert.clock = () => ({seconds,cheering:false})
  // The singer takes a solo over the throat pulse. Resuming must give
  // the same whole pose as arriving at that instant without a pause.
  const pose = () => [cast[0].sac.scale.x, cast[0].chest.rotation.z,
    cast[0].root.position.x, cast[0].root.position.z, cast[roles.length].chest.rotation.z]
  synth.geckos.update(.016,second.site,true)
  const uninterrupted = pose()
  seconds = opening
  synth.geckos.update(.016,second.site,true)
  expect(first.pads.visible).toBe(false)
  expect(second.pads.visible).toBe(true)
  const version = second.pads.instanceMatrix.version
  synth.geckos.update(.12, second.site, true)
  expect(second.pads.instanceMatrix.version).toBe(version)
  const downbeat = pose()
  expect(uninterrupted).not.toEqual(downbeat)
  game.isPaused = true
  seconds += 2*song.step
  synth.geckos.update(.12,second.site,true)
  expect(pose()).toEqual(downbeat)
  game.isPaused = false
  synth.geckos.update(.016,second.site,true)
  expect(pose()).toEqual(uninterrupted)
  for (const h of score.filter(h=>isBelly(h.role))) {
    seconds = h.at
    synth.geckos.update(1/30,second.site,true)
    const full = bellies.filter(role=>cast[roles.indexOf(role)].root.userData.pressure >= 1-1e-6)
    expect(full).toEqual([h.role])
  }
  synth.dispose()
  expect(wildlifeSourceCount()).toBe(sources)
  expect(wildlifeMarkSourceCount()).toBe(marks)
  expect(scene.children).toHaveLength(0)
})

it('keeps moss pools on the night side of a stage', () => {
  const scene = new T.Scene(), before = skyAccessLight.night
  const grove = createGrove(scene,terrain('swamp'),()=>0,[],undefined,undefined,{
    sites: [], lobes: [], laid: { plants: [], lobes: [] }, enabled: true, searchMs: 0,
    circles: [{ kind: 'reef', x: 0, y: 0, z: 0, ground: () => 0 }],
  })!
  const g = grove.geckos, site = g.sites[0], shade = g.batch.groundMesh!
  try {
    skyAccessLight.night = 0
    g.update(.016,site,true)
    const day = shade.count
    skyAccessLight.night = 1
    g.update(.016,site,true)
    expect(shade.count).toBeGreaterThan(day)
    expect(shade.count).toBeLessThanOrEqual(shade.instanceMatrix.count)
    for (let i=day;i<shade.count;i++) {
      const m = new T.Matrix4()
      shade.getMatrixAt(i,m)
      expect(m.elements.every(Number.isFinite)).toBe(true)
      expect(shade.geometry.getAttribute('mossPool').getW(i)).toBeGreaterThan(0)
    }
    skyAccessLight.night = 0
    g.update(.016,site,true)
    expect(shade.count).toBe(day)
  } finally { skyAccessLight.night = before; grove.dispose() }
})

it('prepares the band once and covers a saved start or direct link beside it', async () => {
  const before = flashSwitches.meet, sampler = terrain('swamp')
  const names = new Set(['Mire moss','Mire scales','Gecko eyes','Animal ground shade'])
  const requests = (meshes: Iterable<T.Mesh>) => new Set([...meshes]
    .filter(m => (m.material as T.Material).name !== 'Animal ground shade' || m.geometry.hasAttribute('mossPool'))
    .map(m => (m.material as T.Material).name).filter(name => names.has(name)))
  try {
    for (const mode of ['late','fallback','meet','saved','camera']) {
      const meet = mode === 'meet', covered = meet || mode === 'saved' || mode === 'camera'
      flashSwitches.meet = meet ? 'mire-gecko' : undefined
      const scene = new T.Scene(), camera = new T.PerspectiveCamera()
      const pending: { meshes: T.Mesh[], ready: () => void }[] = []
      const game = { scene, camera, backend:'webgpu', worldInView:false, isPaused:false, landingSettled:false,
        warmHiddenMeshes(meshes:T.Mesh[], ready:()=>void) {
          pending.push({meshes,ready})
          return () => pending.pop()
        } }
      const defer = mode === 'late' || mode === 'camera' || mode === 'saved'
      const basePrepared = drain(prepareGrove(sampler, () => 0, []))!
      const prepared = {
        ...basePrepared,
        circles: [{ kind: 'reef' as const, x: 400, y: 0, z: 400, ground: () => 0 }],
      }
      const grove = createGrove(scene,sampler,()=>0,[],undefined,undefined,prepared,game as unknown as import('../../src/core/Game').Game,defer)!
      try {
        const band = grove.geckos, stage = band.stages[0]
        const visible = () => {
          const drawn: T.Mesh[] = []
          scene.traverseVisible(m => { if (m instanceof T.Mesh) drawn.push(m) })
          return requests(drawn)
        }
        const driver = mode === 'saved' ? stage.site : undefined
        if (mode === 'camera') camera.position.set(stage.site.x,stage.site.y,stage.site.z)
        expect(requests(grove.precompileMeshes(camera,driver)),mode).toEqual(covered ? names : new Set())
        if (defer) expect(band.cast).toHaveLength(0)
        if (covered) {
          await band.cover(driver ?? (meet ? stage.site : camera.position),async()=>{})
          expect(band.ready).toBe(true)
        }
        band.update(0,stage.site,true)
        expect(visible()).toEqual(covered ? names : new Set())
        expect(pending).toHaveLength(0)
        if (mode !== 'fallback') band.queueLateShaders((meshes,ready) => game.warmHiddenMeshes(meshes,ready!))
        if (mode === 'late') {
          expect(pending).toHaveLength(1)
          expect(band.cast).toHaveLength(0)
          const staged = pending[0].meshes.map(animalShader)
          game.worldInView = true
          band.update(.016,camera.position,true)
          expect(band.cast).toHaveLength(0)
          expect(band.meter.totalMs).toBe(0)
          band.update(.016,stage.site,true)
          expect(band.cast.length).toBeGreaterThan(0)
          expect(staged).toContainEqual(animalShader(stage.pads))
          const skins: T.Mesh[] = []
          scene.traverse(o => {
            if (o instanceof T.SkinnedMesh && o.name !== 'Wildlife warm-up') skins.push(o)
          })
          expect(skins.length).toBeGreaterThan(0)
          for (const skin of skins) expect(staged,skin.name).toContainEqual(animalShader(skin))
        }
        game.worldInView = true
        band.update(.016,stage.site,true)
        if (covered) {
          expect(pending).toHaveLength(0)
          expect(visible()).toEqual(names)
          continue
        }
        expect(pending).toHaveLength(1)
        expect(requests(pending[0].meshes)).toEqual(names)
        // Another actor shares this buffer after the first upload. A
        // Uint16 bone attribute would change the WebGPU graph key then.
        const geckoSkin = (m:T.Object3D) => {
          if (m instanceof T.SkinnedMesh && !Array.isArray(m.material) && names.has(m.material.name)) {
            expect(m.geometry.getAttribute('skinIndex').array).toBeInstanceOf(Uint32Array)
          }
        }
        pending[0].meshes.forEach(geckoSkin)
        scene.traverse(geckoSkin)
        expect(visible()).toEqual(new Set())
        pending[0].ready()
        band.update(.016,stage.site,true)
        expect(visible()).toEqual(names)
        expect(pending).toHaveLength(1)
        expect(stage.pads.userData.fade).toBeGreaterThan(0)
        expect(stage.pads.userData.fade).toBeLessThan(1)
        expect(band.cast[0].root.userData.fade).toBe(stage.pads.userData.fade)
      } finally { grove.dispose() }
    }
  } finally { flashSwitches.meet = before }
})

it.each(['driver','camera'])('finishes the tidal stage under cover when the %s starts there', async near => {
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(), sampler = terrain('swamp')
  const { data } = sampler, { size } = data
  const site = drain(circleSteps(sampler,()=>0,[],[],[])).find(s=>s.tidal)!
  const cave = site.tidal!
  const rock = new T.Mesh(new T.BoxGeometry(30,12,34).translate(site.x-cave.centreX,3,site.z-cave.centreZ),new T.MeshBasicMaterial())
  let live: readonly Circle[] | undefined
  const find = geckoVisit({ sampler, data, grove:{ geckos:()=>live, waterAt:()=>0, grottos:[] } })
  const query = new URLSearchParams(near==='driver' ? 'meet=gecko' : 'meet=mire-gecko')
  const link = readLinkStart(query)
  expect(link.geckoVisit).toBe(true)
  const start = link.take({opens:true,setHour() {},terrain:{size,meetStart:name=>meetReply(name,find,0,{
    size, heightAt:(x,z)=>sampler.heightAt(x,z), liquidHeightAt:()=>0, lavaAt:()=>false,
    upAt:(x,z)=>sampler.normalAt(x,z,new T.Vector3()).y,
  })}})!
  expect(start.animal).toMatchObject({x:site.x,z:site.z})
  const parked = start.position
  const radius=Math.hypot(parked.x-site.x,parked.z-site.z)
  expect(radius-club.island).toBeGreaterThan(2.4)
  expect(club.bank-radius).toBeGreaterThan(2.4)
  const company = () => wildlifeCompanyAt(parked.x,parked.z,size)
  expect(company()).toBe(false)
  const far = new T.Vector3(sampler.data.size/3,1,0)
  camera.position.copy(far)
  const turn = async () => {}
  let finish: (()=>void) | undefined
  const game = { scene, camera, backend:'webgpu', worldInView:false,
    warmHiddenMeshes(_: T.Mesh[], ready: ()=>void) {
      finish = ready
      return () => { finish = undefined }
    },
    async warmArrivalMeshes(meshes: T.Mesh[]) {
      expect(meshes.length).toBeGreaterThan(0)
      expect(meshes.every(m => !m.visible)).toBe(true)
      finish!()
    } }
  const band = createGeckos(scene,sampler,[],{circles:[site],searchMs:0},()=>0,
    { watchInterior(_,fit) { fit(rock); return () => {} } },game as unknown as import('../../src/core/Game').Game)
  try {
    await band.cover(far,turn)
    await band.finishCovered(turn)
    expect(finish).toBeUndefined()
    live = band.here
    expect(find()).toMatchObject({x:site.x,z:site.z})
    expect(company()).toBe(true)
    const reload = readLinkStart(query, undefined, true)
    expect(reload.orSaved(()=>true)).toBe(true)
    const driver = near === 'driver' ? parked : far
    if (near === 'camera') camera.position.set(site.x,site.y,site.z)
    Array.from(band.warm(new T.Matrix4(),camera,driver))
    await band.cover(driver,turn)
    expect(finish).toBeDefined()
    expect(band.ready).toBe(false)
    await band.finishCovered(turn)
    expect(band.ready).toBe(true)
    expect(company()).toBe(true)
    band.update(0,site,true,driver)
    expect(band.cast.some(a=>a.root.visible)).toBe(true)
    expect(company()).toBe(true)
    band.update(.016,far,true,driver)
    expect(band.cast.every(a=>!a.root.visible)).toBe(true)
    expect(company()).toBe(true)
    site.gone = true
    band.update(.016,far,true,driver)
    expect(company()).toBe(false)
  } finally {
    band.dispose()
    rock.geometry.dispose()
    rock.material.dispose()
  }
  expect(company()).toBe(false)
})

it('keeps the Tidal Cathedral searchable before sculpting and settles its evening hour before uncovering it', async () => {
  const scene = new T.Scene()
  const sampler = terrain('swamp')
  const caves = { watchInterior: () => () => {} }
  const grove = createGrove(scene, sampler, () => 0, [], undefined, caves, undefined, undefined, true)!
  const { geckos } = grove
  try {
    expect(geckos.sites).toHaveLength(1)
    const site = geckos.sites[0]
    expect(site.kind).toBe('cave')
    expect(site.tidal).toBeDefined()
    expect(geckos.cast).toHaveLength(0)
    const warm = new Set([...grove.precompileMeshes(new T.PerspectiveCamera())].map(m => m.material))
    const find = geckoVisit({ sampler, data:sampler.data, grove:{ geckos:()=>geckos.sites, waterAt:()=>0, grottos:[] } })
    const visit = find()!, about = visit.about!()
    const link = readLinkStart(new URLSearchParams('meet=mire-gecko'))
    const size = sampler.data.size
    let hour = 12
    const start = link.take({opens:true, setHour:h=>{hour=h}, terrain:{size,
      meetStart:()=>({ animal:visit, home:about.home, hour:about.hour, position:new T.Vector3(), heading:0,
        look:0, note:'', beside:[] })}})
    expect(link.geckoVisit && !!start).toBe(true)
    await geckos.cover(site, async () => {})
    // The old camera is far inland at noon. The very first draw must
    // already have the cathedral's local hour and bodies, without a second tick.
    const eye = new T.Vector3(site.x+size/3,site.y,site.z)
    const clock = new VisualDayClock()
    clock.update(0,12,0,1)
    clock.resume(true)
    let litAt = NaN
    settleGeckoView({update:()=>{ eye.copy(start!.animal) }}, {
      resumeVisualClock:catchUp=>clock.resume(catchUp),
      update:dt=>clock.update(1,hour-planetHourFor(eye.x,size,0),dt,1),
    }, {showGeckoVisit:()=>{
      litAt = clock.hour
      geckos.update(0,eye,true)
    }})
    expect(litAt).toBeCloseTo(about.hour!,2)
    expect(litAt>18 || litAt<6).toBe(true)
    geckos.finish()
    scene.traverse(m => { if (m instanceof T.Mesh) expect(warm.has(m.material)).toBe(true) })
  } finally { grove.dispose() }
  expect(scene.children).toHaveLength(0)
})

it('lands every climbing foot on the same plant surface after a jump or a slow approach', async () => {
  const sampler = terrain('swamp')
  const make = (defer: boolean) => createGrove(new T.Scene(),sampler,()=>0,[],undefined,undefined,undefined,undefined,defer)!
  const full = make(false), visit = make(true)
  try {
    const g = visit.geckos
    const stems = g.climbs.filter(c => c.host && !c.resident.gone)
    const perches = new Set(stems.map(c => c.perch))
    expect(stems.length).toBeGreaterThan(perches.size)
    await g.cover(stems[0].host!.p, async () => {})
    expect(stems[0].feet).toHaveLength(4)
    // Locate the moving climbers without asking for their distant contacts.
    g.update(0,stems[0].host!.p,false)
    const distant = stems.find(c => !c.feet)!
    expect(distant).toBeDefined()
    const eye = distant.resident.root.position.clone()
    expect(distant.feet).toBeUndefined()
    const reference = full.geckos.climbs[g.climbs.indexOf(distant)]
    let seconds = 4
    for (const band of [g,full.geckos]) vi.spyOn(band.concert,'clock').mockImplementation(() => ({ seconds, cheering:false }))
    function tick(dt: number) {
      seconds += dt
      g.update(dt,eye,false)
      full.geckos.update(dt,eye,false)
      expect(distant.dart).toBe(reference.dart)
      expect(distant.resident.root.position).toEqual(reference.resident.root.position)
    }
    // Make the first ray consume the frame's budget, even on a fast machine.
    let time = 0
    const meter = vi.spyOn(performance,'now').mockImplementation(() => time += 3)
    const dt = lodFadeSeconds.value/8
    try { tick(dt) } finally { meter.mockRestore() }
    expect(distant.feet).toBeUndefined()
    expect(distant.selected).toBe(false)
    for (let i=0; i<10*perches.size && !distant.selected; i++) tick(dt)
    expect(distant.selected).toBe(true)
    expect(distant.feet).toHaveLength(4)
    const fade = () => g.cast.find(a => a.root.visible && a.root.userData.afloat &&
      a.root.position.distanceTo(distant.resident.root.position) < .001)!.root.userData.fade
    expect(fade()).toBeGreaterThan(0)
    expect(fade()).toBeLessThan(1)
    tick(lodFadeSeconds.value)
    expect(fade()).toBe(1)

    const shared = new Map<typeof distant.perch, typeof distant.feet>()
    for (const c of stems) {
      if (!c.feet) {
        const beside = c.resident.root.position.clone()
        beside.x += 75
        // Allow a whole frame per ray, even on a slow machine.
        for (let i=0; i<9*perches.size && !c.feet; i++) g.update(0,beside,false)
      }
      expect(c.feet).toHaveLength(4)
      if (shared.has(c.perch)) expect(c.feet).toBe(shared.get(c.perch))
      shared.set(c.perch,c.feet)
      const original = full.geckos.climbs[g.climbs.indexOf(c)]
      expect(c.feet).toEqual(original.feet)
    }
  } finally { visit.dispose(); full.dispose() }
})

it('stretches the skin above a sloping bank and keeps each singer planted', () => {
  const scene = new T.Scene()
  // Curvature makes an unscaled foot sample miss the surface even after tilting the animal.
  let lift = 0
  const ground = (x: number, z: number) => lift + .12*x + .024*(x*x + z*z)
  const grove = createGrove(scene,terrain('swamp'),()=>0,[],undefined,undefined,{
    sites: [], lobes: [], laid: { plants: [], lobes: [] }, enabled: true, searchMs: 0, circles: [{kind:'reef', x:0, y:0, z:0, ground}],
  })!
  const {cast,stages,concert} = grove.geckos
  const stage = stages[0]
  // A finer triangle arrives after the band was planted. Only its visible contacts move.
  lift = .06
  grove.geckos.update(1/30,stage.site,true)
  expect(stage.site.y).toBe(0)
  const pad = new T.Matrix4()
  stage.pads.getMatrixAt(0,pad)
  const centre = new T.Vector3().setFromMatrixPosition(pad)
  expect(Math.abs(centre.y-ground(centre.x,centre.z))).toBeLessThan(.03)
  // A young one below its friend must reach the same nose, despite the slope.
  let seconds = 53*secondsPerBeat
  concert.clock = () => ({seconds,cheering:false})
  grove.geckos.update(1/30,stage.site,true)
  const [adult,young] = cast.slice(roles.length)
  const muzzle = (actor: typeof adult) => actor.skull.localToWorld(new T.Vector3(.424,-.030,0))
  expect(muzzle(adult).distanceTo(muzzle(young))).toBeLessThan(.045)
  const version = stage.pads.instanceMatrix.version
  grove.geckos.update(1/30,stage.site,true)
  expect(stage.pads.instanceMatrix.version).toBe(version)
  try {
    for (const role of bellies) {
      const singer = cast[roles.indexOf(role)]
      const note = score.find(h => h.role === role)!
      const at = (time: number) => {
        seconds = time
        grove.geckos.update(1/30,stage.site,true)
        scene.updateMatrixWorld(true)
        const feet = singer.legs.map(({foot,end,side}) => {
          const pad = foot.localToWorld(new T.Vector3(end*.025,-.026,side*.054))
          expect(Math.abs(pad.y-ground(pad.x,pad.z))).toBeLessThan(.0003)
          return pad
        })
        const bounds = new T.Box3(), v = new T.Vector3()
        let clearance = Infinity
        scene.traverseVisible(mesh => {
          if (!(mesh instanceof T.SkinnedMesh)) return
          const bone = mesh.skeleton.bones.findIndex(b=>b.id===singer.belly.id)
          if (bone < 0) return
          const {position,skinIndex,skinWeight} = mesh.geometry.attributes
          for (let j=0;j<position.count;j++) {
            if (skinIndex.getX(j)!==bone || skinWeight.getX(j)<.5) continue
            mesh.applyBoneTransform(j,v.fromBufferAttribute(position,j))
            clearance = Math.min(clearance,v.y-ground(v.x,v.z))
            bounds.expandByPoint(singer.root.worldToLocal(v))
          }
        })
        expect(bounds.isEmpty()).toBe(false)
        expect(clearance).toBeGreaterThan(0)
        return { feet, skin: bounds.getSize(new T.Vector3()) }
      }
      const rest = at(note.at-.23), full = at(note.at)
      expect(full.skin.z).toBeGreaterThan(rest.skin.z)
      expect(full.skin.y).toBeGreaterThan(rest.skin.y)
      for (const [j,foot] of full.feet.entries()) {
        expect(foot.distanceTo(rest.feet[j])).toBeLessThan(1e-5)
      }
    }
  } finally { grove.dispose() }
})

it('prepares the voices before arrival and schedules the same beat on different audio clocks', async () => {
  const first = {x:0,y:0,z:0}, next = {x:300,y:0,z:0}
  const hit = score.find(h=>h.kick)!
  const room = song.loop + hit.at - .04
  let prepared = 0
  vi.stubGlobal('AudioBuffer',class {
    constructor(readonly options: AudioBufferOptions) { prepared++ }
    getChannelData() { return new Float32Array(this.options.length) }
  })
  async function arrival(time: number) {
    const concert = new GeckoConcert([first,next],1000,()=>room)
    const at: number[] = []
    const param = () => ({value:0,setTargetAtTime() {}})
    const node = () => ({
      connect: (target: unknown) => target, disconnect() {},
      gain:param(),frequency:param(),pan:param(),detune:param(),Q:param(),
      start: (t: number) => at.push(t-time),
    })
    const context = {currentTime:time,sampleRate:48000,createGain:node,createBiquadFilter:node,
      createStereoPanner:node,createBufferSource:node} as unknown as BaseAudioContext
    try {
      const before = prepared
      await concert.cover(first,async()=>{})
      expect(prepared-before).toBe(new Set(score.map(voiceKey)).size)
      const ready = prepared
      concert.listen(context,node() as unknown as GainNode,first,1,0)
      await concert.cover(next,async()=>{})
      expect(prepared).toBe(ready)
      const clock = concert.clock()
      expect(at.some(dt=>Math.abs(dt-.04)<1e-6)).toBe(true)
      return {at:at.map(t=>Math.round(t*48000)),beat:pulse(clock.seconds+.04,clock.cheering)}
    } finally { concert.dispose() }
  }
  try {
    const a = await arrival(1), b = await arrival(17)
    expect(a).toEqual(b)
    expect(a.beat.kick).toBeGreaterThan(0)
  } finally { vi.unstubAllGlobals() }
})

it('joins the room mid bar even when one listener has no audio context', () => {
  let now = 1_800_000_000
  const early = new GeckoConcert([], 100, () => now)
  early.clock()
  now += 9 * step
  const late = new GeckoConcert([], 100, () => now)
  expect(early.clock().seconds).toBe(now)
  expect(late.clock()).toEqual(early.clock())
})

it('inflates each mouth on its note and keeps the moss and dancers on the downbeat across the loop', () => {
  for (const hit of score) {
    const beat = pulse(hit.at + song.loop, true)
    expect(beat[hit.role]).toBeGreaterThan(0)
    expect(performanceAt(beat, hit.role, 0).throat).toBeGreaterThan(1)
    const angle = hit.at * 1.73
    const light = mossWave(beat,new T.Vector3()).dot(new T.Vector3(1,Math.cos(angle),Math.sin(angle)))
    expect(light).toBeCloseTo(performanceAt(beat, hit.role, angle).glow)
    if (!isBelly(hit.role)) continue
    const who = hit.role
    const pressure = (t: number) => pulse(t,false).belly[who]
    expect(bellies.filter(b => beat.belly[b] >= 1-1e-6)).toEqual([who])
    expect(pressure(hit.at)).toBeCloseTo(beat.belly[who])
    expect(pressure(hit.at-1/30)).toBeLessThan(pressure(hit.at))
    expect(pressure(hit.at+1/30)).toBeLessThan(pressure(hit.at))
    const origin = 2*Math.PI*roles.indexOf(who)/roles.length-Math.PI/2
    expect(Math.cos(beat.wave-origin)).toBeCloseTo(1)
  }
  const downbeat = score.find(h=>h.kick)!
  const kick = performanceAt(pulse(downbeat.at, false), downbeat.role, 0)
  const rest = performanceAt(pulse(downbeat.at + 2 * step, false), downbeat.role, 0)
  expect(kick.glow).toBeGreaterThan(rest.glow)
  expect(kick.hop).toBeGreaterThan(rest.hop)
  expect(kick.throat).toBeGreaterThan(rest.throat)
  const fill = score.find(h => h.fill)!
  expect(pulse(fill.at, true)[fill.role]).toBeGreaterThan(pulse(fill.at, false)[fill.role])
})

it('generates deterministic, distinct stereo sounds for all singing roles', () => {
  const energies = new Set<number>()
  for (const role of roles.filter(r => r !== 'dancer')) {
    const hit = score.find(h => h.role === role)!
    const [left, right] = mouth(hit)
    const [mouthCopy] = mouth(hit)
    expect(left.every((s, i) => s === mouthCopy[i])).toBe(true)
    const energy = left.reduce((sum, v) => sum + v * v, 0)
    expect(energy).toBeGreaterThan(0)
    expect(left.some((v, i) => v !== right[i])).toBe(true)
    energies.add(energy)
  }
  expect(energies.size).toBe(roles.length-1)
})
