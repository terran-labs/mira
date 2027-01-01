/**
 * Every transparent mesh the game puts in a world is drawn right against the water (#736).
 *
 * The owner on v26.12.1510, Archipelago: "These bubbles are showing through the [water]. Fix this,
 * and ensure that all future transparent objects integrate with the water correctly on the first
 * try". The water is a transparent sheet at WATER_RENDER_ORDER (-2) that writes no depth, so a
 * transparent mesh on the far side of the surface from the camera must draw before it. The vent
 * bubble plume (ventFauna.ts) drew at order 2 and nothing sorted it, so from above it was painted
 * crisp on top of the sea. underwater-fx-refraction.test.ts did not see it: it checks a list of
 * effects kept by hand, and the vents were never added to it.
 *
 * Bug this catches: any transparent mesh, in any system that builds a world, that nothing keeps on
 * the right side of the water (acrossSurface.ts waterSortOf returns null). Nothing here is listed
 * by hand: each world is built the way src/main.ts builds it, with the systems it adds to the
 * scene, and the scene graph is walked. A new system, effect or vehicle part is held here the day
 * it is added, and the failure names the mesh, its material, its render order and the source file
 * that added it to the scene. The fix is one of: registerAcrossWater (acrossSurface.ts) with
 * 'below', 'above', 'auto' or 'origin'; attachWaterHalf (sideOfSurface.ts); a render order below
 * the water's; or `userData.waterSortExempt = '<why it can never be beyond the water>'`.
 *
 * Built, for Archipelago, Alpine, Swamp, Volcanic, Obsidian, Ice and Ares:
 *  - the terrain (createTerrain: ground, lava and sea, inland water and falls, trees, landmark,
 *    space bases, spawn pad, benthic reef, seabed life with the vent fauna, sunken structures,
 *    spring caves, arches, caverns, ferns, grottos, succulents, Mars rocks and pebbles, ground
 *    cover), the environment and sky (createEnvironment), the chase camera, weather, thermal
 *    plumes, dust devils, materialization, zorb shield warm-up, beach space crabs, water effects
 *    (spray, lava spray, bubbles, motes, waterline, abyssal fauna, underwater) and whale sharks;
 *  - every vehicle kind and every configuration it registers (lab-only too), with drawn skins,
 *    each with its gear effects (attachVehicleEffects: tracks, dust, trails, lamps, cones, pools)
 *    and its zorb ball switched on, so the shields are built;
 *  - the gear: tag lasers (impact pulses, impact effects, Plasma Thunder fireworks, gear
 *    effects) with a tag shot and a Thunder shot in flight, bungee, yoink, pesters and Big Red;
 *  - then a short run of frames at the spawn, the deepest water, a shore, open lava and one
 *    landmark of each kind, with the camera above and then under each surface, so systems that
 *    build near the camera build.
 *
 * Not built, because node cannot or the game does not build it at world scope:
 *  - the bot manager (bots are vehicles, which are all built here; their towing cords are the
 *    bungee's look, built here);
 *  - the networked room and the modes (ItMarker, Tag, HillMarker register themselves; they need a
 *    live room to exist);
 *  - the post chain, glass and anything drawn by the renderer itself rather than as a scene mesh;
 *  - meshes a system builds only under conditions the short tour does not reach (an eruption, a
 *    storm, a particular distance band). Those are held only where they are already in the scene.
 * The renderer is a stub: nothing is drawn or compiled, only built and sorted.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { writeFileSync, appendFileSync } from 'node:fs'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import type { ShotInfo } from '../../shared/protocol'
import type { Game, System } from '../../src/core/Game'
import { ChaseCamera } from '../../src/core/ChaseCamera'
import { emptyInput } from '../../src/core/Input'
import { createWorld, initPhysics, FIXED_DT } from '../../src/core/physics'
import { createVehicle, VEHICLE_KINDS } from '../../src/vehicles'
import { vehicleConfigs } from '../../src/vehicles/configs'
import { attachVehicleEffects } from '../../src/vehicles/effects'
import { Materialize } from '../../src/vehicles/effects/Materialize'
import { PlayerSlot } from '../../src/vehicles/PlayerSlot'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { warmZorbShields } from '../../src/vehicles/zorb'
import { BigRed } from '../../src/gear/BigRed'
import { Bungee } from '../../src/gear/bungee/Bungee'
import { Lasers } from '../../src/gear/Lasers'
import { Pesters } from '../../src/gear/pester/Pesters'
import { PortalGun } from '../../src/gear/portal/PortalGun'
import { Yoink } from '../../src/gear/yoink/Yoink'
import { createTerrain } from '../../src/world'
import { createEnvironment } from '../../src/world/Environment'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import type { TerrainData } from '../../src/world/terrain/generate'
import { SpaceCrabs } from '../../src/world/terrain/SpaceCrabs'
import { unsortedTransparent, waterSortOf } from '../../src/world/water/acrossSurface'
import { WaterEffects } from '../../src/world/water/WaterEffects'
import { mountWhaleSharks } from '../../src/world/water/whaleSharks/mount'
import { WeatherSystem } from '../../src/world/weather'
import { DustDevils } from '../../src/world/weather/dustDevils'
import { SandGusts } from '../../src/world/weather/SandGusts'
import { ThermalPlumes } from '../../src/world/weather/ThermalPlumes'

/** Set to a file path to write the full sweep (every transparent mesh found) as a markdown table. */
const SWEEP = process.env.MIRA_WATER_SORT_SWEEP

/** The source file that added each object to its parent, read from the stack of Object3D.add. */
const madeIn = new WeakMap<THREE.Object3D, string>()
const realAdd = THREE.Object3D.prototype.add
beforeAll(async () => {
  await initPhysics()
  THREE.Object3D.prototype.add = function (this: THREE.Object3D, ...objects: THREE.Object3D[]) {
    const frame = (new Error().stack ?? '').split('\n').map(l => l.match(/\/(src\/[^?:)]+)/)?.[1]).find(Boolean)
    if (frame) for (const o of objects) if (!madeIn.has(o)) madeIn.set(o, frame)
    return realAdd.apply(this, objects)
  } as typeof realAdd
  if (SWEEP) writeFileSync(SWEEP, '| world | name | material | render order | waterSortOf | made in |\n|---|---|---|---|---|---|\n')
})
afterAll(() => { THREE.Object3D.prototype.add = realAdd })
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

function madeBy(o: THREE.Object3D): string {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) { const f = madeIn.get(p); if (f) return f }
  return 'unknown'
}
function materialName(m: THREE.Mesh): string {
  const list = Array.isArray(m.material) ? m.material : [m.material]
  return list.map(x => x?.name || x?.type || '?').join(', ')
}
function isTransparent(o: THREE.Object3D): o is THREE.Mesh {
  const m = o as THREE.Mesh
  if (!(m.isMesh || (o as THREE.Sprite).isSprite || (o as THREE.Points).isPoints) || !m.material) return false
  return Array.isArray(m.material) ? m.material.some(x => x.transparent) : m.material.transparent
}

/** A world as src/main.ts builds it, with a stub renderer. */
function buildWorld(planet: string, seed: number) {
  applyPlanet(planet, seed)
  snapSeaLevel()
  const systems: System[] = []
  const errors: string[] = []
  const attempt = (what: string, f: () => void) => {
    try { f() } catch (e) { errors.push(`${what}: ${(e as Error).message}`) }
  }
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 20000)
  const world = createWorld(9.81)
  const renderer = {
    toneMappingExposure: 1, backend: {}, getRenderTarget: () => null, setRenderTarget() {}, getClearColor: (c: THREE.Color) => c,
    getClearAlpha: () => 1, setClearColor() {}, clear() {}, render() {}, compute() {},
    getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0, getMRT: () => null, setMRT() {}, xr: { enabled: false },
    autoClear: true, autoClearColor: true, coordinateSystem: THREE.WebGPUCoordinateSystem,
  }
  const game = {
    scene: new THREE.Scene(), camera, world, renderer, canvas: {}, input: { state: emptyInput() },
    time: 0, tick: 0, coveredIdle: false, worldDrawDue: () => false,
    add<S extends System>(s: S) { systems.push(s); return s },
    remove(s: System) { const i = systems.indexOf(s); if (i >= 0) systems.splice(i, 1) },
  } as unknown as Game & { time: number }
  const add = <S extends System>(what: string, make: () => S): S | undefined => {
    let s: S | undefined
    attempt(what, () => { s = game.add(make()) })
    return s
  }

  const terrain = createTerrain(game, seed)
  const env = add('environment', () => createEnvironment(game, terrain))
  const spawn = terrain.spawnPoint(0)
  const player = createVehicle(game, terrain, 'buggy', spawn.position, spawn.heading, 0, true)
  player.isLocal = true
  game.add(player)
  const slot = new PlayerSlot(player)
  const fleet: Vehicle[] = []
  attempt('player effects', () => { attachVehicleEffects(game, terrain, player, { local: true }) })
  add('chase camera', () => { const c = new ChaseCamera(game, terrain); c.setVehicle(player); return c })
  add('weather', () => new WeatherSystem(() => terrain, () => [player, ...fleet]))
  add('thermal plumes', () => new ThermalPlumes(game, terrain, env?.sunDirection ?? new THREE.Vector3(0, 1, 0)))
  add('dust devils', () => new DustDevils(game, terrain, env as never, () => player.object.position))
  add('sand gusts', () => new SandGusts(game, terrain, env as never))
  add('materialize', () => new Materialize(game, terrain))
  add('zorb shields', () => warmZorbShields(game))
  add('space crabs', () => new SpaceCrabs(game, terrain, { fillVehicles: () => {}, lasers: () => undefined }))
  add('water effects', () => new WaterEffects(game, terrain, slot, { vehicles: fleet }))
  add('whale sharks', () => mountWhaleSharks(game, {
    data: () => (terrain as unknown as { data?: TerrainData }).data ?? null,
    vehicle: out => out.copy(player.object.position), selfId: () => 0, others: () => [], towed: () => false,
  }))

  // Every vehicle and configuration, zorbed so its shield is built, with its gear effects.
  for (const { kind } of VEHICLE_KINDS) {
    const configs = vehicleConfigs(kind, { includeLabOnly: true })
    for (const { id } of configs.length ? configs : [{ id: 0 }]) attempt(`vehicle ${kind} ${id}`, () => {
      const at = spawn.position.clone().add(new THREE.Vector3((fleet.length - 6) * 8, 2, 12))
      const v = createVehicle(game, terrain, kind, at, 0, id, true)
      v.isLocal = false
      v.input.zorb = true
      game.add(v)
      attachVehicleEffects(game, terrain, v, { local: false })
      fleet.push(v)
    })
  }

  // The gear, with a tag shot and a Thunder shot in flight.
  const ids = new Map<number, Vehicle>([[1, player], ...fleet.map((v, i): [number, Vehicle] => [i + 2, v])])
  const common = {
    self: () => 1, vehicleOf: (id: number) => ids.get(id),
    idOfBody: (h: number) => [...ids].find(([, v]) => v.body.handle === h)?.[0] ?? null,
    owns: (id: number) => id === 1, lagOf: () => 0, wrapSize: () => terrain.size, now: () => game.time,
    control: () => ({ fire: false, direction: [0, 0, -1] as [number, number, number] }), inHand: () => true,
  }
  const lasers = add('lasers', () => new Lasers(game, {
    bodyOf: id => ids.get(id)?.body, judgedId: () => null, isVehicleBody: () => false, onHit: () => {}, terrain: () => terrain,
  }))
  add('bungee', () => new Bungee(game, common, { addEventListener() {}, removeEventListener() {} } as unknown as Window) as unknown as System)
  add('yoink', () => new Yoink(game, { ...common, owns: () => true, vehicleIds: () => [...ids.keys()] }) as unknown as System)
  add('pesters', () => new Pesters(game, {
    self: () => 1, bodyOf: id => ids.get(id)?.body, vehicleIds: () => [...ids.keys()], judges: () => false,
    heightAt: (x, z) => terrain.heightAt(x, z), wrapSize: () => terrain.size, inHand: () => false, launch: () => {}, onCatch: () => {},
  }) as unknown as System)
  add('big red', () => new BigRed(game, {
    control: common.control, body: () => player.body, object: () => player.object, inHand: () => true, fire: () => {},
  }) as unknown as System)
  const portalGun = add('portal gun', () => new PortalGun(game, {
    self: () => 1, localVehicle: () => player, terrain: () => terrain, wrapSize: () => terrain.size, inHand: () => true,
  }))
  attempt('portals', () => {
    const p = spawn.position
    portalGun?.placeLocalPose(0, { p: [p.x + 8, p.y + 3, p.z], n: [0, 0, 1], up: [0, 1, 0] })
    portalGun?.placeLocalPose(1, { p: [p.x - 8, p.y + 3, p.z], n: [0, 0, 1], up: [0, 1, 0] })
  })
  attempt('shots', () => {
    const p = spawn.position
    lasers!.spawn(1, { id: 1, o: [p.x, p.y + 2, p.z], d: [0, 0, -1], boost: 0, t: 0 } as ShotInfo)
    lasers!.spawn(1, { id: 2, o: [p.x, p.y + 2, p.z], d: [0, -1, 0], boost: 0, t: 0, k: 'red' } as ShotInfo)
  })

  const frames = (n: number) => {
    for (let i = 0; i < n; i++) {
      game.time += FIXED_DT
      for (const s of [...systems]) attempt('fixedUpdate', () => s.fixedUpdate?.(FIXED_DT))
      world.step()
      for (const s of [...systems]) attempt('postPhysics', () => s.postPhysics?.(FIXED_DT))
      for (const s of [...systems]) attempt('prepareWorldDraw', () => s.prepareWorldDraw?.())
      for (const s of [...systems]) attempt('update', () => s.update?.(FIXED_DT, 1))
      for (const s of [...systems]) attempt('renderUpdate', () => s.renderUpdate?.(FIXED_DT, 1))
    }
  }

  // The tour: the spawn, the deepest water, a shore, open lava and one landmark of each kind.
  const stops: { at: THREE.Vector3; what: string }[] = [{ at: spawn.position.clone(), what: 'spawn' }]
  let deep: THREE.Vector3 | null = null, deepest = Infinity, lava: THREE.Vector3 | null = null, shore: THREE.Vector3 | null = null
  const n = 48, half = terrain.size / 2
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const x = -half + (i + 0.5) * terrain.size / n, z = -half + (j + 0.5) * terrain.size / n
    const kind = terrain.liquidKindAt?.(x, z), surface = terrain.liquidHeightAt?.(x, z) ?? -Infinity, ground = terrain.heightAt(x, z)
    if (!Number.isFinite(surface)) continue
    if (kind === 'water') {
      if (ground - surface < deepest) { deepest = ground - surface; deep = new THREE.Vector3(x, surface, z) }
      if (!shore && surface - ground < 2) shore = new THREE.Vector3(x, surface, z)
    }
    if (kind === 'lava' && !lava) lava = new THREE.Vector3(x, surface, z)
  }
  if (deep) stops.push({ at: deep, what: 'deep water' })
  if (shore) stops.push({ at: shore, what: 'shore' })
  if (lava) stops.push({ at: lava, what: 'lava' })
  const kinds = new Set<string>()
  for (const l of terrain.landmarks?.() ?? []) {
    const kind = l.kind ?? 'monument'
    if (kinds.has(kind)) continue
    kinds.add(kind)
    const y = Math.max(terrain.heightAt(l.x, l.z), terrain.liquidHeightAt?.(l.x, l.z) ?? -Infinity)
    stops.push({ at: new THREE.Vector3(l.x, y, l.z), what: kind })
  }
  frames(2)
  for (const { at } of stops) for (const dy of [6, -3]) {
    camera.position.set(at.x, at.y + dy, at.z + 4)
    camera.lookAt(at.x, at.y + dy, at.z - 20)
    camera.updateMatrixWorld()
    player.body.setTranslation({ x: at.x, y: at.y + 1, z: at.z }, true)
    frames(3)
  }

  const dispose = () => {
    for (const s of [...systems].reverse()) attempt('dispose', () => s.dispose?.())
    attempt('terrain dispose', () => (terrain as { dispose?: () => void }).dispose?.())
    world.free()
  }
  return { scene: game.scene, terrain, errors, stops, dispose }
}

const WORLDS: [string, number][] = [
  ['archipelago', 17], ['alpine', 7], ['swamp', 3], ['volcanic', 4], ['obsidian', 4], ['ice', 4], ['ares', 4],
]

describe('every transparent mesh in a built world is sorted against the water (#736)', () => {
  // Building every world-scope system and every vehicle takes several seconds a world; one test
  // per world keeps each well inside the limit, and this is the only test that sees them all.
  for (const [planet, seed] of WORLDS) {
    it(`${planet} ${seed}`, () => {
      const w = buildWorld(planet, seed)
      try {
        // A system that cannot be built here would leave its meshes unchecked: say so, do not skip.
        expect([...new Set(w.errors)], 'systems that failed to build or run in this sweep').toEqual([])
        const found: THREE.Mesh[] = []
        w.scene.traverse(o => { if (isTransparent(o)) found.push(o) })
        expect(found.length, 'transparent meshes found').toBeGreaterThan(20)
        if (SWEEP) {
          const rows = new Map<string, number>()
          for (const m of found) {
            const key = `| ${planet} | ${m.name || '(unnamed)'} | ${materialName(m)} | ${m.renderOrder} | ${waterSortOf(m) ?? '**null**'} | ${madeBy(m)}`
            rows.set(key, (rows.get(key) ?? 0) + 1)
          }
          appendFileSync(SWEEP, [...rows].map(([k, c]) => `${k}${c > 1 ? ` (x${c})` : ''} |`).join('\n') + '\n')
        }
        const unsorted = unsortedTransparent(w.scene).map(m =>
          `"${m.name || '(unnamed)'}" (material "${materialName(m)}", render order ${m.renderOrder}, added in ${madeBy(m)})`)
        expect([...new Set(unsorted)], `transparent meshes on ${planet} that nothing sorts against the water: register each with ` +
          `registerAcrossWater or attachWaterHalf, or mark userData.waterSortExempt with why it can never be beyond the water ` +
          `(src/world/water/acrossSurface.ts; AGENTS.md, water transparency)`).toEqual([])
      } finally {
        w.dispose()
      }
    }, 180_000)
  }
})
