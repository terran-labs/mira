import { expect, it } from 'vitest'
import { Scene } from 'three/webgpu'
import { LONG_SWEEPS } from '../longSweeps'
import { canonicalNameSeed } from '../../shared/publicWorldIdentity'
import { MAX_WORLD_VEHICLES, worldLavaAltitude } from '../../shared/params'
import { EntryWorld } from '../../src/core/entryWorld'
import { wrapDelta } from '../../shared/wrap'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { camFov } from '../../src/core/ChaseCamera'
import { BUGGY_REST, CHASE_STAND } from '../../src/core/chaseStand'
import { PublicPreviews } from '../../src/core/publicWorlds'
import { standsLevel, laneDrives } from '../../src/world/architecture/siteFootprint'
import { PLANETS, planetById, lobbyOrbitPlanets } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { curveParam } from '../../src/world/curveParam'
import { riftPortraitYaw } from '../../src/world/terrain/arrivalView'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { generateTerrain } from '../../src/world/terrain/generate'
import { MaterializationPad } from '../../src/world/terrain/MaterializationPad'
import { PAD_DECK_RADIUS } from '../../src/world/terrain/roadConstants'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { riftLanding, riftSlotsOverlap } from '../../src/world/terrain/riftLanding'
import { plantMarsButtes } from '../../src/world/terrain/marsButtes'
import { finishRift } from '../../src/world/riftTraffic/plan'
import { townCircuit } from '../../src/world/riftTraffic/tour'
import { separated, townAxis } from '../../src/world/riftTraffic/tracks'
import { edge, halfWidth, mouthPanels, mouthScale, townRoutes } from '../../src/world/architecture/riftColony/roads'
import { currentTerrainSettings, hasMarsOceans } from '../../src/world/terrain/settings'
import { arrivalPlacesOf, flatDistXZ, HUMAN_CLEAR_RADIUS, materializationPointOf, resolveMaterializationSpot, type MaterializationOccupant } from '../../src/world/terrain/spawn'

it('keeps the twelfth place when engines round a seven metre gap in opposite directions', () => {
  // Two readings of adjacent places across the seam on seed 373048.
  for (const z of [755.5982352369831, 755.598235236983]) {
    const dx = 1014.435934204864 - 1013.5222508593238
    const dz = z - 748.6581212073663
    expect(riftSlotsOverlap(dx, dz)).toBe(false)
    expect(riftSlotsOverlap(dx * 2 / 3, dz * 2 / 3)).toBe(true)
  }
})

it('uses the town landing only for Rift, keeping the Badlands landing intact', () => {
  for (const planet of [...lobbyOrbitPlanets(), planetById('badlands')!]) {
    expect(hasMarsOceans(settingsForRecipe(planet)), planet.id).toBe(planet.id === 'ares')
  }
})

it('includes fresh public and named rooms and keeps the destinations of invites, saves and world codes', () => {
  const fresh = (link: string, room = '', saved = false, enteringSavedWorld = false) => new EntryWorld({
    query: new URLSearchParams(link), saved, freshAlpineSelection: false, previews: new PublicPreviews(),
    shell: { room, enteringSavedWorld },
  }).freshLanding()
  expect(fresh('')).toBe(true)
  expect(fresh('', 'crew')).toBe(true)
  expect(fresh('planet=ares&seed=5')).toBe(true)
  for (const invite of ['planet=ares', 'room=crew', 'world=ares.5', 'forge=1']) expect(fresh(invite)).toBe(false)
  expect(fresh('', '', true)).toBe(false)
  expect(fresh('', '', false, true)).toBe(false)
})

// Trace the curved skyline independently of the planner, from the chase eye.
function chaseCrest(sampler: HeightSampler, x: number, z: number, heading: number) {
  const { data } = sampler
  const h = (u: number, v: number) => sampler.heightAt(u, v)
  const radius = data.size / (2 * Math.sqrt(Math.PI) * curveParam.value)
  const eye = radius + h(x, z) + CHASE_STAND.up
  const cx = x + CHASE_STAND.behind * Math.sin(heading), cz = z + CHASE_STAND.behind * Math.cos(heading)
  return (degrees: number) => {
    const a = heading + degrees * Math.PI / 180
    let peak = -Infinity
    for (let d = 10; d <= 400; d++) {
      const r = radius + h(cx - d * Math.sin(a), cz - d * Math.cos(a))
      peak = Math.max(peak, Math.atan2(r * Math.cos(d / radius) - eye, r * Math.sin(d / radius)))
    }
    return peak * 180 / Math.PI
  }
}

it('frames a wall beside the buggy on the original Rift pad without closing the lane (#1725)', () => {
  // The pre-survey pad is still used to lay out the ground before canyon planning.
  const data = generateTerrain(522585, settingsForRecipe(planetById('ares')!))
  sealSeam(data)
  const sampler = new HeightSampler(data)
  const { x, z, heading } = materializationPointOf(sampler)
  expect(laneDrives((u, v) => sampler.heightAt(u, v), { x, z }, Math.sin(heading), Math.cos(heading), 45)).toBe(true)
  const crest = chaseCrest(sampler, x, z, heading)
  expect(crest(0)).toBeLessThan(8)
  expect([-1, 1].some(sign => [7, 9, 11, 13, 15].filter(a => crest(sign * a) > 8).length >= 3)).toBe(true)
})

it.each([42, 43, 46, 522585, 73073])('frames a canyon or mesa without turning the Rift driver on %i (#1725)', seed => {
  const planet = planetById('ares')!
  const data = generateTerrain(seed, settingsForRecipe(planet))
  sealSeam(data)
  applyRealHoleOpenings(data)
  finishRift(data, Number(planet.values['world.lavaAltitude']))
  const sampler = new HeightSampler(data)
  const { x, z, heading } = data.riftStart!
  const yaw = riftPortraitYaw(sampler, x, z) ?? heading
  expect(data.riftStart!.heading).toBe(heading)
  expect(laneDrives((u, v) => sampler.heightAt(u, v), { x, z }, Math.sin(heading), Math.cos(heading), 45)).toBe(true)
  const crest = chaseCrest(sampler, x, z, yaw)
  expect(crest(0)).toBeLessThan(12)
  // The original survey missed the low but distinct mesa on 46.
  const face = [-1, 1].some(sign => [7, 9, 11, 13, 15].filter(a => crest(sign * a) > 8).length >= 3)
  const mesa = [-1, 1].some(sign => crest(sign * 8) > 5 && crest(sign * 8) - crest(sign * 15) > 5)
  expect(face || mesa).toBe(true)
  if (data.riftTraffic?.beacon) expect(yaw).toBe(heading)
})

it.each([5, 609368, 26])('shares the landing with a full room and connects Spoketown to the port on %i', seed => {
  const planet = planetById('ares')!
  const data = generateTerrain(seed, settingsForRecipe(planet))
  sealSeam(data)
  applyRealHoleOpenings(data)
  const sampler = new HeightSampler(data)
  const sea = Number(planet.values['world.lavaAltitude'])
  const saved = { ...data, built: [{ x: 0, z: 0, x2: 5, z2: 5, r: 10 }] }
  const before = data.heights.slice()
  finishRift(saved, sea)
  expect(saved.heights.every((y, i) => y === before[i])).toBe(true)
  expect(saved.riftStart).toBeUndefined()
  expect(saved.riftTraffic).toBeUndefined()
  finishRift(data, sea)
  expect(data.spaceBases).toEqual([])
  const { x, z, heading } = data.riftStart!
  expect(materializationPointOf(sampler)).toMatchObject({ x, z, heading })
  expect(arrivalPlacesOf(sampler)).toHaveLength(MAX_WORLD_VEHICLES)
  expect(laneDrives((u, v) => sampler.heightAt(u, v), { x, z }, Math.sin(heading), Math.cos(heading), 45)).toBe(true)
  expect(data.riftTraffic?.town).toBeDefined()
  expect(data.riftTraffic?.port).toBeDefined()
  expect(data.riftTraffic?.points.length).toBeGreaterThan(0)
})

it('finds a level, unobstructed way out without moving the shared pad or the base', () => {
  const planet = planetById('ares')!
  const data = generateTerrain(5, settingsForRecipe(planet))
  sealSeam(data)
  const sampler = new HeightSampler(data)
  const pad = { ...materializationPointOf(sampler) }, bases = structuredClone(data.spaceBases)
  const floor = (x: number, z: number) => sampler.heightAt(x, z)
  const sea = Number(planet.values['world.lavaAltitude'])
  const start = riftLanding(data, sea)!
  expect(start).toBeDefined()
  expect(laneDrives(floor, start, Math.sin(start.heading), Math.cos(start.heading), 45)).toBe(true)
  const buttes = plantMarsButtes(data, sampler)
  const occupants: MaterializationOccupant[] = []
  const dist = (a: { x: number; z: number }, b: { x: number; z: number }) => flatDistXZ(a.x, a.z, b.x, b.z, data.size)
  for (let slot = 0; slot < MAX_WORLD_VEHICLES; slot++) {
    const p = resolveMaterializationSpot({
      pad: start, places: start.beside, occupants, slot, wrapSize: data.size, allowStackAboveBots: false,
      probe: (x, z) => ({ surfaceY: floor(x, z), baseY: floor(x, z) + 1 }),
    })!
    expect(p).toBeDefined()
    expect(p.stacked).toBe(false)
    expect(standsLevel(floor, p, floor(p.x, p.z))).toBe(true)
    for (const b of buttes) expect(dist(p, b)).toBeGreaterThan(b.radius + 6)
    for (const other of occupants) expect(dist(p, other)).toBeGreaterThanOrEqual(HUMAN_CLEAR_RADIUS - 0.01)
    occupants.push({ ...p, human: true })
  }
  expect(materializationPointOf(sampler)).toEqual(pad)
  expect(data.spaceBases).toEqual(bases)
  expect(riftLanding({ ...data, shaped: true }, sea)).toBeUndefined()
})

const landingSeeds = [
  4, 102488, 373048, 7, 1, 2, 3, 5, 6, 8, 9, 10, 42, 45190, 76403, 269215, 558900, 690291, 813701, 997403,
  893151, 526290, 944053, 856324, 28, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25,
]

it('lands on bare sand in Rift and keeps terrain below the deck elsewhere (#1774)', () => {
  const scene = new Scene()
  // Reuse the pad as a player does when switching planets.
  for (const seed of LONG_SWEEPS ? landingSeeds : [102488]) {
    const recipe = planetById('ares')!
    const sea = Number(recipe.values['world.lavaAltitude'])
    const rift = generateTerrain(seed, settingsForRecipe(recipe))
    sealSeam(rift)
    applyRealHoleOpenings(rift)
    finishRift(rift, sea)
    expect(rift.riftStart, String(seed)).toBeDefined()
    const sampler = new HeightSampler(rift)
    const pad = new MaterializationPad(scene, sampler)
    const checkSand = () => {
      expect(scene.getObjectByName('materialization-pad-deck')).toBeUndefined()
      // The glow checks the live sea. Dry canyon floors can lie below zero.
      const previous = worldLavaAltitude.value
      try {
        worldLavaAltitude.value = sea
        snapSeaLevel()
        pad.setArrivalGlow(1)
      } finally {
        worldLavaAltitude.value = previous
        snapSeaLevel()
      }
      const motes = scene.getObjectByName('materialization-pad-motes')!
      expect(motes.visible).toBe(true)
      expect(motes.parent!.position.y).toBe(sampler.heightAt(rift.riftStart!.x, rift.riftStart!.z))
      expect([...pad.precompileMeshes()]).toEqual([motes])
    }
    checkSand()
    for (const planet of PLANETS) {
      if (planet.id === 'ares') continue
      sampler.data = generateTerrain(seed, settingsForRecipe(planet))
      sealSeam(sampler.data)
      pad.rebuild()
      const deck = scene.getObjectByName('materialization-pad-deck')!
      const { x, y, z } = deck.parent!.position
      let highest = y
      for (let r = PAD_DECK_RADIUS; r > 0; r -= 0.5) {
        for (let i = 0; i < 48; i++) {
          const a = i * Math.PI / 24
          highest = Math.max(highest, sampler.heightAt(x + r * Math.cos(a), z + r * Math.sin(a)))
        }
      }
      expect.soft(highest, planet.id + ' ' + seed).toBeLessThanOrEqual(y)
    }
    sampler.data = rift
    pad.rebuild()
    checkSand()
    pad.dispose()
  }
}, 600_000)

// Check the actual curved view independently of the survey's three rays.
// The upper road can be on either side of the hub, depending on the launch.
function checkView(s: HeightSampler, label: string) {
  const { size, riftStart: p, riftTraffic: plan } = s.data
  const { town, launch } = plan!, { x,z,heading } = p!
  const dx = -Math.sin(heading), dz = -Math.cos(heading)
  const tx = wrapDelta(x,town.x,size), tz = wrapDelta(z,town.z,size)
  expect((tx*dx+tz*dz)/Math.hypot(tx,tz),label).toBeGreaterThanOrEqual(Math.cos(12*Math.PI/180))
  const radius = size / (2 * Math.sqrt(Math.PI) * curveParam.value)
  const eye = radius + s.heightAt(x,z) + CHASE_STAND.up
  const cx = x - dx*CHASE_STAND.behind, cz = z - dz*CHASE_STAND.behind
  const angle = (d: number,y: number) => Math.atan2((radius+y)*Math.cos(d/radius)-eye,(radius+y)*Math.sin(d/radius))
  const stones = [...plan!.rocks,...s.data.marsRocks ?? []]
  function visible(q: { x: number; y: number; z: number }) {
    const u = wrapDelta(cx,q.x,size), v = wrapDelta(cz,q.z,size), d = Math.hypot(u,v)
    const target = angle(d,q.y)
    for (let i=1;i<d;i++) {
      if (angle(i,s.heightAt(cx+u*i/d,cz+v*i/d)) >= target) return false
    }
    for (const r of stones) {
      const a = wrapDelta(cx,r.x,size), b = wrapDelta(cz,r.z,size), along = (a*u+b*v)/d
      if (along <= 0 || along >= d || Math.abs(a*v-b*u) > r.radius*d) continue
      if (angle(Math.max(1,along-r.radius),'topY' in r ? r.topY : r.y+r.sy) >= target) return false
    }
    return true
  }
  // Garden sill plus crown height. Only inspect the spiral, not the long
  // straight that takes off from it towards the launch pad.
  expect(visible({...town,y:town.y+23+88}),label).toBe(true)
  const streets = townRoutes(town,s,townAxis(town) === undefined ? 96 : 152,launch)
  for (const line of [streets.right,streets.entry,streets.runout]) {
    const toe = line[line.length-1]
    let exposed = -Infinity
    for (let i=-18;i<=18;i++) {
      const q=edge(toe,halfWidth*mouthScale(0)*i/18)
      exposed=Math.max(exposed,q.y-s.heightAt(q.x,q.z))
    }
    expect(exposed,label+' exposed street end').toBeLessThanOrEqual(0)
  }
  let through = -Infinity
  for (const p of streets.runout.slice(1,-mouthPanels)) {
    for (let i=-halfWidth;i<=halfWidth;i++) {
      const q=edge(p,i)
      through=Math.max(through,s.heightAt(q.x,q.z)-q.y)
    }
  }
  expect(through,label+' return bend in hillside').toBeLessThanOrEqual(0)
  const upper = streets.climb.filter(q => q.y > town.y+90 && Math.hypot(q.x-town.x,q.z-town.z) < 100)
  expect(upper.some(visible),label).toBe(true)
  // Both screens use the same vertical field. Allow for the downward
  // resting pitch and test the banked edges in camera space. A ray to
  // the hub alone misses the near turn that used to clip at the top.
  const pitch = Math.atan2(CHASE_STAND.up - BUGGY_REST, CHASE_STAND.behind)
  const ceiling = (camFov.value / 2 - 4) * Math.PI / 180 - pitch
  let highest = -Infinity
  for (const station of upper) for (const side of [-halfWidth,halfWidth]) {
    const rail = edge(station,side)
    const u = wrapDelta(cx,rail.x,size), v = wrapDelta(cz,rail.z,size)
    const d = Math.hypot(u,v)
    const r = radius + rail.y + .46 + (side > 0 ? 2.78 * station.slope : 0)
    const forward = r * Math.sin(d/radius) * (u*dx+v*dz)/d
    highest = Math.max(highest,Math.atan2(r*Math.cos(d/radius)-eye,forward))
  }
  expect(highest,label).toBeLessThan(ceiling)
  return streets
}

it('frames Spoketown on a clear drive out with parking for a full room (#1806)', () => {
  // On Rift 6 a launch run-out crossed the tile seam under all twelve seats.
  const seeds = LONG_SWEEPS ? [...new Set([...landingSeeds,370907,805110,73073,609368,522585,983292,238933,34,42,47,1002,1063,1116,1153,1171,533653,863396,819410])] : [6,370907,805110,102488,73073,1002,1116,1153]
  for (const seed of seeds) {
    applyPlanet('ares', seed, { fresh: true, nameSeed: canonicalNameSeed('ares'), resetWorld: true })
    snapSeaLevel()
    const data = generateTerrain(seed, currentTerrainSettings())
    sealSeam(data)
    applyRealHoleOpenings(data)
    const before = new HeightSampler({ ...data, heights: data.heights.slice() })
    const sea = worldLavaAltitude.value
    finishRift(data,sea)
    const s = new HeightSampler(data), label = 'Rift ' + seed
    const h = (x: number, z: number) => s.heightAt(x,z)
    expect(data.riftStart,label).toBeDefined()
    expect(data.riftTraffic,label).toBeDefined()
    const p = data.riftStart!, route = data.riftTraffic!
    const parked = [p,...p.beside]
    expect(parked,label).toHaveLength(MAX_WORLD_VEHICLES)
    expect(flatDistXZ(p.x,p.z,p.beside[0].x,p.beside[0].z,data.size),label).toBeGreaterThanOrEqual(8.07)
    for (const [i,q] of parked.entries()) {
      const y = h(q.x,q.z)
      expect(y,label).toBe(before.heightAt(q.x,q.z))
      expect(y,label).toBeGreaterThan(lavaSurfaceAt(data.lava,q.x,q.z,sea))
      expect(nearCavern(data,q.x,q.z,8),label).toBe(false)
      expect(standsLevel(h,q,y),label).toBe(true)
      expect(route.rocks.every(b => flatDistXZ(q.x,q.z,b.x,b.z,data.size) > b.radius+6),label).toBe(true)
      expect(parked.slice(0,i).every(b => flatDistXZ(q.x,q.z,b.x,b.z,data.size) >= HUMAN_CLEAR_RADIUS-.01),label).toBe(true)
    }
    expect(laneDrives(h,p,Math.sin(p.heading),Math.cos(p.heading),45),label).toBe(true)
    const streets = checkView(s,label)
    expect(separated(townCircuit(route,streets,data.size).points,data.size),label).toBe(true)
    for (const [pad,radius] of [[route.port,76],[route.townPad,10]] as const) {
      for (let angle=0;angle<360;angle+=5) {
        const a = angle*Math.PI/180
        expect(h(pad.x+radius*Math.sin(a),pad.z+radius*Math.cos(a)),label).toBeCloseTo(pad.y,5)
      }
    }
  }
}, 180_000)
