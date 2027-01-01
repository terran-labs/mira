/**
 * Drive at standing wood on a level floor. Run with npx tsx tools/plant-drive-report.ts
 * [planet ...]. One median-height specimen per kind on each public layout. Keep the
 * planted scale, burial and yaw, turn it eight ways, and alternate centre and glancing
 * hits. This is a handling report, so changes in handling do not block the suite.
 */
import * as THREE from 'three/webgpu'
import { FIXED_DT, RAPIER, TIMBER_GROUPS, initPhysics } from '../src/core/physics'
import { Input } from '../src/core/Input'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../src/vehicles'
import { AstraFloraPhysics, cachedAstraChainShape, type SpringPlantSite } from '../src/world/terrain/astraFloraPhysics'
import { timberOf, timberSite, timberImpact } from '../src/world/terrain/timber'
import type { HardShape } from '../src/world/terrain/hardParts'
import { grow as tropic } from '../src/world/terrain/tropicFlora/tropicSpecies'
import { grow as mire } from '../src/world/terrain/mireFlora/flora'
import { grow as desert } from '../src/world/terrain/biomeFlora/desertSpecies'
import { grow as fire } from '../src/world/terrain/fireFlora/plants'
import { grow as ice } from '../src/world/terrain/glacialFlora/glacialSpecies'
import { bloomGeometry, bloomStem } from '../src/world/terrain/starBloom/bloomGeometry'
import { canonicalSeed, canonicalNameSeed } from '../shared/publicWorldIdentity'
import { harness } from '../tests/vehicles2/harness'

import { generateTerrain } from '../src/world/terrain/generate'
import { HeightSampler } from '../src/world/terrain/sampler'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { WORLD_IDS } from '../shared/recipes'
import { buildFernGeometry, fernSites } from '../src/world/terrain/ArchipelagoFerns'
import { hash2 } from '../src/world/terrain/noise'
import { FOOT_SINK } from '../src/world/terrain/forestWood'
import { treeShape, treeSolidsOf, treeContact, treeCollider, blankSolid } from '../src/world/terrain/trees'
import { TREE_STRIDE, SPECIES } from '../src/world/terrain/forest'
import { sierraForestActive } from '../src/world/terrain/forestLayout'
import { applyPlanet } from '../src/world/planets'
import { snapSeaLevel, seaLevel } from '../src/world/seaLevel'
import { plan } from './vegetation-census'

type Place = (world: RAPIER.World, yaw: number) => { step(body: RAPIER.RigidBody): void; done(): void }
type Specimen = { name: string; height: number; yaw: number; place: Place }
type Stem = { wood?: HardShape; mesh?: THREE.BufferGeometry; radius?: number; bow?: boolean; soft?: boolean }

function plants(planet: string) {
  const seed = canonicalSeed(planet)
  applyPlanet(planet, seed, { fresh: planet === 'alpine', nameSeed: canonicalNameSeed(planet), source: 'preset', resetWorld: true })
  snapSeaLevel()
  const data = generateTerrain(seed, currentTerrainSettings())
  const sampler = new HeightSampler(data)
  const layout = plan(data, seaLevel(), false)
  const specimens: Specimen[] = []
  type Plant = { x: number; y: number; z: number; yaw: number; scale?: number; height?: number; girth?: number }
  function sample(name: string, sites: Plant[], grow: () => Stem, sink = 0) {
    if (!sites.length) return
    const size = (p: Plant) => p.height ?? p.scale!
    const p = sites.sort((a, b) => size(a) - size(b))[Math.floor(sites.length / 2)]
    const height = size(p),
      girth = p.girth ?? p.scale!,
      y = p.y - sampler.heightAt(p.x, p.z) - sink * height
    const { wood, mesh, bow, soft, radius } = grow()
    const shape = mesh && cachedAstraChainShape(name, mesh)
    mesh?.dispose()
    specimens.push({
      name,
      height,
      yaw: p.yaw,
      place(world, yaw) {
        const stand = new AstraFloraPhysics(world, 1024)
        const base = { x: 0, y, z: 0, yaw }
        if (shape) {
          const spring: SpringPlantSite = {
            ...base,
            wood,
            shape,
            bow,
            soft,
            girth,
            scale: height,
            radius: radius! * girth + (name === 'Bush' ? 1.5 * height : name === 'Small cactus' ? 5.4 * height : 0),
            tilt: new THREE.Quaternion(),
            softBend: soft ? (name === 'Windbells' || name === 'chimes' ? 0.85 : 0.75) : undefined,
          }
          stand.setSites(1024, [], [spring])
        } else stand.setSites(1024, [timberSite(base, wood!, girth, height, { heightAt: () => 0 })], [])
        return {
          step(body) {
            const pos = body.translation()
            stand.syncColliders(pos.x, pos.z)
            if (shape) stand.stepSprings(body, FIXED_DT)
          },
          done: () => stand.dispose(),
        }
      },
    })
  }
  for (const kind of ['crown', 'spire', 'lantern'] as const) {
    sample(
      kind,
      layout.mire.filter((p) => p.kind === kind),
      () => ({
        wood: timberOf(mire, kind),
        mesh: mire(kind, 1, 802),
        radius: kind === 'lantern' ? 2.5 : 4.1,
      }),
    )
  }
  sample('star-bloom', layout.blooms, () => ({ wood: bloomStem(), mesh: bloomGeometry('mid'), bow: true, radius: 2.5 }))
  sample(
    'fig',
    layout.trees.filter((p) => p.kind === 'cathedral-fig'),
    () => ({ wood: timberOf(tropic, 1, 803) }),
  )
  sample(
    'Sunscroll',
    layout.trees.filter((p) => p.kind === 'sunscroll'),
    () => ({
      wood: timberOf(tropic, 0),
      mesh: tropic(0, 1),
      bow: true,
      radius: 4.6,
    }),
  )
  sample(
    'araucaria',
    layout.fire.filter((p) => p.kind === 'araucaria'),
    () => ({ wood: timberOf(fire, 'araucaria') }),
    0.08,
  )
  for (const kind of ['fern', 'cycad', 'rosette'] as const) {
    sample(
      kind,
      layout.fire.filter((p) => p.kind === kind),
      () => ({
        wood: kind !== 'rosette' ? timberOf(fire, kind) : undefined,
        mesh: fire(kind, 1, 802),
        bow: kind !== 'rosette',
        soft: kind === 'rosette',
        radius: kind === 'fern' ? 3.4 : kind === 'cycad' ? 2.2 : 1.5,
      }),
      0.08,
    )
  }
  sample(
    'Sunvault',
    layout.desert.filter((p) => p.species === 'Sunvault'),
    () => ({ wood: timberOf(desert, 'Sunvault') }),
  )
  for (const kind of ['Ember Harp', 'Dawnwheel', 'Windbells'] as const) {
    sample(
      kind,
      layout.desert.filter((p) => p.species === kind),
      () => ({
        wood: kind === 'Ember Harp' ? timberOf(desert, kind) : undefined,
        mesh: desert(kind, 1, 802),
        radius: kind === 'Dawnwheel' ? 2.4 : kind === 'Windbells' ? 1.5 : 2.2,
        soft: kind !== 'Ember Harp',
      }),
    )
  }
  sample(
    'bristlecone',
    layout.ice.filter((p) => p.kind === 'bristlecone'),
    () => ({ wood: timberOf(ice, 'bristlecone') }),
  )
  for (const kind of ['sunrose', 'chimes'] as const) {
    sample(
      kind,
      layout.ice.filter((p) => p.kind === kind),
      () => ({
        mesh: ice(kind, 1, 802),
        radius: kind === 'sunrose' ? 2.4 : 2.2,
        soft: true,
      }),
    )
  }

  const ferns = fernSites(sampler).flat()
  sample('Cascade fern', ferns.map(p => ({ ...p, y: p.y - 0.08 })), () => {
    const mesh = buildFernGeometry(true)
    const pos = mesh.getAttribute('position')
    let radius = 0
    for (let i = 0; i < pos.count; i++) radius = Math.max(radius, Math.hypot(pos.getX(i), pos.getZ(i)))
    return { mesh, radius }
  })

  // The Sierra's trunk axis and basal flare both depend on the planted slot.
  const bySpecies = new Map<number, number[]>()
  const shrubs = new Map<number, Plant[]>()
  for (let i = 0; i < data.trees.length / TREE_STRIDE; i++) {
    const k = i * TREE_STRIDE,
      sp = data.trees[k + 4]
    const scale = data.trees[k + 3]
    const contact = treeContact(sp, scale, true)
    if (contact === 'spring') {
      const h = hash2(data.treeOriginalSlots?.[i] ?? i, 7, data.seed)
      const sites = shrubs.get(sp) ?? []
      sites.push({
        x: data.trees[k], y: data.trees[k + 1], z: data.trees[k + 2], scale,
        girth: scale * (0.85 + 0.3 * (((h >>> 8) & 255) / 255)),
        yaw: ((h & 255) * Math.PI * 2) / 255,
      })
      shrubs.set(sp, sites)
    }
    if (contact !== 'solid' || sp === SPECIES.redwoodLog) continue
    const indices = bySpecies.get(sp) ?? []
    indices.push(i)
    bySpecies.set(sp, indices)
  }
  for (const [sp, sites] of shrubs) {
    const bush = sp === SPECIES.bush
    sample(bush ? 'Bush' : 'Small cactus', sites, () => ({
      mesh: treeShape(sp),
      radius: bush ? 1.1 : 0.42,
    }), FOOT_SINK[sp] ?? 0.4)
  }
  for (const [species, indices] of bySpecies) {
    const size = (i: number) => data.trees[i * TREE_STRIDE + 3]
    const i = indices.sort((a, b) => size(a) - size(b))[Math.floor(indices.length / 2)]
    const solids: [ReturnType<typeof blankSolid>, ReturnType<typeof blankSolid>] = [blankSolid(), blankSolid()]
    const n = treeSolidsOf(data, i, 0, 0, sierraForestActive(data), solids)
    const name = Object.keys(SPECIES).find((k) => SPECIES[k as keyof typeof SPECIES] === species) ?? String(species)
    specimens.push({
      name,
      height: size(i),
      yaw: 0,
      place(world, yaw) {
        const c = Math.cos(yaw),
          s = Math.sin(yaw)
        for (const solid of solids.slice(0, n)) {
          const { x, y, z } = solid
          world.createCollider(
            treeCollider(
              { ...solid, x: x * c + z * s, z: z * c - x * s, y: y - data.trees[i * TREE_STRIDE + 1] },
              true,
            ),
          )
        }
        return { step() {}, done() {} }
      },
    })
  }
  if (planet === 'alpine' && !bySpecies.size) throw Error('Alpine was planned without its forest')
  return specimens
}

function drive(kind: VehicleKind, plant: Specimen, turn: number, fast: boolean) {
  const h = harness()
  try {
    const offset = [0, 0.5, 0, -0.5][turn % 4]
    const from = fast ? 30 : 13
    const input = new Input(new EventTarget() as unknown as Window)
    ;(h.game as unknown as { input: Input }).input = input
    const car = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(offset, 1.5, from), 0)
    // Flight throttle is Z. Direct control prevents the airborne idle throttle
    // from being latched during the initial drop onto the landing gear.
    const jet = kind === 'jet'
    car.isLocal = !jet
    if (jet) car.input.special = true
    const target = plant.place(h.world, plant.yaw + (turn * Math.PI) / 4)
    function step() {
      target.step(car.body)
      if (plant !== wall) timberImpact(h.world, car.body, FIXED_DT)
      h.step(car)
    }
    for (let i = 0; i < 60; i++) step()
    const rest = car.body.translation().y
    const support = car.wheelsGrounded
    let rise = 0,
      peak = 0,
      held = 0,
      end = 0,
      pace = 0,
      closest = Infinity,
      supported = 0,
      hit = false
    const ticks = fast ? 330 : 600
    // Let go for two seconds. Record the last second under power independently
    // so a lean on the bark is distinguishable from a rollover.
    for (let i = 0; i < ticks + 100; i++) {
      const speed = -car.body.linvel().z
      const throttle = i >= ticks ? 0 : fast ? 1 : THREE.MathUtils.clamp((1.65 - speed) * 0.8, 0, 0.35)
      if (jet) car.input.z = throttle
      else input.state.y = throttle
      step()
      const p = car.body.translation(),
        q = car.body.rotation()
      const tilt = (Math.acos(THREE.MathUtils.clamp(1 - 2 * (q.x * q.x + q.z * q.z), -1, 1)) * 180) / Math.PI
      if (!Number.isFinite(p.x + p.y + p.z + speed + tilt)) throw Error('Nonfinite pose ' + kind + ' ' + plant.name)
      rise = Math.max(rise, p.y - rest)
      peak = Math.max(peak, tilt)
      if (i < ticks && i >= ticks - 50) held = Math.max(held, tilt)
      if (i >= ticks + 90) {
        end = Math.max(end, tilt)
        if (car.wheelsGrounded > 0) supported++
      }
      if (!hit) pace = Math.max(pace, speed)
      hit ||= car.touchingSolid(true)
      closest = Math.min(closest, Math.hypot(p.x, p.z))
    }
    target.done()
    return { rise, peak, held, end, pace, closest, support, down: supported === 10 && end < 28, hit }
  } finally {
    h.world.free()
  }
}

// Same approach to a plain wall with no bark response.
const wall: Specimen = {
  name: 'wall',
  height: 4,
  yaw: 0,
  place(world) {
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(40, 4, 1).setCollisionGroups(TIMBER_GROUPS).setFriction(0.05).setRestitution(0),
    )
    return { step() {}, done() {} }
  },
}
await initPhysics()
let wobble = 0, drives = 0,
  faults = 0,
  checked = 0,
  controls = 0
const requested = process.argv.slice(2)
for (const planet of requested.length ? requested : WORLD_IDS) {
  const samples = plants(planet)
  console.log('WORLD', planet, canonicalSeed(planet), samples.length)
  if (!samples.length) continue
  const reference = new Map<string, number[]>()
  for (const plant of [wall, ...samples])
    for (const { kind } of VEHICLE_KINDS)
      for (const fast of [false, true]) {
        const rows = Array.from({ length: 8 }, (_, turn) => drive(kind, plant, turn, fast))
        const max = (key: 'rise' | 'peak' | 'held' | 'end' | 'pace' | 'closest') =>
          Math.max(...rows.map((r) => r[key])).toFixed(3)
        console.log(
          'DRIVE',
          planet,
          plant.name,
          plant.height.toFixed(3),
          kind,
          fast ? 'full' : 'walk',
          'rise',
          max('rise'),
          'peak',
          max('peak'),
          'held',
          max('held'),
          'end',
          max('end'),
          'down',
          rows.filter((r) => r.down).length,
          'speed',
          max('pace'),
          'closest',
          max('closest'),
          'hit',
          rows.filter((r) => r.hit).length,
        )
        const key = kind + (fast ? 'full' : 'walk')
        if (plant === wall) reference.set(key, rows.map((r) => r.rise))
        rows.forEach((r, turn) => {
          const limit = Math.min(reference.get(key)![turn] + 0.2, kind === 'jet' ? Infinity : 1.6)
          if (plant === wall) controls++
          else drives++
          if (r.rise > limit || !r.down) faults++
          if (plant !== wall && r.held > 28) wobble++
          if (r.pace < 1 || !r.support || r.held > 28) checked++
          if (r.rise > limit || !r.down || r.pace < 1 || !r.support || r.held > 28)
            console.log(
              r.rise > limit || !r.down ? 'FAULT' : 'CHECK',
              planet,
              plant.name,
              kind,
              fast ? 'full' : 'walk',
              turn * 45,
              JSON.stringify(r),
            )
        })
      }
}

console.log('DONE', { drives, controls, faults, checked, wobble })
