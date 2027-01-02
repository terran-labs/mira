/**
 * The link's table and its lens, for whichever animals are in the build (#1065). The bugs this would catch: a link that is
 * offered for an animal nobody in its world answers to, so its visitor lands at the pad; a small animal that opens as a
 * speck, behind the ground, or with the vehicle before it; and any animal behind the buttons of a phone.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type RAPIER from '@dimforge/rapier3d-compat'
import type { System } from '../../src/core/Game'
import { roomSeconds } from '../../src/core/clock'
import { hashString } from '../../src/bots/random'
import { LINK_POSE_CLEAR, LINK_POSE_FAR, LINK_POSE_HULL, linkCameraHold } from '../../src/core/linkCamera'
import { CROWD_LENS, MEET, MEET_ANIMALS, MEET_BERTH, MEET_CAMERA_BACK, MEET_CAMERA_UP, MEET_LATER, MEET_LEAST, MEET_LENS, MEET_NEAREST, MEET_SMALL, MEET_STAY, meetFind, memberOf, meetPlain, meetReply, meetSteps, meetThrough, planWhereabouts, type MeetGround } from '../../src/world/creatures/meet'
import { createCast } from '../../src/world/creatures/cast'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { lobbyOrbitPlanets } from '../../src/world/planetRecipes'
import { applyPlanet } from '../../src/world/planets'
import type { MeetPose, MeetSoFar } from '../../src/world/Terrain'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { planetHourFor, readLinkStart, type LinkWorld } from '../../src/world/linkStart'
import { AbyssalField, mantaWhereabouts } from '../../src/world/water/AbyssalFauna'
import { effectiveDayLength, planetDayLength, setDayClock } from '../../src/world/sky/dayCycle'
import { sunDayEpoch, sunDayLength, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { sunWhere } from '../../src/world/sky/sunWhere'
import { waterRiverLines } from '../../src/world/water/falls'
import { cavernMagmaPoolSurfaceAt } from '../../src/world/terrain/caves/cavernShape'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { SceneryOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { plantMarsRocks } from '../../src/world/terrain/marsRockLayout'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { chimeObstacles } from '../../src/world/chime/sites'
import { AstraFloraPhysics, cachedAstraChainShape, type SolidTrunkSite, type SpringPlantSite } from '../../src/world/terrain/astraFloraPhysics'
import { buildFireFloraPhysics } from '../../src/world/terrain/fireFlora/FireFlora'
import { grow as growFire } from '../../src/world/terrain/fireFlora/plants'
import { planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { timberOf, timberSite } from '../../src/world/terrain/timber'
import { grow as growIce } from '../../src/world/terrain/glacialFlora/glacialSpecies'
import { glacialFootprint } from '../../src/world/terrain/glacialFlora/plantFootprints'
import { grottoWithin } from '../../src/world/terrain/Grottos'
import { MIRE_LOD } from '../../src/world/terrain/mireFlora/grove'
import { mirePlants } from '../../src/world/terrain/mireFlora/planting'
import { lobeGrove } from '../../src/world/terrain/mireFlora/lobeGrove'
import { LodField } from '../../src/world/lod/lodTransitions'
import { grow as growMire } from '../../src/world/terrain/mireFlora/flora'
import { plantChain, plantChainReach } from '../../src/world/terrain/plantChain'
import { plantedSolidWithin } from '../../src/world/terrain/plantedSolids'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { setSeaLeads } from '../../src/world/terrain/seaIce'
import { iceTopAt, leadEdgeAt, LEAD_WATER_EPS } from '../../src/world/terrain/seaLeads'
import { springCavePoolSurfaceAt } from '../../src/world/terrain/springCaveLayout'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { tropicFloraAt } from '../../src/world/terrain/tropicFlora/tropicLayout'
import { GLASSWING_REACH } from '../../src/world/creatures/obsidianFauna/fireBirds'
import { VISIT_FAR, VISIT_NEAR } from '../../shared/creatureEvents'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { params, worldLavaAltitude } from '../../shared/params'
import { cleanRecipeId, type RecipeId } from '../../shared/recipes'
import { createGrove } from '../../src/world/terrain/mireFlora/grove'
import { forEachWildlife, wildlifeCompanyAt } from '../../src/world/wildlifeRegistry'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import { sharedTerrain } from './sharedTerrain'
import { visitorGround } from './visitorGround'
import { LONG_SWEEPS } from '../longSweeps'
import { firePlants, firePlantSites } from './firePlants'
import { plantGround, plantGrottos } from '../../tools/lib/plantGround'

const T = 1_800_000_000
/** How large an animal is in a picture, in points of a phone's 844, by the widest it shows: its height, its length or its wings. */
function widest(lens: { x: number; y: number; z: number }, at: { x: number; y: number; z: number; hx: number; hz: number; tall?: number; long?: number; span?: number }, size: number): number {
  const dx = wrapDelta(lens.x, at.x, size), dz = wrapDelta(lens.z, at.z, size), away = Math.hypot(dx, dz), across = Math.abs(at.hx * dz - at.hz * dx) / away
  return Math.max(at.tall ?? 0, (at.long ?? 0) * across, (at.span ?? 0) * Math.sqrt(Math.max(0, 1 - across * across))) * 844 / (2 * MEET_LENS * Math.hypot(away, at.y - lens.y))
}
/** How a Glasswing stands before an animal, by what is seen of it: the share of the picture's width it covers, whether it is close to the lens, and whether it hides the whole animal. Undefined for one behind it or out of the picture, such as one that flies over. */
function wingBefore(lens: MeetPose, at: { x: number; y: number; z: number; tall?: number }, one: { x: number; y: number; z: number; tall?: number; wide: number }, aspect: number, size: number) {
  const box = (p: typeof at, wide: number) => {
    const foot = meetThrough(lens, p.x, p.y, p.z, aspect, size), head = meetThrough(lens, p.x, p.y + (p.tall ?? 0), p.z, aspect, size), half = wide / (2 * foot.ahead * MEET_LENS * aspect)
    return { ahead: Math.min(foot.ahead, head.ahead), left: foot.at - half, right: foot.at + half, low: foot.up, high: head.up }
  }
  const off = wrapDistance(lens.x, lens.z, one.x, one.z, size), back = wrapDistance(lens.x, lens.z, at.x, at.z, size), wing = box(one, one.wide), it = box(at, (at.tall ?? 0) / 2)
  if (off >= back - .5) return undefined
  // One about the lens itself has no edges in the picture: it is all of it.
  if (wing.ahead < .3) return Math.hypot(off, one.y + (one.tall ?? 0) / 2 - lens.y) < one.wide ? { share: 1, close: true, hides: true } : undefined
  const share = Math.min(1, wing.right) - Math.max(0, wing.left)
  if (share <= 0 || wing.high <= 0 || wing.low >= 1) return undefined
  return { share, close: off < back / 2, hides: wing.left <= it.left && wing.right >= it.right && wing.low <= it.low && wing.high >= it.high }
}
/** The physics a car meets the plants of the last world by, made as the game's planters make them. The world of bodies stays empty: nobody drives here. */
let plants: AstraFloraPhysics | undefined
let activePlantsPlanet: RecipeId | undefined
const bodies = {} as RAPIER.World
/** What the Yeti camp's furniture needs to be solid: somewhere to put its pieces. */
const shelf = { createCollider: () => ({ isValid: () => false }) } as unknown as RAPIER.World
/** Where a vehicle stands. */
interface Car { x: number; y: number; z: number }
interface Solid { x: number; z: number; wide: number; kind: string }

interface PlantSpec {
  planet: RecipeId
  size: number
  solids: Solid[]
  fireSites?: ReturnType<typeof firePlantSites>
  fireShapes?: readonly [ReturnType<typeof growFire>, ReturnType<typeof growFire>, ReturnType<typeof growFire>, ReturnType<typeof growFire>]
  trunks: SolidTrunkSite[]
  springs: SpringPlantSite[]
  lobes: ReturnType<typeof mirePlants>['lobes']
}

/** Precompute a planet's solid plants once; `activatePlants` mounts them into AstraFloraPhysics on demand. */
function planPlants(planet: RecipeId, sampler: HeightSampler, liquidHeightAt: (x: number, z: number) => number, grottos: ReturnType<typeof plantGrottos> | undefined): PlantSpec {
  const { data } = sampler, springs: SpringPlantSite[] = [], trunks: SolidTrunkSite[] = [], solids: Solid[] = []
  const post = (x: number, z: number, wide: number, kind: string) => { solids.push({ x, z, wide, kind }) }
  const sprung = (p: SpringPlantSite, kind: string) => { const chain = plantChain(p.shape, p.girth, p.scale, p.yaw); if (!p.soft && !chain.soft) post(p.x, p.z, plantChainReach(chain, 2.2), kind) }
  if (planet === 'volcanic') {
    const shapes = [growFire('araucaria', 1, 802), growFire('fern', 1, 802), growFire('cycad', 1, 802), growFire('rosette', 1, 802)] as const
    const shapeBy = { araucaria: shapes[0], fern: shapes[1], cycad: shapes[2], rosette: shapes[3] }
    const sites = firePlantSites(sampler, worldLavaAltitude.value)
    for (const p of sites) {
      if (p.kind === 'araucaria' || (p.kind === 'fern' && timberOf(growFire, p.kind).height * p.scale >= 2)) {
        post(p.x, p.z, timberSite(p, timberOf(growFire, p.kind), p.scale).radius, p.kind)
      }
      else if (p.kind !== 'rosette') sprung({ ...p, girth: p.scale, radius: 0, shape: cachedAstraChainShape('fire:' + p.kind, shapeBy[p.kind]), tilt: new THREE.Quaternion() }, p.kind)
    }
    return { planet, size: data.size, solids, fireSites: sites, fireShapes: shapes, trunks, springs, lobes: [] }
  }
  if (planet === 'ice') for (const p of planGlacialFlora(sampler, { grottos })) {
    if (p.kind !== 'bristlecone') continue
    const site = timberSite(p, timberOf(growIce, p.kind), p.girth, p.height)
    trunks.push(site)
    post(p.x, p.z, site.radius, p.kind)
  }
  const swamp = grottos && planet === 'swamp' ? grottos : undefined
  const { plants: crowns, lobes } = swamp ? mirePlants(sampler, liquidHeightAt, swamp) : { plants: [], lobes: [] }
  for (const p of crowns) {
    const site = { x: p.x, y: p.y, z: p.z, yaw: p.yaw, girth: p.scale, scale: p.scale, radius: 4.1 * p.scale, shape: cachedAstraChainShape('mire:' + p.kind, growMire(p.kind, 1, 802)), soft: p.floating, tilt: new THREE.Quaternion() }
    const wood = timberOf(growMire, p.kind)
    springs.push({ ...site, wood })
    if (wood.height * p.scale >= 2 && wood.struts.some(s => s.role === 'trunk')) post(p.x, p.z, timberSite(p, wood, p.scale).radius, p.kind)
    else sprung(site, p.kind)
  }
  // A Ripple Pad's leaves lie out from its trunk at the height of a car. A Rain Catcher holds its cups far above one.
  for (const { kind, x, y, z, scale } of lobes) {
    trunks.push({ x, y, z, radius: (kind === 'ripple' ? .74 : 1.1) * scale, height: (kind === 'ripple' ? 1.6 : 5.7) * scale })
    post(x, z, (kind === 'ripple' ? 4.1 : 1.1) * scale, kind)
  }
  return { planet, size: data.size, solids, trunks, springs, lobes }
}

function activatePlants(spec: PlantSpec) {
  if (activePlantsPlanet === spec.planet && plants) return
  plants?.dispose(); plants = undefined
  activePlantsPlanet = spec.planet
  if (spec.planet === 'volcanic') {
    plants = buildFireFloraPhysics(
      spec.fireSites!.map((p, index) => ({ p, index, variant: 0, x: p.x, z: p.z, d: 0, tilt: new THREE.Quaternion(), wasTilted: false })),
      spec.fireShapes!, bodies, spec.size,
    )
    return
  }
  plants = new AstraFloraPhysics(bodies, spec.size)
  plants.setSites(spec.size, spec.trunks, spec.springs)
  if (spec.lobes.length) lobeGrove(new THREE.Scene(), spec.lobes, spec.size, new THREE.MeshBasicMaterial(), { field: new LodField(MIRE_LOD, spec.lobes.length), masked: false }, plants.floraSprings)
}

// sharedTerrain reuses the same sealed ice world. Keep its surveyed shelf too.
const iceLeads = new LeadKeeper()
const planetBases = new Map<RecipeId, ReturnType<typeof buildBase>>()
const cachedWorlds = new Map<RecipeId, ReturnType<typeof buildWorld>>()

/** Public Mars as a visitor gets it, with the canyon landing (#2177). The game has done its last steps on it already. */
const settings = params.snapshot('world')
applyPlanet('ares', canonicalSeed('ares'), { nameSeed: 1, fresh: true })
const mars = await visitorGround()
params.applySnapshot(settings)
snapSeaLevel()

function buildBase(planet: RecipeId) {
  const seed = canonicalSeed(planet)
  setDayClock(() => T)
  applyPlanet(planet, seed, { nameSeed: 1, fresh: true })
  // The planet's own day, as the page binds it (Environment, `bindDayClock`): Bigfoot's and the elk's rounds are planned by it.
  params.set(sunDayLength.def.id, planetDayLength(planet), 'preset')
  snapSeaLevel()
  // The seam sealed, the caves open and Fire without the trees its plants replaced, as the game makes them ready.
  // This writes to the shared world, which is safe here: the copy on disk is saved before, the one in memory is this file's alone,
  // and each step does its work once.
  const data = planet === 'ares' ? mars : sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
  if (data.settings.look === 0) { data.trees = new Float32Array(0); delete data.treePlan }
  if (data !== mars) applyRealHoleOpenings(data)
  const sampler = new HeightSampler(data), trees = planet === 'ares' ? new SceneryOccupancy(data.size) : forestOccupancy(data), up = { x: 0, y: 1, z: 0 }
  if (planet === 'ares') for (const r of plantMarsRocks(data, sampler)) if (r.solid) {
    trees.register({ x: r.x, z: r.z, radius: r.radius + .45, clearance: 0, category: 'rock' })
  }
  // The ice family needs the same leads and sloping shelf the vehicle will drive on.
  const sea = worldLavaAltitude.value, ice = params.get('world.seaFrozen')?.value === true ? sea : -Infinity
  // With its open leads, which the belugas live in (ProceduralTerrain handOverLeads, iceTopHere).
  const startLeads = performance.now()
  const keeper = planet === 'ice' && ice === sea ? iceLeads : undefined
  keeper?.sync(data, 1, true)
  const leadMs = performance.now() - startLeads
  const leads = keeper?.plan
  const iceAt = (x: number, z: number) => {
    const top = keeper?.tops ? iceTopAt(data, keeper.tops, x, z) + keeper.lift : ice
    return top < ice - LEAD_WATER_EPS ? top : ice
  }
  // The Chime's glass plates are solid too, as the game's start has them (ProceduralTerrain meetClear).
  const plates = chimeObstacles(data, 'steer'), clear = (x: number, z: number, r: number) => !trees.overlaps(x, z, r) && plates.every(p => wrapDistance(x, z, p.x, p.z, data.size) >= r + p.radius), levelAt = (x: number, z: number) => ice === sea && iceAt(x, z) === ice ? -Infinity : sea
  // The rivers as they are drawn, and the pools of the springs and caverns (ProceduralTerrain restLevelAt).
  const rivers = waterRiverLines(data, sampler, sea), seated = Boolean(data.settings.riverSeating) && !data.settings.waterwaysV2
  const liquidHeightAt = (x: number, z: number) => {
    const y = springCavePoolSurfaceAt(data.caves ?? [], x, z, lavaSurfaceAt(data.lava, x, z, levelAt(x, z), rivers, seated ? sampler.heightAt(x, z) : undefined))
    return data.caverns?.length ? cavernMagmaPoolSurfaceAt(data.caverns, x, z, y) : y
  }
  const grottos = planet === 'ice' || planet === 'volcanic' ? plantGrottos(sampler, plantGround(sampler, sea).liquid)
    : planet === 'swamp' ? plantGrottos(sampler, liquidHeightAt) : undefined
  const garden = planet === 'swamp' && grottos && { grove: { waterAt: liquidHeightAt, grottos }, garden: { layout: () => grottos, tend() {}, lantern() {}, plantGarden: () => true } }
  const plantSpec = planPlants(planet, sampler, liquidHeightAt, grottos)
  // The animals of Fire and Glacial plan their homes clear of these, as the game tells them to (ProceduralTerrain refreshFauna).
  const footprints = planet === 'volcanic' ? firePlants(sampler, worldLavaAltitude.value) : planet === 'ice' ? planGlacialFlora(sampler, { grottos }).map(glacialFootprint) : []
  const deep = planet === 'archipelago' ? new AbyssalField({ data, heightAt: (x, z) => sampler.heightAt(x, z), liquidHeightAt, liquidLevelAt: () => sea, liquidKindAt: () => 'water' }, data.size) : undefined
  return { planet, seed, data, sampler, up, sea, keeper, leads, leadMs, iceAt, plates, clear, liquidHeightAt, grottos, garden, plantSpec, footprints, deep }
}

function activateBase(base: ReturnType<typeof buildBase>) {
  setDayClock(() => T)
  applyPlanet(base.planet, base.seed, { nameSeed: 1, fresh: true })
  params.set(sunDayLength.def.id, planetDayLength(base.planet), 'preset')
  snapSeaLevel()
  const { keeper, leads } = base
  setSeaLeads(Boolean(keeper?.tops), (x, z) => leads ? leadEdgeAt(leads, x, z) : Infinity, null, leads)
  activatePlants(base.plantSpec)
}

function buildWorld(base: ReturnType<typeof buildBase>) {
  activateBase(base)
  const { planet, data, sampler, up, leads, iceAt, plates, clear, liquidHeightAt, grottos, garden, plantSpec, footprints, deep, leadMs } = base
  const systems: System[] = []
  const game = {
    camera: new THREE.PerspectiveCamera(), scene: new THREE.Scene(), world: shelf, isPaused: false,
    add(system: System) { systems.push(system); return system }, remove() {},
  }
  const fauna = createCast({ game, data, sampler, liquidHeightAt, clear, plants: footprints, leads, ...garden } as unknown as WorldFaunaContext)
  // The mantas are none of the land's cast: they answer for themselves (ProceduralTerrain whereabouts).
  if (deep && fauna) {
    const cast = fauna.whereabouts.bind(fauna)
    fauna.whereabouts = (name, t) => cast(name, t) ?? (name === 'manta' ? mantaWhereabouts(deep, .3, t) : undefined)
  }
  // The Yeti camp's hearth, sleds, racks and shelter.
  const camp = fauna?.glacial?.campObstacles?.() ?? [], open = (x: number, z: number, r: number) => clear(x, z, r) && camp.every(o => wrapDistance(x, z, o.x, o.z, data.size) >= r + o.radius)
  const ground: MeetGround = {
    heightAt: (x, z) => Math.max(sampler.heightAt(x, z), iceAt(x, z)), liquidHeightAt, lavaAt: () => false,
    upAt: (x, z) => sampler.heightAt(x, z) < iceAt(x, z) ? 1 : sampler.normalAt(x, z, up).y, size: data.size,
    // The game's own question (ProceduralTerrain meetClear), after the plants are set out.
    clear: (x, z, r) => open(x, z, r) && !plantedSolidWithin(x, z, r) && !(grottos && grottoWithin(grottos, data, x, z, r)), sunAt: (x, z) => sunWhere(x, z, data.size),
  }
  // The shore birds look for their beach during the covered warm-up, once the plants stand.
  async function warm() {
    if (planet === 'archipelago') tropicFloraAt(data, seaLevel())
    // Geckos register through the plants they climb, outside the animal cast.
    const grove = planet==='swamp' && grottos && createGrove(game.scene,sampler,liquidHeightAt,grottos)
    if (grove && fauna) {
      const dispose = fauna.dispose.bind(fauna)
      fauna.dispose = () => { grove.dispose(); dispose() }
    }
    for (const system of systems) await system.warmCpuDuringBatch?.(async () => {})
  }
  return { fauna, ground, size: data.size, camera: game.camera, plates, solids: plantSpec.solids, camp, open, warm, leadMs }
}

function baseOf(planet: RecipeId) {
  let base = planetBases.get(planet)
  if (!base) { base = buildBase(planet); planetBases.set(planet, base) }
  return base
}

function clearCachedWorlds() {
  for (const w of cachedWorlds.values()) w.fauna?.dispose()
  cachedWorlds.clear()
}

/** Fresh fauna instance on top of the cached planet base, for tests that call warm() / update() or read forEachWildlife. */
function freshWorldOf(planet: RecipeId) {
  clearCachedWorlds()
  return buildWorld(baseOf(planet))
}

/** Shared read-only fauna instance per planet, for tests that only query whereabouts() / meetReply(). */
function worldOf(planet: RecipeId) {
  const base = baseOf(planet)
  let entry = cachedWorlds.get(planet)
  if (!entry) {
    entry = buildWorld(base)
    cachedWorlds.set(planet, entry)
  } else {
    activateBase(base)
  }
  return entry
}

afterEach(() => setSeaLeads(false, () => Infinity, null))
afterAll(() => {
  clearCachedWorlds()
  plants?.dispose()
  plants = undefined
  activePlantsPlanet = undefined
  setDayClock(roomSeconds)
})
/** The animals with links, by their planet: a world is built once for all of them. */
const BY_PLANET = [...new Set(MEET_ANIMALS.map(name => MEET[name].planet))].map(planet => [planet, MEET_ANIMALS.filter(name => MEET[name].planet === planet)] as const)

// #1194: whoever stops beside an animal that notices them is left parked there, and Daydream does not drive them off.
it('keeps a vehicle company beside every animal that notices one, on each world, and nowhere else', async () => {
  const quiet = new Set(['cinder-moth', 'great-whale-calf'])
  for (const planet of ['alpine', 'ice', 'volcanic', 'desert', 'badlands', 'swamp', 'archipelago', 'ares'] as const) {
    const start = performance.now()
    const { fauna, ground, size, warm, leadMs } = freshWorldOf(planet)
    try {
      await warm()
      if (planet === 'ice') console.log('[meet any] Glacial setup ms', { leads: leadMs, includingWorldAndWarmup: performance.now() - start })
      fauna!.update(1)
      const all: { x: number; z: number; id: string; notices: number }[] = []
      forEachWildlife((x, _y, z, _radius, _buffer, id, _label, _admirable, notices) => { all.push({ x, z, id: id!, notices }) })
      expect(all.length, planet).toBeGreaterThan(0)
      for (const { x, z, id, notices } of all) {
        if (quiet.has(id)) expect(notices, id).toBe(0)
        // A beluga family looks up as one: the first of them speaks for those beside it.
        else expect(notices || all.some(one => one.id === 'belugas' && id === 'belugas' && Math.hypot(wrapDelta(one.x, x, size), wrapDelta(one.z, z, size)) < one.notices), `${id} says it notices nobody`).toBeTruthy()
        if (notices) expect(wildlifeCompanyAt(x + notices * .5 - size, z + size, size), id).toBe(true)
      }
      // Sixty metres off, or further where that is still beside somebody, there is nobody to stay for.
      const { x, z } = all[0], alone = Array.from({ length: 48 }, (_, i) => ({ x: x + 60 * (1 + (i >> 4)) * Math.cos(i * Math.PI / 8), z: z + 60 * (1 + (i >> 4)) * Math.sin(i * Math.PI / 8) }))
        .find(p => all.every(a => Math.hypot(wrapDelta(a.x, p.x, size), wrapDelta(a.z, p.z, size)) >= 60))
      expect(alone, `${planet}: no open ground`).toBeDefined()
      expect(wildlifeCompanyAt(alone!.x, alone!.z, size), planet).toBe(false)
      // And whoever opens a link to one is parked near enough to be left there. The garden (`waft`) and a seated Yeti camp
      // (#1275, `pose === undefined`, >= 36 m approach) intentionally start back along the way in so the driver approaches.
      for (const name of MEET_ANIMALS) if (MEET[name].planet === planet && name !== 'waft') {
        const start = meetReply(name, (t, who = name) => fauna!.whereabouts(who, t), T - MEET_LATER, ground)
        expect(start?.position, `a link to ${name}`).toBeDefined()
        // One the lens goes with leaves its visitor on dry ground, where Daydream waits for their first touch (main.ts).
        if (!start?.position || (name === 'yeti' && !start.pose) || start.pose?.turn && !start.pose.turn.car) continue
        expect(wildlifeCompanyAt(start.position.x, start.position.z, size), `a link to ${name}`).toBe(true)
      }
    } finally { fauna?.dispose() }
  }
}, 120_000)

// The bug: slow frames under the cover left the eagle eight seconds and 200 m behind the room's clock, which the lens went by.
it.each([['golden-eagle', 'alpine', 'alpine-golden-eagle'], ['otter', 'alpine', 'alpine-river-otter'], ['dolphin', 'archipelago', 'spinner-dolphins'], ['turtle', 'archipelago', 'green-turtles']] as const)(
  'says where the %s is drawn when slow frames have left it behind the clock', async (name, planet, id) => {
    const { fauna, ground, size, camera, warm } = freshWorldOf(planet)
    let clock = T
    setDayClock(() => clock)
    // The seat, the lens as planned and the animal's own place: all that a room's visitors have to agree on.
    const agreed = () => {
      const { drawnAt: _, film: __, about: ___, ...place } = fauna!.whereabouts(name, T + 8)!
      return { place, starts: [0, 1].map(slot => meetReply(name, (t, who = name) => fauna!.whereabouts(who, t), T + 8, ground, 1.6, [], slot)) }
    }
    try {
      await warm()
      const before = agreed(), { x, y, z } = before.place
      // Whoever looks is there: a valley nobody sees is not kept up.
      camera.position.set(x, y + 3, z)
      camera.updateMatrixWorld(true)
      fauna!.update(10)
      clock += 8
      fauna!.update(10.1)
      // Two friends on machines of different speed: each lens goes with the bird on its own screen, and nothing else differs.
      expect(before.starts.every(start => start?.position)).toBe(true)
      expect(agreed()).toEqual(before)
      const { drawnAt } = fauna!.whereabouts(name, clock)!, at = fauna!.whereabouts(name, drawnAt!)!, drawn: number[] = []
      expect(clock - drawnAt!).toBeGreaterThan(6)
      forEachWildlife((x, _y, z, _radius, _buffer, who) => { if (who === id) drawn.push(wrapDistance(x, z, at.x, at.z, size)) })
      expect(Math.min(...drawn), `${drawn.length} of them`).toBeLessThan(1)
    } finally { fauna?.dispose(); setDayClock(() => T) }
  }, 120_000)

describe('a link to an animal', () => {
  it('is offered only for one that its own world answers for', () => {
    for (const planet of new Set(MEET_ANIMALS.map(name => MEET[name].planet))) {
      // Mars has no globe. A plain link must either open a card or take the visitor straight there.
      const cards = lobbyOrbitPlanets().map(p => cleanRecipeId(p.id))
      for (const name of MEET_ANIMALS) if (MEET[name].planet === planet && !cards.includes(planet)) {
        const link = readLinkStart(new URLSearchParams({ meet: name }), undefined, false, () => 0)
        expect(link.direct?.planet, `${name} has no way in`).toBe(planet)
      }
      const { fauna } = worldOf(planet)
      for (const name of MEET_ANIMALS) if (MEET[name].planet === planet) for (const t of [T, T + MEET_LATER]) {
        const at = fauna?.whereabouts?.(name, t)
        expect(at && Number.isFinite(at.x + at.y + at.z), `${name}: nobody in the public world of ${planet} answers to it`).toBe(true)
      }
      expect(fauna?.whereabouts?.('nobody', T)).toBeUndefined()
    }
  }, 120_000)

  // A visitor whose time is up before the search is starts beside the animal all the same, and nobody at the pad (28 December 2026).
  it('has a start beside every animal from the first moment of the search, and one of their own for each who comes', () => {
    for (const [planet, names] of BY_PLANET) {
      const { fauna, ground, size } = worldOf(planet)
      for (const name of names) for (const aspect of [1.6, 390 / 844]) {
        const ask = (t: number, who: string = name) => fauna?.whereabouts?.(who, t), say = `${name}, ${aspect.toFixed(2)}`
        const all = Array.from({ length: 12 }, (_, slot) => meetPlain(name, ask, T, ground, aspect, [], slot))
        for (const [slot, one] of all.entries()) {
          expect(one, `${say}: number ${slot} is left at the pad`).toBeDefined()
          for (const [other, two] of all.slice(0, slot).entries()) expect(wrapDistance(one!.position.x, one!.position.z, two!.position.x, two!.position.z, size), `${say}: ${other} and ${slot} on one place`).toBeGreaterThan(6.9)
          // The nose is to it, but for one parked across the way to the Lanterns' floor.
          const { x, z } = one!.animal, way = Math.atan2(wrapDelta(x, one!.position.x, size), wrapDelta(z, one!.position.z, size))
          if (!ask(T)?.about?.()?.parkAcross) expect(Math.cos(way - one!.heading), `${say}: number ${slot} faces away`).toBeGreaterThan(.7)
        }
        // And while it is looked for there always is one, with its picture once that has been found.
        let soFar: MeetSoFar | undefined
        const steps = meetSteps(name, ask, T, ground, aspect, [], 0, undefined, one => { soFar = one })
        for (let i = 0; i < 40 && !steps.next().done; i++) if (i % 8 === 0) {
          const one = soFar?.start()
          expect(one, `${say}: none after piece ${i}`).toBeDefined()
        }
      }
    }
  }, 120_000)

  // On an upright phone the speed line ends 70% up the picture, and the drag ring and the buttons reach 33% up it.
  it('stands between the speed line and the buttons of an upright phone, whoever it is', () => {
    const shown: Record<string, number> = {}, least: Record<string, number> = {}
    for (const [planet, names] of BY_PLANET) {
      const { fauna, ground, size } = worldOf(planet)
      for (const name of names) {
        // A Pixel 11 Pro in Chrome, and the narrower page the browser checks use; sample all four quarters of the planet's day.
        const step = Math.round(effectiveDayLength() / 4) || 97
        for (const aspect of [1080 / 2090, 390 / 844]) for (let i = 0; i < 4; i++) {
          const now = T + i * step, ask = (t: number, who: string = name) => fauna?.whereabouts?.(who, t), start = meetReply(name, ask, now, ground, aspect)
          // The card's button promises a start beside it.
          expect(start?.position, `${name}, ${i}, ${aspect.toFixed(2)}: no start in the public world of ${MEET[name].planet}`).toBeDefined()
          if (!start?.position) continue
          // A family at its fire has no lens of its own: its visitor arrives behind the vehicle and drives up to it (#1275).
          if (!start.pose && start.note === 'the family at its fire') {
            const { position: car, look } = start, yaw = look ?? start.heading, eye = { x: car.x + Math.sin(yaw) * MEET_CAMERA_BACK, y: car.y + MEET_CAMERA_UP, z: car.z + Math.cos(yaw) * MEET_CAMERA_BACK, yaw, pitch: 0, near: .1 }
            const inView = Array.from({ length: 10 }, (_, k) => ask(now + MEET_LATER, k ? `${name}:${k}` : name)).filter(one => {
              const at = one && meetThrough(eye, one.x, one.y + .5, one.z, aspect, size)
              return at && at.ahead > 0 && at.at > 0 && at.at < 1 && at.up > 0 && at.up < 1
            })
            expect(inView.length, `${name}, ${i}, ${aspect.toFixed(2)}: nobody of the family in the picture`).toBeGreaterThan(0)
            shown[name] = (shown[name] ?? 0) + 1
            continue
          }
          if (!start.pose) continue
          // The one the lens goes with, as the cover lifts; a family at its fire is pictured by its fire.
          const at = start.follow ? ask(now + MEET_LATER, start.follow)! : { ...start.animal, tall: 0 }, say = `${name}, ${i}, ${aspect.toFixed(2)}`
          // Only one that asks for it has a lens that turns with it.
          const asked = ask(now + MEET_LATER)!
          // The underwater lens turns with the swimmer. The archerfish view above the flower stays fixed.
          const poolSwimmer = name === 'manatee' || name === 'glow-shrimp' || (name === 'archerfish' && !start.pose.fixed)
          expect(!!start.pose.turn, `${say}: whether its lens turns`).toBe(!!(asked.film || asked.abreast || poolSwimmer))
          const feet = meetThrough(start.pose, at.x, at.y, at.z, aspect, size), head = meetThrough(start.pose, at.x, at.y + (at.tall ?? 0), at.z, aspect, size)
          expect(feet.up, `${say}: its feet are behind the buttons`).toBeGreaterThan(.335)
          expect(head.up, `${say}: its head is behind the speed line`).toBeLessThan(.68)
          if (start.follow) {
            const points = widest(start.pose, ask(now + MEET_LATER, start.follow)!, size)
            least[name] = Math.min(least[name] ?? Infinity, Math.round(points))
            expect(points / 844, `${say}: a speck`).toBeGreaterThan(MEET_LEAST * .9)
          }
          expect(feet.at, `${say}: over at the left edge`).toBeGreaterThan(.2)
          expect(feet.at, `${say}: over the buttons' side`).toBeLessThan(.6)
          shown[name] = (shown[name] ?? 0) + 1
        }
        expect(shown[name], `${name}: never shown by a lens of its own`).toBeGreaterThan(0)
      }
    }
    console.info('[meet any] phone', shown)
    console.info('[meet any] least points', least)
  }, 120_000)

  it('shows a small animal in the open and no speck, from no nearer than it is at ease with, with the vehicle out of the picture', () => {
    const { fauna, ground, size } = worldOf('alpine'), plan = fauna!.alpine!.smallCreatures
    let starts = 0, lenses = 0
    // Where the cottontails and the chipmunk are any few minutes of their day: one as tall as a booby, and one just tall enough for a link.
    for (const [group, tall] of [[0, .56], [1, .33]]) for (let i = 0; i < 8; i++) for (const aspect of [1.6, 390 / 844]) {
      const now = T + i * 97, ask = (t: number) => { const at = planWhereabouts(plan, group, 0, t, ground.heightAt); return at && { ...at, tall, keep: 5 } }
      const start = meetReply('small', ask, now, ground, aspect), say = `group ${group}, ${i}, ${aspect < 1 ? 'phone' : 'desktop'}`
      expect(tall).toBeLessThan(MEET_SMALL)
      expect(start?.position, `${say}: no start`).toBeDefined()
      if (!start?.position) continue
      starts++
      const pose = start.pose
      if (!pose) continue
      lenses++
      const at = ask(now + MEET_LATER)!, feet = meetThrough(pose, at.x, at.y, at.z, aspect, size)
      expect(tall / (2 * MEET_LENS * feet.ahead), `${say}: a speck`).toBeGreaterThan(MEET_LEAST * .9)
      expect(Math.hypot(wrapDelta(at.x, pose.x, size), wrapDelta(at.z, pose.z, size)), `${say}: the lens is on top of it`).toBeGreaterThan(MEET_NEAREST - .01)
      expect(feet.up, `${say}: under the map or the drag ring`).toBeGreaterThan(aspect < 1 ? .335 : .2)
      expect(feet.up, say).toBeLessThan(.6)
      expect(feet.at, say).toBeGreaterThan(.2)
      expect(feet.at, say).toBeLessThan(.8)
      expect(pose.y - ground.heightAt(pose.x, pose.z), `${say}: the lens is in the ground`).toBeGreaterThan(LINK_POSE_CLEAR)
      expect(pose.near, say).toBeLessThan(feet.ahead / 2)
      // The nearest ground in the picture, when the lens has followed the animal and stands as low as it may.
      const nearest = LINK_POSE_CLEAR * Math.cos(Math.atan(MEET_LENS)) / Math.sin(Math.atan(MEET_LENS) - pose.pitch)
      expect(pose.near, `${say}: the ground is cut away`).toBeLessThan(nearest)
      const { x, y, z } = start.position
      for (let k = 0; k < 8; k++) {
        const hull = meetThrough(pose, x + 2.5 * Math.cos(k * Math.PI / 4), y + 1, z + 2.5 * Math.sin(k * Math.PI / 4), aspect, size)
        expect(hull.ahead > .1 && hull.at > 0 && hull.at < 1, `${say}: the vehicle is in the picture`).toBe(false)
      }
    }
    console.info('[meet any]', { starts, lenses })
    expect(lenses, 'opened from behind the vehicle, as a speck').toBe(starts)
  }, 120_000)

  // The manatees' picture went back to the Buggy after five seconds (27 December 2026), and an eagle or a dolphin would leave a lens
  // that only slides beside it.
  it('keeps an animal in the picture for as long as nobody touches the controls, wherever it swims or flies', () => {
    const wrong: string[] = [], seen: Record<string, string> = {}
    for (const name of ['manatee', 'dolphin', 'turtle', 'golden-eagle', 'beluga', 'frigatebird', 'manta', 'otter'] as const) {
      const { fauna, ground, size } = worldOf(MEET[name].planet)
      let looks = 0, lost = 0, least = Infinity, hidden = 0, smallest = Infinity, nearest = Infinity, wood = Infinity
      const clipped: string[] = []
      for (const aspect of [1.6, 390 / 844]) for (let i = 0; i < 4; i++) {
        const now = T + i * 211, say = `${name}, ${i}, ${aspect.toFixed(1)}`, ask = (t: number, who: string = name) => fauna!.whereabouts(who, t)
        const early = meetReply(name, ask, now - MEET_LATER, ground, aspect, [], 0), start = early?.position && meetReply(name, ask, now, ground, aspect, [], 0, early.position)
        if (!start?.position || !start.pose?.turn) { wrong.push(`${say}: no lens that goes with it`); continue }
        const { position: car, pose } = start, follow = start.follow!, wet = pose.under || ground.liquidHeightAt(pose.x, pose.z) > pose.y
        let lens: MeetPose = pose, freed = 0
        const hold = linkCameraHold({ armHeld: true, holdArm() {}, holdLine() {}, releaseArm() { freed++ }, holdPose(p) { if (p) lens = { ...p } } }, () => size, {
          ground: (x, z) => wet ? ground.heightAt(x, z) : Math.max(ground.heightAt(x, z), ground.liquidHeightAt(x, z)),
          ...(wet ? { ceiling: (x: number, z: number) => ground.liquidHeightAt(x, z) - .3 } : {}), clear: ground.clear,
        })
        hold.take(start, 0)
        for (let f = 0; f <= 1800; f++) {
          // The car slides four metres down its bank meanwhile.
          const t = now + f / 20, at = ask(t, follow)!
          hold.step(.05, 1, car.x + Math.min(4, f * .01), car.z, false, at)
          if (!hold.held) { wrong.push(`${say}: let go after ${(f / 20).toFixed(1)} s`); break }
          if (f % 10) continue
          // How large it is as the cover lifts, by the widest it shows: its height, its length or its wings. A speck of 12 points passed as whole.
          if (!f) {
            const wide = widest(lens, at, size)
            smallest = Math.min(smallest, wide)
            if (wide < 100) wrong.push(`${say}: only ${wide.toFixed(0)} points in the first picture`)
          }
          // Nor does the lens go through a log on the way.
          for (const { start: p, end: q, radius } of at.film?.wood ?? []) for (let k = 0; k <= 1; k += .05) {
            const off = Math.hypot(wrapDelta(lens.x, p.x + (q.x - p.x) * k, size), p.y + (q.y - p.y) * k - lens.y, wrapDelta(lens.z, p.z + (q.z - p.z) * k, size)) - radius
            if (off < wood) { wood = off; if (off < .1) wrong.push(`${say}: the lens is in a log after ${f / 20} s`) }
          }
          const middle = at.y + (at.tall ?? 0) / 2, shown = meetThrough(lens, at.x, middle, at.z, aspect, size), high = widest(lens, at, size) / 844
          looks++; least = Math.min(least, high)
          // Both wing tips stay in the picture, and neither comes within a metre of the lens.
          if (at.span) for (const tip of [-at.span / 2, at.span / 2]) {
            const x = at.x + at.hz * tip, z = at.z - at.hx * tip, end = meetThrough(lens, x, middle, z, aspect, size), room = Math.hypot(wrapDelta(lens.x, x, size), middle - lens.y, wrapDelta(lens.z, z, size))
            nearest = Math.min(nearest, room)
            if (!(room > 1 && end.ahead > 0 && end.at > 0 && end.at < 1 && end.up > 0 && end.up < 1)) clipped.push(`${say}, ${f / 20} s: a wing tip at ${end.at.toFixed(2)}, ${end.up.toFixed(2)}, ${room.toFixed(1)} m from the lens`)
          }
          const out = !(shown.ahead > 1.5 && shown.at > .12 && shown.at < .88 && shown.up > .25 && shown.up < .75) || high < MEET_LEAST * .8
          if (out) lost++
          if (pose.under && lens.y > ground.liquidHeightAt(lens.x, lens.z)) { wrong.push(`${say}: the lens came out of the water after ${f / 20} s`); break }
          // The ground or the bed between the lens and the animal.
          const dx = wrapDelta(lens.x, at.x, size), dz = wrapDelta(lens.z, at.z, size)
          if ([.25, .5, .75].some(k => ground.heightAt(lens.x + dx * k, lens.z + dz * k) > lens.y + (middle - lens.y) * k)) hidden++
          if (out && f <= 200) wrong.push(`${say}: out of the picture after ${f / 20} s (${shown.at.toFixed(2)}, ${shown.up.toFixed(2)}, ${(high * 844).toFixed(0)} points)`)
        }
        hold.step(.05, 1, car.x + 4, car.z, true, ask(now + 90, follow))
        if (hold.held || !freed) wrong.push(`${say}: a touch does not give the vehicle back`)
      }
      seen[name] = `${looks} looks, ${lost} out, ${hidden} behind ground, at least ${(least * 844).toFixed(0)} points at the least, ${smallest.toFixed(0)} at first${nearest < Infinity ? `, a wing tip ${nearest.toFixed(1)} m from the lens at the nearest` : ''}${wood < Infinity ? `, a log ${wood.toFixed(1)} m from it` : ''}`
      if (clipped.length) wrong.push(`${clipped.length} looks: ${clipped[0]}`)
      if (lost > looks * .03 || hidden > looks * .03) wrong.push(`${name}: ${seen[name]}`)
    }
    console.info('[meet any] alongside', seen)
    expect(wrong).toEqual([])
  }, 120_000)

  // A Glasswing's wing filled half the picture of the Emberlings, and the elk stood behind a fir (27 December 2026). A flock is a flock:
  // one between the lens and the animal is counted, and is a fault only where it fills the picture from close by or hides the animal.
  it('shows no other animal before the one that is named, nor boughs, by itself or with a friend there', () => {
    const wrong: string[] = [], between: string[] = [], count: Record<string, number[]> = {}
    for (const name of ['emberling', 'elk'] as const) {
      const { fauna, ground, size } = worldOf(MEET[name].planet), times = 12
      for (const aspect of [1.6, 390 / 844]) for (let i = 0; i < times; i++) for (const slot of [0, 1]) {
        const now = T + i * 97, ask = (t: number, who: string = name) => fauna!.whereabouts(who, t), say = `${name}, ${i}, ${aspect.toFixed(1)}, visitor ${slot + 1}`
        const first = meetReply(name, ask, now, ground, aspect, [], 0), start = slot ? meetReply(name, ask, now, ground, aspect, first?.position ? [first.position] : [], 1) : first
        const tally = count[name + (slot ? ' joined' : '')] ??= [0, 0, 0]
        tally[0]++
        if (!start?.position || !start.pose) { wrong.push(`${say}: no lens`); continue }
        const { pose, animal } = start, dx = wrapDelta(pose.x, animal.x, size), dz = wrapDelta(pose.z, animal.z, size), back = Math.hypot(dx, dz)
        const at = ask(now + MEET_LATER, start.follow)!, before = (at.among ?? []).some(one => {
          const px = wrapDelta(pose.x, one.x, size), pz = wrapDelta(pose.z, one.z, size), along = (px * dx + pz * dz) / back
          return along > 0 && along < back - .5 && Math.abs(px * dz - pz * dx) / back < one.wide * .8
        })
        if (before) tally[1]++
        const wings: { x: number; y: number; z: number; tall?: number; wide: number }[] = []
        // Every bird there is, the high ones too, though the lens is told of the low ones only.
        if (name === 'emberling') for (let one = ask(now + MEET_LATER, 'glasswing'); one; one = ask(now + MEET_LATER, `glasswing:${wings.length}`)) wings.push({ ...one, wide: GLASSWING_REACH })
        const seen = wings.map(one => wingBefore(pose, at, one, aspect, size))
        for (const [which, one] of seen.entries()) if (one) {
          const line = `${say}: a Glasswing ${wrapDistance(pose.x, pose.z, wings[which].x, wings[which].z, size).toFixed(1)} m from the lens and ${(wings[which].y - at.y).toFixed(1)} m up, the animal at ${back.toFixed(1)} m, covers ${(one.share * 100).toFixed(0)}% of the width${one.hides ? ' and the whole animal' : ''} (${start.note})`
          between.push(line)
          if (one.close && one.share > .25 || one.hides) wrong.push(line)
        }
        if (before && !seen.some(Boolean)) between.push(`${say}: on the line to it by the map, and flying over the picture or beside it`)
        if (name === 'elk') for (let d = 1; d < back - 2; d += 1) if (ground.clear!(pose.x + dx * d / back, pose.z + dz * d / back, 1.8) === false) { tally[2]++; break }
      }
    }
    console.info('[meet any] lens, neighbour before by the map, boughs before', count, between)
    expect(wrong).toEqual([])
    expect(count.elk[2] + count['elk joined'][2], `elk behind boughs in ${JSON.stringify(count)}`).toBeLessThan(6)
  }, 120_000)

  const FLAT: MeetGround = { heightAt: () => 0, liquidHeightAt: () => -Infinity, lavaAt: () => false, upAt: () => 1 }
  const hare = { x: 0, y: 0, z: 0, hx: 0, hz: 1, tall: .6, keep: 5 }

  // A phone's visitor met three tortoises from behind, because the sun stood there (25 December 2026).
  it('shows the face of an animal, wherever the sun is, and its lit side where the face has one', () => {
    for (const tall of [.6, 1.1]) for (const aspect of [1.6, 390 / 844]) for (let k = 0; k < 24; k++) {
      const round = k * Math.PI / 12, sun = { x: Math.sin(round), z: Math.cos(round) }
      const pose = meetFind({ ...hare, tall }, { ...FLAT, sunAt: () => sun }, aspect)!.pose!, away = Math.hypot(pose.x, pose.z)
      const say = `${tall} m, ${aspect.toFixed(1)}, sun ${k * 15} degrees round from its face`, off = Math.acos(pose.z / away) * 180 / Math.PI
      expect(off, say).toBeLessThan(75)
      if (Math.min(k, 24 - k) <= 8) expect((pose.x * sun.x + pose.z * sun.z) / away, `${say}: from the dark side`).toBeGreaterThan(0)
    }
  })

  // A quick visitor saw a tortoise from behind until it had turned round, because the start was chosen for ten seconds later (25 December 2026).
  it('never shows only the back of an animal that turns round while it may be looked at, however soon its visitor is in', () => {
    // Four seconds for the turn, by either side, with the sun on the side it turns away from.
    for (const aspect of [1.6, 390 / 844]) for (const by of [1, -1]) for (let turnsAt = 0; turnsAt < MEET_LATER + MEET_STAY - 4; turnsAt++) {
      const facing = (t: number) => by * Math.PI * Math.min(1, Math.max(0, (t - T - turnsAt) / 4))
      const ask = (t: number) => ({ ...hare, tall: 1.1, hx: Math.sin(facing(t)), hz: Math.cos(facing(t)) })
      const start = meetReply('hare', ask, T, { ...FLAT, sunAt: () => ({ x: -by, z: 0 }) }, aspect), pose = start?.position && start.pose, say = `${aspect.toFixed(1)}, turns by ${by} after ${turnsAt} s`
      expect(pose, say).toBeDefined()
      for (let second = 0; second <= MEET_LATER + MEET_STAY; second += .5) {
        const { hx, hz } = ask(T + second), off = Math.acos((pose!.x * hx + pose!.z * hz) / Math.hypot(pose!.x, pose!.z)) * 180 / Math.PI
        expect(off, `${say}, at ${second} s`).toBeLessThan(120)
      }
    }
  })

  it('keeps the vehicle out of the lens and its picture wherever a walking animal is met', () => {
    // At a Yeti's walk, each way round: the lens goes with it, from well before the place it was chosen for.
    for (const aspect of [1.6, 390 / 844]) for (let k = 0; k < 8; k++) {
      const hx = Math.sin(k * Math.PI / 4), hz = Math.cos(k * Math.PI / 4), ask = (t: number) => ({ ...hare, tall: 1.8, keep: 8, hx, hz, x: hx * .95 * (t - T), z: hz * .95 * (t - T) })
      const start = meetReply('yeti', ask, T, FLAT, aspect), pose = start?.position && start.pose, plan = ask(T + MEET_LATER), say = `${aspect.toFixed(1)}, ${k * 45} degrees`
      expect(pose, say).toBeDefined()
      for (const later of [0, 3, 6, MEET_LATER, MEET_LATER + MEET_STAY]) {
        const at = ask(T + later), lens = { ...pose!, x: pose!.x + at.x - plan.x, z: pose!.z + at.z - plan.z }, { x, y, z } = start!.position!
        expect(Math.hypot(lens.x - x, lens.z - z), `${say}, ${later} s: the lens is in the vehicle`).toBeGreaterThan(LINK_POSE_HULL)
        const middle = meetThrough(lens, x, y + 1, z, aspect)
        expect(middle.ahead > .1 && middle.at > 0 && middle.at < 1, `${say}, ${later} s: the vehicle is in the picture`).toBe(false)
      }
    }
  })

  it('has the whole of a long animal in the picture, on a phone as well', () => {
    // A seal on the ice: lower than a bear, and three times as long as it is high.
    for (const aspect of [1.6, 390 / 844]) for (let k = 0; k < 24; k++) {
      const round = k * Math.PI / 12, seal = { ...hare, tall: .8, long: 2.7 }, pose = meetFind(seal, { ...FLAT, sunAt: () => ({ x: Math.sin(round), z: Math.cos(round) }) }, aspect)!.pose!
      for (const end of [-1, 1]) {
        const { at } = meetThrough(pose, seal.hx * end * seal.long / 2, .3, seal.hz * end * seal.long / 2, aspect)
        expect(at, `${aspect.toFixed(1)}, sun at ${k * 15}: an end of it is cut off`).toBeGreaterThan(.01)
        expect(at, `${aspect.toFixed(1)}, sun at ${k * 15}: an end of it is cut off`).toBeLessThan(.99)
      }
    }
  })
  it('shows both gardeners of the Waft from the way in to their garden, with the vehicle behind the lens', () => {
    const { fauna, ground, size } = worldOf('swamp')
    for (const aspect of [1.6, 390 / 844, 844 / 390]) for (let i = 0; i < 6; i++) {
      const now = T + i * 11, ask = (t: number) => fauna!.whereabouts('waft', t), start = meetReply('waft', ask, now, ground, aspect), say = `${aspect.toFixed(1)}, ${i}`
      const view = ask(now)!.about!().view!, pose = start?.position && start.pose, follow = start?.position && start.follow
      expect(pose, `${say}: no picture of them`).toBeDefined()
      expect(wrapDistance(start!.position!.x, start!.position!.z, view.entry.x, view.entry.z, size), `${say}: not where the way in begins`).toBeLessThan(.01)
      expect(follow, `${say}: the lens would go after one of them`).toBeUndefined()
      for (let later = 0; later <= MEET_LATER + MEET_STAY; later++) {
        const one = ask(now + later)!
        for (const at of [one, one.herd![0]]) {
          const shown = meetThrough(pose!, at.x, view.aim.y, at.z, aspect, size)
          expect(shown.ahead > 1 && shown.at > .02 && shown.at < .98 && shown.up > .335 && shown.up < .7, `${say}, ${later} s: a gardener is out of the picture`).toBe(true)
        }
      }
      const { x, y, z } = start!.position!, car = meetThrough(pose!, x, y + 1, z, aspect, size)
      expect(car.ahead > .1 && car.at > 0 && car.at < 1, `${say}: the vehicle is in the picture`).toBe(false)
    }
  }, 60_000)

  // A friend who joined somebody at the tortoises of the public Fire was seated with the car against an araucaria: the links asked
  // for forest trees and rocks, and not for what the living worlds plant (25 December 2026).
  it('starts nobody against a trunk or any other solid plant, nor puts the lens in one', () => {
    const times = LONG_SWEEPS ? [0, 190, 380] : [0, 190]
    for (const planet of new Set(MEET_ANIMALS.map(name => MEET[name].planet))) {
      const { fauna, ground, size, solids, camp, open } = worldOf(planet)
      for (const name of MEET_ANIMALS) if (MEET[name].planet === planet) for (const later of times) for (const aspect of [1.6, 390 / 844]) {
        const others: { x: number; y: number; z: number }[] = []
        // The first visitor and two friends, each with the others there.
        for (let friend = 0; friend < 3; friend++) {
          const start = meetReply(name, (t, who = name) => fauna?.whereabouts?.(who, t), T + later, ground, aspect, others), say = `${name}, ${later} s, ${aspect.toFixed(1)}, visitor ${friend + 1}`
          if (!start?.position) break
          const { x, y, z } = start.position, pose = start.pose, park = [{ x, z }, ...friend ? [] : start.beside ?? []]
          for (const p of solids) {
            // Those who come after the first are also let park at the places beside it.
            for (const [i, car] of park.entries()) expect(wrapDistance(p.x, p.z, car.x, car.z, size) - p.wide, `${say}, place ${i}: a ${p.kind} at the car`).toBeGreaterThanOrEqual(MEET_BERTH)
            if (!pose) continue
            const px = wrapDelta(pose.x, p.x, size), pz = wrapDelta(pose.z, p.z, size)
            expect(Math.hypot(px, pz), `${say}: the lens is in a ${p.kind}`).toBeGreaterThan(p.wide)
            // Nor one across the middle of the picture. An animal may stand right at a plant, or beyond the edge of its leaves.
            const dx = wrapDelta(pose.x, start.animal.x, size), dz = wrapDelta(pose.z, start.animal.z, size), long = Math.hypot(dx, dz), along = (px * dx + pz * dz) / long
            expect(along > 0 && along < long - p.wide - 1.5 && Math.abs(px * dz - pz * dx) / long < p.wide, `${say}: a ${p.kind} before the animal`).toBe(false)
          }
          for (const car of park) expect(open(car.x, car.z, MEET_BERTH), `${say}: a tree, a plate or the Yeti camp at the car`).toBe(true)
          others.push({ x, y, z })
        }
        expect(others.length, `${name}, ${later} s: no start at all`).toBeGreaterThan(0)
      }
      if (planet === 'volcanic' || planet === 'swamp' || planet === 'ice') expect(solids.length, `${planet} has no solid plants: this asks nothing`).toBeGreaterThan(50)
      if (planet === 'ice') expect(camp.length, 'the Yeti camp is not solid: this asks nothing').toBeGreaterThan(10)
    }
  }, 120_000)

  // The camp's furniture is solid (#1087). By day the family is out walking, so this asks at the hour a link opens its world at.
  // Both were true alone: plants set out late move a start (#1065), and those who arrive together are told apart by their slot (#1274).
  // Lost together, twelve friends would land on one spot as their covers lift, or against a tree.
  it('keeps twelve who open one link together apart and off the plants, once more as their covers lift', () => {
    const hour = sunTimeOfDay.value, epoch = sunDayEpoch.value
    try {
      for (const [name, at, times] of [['yeti', undefined, 1], ['tortoise', 10, 6]] as const) {
        const planet = MEET[name].planet, { fauna, ground, size, open } = worldOf(planet)
        const late = new AstraFloraPhysics(bodies, size)
        try {
          const home = fauna!.whereabouts(name, T)!
          sunTimeOfDay.value = planetHourFor(home.x, size, at ?? home.about!().hour!, T); sunDayEpoch.value = T
          for (let i = 0; i < times; i++) {
            const now = T + i * 97
            // Before the plants of this world are set out, and after.
            let set = false
            const terrain = { size, wrapSize: size, meetStart: (animal: string, aspect?: number, others?: LinkWorld['others'], slot?: number) =>
              meetReply(animal, (t, who = animal) => fauna!.whereabouts(who, t), now, set ? ground : { ...ground, clear: open }, aspect, others, slot) }
            const ask = (slot: number, others: { x: number; y: number; z: number }[], lifting: boolean): LinkWorld => ({ terrain, opens: false, setHour() {}, aspect: 1.6, planet, others, slot, lifting })
            const links = Array.from({ length: 12 }, () => readLinkStart(new URLSearchParams(`planet=${planet}&meet=${name}`), () => {}, false, () => 0))
            const first = links.map((link, slot) => link.take(ask(slot, [], false))!.position)
            const blocked = (p: { x: number; z: number }) => !ground.clear!(p.x, p.z, 2.6)
            // A soil change can leave every provisional spot clear. On the last Fire visit,
            // register a solid trunk at a friend's spot after the links choose their starts.
            if (name === 'tortoise' && i === times - 1) {
              const friend = first[1]
              late.setSites(size, [{ ...friend, radius: 0.5, height: 4 }], [])
              expect(blocked(friend), 'the late trunk must obstruct the provisional start').toBe(true)
            }
            set = true
            const good = (places: { x: number; y: number; z: number }[], how: string) => places.forEach((p, a) => {
              expect(blocked(p), `${name} ${i}, ${how}: visitor ${a} stands at something solid`).toBe(false)
              places.forEach((q, b) => { if (b > a) expect(wrapDistance(p.x, p.z, q.x, q.z, size), `${name} ${i}, ${how}: visitors ${a} and ${b}`).toBeGreaterThan(6.9) })
            })
            good(links.map((link, slot) => link.again(ask(slot, [], true))?.position ?? first[slot]), 'before anybody is heard from')
            // One cover after another, each with word of where everybody else is by then.
            const places = [...first]
            links.forEach((link, slot) => { places[slot] = link.again(ask(slot, places.filter((_, other) => other !== slot), true))?.position ?? places[slot] })
            good(places, 'one after another')
          }
        } finally { late.dispose() }
      }
    } finally { sunTimeOfDay.value = hour; sunDayEpoch.value = epoch }
  }, 120_000)

  // Twelve who opened one link in the same second and had all heard of each other looked once more as their covers lifted, and all
  // twelve were given one place. So were two who had heard of a third and not of each other (25 December 2026, #1274).
  // Keep each link's moment and screen order stable when another animal enters or leaves the registry.
  // The two Elk cases straddle the removal of Dust Skimmers, which exposed three missing views.
  const visits = MEET_ANIMALS.flatMap(name => {
    const moments = new Set(name === 'elk' ? [0, 1] : [])
    moments.add(hashString(name) % 6)
    return [...moments].map(i => [name, 10, i] as const)
  })
  const moved = { lost: 0, asked: 0 }
  it.each([...new Set(MEET_ANIMALS.map(name => MEET[name].planet))])('gives no two who open one link within a second the same place, whoever has heard of whom, on %s', planet => {
    const hour = sunTimeOfDay.value, epoch = sunDayEpoch.value, wrong: string[] = []
    // Wide screens and phones, turn about.
    const shapes = [1.6, 390 / 844]
    try {
      const { fauna, ground, size } = worldOf(planet)
      for (const [name, at, i] of [['yeti', undefined, 0], ...visits] as const) {
        if (MEET[name].planet !== planet) continue
        const ask = (t: number, who: string = name) => fauna!.whereabouts(who, t)
        sunTimeOfDay.value = planetHourFor(ask(T)!.x, size, at ?? ask(T)!.about!().hour!, T); sunDayEpoch.value = T
        const now = T + i * 97, say = `${name} at ${at}, ${i}`
        const start = (slot: number, others: Car[], mine?: Car, later = slot * .08) => {
          const one = meetReply(name, ask, now + later, ground, shapes[(slot + i) % 2], others, slot, mine)
          if (!one?.position) wrong.push(`${say}: nowhere for visitor ${slot}`)
          return one?.position ? { x: one.position.x, y: one.position.y, z: one.position.z, pose: one.pose, animal: one.animal, note: one.note } : undefined
        }
        /** The nearest of the family to a place as the covers lift, for the message. */
        const near = (from: { x: number; z: number }) => { const at = ask(now + 11)!; return `family ${[at, ...at.herd ?? []].map(one => wrapDistance(one.x, one.z, from.x, from.z, size).toFixed(1)).sort((p, q) => +p - +q).slice(0, 3).join(', ')} m off` }
        const apart = (cars: (Car | undefined)[], how: string) => cars.forEach((p, a) => {
          if (p && !ground.clear!(p.x, p.z, 2.6)) wrong.push(`${say}, ${how}: visitor ${a} at something solid`)
          cars.forEach((q, b) => { if (p && q && b > a && wrapDistance(p.x, p.z, q.x, q.z, size) < 6.9) wrong.push(`${say}, ${how}: visitors ${a} and ${b} are ${wrapDistance(p.x, p.z, q.x, q.z, size).toFixed(1)} m apart`) })
        })
        const slotCount = LONG_SWEEPS ? 12 : 6
        const slots = Array.from({ length: slotCount }, (_, slot) => slot), cars = slots.map(slot => start(slot, []))
        apart(cars, 'nobody heard from')
        // Nor is the animal's picture the price of it.
        const blind = cars[0]?.pose ? cars.filter(car => car && !car.pose).length : 0
        if (name === 'elk') cars.forEach((car, slot) => { if (!car?.pose) wrong.push(`${say}: no picture for visitor ${slot}`) })
        if (blind > (LONG_SWEEPS ? 2 : 1)) wrong.push(`${say}: ${blind} of ${slotCount} without the picture the first one has`)
        const there = (but: number) => cars.filter((car, other): car is NonNullable<typeof car> => !!car && other !== but)
        // Eleven seconds on every cover lifts in one instant, with word of where everybody is.
        const again = slots.map(slot => start(slot, there(slot), cars[slot], 11))
        apart(again, 'all heard from, all at once')
        for (const [slot, car] of again.entries()) {
          const from = cars[slot], far = car && from ? wrapDistance(car.x, car.z, from.x, from.z, size) : 0
          // One the family is about to walk over is no longer clear.
          const trodden = from ? Math.min(...Array.from({ length: 22 }, (_, t) => ask(now + 11 + t)!).flatMap(at => [at, ...at.herd ?? []]).map(one => wrapDistance(one.x, one.z, from.x, from.z, size))) : 0
          // Nor is a place kept from where it is out of sight by now: under the cover they go to one with a picture.
          const unseen = /out of sight/.test(car?.note ?? '') && !!car?.pose
          // A visitor with no picture can also be brought closer while the cover is still up (#542).
          const nearer = !!car && !!from && !from.pose && wrapDistance(car.x, car.z, car.animal.x, car.animal.z, size) < wrapDistance(from.x, from.z, car.animal.x, car.animal.z, size)
          moved.asked++
          if (far > .5 && (unseen || nearer)) moved.lost++
          if (far > .5 && trodden >= 3.4 && !unseen && !nearer) wrong.push(`${say}: visitor ${slot} went ${far.toFixed(1)} m from a place that was still clear, ${wrapDistance(from!.x, from!.z, car!.animal.x, car!.animal.z, size).toFixed(1)} m from the animal, ${from!.pose ? 'with' : 'without'} a picture, to ${car!.pose ? 'one' : 'none'}; ${near(from!)}, ${trodden.toFixed(1)} m soon`)
        }
        if (!cars[0]) continue
        // Two who know of the first one, and not of each other.
        const pairs = LONG_SWEEPS ? [[1, 2], [3, 7], [4, 11]] : [[1, 2], [3, 5]]
        for (const [a, b] of pairs) apart([cars[0], start(a, [cars[0]]), start(b, [cars[0]])], `slots ${a} and ${b} know of the first only`)
        // Two whose cars were set down on one spot after all: they do not choose the next one together either.
        const spot = cars[Math.min(5, slotCount - 1)] ?? cars[0], met = (LONG_SWEEPS ? [5, 6] : [4, 5]).map(slot => start(slot, [spot], spot, 11))
        if (at === 10) apart(met, 'both on one spot')
      }
      expect(wrong.slice(0, 30), `${wrong.length} faults`).toEqual([])
    } finally { sunTimeOfDay.value = hour; sunDayEpoch.value = epoch }
  }, 120_000)

  it('moves hardly anybody for a better picture as their cover lifts', () => {
    console.info('[meet any] moved as the cover lifts, for a picture or a nearer place', moved)
    expect(moved.lost, `of ${moved.asked} moved for a picture or a nearer place`).toBeLessThan(moved.asked / 20)
  })

  // A friend's car came down before the goat of the one who was there first, and within five metres of their lens (#820, 25 December 2026).
  it('puts nobody before the animal of somebody who opened the link first, nor at their lens', () => {
    const wrong: string[] = []
    for (const planet of new Set(MEET_ANIMALS.map(name => MEET[name].planet))) {
      const { fauna, ground, size } = worldOf(planet)
      for (const name of MEET_ANIMALS) if (MEET[name].planet === planet) for (const [later, shape] of [[0, 1.6], [190, 390 / 844]]) {
        const ask = (t: number, who: string = name) => fauna!.whereabouts(who, t), first = meetReply(name, ask, T + later, ground, shape, [], 0)
        if (!first?.position || !first.pose) continue
        const { pose, position, animal } = first, back = wrapDistance(pose.x, pose.z, animal.x, animal.z, size), cars: Car[] = [position]
        const maxSlot = LONG_SWEEPS ? 6 : 4
        for (let slot = 1; slot < maxSlot; slot++) {
          const car = meetReply(name, ask, T + later, ground, slot % 2 ? 1.6 : 390 / 844, cars, slot)?.position
          if (!car) continue
          const shows = meetThrough(pose, car.x, car.y + 1, car.z, shape, size), off = wrapDistance(pose.x, pose.z, car.x, car.z, size)
          if (off < CROWD_LENS || shows.ahead > .1 && shows.at > 0 && shows.at < 1 && off < back) wrong.push(`${name}, ${later} s, ${shape.toFixed(1)}: visitor ${slot} is ${off.toFixed(1)} m from the first one's lens, the animal ${back.toFixed(1)}`)
          cars.push(car)
        }
      }
    }
    expect(wrong).toEqual([])
  }, 120_000)

  it('parks everybody who comes to the Yetis at their fire clear of the hearth, the sleds and the shelter', () => {
    const { fauna, ground, size, camp, open } = worldOf('ice'), hour = sunTimeOfDay.value, epoch = sunDayEpoch.value
    try {
      const ask = (t: number, who = 'yeti') => fauna!.whereabouts(who, t), first = meetReply('yeti', ask, T, ground)
      expect(camp.length, 'the camp is not solid: this asks nothing').toBeGreaterThan(10)
      sunTimeOfDay.value = planetHourFor(first!.home, size, first!.hour!); sunDayEpoch.value = T
      for (const aspect of [1.6, 390 / 844]) {
        const others: { x: number; y: number; z: number }[] = []
        for (let friend = 0; friend < 4; friend++) {
          const start = meetReply('yeti', ask, T, ground, aspect, others), say = `${aspect.toFixed(1)}, visitor ${friend + 1}`
          const car = start?.position, pose = start?.position && start.pose, beside = !friend && start?.position ? start.beside ?? [] : []
          expect(car, `${say}: no start at the fire`).toBeDefined()
          for (const at of [car!, ...beside]) expect(open(at.x, at.z, MEET_BERTH), `${say}: in the camp's furniture`).toBe(true)
          // They come from well back and behind their own vehicle since #1275. A lens of the link's own, where there is one, stands clear too.
          if (pose) expect(open(pose.x, pose.z, .3), `${say}: the lens is in the camp's furniture`).toBe(true)
          others.push(car!)
        }
      }
    } finally { sunTimeOfDay.value = hour; sunDayEpoch.value = epoch }
  }, 60_000)

  // Nine of 64 capybara starts showed a back, each because a second one stood before the face (25 December 2026).
  it('meets the neighbour that stands before the face of the one asked for, and else the one asked for', () => {
    const round = [-60, 0, 60].map(degrees => ({ x: 1.6 * Math.sin(degrees * Math.PI / 180), z: 1.6 * Math.cos(degrees * Math.PI / 180) }))
    const herd = [{ x: 0, z: 0 }, ...round], one = (i: number) => ({ ...hare, tall: .76, ...herd[i], herd: herd.filter((_, k) => k !== i) })
    for (const aspect of [1.6, 390 / 844]) {
      const off = (pose: { x: number; z: number }, at: { x: number; z: number }) => Math.acos((pose.z - at.z) / Math.hypot(pose.x - at.x, pose.z - at.z)) * 180 / Math.PI
      const start = meetReply('hare', (_t, name = 'hare') => { const which = memberOf(name, 'hare'); return which === undefined ? undefined : one(which) }, T, FLAT, aspect)
      const pose = start?.position && start.pose, met = start?.position && memberOf(start.follow!, 'hare')
      expect(met, `${aspect.toFixed(1)}: the one behind its neighbours is met`).toBeGreaterThan(0)
      expect(off(pose!, herd[met!]), `${aspect.toFixed(1)}: the back of the neighbour`).toBeLessThan(100)
      // Neighbours that answer to no name leave the start with the one asked for.
      const alone = meetReply('hare', (_t, name = 'hare') => name === 'hare' ? one(0) : undefined, T, FLAT, aspect)
      expect(alone?.position && alone.follow).toBe('hare')
    }
  })

  it('knows every neighbour of a herd by the place its herd gives', () => {
    for (const [planet, names] of BY_PLANET) {
      const { fauna } = worldOf(planet)
      for (const name of names) {
        const first = fauna!.whereabouts(name, T)!
        for (const [i, place] of (first.herd ?? []).entries()) {
          // The tern who sits by the boobies: visitors keep clear of it, and never meet it in their place.
          if (name === 'booby' && !i) continue
          const at = fauna!.whereabouts(`${name}:${i + 1}`, T)
          expect(at && Math.hypot(at.x - place.x, at.z - place.z), `${name}, neighbour ${i + 1}`).toBeLessThan(.01)
        }
      }
    }
  }, 120_000)

  it('parks a visitor near enough for the Chime to answer, and pictures it singing, friends too', () => {
    const { fauna, ground, size, plates } = worldOf('volcanic')
    for (const aspect of [1.6, 390 / 844]) for (let i = 0; i < 6; i++) {
      const now = T + i * 5, ask = (t: number) => fauna!.whereabouts('chime', t), at = ask(now)!, start = meetReply('chime', ask, now, ground, aspect), say = `${aspect.toFixed(1)}, ${i}`
      expect(start?.position && start.pose, `${say}: no picture of it`).toBeDefined()
      const away = wrapDistance(start!.position!.x, start!.position!.z, at.x, at.z, size)
      expect(away, `${say}: too near for it to sing`).toBeGreaterThan(VISIT_NEAR)
      expect(away, `${say}: out of its hearing`).toBeLessThan(VISIT_FAR)
      const pose = start?.position && start.pose, dx = wrapDelta(at.x, pose!.x, size), dz = wrapDelta(at.z, pose!.z, size)
      expect((dx * at.hx + dz * at.hz) / Math.hypot(dx, dz), `${say}: its back is to the lens`).toBeGreaterThan(Math.cos(100 * Math.PI / 180))
      const angle = Math.atan2(at.hx * dz - at.hz * dx, at.hx * dx + at.hz * dz)
      expect(at.aside?.some(a => Math.abs(a - angle) < 1e-6) || Math.abs(angle) <= Math.PI / 3, `${say}: its face is turned away`).toBe(true)
      const car = start!.position!
      expect(wrapDistance(car.x, car.z, pose!.x, pose!.z, size), `${say}: arrival beam at the lens`).toBeGreaterThanOrEqual(5)
      // In a head-on view the whole row lay behind the singer.
      const singer = meetThrough(pose!, at.x, at.y + 1, at.z, aspect, size)
      const word = plates.filter(p => wrapDistance(p.x, p.z, at.x, at.z, size) < 4)
      expect(word.some(p => {
        const plate = meetThrough(pose!, p.x, at.y + 1, p.z, aspect, size)
        return plate.ahead > 0 && plate.at > 0 && plate.at < 1 && Math.abs(plate.at - singer.at) > .5 / (2 * singer.ahead * MEET_LENS * aspect)
      }), `${say}: the nearest sign is hidden`).toBe(true)
      // A friend who opens the same link was let park where it does not answer them.
      for (const shape of [1.6, 390 / 844]) {
        const friend = meetReply('chime', ask, now + 60, ground, shape, [car]), who = `${say}, a friend at ${shape.toFixed(1)}`, by = ask(now + 60)!
        expect(friend?.position && friend.pose, `${who}: no picture of it`).toBeDefined()
        const { x, z } = friend!.position!
        // Nor with so many there that no place in its hearing is free.
        const ring = Array.from({ length: 12 }, (_, k) => ({ x: by.x + 12 * Math.cos(k * Math.PI / 6), y: by.y, z: by.z + 12 * Math.sin(k * Math.PI / 6) }))
        expect(meetReply('chime', ask, now + 60, ground, shape, ring)?.position, `${who}: sent where it keeps silent`).toBeUndefined()
        expect(by.within, 'it answers only near').toBeLessThan(VISIT_FAR)
        expect(wrapDistance(x, z, by.x, by.z, size), `${who}: out of its hearing`).toBeLessThanOrEqual(by.within!)
        expect(wrapDistance(x, z, car.x, car.z, size), `${who}: on the first one's place`).toBeGreaterThan(6.5)
      }
    }
    // Friends with a number of their own were all sent to where it is seen singing and never answers them (25 December 2026). They ask
    // at one moment, some before the plants stand and some after.
    const at = fauna!.whereabouts('chime', T)!, bare = { ...ground, clear: undefined }
    const cars = [ground, bare].map(land => Array.from({ length: 12 }, (_, slot) => meetReply('chime', t => fauna!.whereabouts('chime', t), T, land, slot % 2 ? 390 / 844 : 1.6, [], slot)))
    for (const [early, all] of cars.entries()) for (const [slot, one] of all.entries()) {
      const say = `number ${slot}, ${early ? 'before' : 'after'} the plants`
      expect(one?.position, say).toBeDefined()
      if (slot < 7) {
        expect(wrapDistance(one!.position!.x, one!.position!.z, at.x, at.z, size), `${say}: out of its hearing`).toBeLessThanOrEqual(at.within!)
        expect(one!.position && one!.pose, `${say}: no picture of it`).toBeDefined()
      }
      for (const [slot2, two] of [...cars[0].entries(), ...cars[1].entries()]) if (slot2 !== slot) expect(wrapDistance(one!.position!.x, one!.position!.z, two!.position!.x, two!.position!.z, size), `${say} and number ${slot2}`).toBeGreaterThan(6.9)
    }
  }, 60_000)

  // A link is shared. The second to open it had the first one's vehicle, and the beam it arrives in, before the lens (25 December 2026).
  it('gives the second and the third to open a link a place and a picture clear of the others, on phones and desktops', () => {
    for (const walks of [false, true]) for (const [first, second, third] of [[1.6, 390 / 844, 1.6], [390 / 844, 1.6, 390 / 844], [1.6, 1.6, 1.6], [390 / 844, 390 / 844, 390 / 844]]) {
      const ask = (t: number) => ({ ...hare, tall: 1.8, keep: 8, x: walks ? .95 * (t - T) : 0 }), cars: { x: number; y: number; z: number }[] = [], theirs: { pose: MeetPose; aspect: number }[] = []
      for (const [i, aspect] of [first, second, third].entries()) {
        const start = meetReply('yeti', ask, T, FLAT, aspect, cars), pose = start?.position && start.pose, say = `${walks ? 'walking' : 'standing'}, ${[first, second, third].map(a => a.toFixed(1)).join(' ')}, visitor ${i + 1}`
        expect(pose, `${say}: no lens`).toBeDefined()
        const { x, y, z } = start!.position!, shows = (lens: MeetPose, at: { x: number; y: number; z: number }, shape: number) => { const s = meetThrough(lens, at.x, at.y + 1, at.z, shape); return s.ahead > .1 && s.at > 0 && s.at < 1 }
        for (const car of cars) {
          expect(Math.hypot(car.x - x, car.z - z), `${say}: put at another's vehicle`).toBeGreaterThanOrEqual(7)
          expect(Math.hypot(car.x - pose!.x, car.z - pose!.z), `${say}: the lens is at another's vehicle`).toBeGreaterThanOrEqual(CROWD_LENS)
          // For the second one it is nowhere in the picture of an animal that stands. A third may see one behind the animal, never before it.
          const nearer = Math.hypot(car.x - pose!.x, car.z - pose!.z) < Math.hypot(start!.animal.x - pose!.x, start!.animal.z - pose!.z)
          expect(shows(pose!, car, aspect) && (nearer || i === 1 && !walks), `${say}: another's vehicle is in the picture`).toBe(false)
        }
        // Nor does it come down in the picture of somebody who is looking already.
        for (const one of theirs) expect(shows(one.pose, { x, y, z }, one.aspect) && Math.hypot(one.pose.x - x, one.pose.z - z) < Math.hypot(one.pose.x - start!.animal.x, one.pose.z - start!.animal.z), `${say}: put before another's animal`).toBe(false)
        cars.push({ x, y, z }); theirs.push({ pose: pose!, aspect })
      }
    }
  })

  // The lens beside one goat of four had the others out of a phone's picture (#820, 25 December 2026).
  it('steps back for the company of one that is met as a family, and never so far that it is a speck', () => {
    const places = [[0, 0], [2.4, .6], [-1.8, 2.6], [3.4, -2.4]]
    for (const aspect of [1.6, 390 / 844]) for (const pace of [0, .8]) for (let k = 0; k < 8; k++) {
      const hx = Math.sin(k * Math.PI / 4), hz = Math.cos(k * Math.PI / 4), say = `${aspect.toFixed(1)}, ${k * 45} degrees, ${pace} m/s`
      const at = (i: number, t: number) => ({ x: places[i][0] + hx * pace * (t - T), y: 0, z: places[i][1] + hz * pace * (t - T), hx, hz, tall: 1.1 })
      const start = meetReply('goat', t => ({ ...at(0, t), company: 1, herd: [1, 2, 3].map(i => at(i, t)) }), T, FLAT, aspect), pose = start?.position && start.pose
      expect(pose, `${say}: no lens`).toBeDefined()
      for (let later = 0; later <= MEET_LATER + MEET_STAY; later += 3) {
        const by = pace * (later - MEET_LATER), lens = { ...pose!, x: pose!.x + hx * by, z: pose!.z + hz * by }
        const whole = places.filter((_, i) => [-.7, .7].every(end => {
          const one = at(i, T + later), { at: across, up, ahead } = meetThrough(lens, one.x + hx * end, 0, one.z + hz * end, aspect)
          return ahead > .1 && across > 0 && across < 1 && up > 0
        }))
        expect(whole.length, `${say}, ${later} s: alone in the picture`).toBeGreaterThan(1)
        const one = at(0, T + later), feet = meetThrough(lens, one.x, 0, one.z, aspect)
        expect(1.1 / (2 * MEET_LENS * feet.ahead), `${say}: a speck`).toBeGreaterThan(MEET_LEAST * .9)
      }
    }
  })

  // One nanny on a narrow shelf had no room for a vehicle beside her, and her visitors saw a speck past their own (#820).
  it('meets another in place of one that has no room beside it, and the same one as a friend who is there already', () => {
    const x = [0, 300, 600], ground: MeetGround = { ...FLAT, upAt: (at, z) => Math.hypot(at, z) < 70 ? .5 : 1 }
    const ask = (instead?: string[]) => (_t: number, name = 'goat') => { const i = ['goat', 'goat:4', 'goat:8'].indexOf(name); return i < 0 ? undefined : { ...hare, tall: 1.1, x: x[i], lives: { x: x[i], z: 0 }, instead, about: () => ({ home: x[i], way: [] }) } }
    for (const aspect of [1.6, 390 / 844]) {
      const met = (others: { x: number; y: number; z: number }[], instead?: string[]) => { const start = meetReply('goat', ask(instead), T, ground, aspect, others); return start?.position ? { follow: start.follow, home: start.home, x: start.animal.x } : undefined }
      expect(met([], ['goat:4', 'goat:8'])).toEqual({ follow: 'goat:4', home: 300, x: 300 })
      expect(met([{ x: 612, y: 0, z: 8 }], ['goat:4', 'goat:8']), 'apart from the friend').toEqual({ follow: 'goat:8', home: 600, x: 600 })
      expect(met([]), 'one that names nobody is met where it is').toEqual({ follow: undefined, home: 0, x: 0 })
    }
  })

  // The rules for a friend and for a family met as one were made apart, and change the same search (#820, #1065).
  it('gives a friend at a family link the family whole, with no car in the picture', () => {
    const places = [[0, 0], [.5, 2.2], [2.6, .8], [-2.4, -1.2]], names = ['goat', 'goat:1', 'goat:2', 'goat:3'], tall = [1.1, .7, 1.1, 1.05]
    let whole = 0, friends = 0
    for (const aspect of [1.6, 390 / 844]) for (const shape of [1.6, 390 / 844]) for (const pace of [0, .5]) for (let k = 0; k < 8; k++) {
      const hx = Math.sin(k * Math.PI / 4), hz = Math.cos(k * Math.PI / 4), say = `${aspect.toFixed(1)} after ${shape.toFixed(1)}, ${k * 45} degrees, ${pace} m/s`
      const at = (i: number, t: number) => ({ x: places[i][0] * hz + places[i][1] * hx + hx * pace * (t - T), y: 0, z: places[i][1] * hz - places[i][0] * hx + hz * pace * (t - T), hx, hz, tall: tall[i] })
      // The kid, `goat:1`, stands before the nanny's face, which is where a neighbour is met in her stead.
      const ask = (t: number, name = 'goat') => { const i = names.indexOf(name); return i < 0 ? undefined : { ...at(i, t), keep: 8, company: 1, lives: { x: 0, z: 0 }, instead: ['goat:2', 'goat:3'], herd: [0, 1, 2, 3].filter(j => j !== i).map(j => at(j, t)) } }
      const first = meetReply('goat', ask, T, FLAT, shape), car = first!.position!, start = meetReply('goat', ask, T, FLAT, aspect, [car]), pose = start?.position && start.pose
      expect(pose, `${say}: no picture`).toBeDefined()
      for (const one of [first, start]) expect(['goat', 'goat:2', 'goat:3'], `${say}: the kid alone`).toContain(one?.position && one.follow)
      expect(Math.hypot(start!.position!.x - car.x, start!.position!.z - car.z), `${say}: at the first one's vehicle`).toBeGreaterThan(6.5)
      const met = names.indexOf((start as { follow: string }).follow)
      for (let later = 0; later <= MEET_LATER + MEET_STAY; later += 2) {
        const by = pace * (later - MEET_LATER), lens = { ...pose!, x: pose!.x + hx * by, z: pose!.z + hz * by }
        for (const [hull, whose] of [[car, "the friend's"], [start!.position!, 'their own']] as const) {
          // None as the visit opens. A family that walks on may pass one behind it later, and never one before it.
          const shows = meetThrough(lens, hull.x, hull.y + 1, hull.z, aspect), of = at(met, T + later), nearer = Math.hypot(hull.x - lens.x, hull.z - lens.z) < Math.hypot(of.x - lens.x, of.z - lens.z)
          expect(shows.ahead > .1 && shows.at > 0 && shows.at < 1 && (nearer || later <= MEET_LATER), `${say}, ${later} s: ${whose} vehicle in the picture`).toBe(false)
        }
      }
      friends++
      const seen = names.filter((_, i) => { const one = at(i, T + MEET_LATER), feet = meetThrough(pose!, one.x, 0, one.z, aspect); return feet.ahead > .1 && feet.at > 0 && feet.at < 1 })
      if (seen.length > 1) whole++
    }
    expect(whole, 'friends with one goat by itself in the picture').toBe(friends)
  })

  // Joined with the rule for a neighbour before the face, a goat link could have opened on the kid (25 December 2026).
  it('leaves a kid that stands before the face of its nanny out of the choice, for the first visitor and for a friend', () => {
    // As close round her as the capybaras whose neighbour is met instead: the first of the three is the kid.
    const round = [-60, 0, 60].map(degrees => ({ x: 1.6 * Math.sin(degrees * Math.PI / 180), z: 1.6 * Math.cos(degrees * Math.PI / 180) }))
    const herd = [{ x: 0, z: 0 }, ...round], names = ['goat', 'goat:1', 'goat:2', 'goat:3']
    const ask = (instead?: string[]) => (_t: number, name = 'goat') => { const i = names.indexOf(name); return i < 0 ? undefined : { ...hare, tall: .76, ...herd[i], lives: { x: 0, z: 0 }, instead, herd: herd.filter((_, k) => k !== i) } }
    for (const aspect of [1.6, 390 / 844]) {
      const met = (instead: string[] | undefined, others: { x: number; y: number; z: number }[]) => { const start = meetReply('goat', ask(instead), T, FLAT, aspect, others); return start?.position && start.follow }
      expect(met(undefined, []), 'the rule for a herd that names nobody takes it: else this test asks nothing').toBe('goat:1')
      const car = meetReply('goat', ask(['goat:2', 'goat:3']), T, FLAT, aspect)!.position!
      for (const others of [[], [car], [car, { x: 0, y: 0, z: 9 }]]) for (const instead of [['goat:2', 'goat:3'], []]) {
        expect(met(instead, others), `${aspect.toFixed(1)}, ${others.length} there, ${instead.length} named`).not.toBe('goat:1')
      }
    }
  })

  // On a narrow ledge three in ten friends with one link were sent to another family, up to a mountain away (#820).
  it('parks a friend in a row with the first where no other place has a view, and sends them elsewhere only where no car fits', () => {
    const x = [0, 400], tall = 1.1
    for (const aspect of [1.6, 390 / 844]) for (const off of [0, 3.7, 11.3]) {
      const fits = new Set<boolean>()
      // A shelf before the animals, wide enough for one car and cut off behind the first; the ground falls away beside it.
      for (const deep of [11, 14, 17, 20, 23]) {
        const ground: MeetGround = { ...FLAT, upAt: (at, z) => Math.hypot(at, z - off) > 100 || Math.abs(at) < 2 && z - off > -6 && z - off < deep ? 1 : .5 }
        const ask = (_t: number, name = 'goat') => { const i = ['goat', 'goat:4'].indexOf(name); return i < 0 ? undefined : { ...hare, z: off, keep: 8, tall, x: x[i], lives: { x: x[i], z: off }, instead: ['goat:4'], about: () => ({ home: x[i], way: [] }) } }
        const first = meetReply('goat', ask, T, ground, aspect), say = `${deep} m deep at ${off}, ${aspect.toFixed(1)}`
        if (!first?.position || first.follow !== 'goat') continue
        const { x: ax, y, z: az } = first.position, room = first.beside.length > 0
        const second = meetReply('goat', ask, T, ground, aspect, [{ x: ax, y, z: az }])
        fits.add(room)
        expect(second?.position && { follow: second.follow, home: second.home }, say).toEqual(room ? { follow: 'goat', home: 0 } : { follow: 'goat:4', home: 400 })
        if (!room || !second?.position) continue
        expect(Math.hypot(second.position.x - ax, second.position.z - az), `${say}: parked on the first`).toBeGreaterThan(6.5)
        for (const [car, whose] of [[first.position, 'the first car'], [second.position, 'their own car']] as const) {
          const shows = meetThrough(second.pose!, car.x, car.y + 1, car.z, aspect)
          expect(shows.ahead > 0 && shows.at > 0 && shows.at < 1, `${say}: ${whose} in the shared picture`).toBe(false)
        }
      }
      expect(fits, 'both a shelf with room for two and one without').toEqual(new Set([true, false]))
    }
  })

  // Beside a goat on a ledge there is room for three or four cars. Of twelve who came at once most stood far off, with no picture (#1274).
  it('sends those a ledge has no room for on to the next, each to a place and a picture of their own', () => {
    const x = Array.from({ length: 9 }, (_, i) => i * 200), names = x.map((_, i) => i ? `goat:${4 * i}` : 'goat')
    const ground: MeetGround = { ...FLAT, upAt: (at, z) => Math.hypot(at - 200 * Math.min(8, Math.max(0, Math.round(at / 200))), z) < 17 ? 1 : .5 }
    const ask = (_t: number, name = 'goat') => { const i = names.indexOf(name); return i < 0 ? undefined : { ...hare, keep: 8, tall: 1.1, x: x[i], lives: { x: x[i], z: 0 }, instead: i ? undefined : names.slice(1), about: () => ({ home: x[i], way: [] }) } }
    const cars = Array.from({ length: 12 }, (_, slot) => meetReply('goat', ask, T, ground, slot % 2 ? 390 / 844 : 1.6, [], slot))
    expect(cars.filter(car => car?.position && car.pose).length, 'with a place and a picture').toBe(12)
    for (const [a, one] of cars.entries()) for (const [b, two] of cars.entries()) if (b > a) {
      const [p, q] = [one!.position!, two!.position!]
      expect(Math.hypot(p.x - q.x, p.z - q.z), `visitors ${a} and ${b}`).toBeGreaterThan(6.9)
    }
    // The goats walk, the clocks of twelve are up to three seconds apart, and each has heard of another one or of nobody: still no two together.
    const walks = (t: number, name = 'goat') => { const at = ask(t, name), way = (t % 40) / 40 * 2 * Math.PI, k = names.indexOf(name); return at && { ...at, x: at.x + 4 * Math.cos(way + k), z: 4 * Math.sin(way + k), hx: -Math.sin(way + k), hz: Math.cos(way + k) } }
    const shared: string[] = []
    const rounds = LONG_SWEEPS ? 12 : 4
    for (let round = 0; round < rounds; round++) {
      const at = T + round * (LONG_SWEEPS ? 34.4 : 103.2) - 1, look = (slot: number, others: Car[]) => meetReply('goat', walks, at + slot * .25, ground, slot % 2 ? 390 / 844 : 1.6, others, slot)
      const alone = Array.from({ length: 12 }, (_, slot) => look(slot, []))
      for (const heard of [0, 1, 5, 7]) {
        const all = alone.map((one, slot) => { const friend = alone[(slot * heard + heard) % 12]; return heard && friend && friend !== one && friend.position ? look(slot, [{ x: friend.position.x, y: friend.position.y, z: friend.position.z }]) : one })
        all.forEach((one, a) => all.forEach((two, b) => { const p = one?.position, q = two?.position; if (b > a && p && q && Math.hypot(p.x - q.x, p.z - q.z) < 6.9) shared.push(`${round}, heard of ${heard}: ${a} (${one.note}) and ${b} (${two.note})`) }))
      }
    }
    expect(shared.slice(0, 20), `${shared.length} pairs on one spot`).toEqual([])
    // The first friends to come are together, and one who has heard of them finds the same place.
    expect(cars[1]!.animal.x, 'the second beside the first').toBe(cars[0]!.animal.x)
    const there = cars.slice(0, 3).map(car => ({ ...car!.position! })), late = meetReply('goat', ask, T, ground, 390 / 844, there, 3)!.position!
    expect(Math.hypot(late.x - cars[3]!.position!.x, late.z - cars[3]!.position!.z)).toBeLessThan(.1)
  })

  it('gives no lens to a start so far off that the hold would let it go at once', () => {
    // Too steep to park on all round the animal, out to past where the hold keeps a lens.
    const start = meetFind(hare, { ...FLAT, upAt: (x, z) => Math.hypot(x, z) < LINK_POSE_FAR + 4 ? .5 : 1 })
    expect(start).toBeDefined()
    expect(start!.pose).toBeUndefined()
  })

  it('has no trunk between the lens and a small animal', () => {
    const open = meetFind(hare, FLAT)!.pose!, trunk = { x: open.x / 2, z: open.z / 2, r: .15 }
    const pose = meetFind(hare, { ...FLAT, clear: (x, z, r) => Math.hypot(x - trunk.x, z - trunk.z) > r + trunk.r })!.pose!
    expect(pose, 'no lens at all for one trunk').toBeDefined()
    const long = Math.hypot(pose.x, pose.z), off = Math.abs(pose.x * trunk.z - pose.z * trunk.x) / long
    const before = pose.x * trunk.x + pose.z * trunk.z > 0
    expect(before && off < trunk.r, 'the trunk is before the animal').toBe(false)
  })
})
