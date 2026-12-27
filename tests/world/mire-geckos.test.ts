import * as T from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { bellies, isBelly, mouth, pulse, roles, scores, scoreForSite } from '../../src/audio/geckoJam'
import { placeFinds, searchFinds } from '../../src/world/guide/worldIndex'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { createGrove } from '../../src/world/terrain/mireFlora/grove'
import { performanceAt } from '../../src/world/terrain/mireFlora/geckos'
import { fitWall } from '../../src/world/terrain/mireFlora/geckoSites'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'
import { validateShaderMesh } from '../lib/shaderScope'
import { GeckoConcert } from '../../src/audio/GeckoBand'
import { forEachWildlifeMark, wildlifeMarkSourceCount } from '../../src/world/wildlifeMarks'
import { forEachWildlife, wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { mossWave } from '../../src/world/terrain/mireFlora/geckoMoss'
import { skyAccessLight } from '../../src/world/terrain/caves/skyAccessNodes'

const { notes: score, step } = scores[0]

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

it('anchors climbers to actual plants and cave rock and makes every band searchable', () => {
  const sources = wildlifeSourceCount(), marks = wildlifeMarkSourceCount()
  const scene = new T.Scene(), sampler = terrain('swamp')
  const game = { scene, isPaused: false }
  const grove = createGrove(scene, sampler, () => 0, [], undefined, undefined, undefined, game as import('../../src/core/Game').Game)!
  const { climbs, sites, stages } = grove.geckos
  let registered = 0, mapped = 0
  forEachWildlife((_x,_y,_z,r,buffer,id) => {
    if (id === 'mire-gecko' && r > 0 && buffer) registered++
  })
  forEachWildlifeMark(mark => { if (mark.kind === 'gecko') mapped++ })
  expect(registered).toBe(climbs.length + sites.length * roles.length)
  expect(mapped).toBe(sites.length)
  expect(climbs.some(c => c.host)).toBe(true)
  for (const c of climbs) {
    if (c.host) expect(c.host.tiers[0].mesh.geometry.userData.perches).toContain(c.perch)
    else expect(sites.some(s => s.wall === c.perch)).toBe(true)
  }
  expect(sites.some(s => s.kind === 'cave' && s.wall)).toBe(true)
  const site = sites.find(s => s.wall)!
  const wall = site.wall!, c = wall.cave
  const out = wall.normal.clone()
  const rock = new T.Mesh(new T.PlaneGeometry(10, 10), new T.MeshBasicMaterial({ side: T.DoubleSide }))
  rock.position.set(c.centreX + sampler.data.size, 0, c.centreZ)
  rock.geometry.lookAt(out)
  rock.geometry.translate(site.x - c.centreX - 4 * out.x, site.y + 2, site.z - c.centreZ - 4 * out.z)
  rock.updateMatrixWorld()
  fitWall(site, rock)
  for (const point of [wall.start, wall.end]) {
    const depth = (site.x - point.x) * out.x + (site.z - point.z) * out.z
    expect(depth).toBeCloseTo(4, 1)
    expect(depth).toBeLessThan(4)
  }
  rock.geometry.dispose()
  rock.material.dispose()
  expect(sites.some(s => s.kind === 'reef')).toBe(true)
  const size = sampler.data.size
  const finds = placeFinds({ size, heightAt: (x, z) => sampler.heightAt(x, z), geckoRaves: sites })
  for (const { site, players, pads } of stages) {
    expect(players.map(p => p.role)).toEqual(roles)
    expect(site.ground(site.x, site.z)).toBe(site.y)
    for (const query of ['Geckos', 'Gecko Rave']) {
      const result = searchFinds(finds, query, site, size)
      expect(result[0]).toMatchObject({ x: site.x, y: site.y, z: site.z })
    }
    grove.update(1 / 60, site, 1)
    expect(pads.visible).toBe(true)
    expect(pads.count).toBeGreaterThan(0)
    expect(validateShaderMesh(pads)).toEqual([])
    const version = pads.instanceMatrix.version
    grove.update(.12, site, 1)
    expect(pads.instanceMatrix.version).toBe(version)
  }
  // Put the second gig just down the road and aim at it. List order must never steal the stage.
  const [first,second] = stages
  Object.assign(first.site,{x:second.site.x+12,y:second.site.y,z:second.site.z})
  const { concert, cast } = grove.geckos
  const song = second.site.score
  let seconds = song.notes.find(h=>h.role==='low')!.at
  concert.clock = () => ({seconds,cheering:false})
  grove.geckos.update(.016,second.site,true)
  expect(first.pads.visible).toBe(false)
  expect(second.pads.visible).toBe(true)
  const downbeat = cast[0].sac.scale.x
  game.isPaused = true
  seconds += 2*song.step
  grove.geckos.update(.12,second.site,true)
  expect(cast[0].sac.scale.x).toBe(downbeat)
  game.isPaused = false
  grove.geckos.update(.016,second.site,true)
  expect(cast[0].sac.scale.x).toBeCloseTo(performanceAt(pulse(seconds,false,song),'low',0).throat)
  expect(cast[0].sac.scale.x).toBeLessThan(downbeat)
  // Driving across the midpoint must change the dancers' score as well as the audio.
  expect(new Set(stages.map(s=>s.site.score))).toEqual(new Set(scores))
  for (const stage of stages.slice(0,scores.length)) {
    for (const h of stage.site.score.notes.filter(h=>isBelly(h.role))) {
      seconds = h.at
      grove.geckos.update(1/30,stage.site,true)
      const full = bellies.filter(role=>cast[roles.indexOf(role)].root.userData.pressure >= 1-1e-6)
      expect(full).toEqual([h.role])
    }
  }
  grove.dispose()
  expect(wildlifeSourceCount()).toBe(sources)
  expect(wildlifeMarkSourceCount()).toBe(marks)
  expect(scene.children).toHaveLength(0)
})

it('reuses the ground shadows for reflected light and leaves no pools at dawn', () => {
  const scene = new T.Scene(), before = skyAccessLight.night
  const grove = createGrove(scene,terrain('swamp'),()=>0,[])!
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

it('keeps sites searchable before sculpting and seats a nearby band before uncovering it', async () => {
  const scene = new T.Scene()
  const grove = createGrove(scene, terrain('swamp'), () => 0, [], undefined, undefined, undefined, undefined, true)!
  const { geckos } = grove
  try {
    const site = geckos.sites.find(s => s.kind === 'reef')!
    expect(site).toBeDefined()
    expect(geckos.cast).toHaveLength(0)
    const warm = new Set([...grove.precompileMeshes(new T.PerspectiveCamera())].map(m => m.material))
    await geckos.cover(site, async () => {})
    geckos.update(.016,site,true)
    expect(geckos.cast.filter(a => a.root.visible).length).toBeGreaterThanOrEqual(roles.length)
    expect(geckos.stages.find(s => s.site === site)?.pads.visible).toBe(true)
    geckos.finish()
    scene.traverse(m => { if (m instanceof T.Mesh) expect(warm.has(m.material)).toBe(true) })
  } finally { grove.dispose() }
  expect(scene.children).toHaveLength(0)
})

it('stretches the skin above a sloping bank and keeps each singer planted', () => {
  const scene = new T.Scene()
  // Curvature makes an unscaled foot sample miss the surface even after tilting the animal.
  let lift = 0
  const ground = (x: number, z: number) => lift + .12*x + .024*(x*x + z*z)
  const grove = createGrove(scene,terrain('swamp'),()=>0,[],undefined,undefined,{
    sites: [], lobes: [], enabled: true, searchMs: 0, circles: [{kind:'reef', x:0, y:0, z:0, ground}],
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
  const version = stage.pads.instanceMatrix.version
  grove.geckos.update(1/30,stage.site,true)
  expect(stage.pads.instanceMatrix.version).toBe(version)
  let seconds = 0
  concert.clock = () => ({seconds,cheering:false})
  try {
    for (const role of bellies) {
      const singer = cast[roles.indexOf(role)]
      const note = stage.site.score.notes.find(h => h.role === role)!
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

it('gives friends the same set even when they visit the caves in reverse order', () => {
  for (const seed of [1, 562949, 2147483647]) {
    const order = scores.map((_,i)=>i)
    const first = order.map(i=>scoreForSite(seed,i))
    const second = order.reverse().map(i=>scoreForSite(seed,i))
    expect(second.reverse()).toEqual(first)
    expect(new Set(first)).toEqual(new Set(scores))
  }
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
  for (const song of scores) for (const hit of song.notes) {
    const beat = pulse(hit.at + song.loop, true, song)
    expect(beat[hit.role]).toBeGreaterThan(0)
    expect(performanceAt(beat, hit.role, 0).throat).toBeGreaterThan(1)
    const angle = hit.at * 1.73
    const light = mossWave(beat,new T.Vector3()).dot(new T.Vector3(1,Math.cos(angle),Math.sin(angle)))
    expect(light).toBeCloseTo(performanceAt(beat, hit.role, angle).glow)
    if (!isBelly(hit.role)) continue
    const who = hit.role
    const pressure = (t: number) => pulse(t,false,song).belly[who]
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
