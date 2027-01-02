/**
 * The Tropic sea's animals (#863, #1065, #1089): what must stay true whoever lives there, asked of a plain fish.
 *
 * Bugs these catch: a home on dry land, inside a wreck or in a sea of lava or ice; two players seeing an animal in
 * different places; animals that move while the game is paused; a hole in a skin where a fin grows; a pipeline left out of
 * the loading cover; a family still drawn, warmed or reported after its world is gone; a frame that throws because the sea
 * was drained; a lit force field left standing where nobody is; a whole sea lost because one animal could not be built.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { faunaRange } from '../../shared/faunaParams'
import { whaleSharkMinDepth } from '../../shared/whaleSharkParams'
import { WAVE_MAX_AMPLITUDE } from '../../shared/water/waves'
import { wrapCoord } from '../../shared/wrap'
import { BENTHIC_STRIDE, worldReefLayout } from '../../src/world/terrain/benthic'
import { buildSeabedLifeLayout, worldSeabedSites } from '../../src/world/terrain/SeabedLife'
import { structuralOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { reefCatalog } from '../../src/world/terrain/sceneryCatalog'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { params } from '../../shared/params'
import type { Game, System } from '../../src/core/Game'
import { setWorldVehicles } from '../../src/world/people'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { seaFrozen } from '../../src/world/terrain/seaIce'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { forEachWildlife, wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { createTropicSea, TROPIC_SEA, TROPIC_SEA_FAMILY, type TropicSeaPart } from '../../src/world/creatures/seaFauna'
import { activeSeaFamily, fromEye2, levelAt, nearX, nearZ, newShielded } from '../../src/world/creatures/seaFauna/family'
import { placeRoot } from '../../src/world/creatures/seaFauna/rigs'
import { strokePhase, swimArm, swimBody, swimSpine, swimWave } from '../../src/world/creatures/seaFauna/swimBody'
import { activeTropicWhales } from '../../src/world/creatures/seaFauna/activeWhales'
import { BAY_DOLPHIN, DOLPHIN_POD, planTropicSea, TURTLES } from '../../src/world/creatures/seaFauna/world'
import { forEachWildlifeMark, wildlifeMarkSourceCount } from '../../src/world/wildlifeMarks'
import { lagoon } from '../../src/world/creatures/seaFauna/lagoon'
import { reef } from '../../src/world/creatures/seaFauna/reef'
import { dwellerPose, newSwimPose, podPose } from '../../src/world/creatures/swim/pose'
import { color } from '../../src/world/creatures/worldFauna/sculpt'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { sharedTerrain } from './sharedTerrain'

// Two real worlds: each costs seconds to generate, and the swim core's own file covers four seeds.
const SEEDS = [373048, 4242]

function worldFor(planet: string, seed: number) {
  applyPlanet(planet, seed)
  snapSeaLevel()
  return { data: sharedTerrain(seed, currentTerrainSettings()), sea: { sea: seaLevel(), seaKind: worldSeaKind.value, frozen: seaFrozen() } }
}
afterEach(() => {
  params.set('fauna.range', faunaRange.def.default)
  setWorldVehicles(() => [])
  setDayClock(() => Date.now() / 1000)
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

/** A metre and a half of plain fish that lives where the first den is. */
const fish: TropicSeaPart = ({ group, coat, fields }) => {
  const root = new THREE.Group()
  root.name = 'Plain fish'
  group.add(root)
  const body = swimSpine(root, [0.55, 0.25, -0.2, -0.6], 1), chest = body.spine[1]
  const grey = () => color(0x708090)
  swimBody(coat, body, [[-0.8, 0, 0.03, 0.02], [-0.4, 0, 0.1, 0.07], [0, 0, 0.18, 0.12], [0.4, 0, 0.14, 0.1], [0.7, 0, 0.04, 0.03]], grey, [
    { from: 2, to: 3, angle: Math.PI / 2, sections: [[0.2, 0, 0.1, 0.12, 0.03], [0.1, -0.02, 0.3, 0.06, 0.015], [0.02, -0.04, 0.45, 0.02, 0.005]], paint: grey, ...swimArm(chest, -0.05, 0, 0.1, 0, 0, 0.2) },
  ])
  const pose = newSwimPose(), asked = newSwimPose(), field = newShielded()
  let home = false
  return {
    update(frame, plan) {
      const den = plan.octopuses.dwellers[0]
      home = root.visible = den !== undefined
      if (!den) return
      dwellerPose(den, plan.bed, 0.8, frame.t, pose)
      const x = nearX(frame, pose.x), z = nearZ(frame, pose.z), d2 = fromEye2(frame, x, pose.y, z)
      placeRoot(root, pose, x, z, pose.pitch, pose.roll)
      swimWave(body, strokePhase(frame.t, 0.8, 0), 1, pose.roll, 0, 0, 0)
      root.visible = d2 < (80 * frame.view.reach) ** 2
      root.userData.level = levelAt(frame, d2, 10, 30)
      if (root.visible) fields.sync(field, { radius: 0.5, rx: 0.8, ry: 0.3, rz: 0.3 }, x, pose.y, z, pose.yaw, frame, false)
    },
    hide() { root.visible = false },
    visit(visit) { if (home) visit(pose.x, pose.y, pose.z, 0.8, 3, 'plain-fish', 'a plain fish', true, 0) },
    whereabouts(animal, t, plan) {
      const den = plan.octopuses.dwellers[0]
      if (animal !== 'plain-fish' || !den) return undefined
      const p = dwellerPose(den, plan.bed, 0.8, t, asked)
      return { x: p.x, y: p.y, z: p.z, hx: p.hx, hz: p.hz }
    },
    dispose() {},
  }
}

function mount(seed: number, parts: readonly TropicSeaPart[] = [fish]) {
  const { data } = worldFor('archipelago', seed)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), systems = new Set<System>()
  const game = { scene, camera, isPaused: false, add: (s: System) => systems.add(s), remove: (s: System) => systems.delete(s) }
  return { data, scene, camera, systems, game, family: createTropicSea({ data, game: game as unknown as Game }, parts) }
}
const told = () => {
  const out: unknown[][] = []
  forEachWildlife((...animal) => { if (animal[5] === 'plain-fish') out.push(animal) })
  return out
}
/** Every force field that hangs in the scene, lit or not. */
const shields = (scene: THREE.Scene) => {
  const out: THREE.Object3D[] = []
  scene.traverse(o => { if (o.name === 'creature-zorb-shield') out.push(o) })
  return out
}
/** Mounted, with the fish in view and its field lit by a car that has just run into it. */
function touched(parts?: readonly TropicSeaPart[]) {
  const sea = mount(373048, parts), room = 500000
  setDayClock(() => room)
  const at = sea.family.whereabouts('plain-fish', room)!
  sea.camera.position.set(at.x, at.y + 1, at.z + 4)
  sea.camera.updateMatrixWorld(true)
  sea.family.update(10)
  setWorldVehicles(() => [{ id: 1, x: at.x + 1, y: at.y, z: at.z, vx: -8, vy: 0, vz: 0, radius: 1.5 }])
  sea.family.update(10.05)
  expect(coats(sea.scene).filter(mesh => mesh.visible).length).toBe(1)
  expect(shields(sea.scene).filter(field => field.visible).length).toBe(1)
  return sea
}
const coats = (scene: THREE.Scene) => {
  const out: THREE.SkinnedMesh[] = []
  scene.traverse(o => { if (o instanceof THREE.SkinnedMesh && o.name.startsWith('Plain fish')) out.push(o) })
  return out
}

describe('travelling swimmers', () => {
  it('lets the spinner close and open its left fin smoothly when picking up and dropping seaweed', () => {
    const { family, scene, camera } = mount(373048, [lagoon])
    try {
      const { dolphins, sea } = family.plan()
      // The one by the beach takes no part.
      const passes = dolphins.events.filter(e => e.kind === 'pass' && e.member !== BAY_DOLPHIN && e.turns !== BAY_DOLPHIN)
      expect(passes.length).toBeGreaterThan(0)
      let room = 0
      setDayClock(() => room)
      const pose = newSwimPose()
      for (const pass of passes) {
        for (const [member, edge] of [[pass.member, pass.start], [pass.turns, pass.start + pass.duration]]) {
          podPose(dolphins, sea, member, edge, pose)
          camera.position.set(pose.x, pose.y + 1, pose.z + 3)
          const root = scene.getObjectByName('Spinner dolphin ' + member)!
          const fin = root.getObjectsByProperty('name', 'fin').find(j => j.position.z < 0)!
          const at = (offset: number) => {
            room = edge + offset
            family.update(room)
            expect(root.visible).toBe(true)
            return fin.quaternion.clone()
          }
          // A snap survives subdivision. Even a fast stroke should share
          // its turn across the frame instead of spending it in the middle 1/32.
          const half = 1 / 120
          const first = at(-half), before = at(-half / 32), after = at(half / 32), last = at(half)
          const turn = first.angleTo(before) + before.angleTo(after) + after.angleTo(last)
          expect(before.angleTo(after)).toBeLessThan(turn / 4 + 1e-5)
        }
      }
    } finally { family.dispose() }
  })

  it.each([8526, 4242])('keeps the whole circuit over water and rests clear of the bed in world %i', seed => {
    const { data, sea } = worldFor('archipelago', seed)
    const plan = planTropicSea(data, sea)
    expect(plan.dolphins.members).toHaveLength(DOLPHIN_POD.members)
    expect(plan.turtles).toHaveLength(TURTLES)
    const p = newSwimPose()
    for (const pod of [plan.dolphins, ...plan.turtles]) {
      let rested = false
      for (let m = 0; m < pod.members.length; m++) for (let t = 0; t < pod.path.period; t += 1.5) {
        podPose(pod, plan.sea, m, t, p)
        const depth = plan.sea.oceanDepthAt(p.x, p.z)
        if (!(Number.isFinite(p.yaw + p.pitch + p.roll + p.speed) && depth > 0 && p.y >= sea.sea - depth &&
            (p.air > 0 || p.upright > 0 || p.y <= sea.sea))) throw Error(`Swimmer outside water at ${t} s`)
        if (p.rest === 1) {
          rested = true
          if (p.speed > .1 || p.breath > 0) throw Error('A resting turtle is still swimming')
        }
      }
      if (pod.options.restFor) expect(rested).toBe(true)
    }
  })

  it('warms the swimmers before play and keeps Search and the pod mark accurate across a sea change', async () => {
    const sources = wildlifeMarkSourceCount()
    const room = 1_800_000_000
    setDayClock(() => room)
    const { data, scene, camera, family, systems } = mount(8526, [lagoon])
    const reported = () => {
      const positions: number[][] = []
      forEachWildlife((x, y, z, _r, _margin, name) => {
        if (name === 'spinner-dolphins' || name === 'bay-dolphin' || name === 'green-turtles') positions.push([x, y, z])
      })
      return positions
    }
    const marks = () => {
      const positions: number[][] = []
      forEachWildlifeMark(mark => {
        if (mark.kind === 'dolphin') positions.push([wrapCoord(mark.x, data.size), wrapCoord(mark.z, data.size)])
      })
      return positions
    }
    try {
      const locations = reported()
      expect(locations).toHaveLength(DOLPHIN_POD.members + TURTLES)
      const here = family.whereabouts('spinner-dolphins', room)!
      camera.position.set(here.x, here.y + 1, here.z + 3)
      camera.updateMatrixWorld(true)
      family.update(1)
      const warmed = new Map<THREE.Material, string>()
      for (const system of systems) {
        for (const mesh of system.precompileMeshes?.() ?? []) {
          const material = (mesh as THREE.Mesh).material as THREE.Material
          warmed.set(material, material.customProgramCacheKey())
        }
        await system.warmCpuDuringBatch?.(async () => {})
      }
      let near = false
      scene.traverseVisible(o => {
        if (!(o instanceof THREE.SkinnedMesh) || !o.name.startsWith('Spinner dolphin')) return
        near = true
        expect(warmed.get(o.material)).toBe(o.material.customProgramCacheKey())
      })
      expect(near).toBe(true)
      expect(marks()).toEqual(locations.slice(0, DOLPHIN_POD.members).map(([x,,z]) => [x, z]))
      family.whereabouts('green-turtles', room + 6000)
      expect(reported()).toEqual(locations)
      params.set('world.seaKind', 0)
      family.update(1.1)
      expect(reported()).toEqual([])
      expect(marks()).toEqual([])
      expect(family.whereabouts('green-turtles', room)).toBeUndefined()
    } finally {
      params.set('world.seaKind', 1)
      family.dispose()
    }
    expect(wildlifeMarkSourceCount()).toBe(sources)
  })
})

describe('homes in the Tropic sea', () => {
  // The public sea had no circle. Probe whole footprints, including the outermost
  // tips of the ridges, against the real ground and the reef's occupied radii.
  it('keeps a den, a colony and a full sand circle submerged clear of coral', () => {
    for (const seed of [8526, 41, 373048, 4242, 90210, 1, 2, 7, 13, 77, 1009, 349433, 894493, ...Array.from({ length: 28 }, (_, i) => 5000 + i * 7919)]) {
      const { data, sea } = worldFor('archipelago', seed), plan = planTropicSea(data, sea)
      const ground = new HeightSampler(data), reef = worldReefLayout(data, sea.sea).instances
      const structures = structuralOccupancy(data)
      const { patches, kelp } = worldSeabedSites(data, sea.sea)
      const previous: { x: number; z: number; range: number }[] = []
      for (const [kind, radius] of [['puffers', 1.1], ['octopuses', 0.6], ['eels', 3.6]] as const) {
        const homes = plan[kind].dwellers
        expect(homes.length, `${kind} on ${seed}`).toBeGreaterThan(0)
        for (const { x, y, z } of homes) {
          expect(y).toBeCloseTo(ground.heightAt(x, z), 5)
          expect(structures.overlaps(x, z, radius), `${kind} under a structure on ${seed}`).toBe(false)
          if (!patches) throw Error('Missing seabed on ' + seed)
          for (let i = 0; i < patches.length; i += 3) {
            const dx = wrapCoord(patches[i] - x, data.size), dz = wrapCoord(patches[i + 1] - z, data.size)
            if (dx * dx + dz * dz < (radius + patches[i + 2]) ** 2) throw Error(`${kind} on ${seed} overlaps a seabed plant or cobble`)
          }
          for (const p of kelp) {
            const dx = wrapCoord(p.x - x, data.size), dz = wrapCoord(p.z - z, data.size)
            if (dx * dx + dz * dz < (radius + p.girth) ** 2) throw Error(`${kind} on ${seed} overlaps kelp`)
          }
          const { range } = plan[kind].options
          for (const other of previous) {
            const dx = wrapCoord(other.x - x, data.size), dz = wrapCoord(other.z - z, data.size)
            expect(Math.hypot(dx, dz)).toBeGreaterThanOrEqual(range + other.range)
          }
          previous.push({ x, z, range })
          for (let i = 0; i < reef.length; i += BENTHIC_STRIDE) {
            const dx = wrapCoord(reef[i] - x, data.size), dz = wrapCoord(reef[i + 2] - z, data.size)
            const room = radius + reefCatalog[reef[i + 5]].radius * reef[i + 6]
            if (dx * dx + dz * dz < room * room) throw Error(`${kind} on ${seed} overlaps reef at ${reef[i]}, ${reef[i + 2]}`)
          }
          const sx = (ground.heightAt(x + 1, z) - ground.heightAt(x - 1, z)) / 2
          const sz = (ground.heightAt(x, z + 1) - ground.heightAt(x, z - 1)) / 2
          // Even the lowest possible wave trough must cover the whole home.
          for (let i = 0; i <= 16; i++) {
            const px = i ? x + radius * Math.cos(i * Math.PI / 8) : x
            const pz = i ? z + radius * Math.sin(i * Math.PI / 8) : z
            const height = ground.heightAt(px, pz), depth = sea.sea - height
            // A step bigger than the lowest ridge would swallow it or leave it floating.
            if (kind === 'puffers') expect(Math.abs(y + sx * (px - x) + sz * (pz - z) - height)).toBeLessThan(.02)
            expect(depth, `${kind} on ${seed}`).toBeGreaterThan(WAVE_MAX_AMPLITUDE)
            expect(plan.sea.oceanDepthAt(px, pz), `${kind} on ${seed}`).toBeGreaterThan(depth - 0.2)
          }
        }
      }
    }
  }, 180_000)

  it.each(SEEDS)('seed %i: every home is on open bed under salt water, and two players find it in the same place', seed => {
    // The order in which a client plants its seabed and finds the animals cannot move a home.
    const { data, sea } = worldFor('archipelago', seed), planted = { ...data }
    buildSeabedLifeLayout(planted, sea.sea, sea.seaKind, sea.frozen, true)
    const plan = planTropicSea({ ...data }, sea)
    // The host can move the whale routes without remaking the reef. A
    // friend arriving after the change must still see the same animals.
    const depth = whaleSharkMinDepth.value
    let again: ReturnType<typeof planTropicSea>
    try {
      params.set('water.whaleSharkMinDepth', 8)
      again = planTropicSea(planted, sea)
    } finally {
      params.set('water.whaleSharkMinDepth', depth)
    }
    for (const kind of ['octopuses', 'eels', 'puffers'] as const) {
      const { dwellers, options } = plan[kind]
      expect(dwellers.length, kind).toBeGreaterThan(0)
      expect(again[kind].dwellers).toEqual(dwellers)
      for (const { x, z } of dwellers) {
        const bed = plan.bed.oceanDepthAt(x, z)
        expect(bed).toBeGreaterThanOrEqual(options.minDepth)
        expect(bed).toBeLessThanOrEqual(options.maxDepth)
        // The coarse view counts wrecks and reefs as bed: no shallower than the ground says means nothing stands here.
        expect(plan.sea.oceanDepthAt(x, z)).toBeGreaterThan(bed - 0.25)
      }
    }
    expect(plan.corals.length).toBe(plan.octopuses.dwellers.length)
  })

  it.each(['volcanic', 'ice', 'moon', 'ares'])('%s has none', planet => {
    const { data, sea } = worldFor(planet, 373048), plan = planTropicSea(data, sea)
    expect([plan.octopuses, plan.eels, plan.puffers].flatMap(p => p.dwellers)).toEqual([])
    expect(TROPIC_SEA_FAMILY.matches(data)).toBe(false)
  })

  it('mounts on the Tropic world as soon as somebody lives there', () => {
    expect(TROPIC_SEA_FAMILY.matches(worldFor('archipelago', 373048).data)).toBe(TROPIC_SEA.length > 0)
  })
})

describe('the family in a game', () => {
  it.each(['reef', 'lagoon'])('keeps spots, pupils and shell markings on one coat with the %s built first', async first => {
    // Remember the colour graph after each painter. The last painter used
    // to replace the earlier one, even though all the UVs still survived.
    const layers = new Set<THREE.Node>()
    const order = [...TROPIC_SEA]
    if (first === 'lagoon') order.reverse()
    const parts = order.map((part): TropicSeaPart => function* (stage, plan) {
      const build = part(stage, plan)
      const animal = Symbol.iterator in build ? yield* build : build
      const colour = stage.coat.palette.fur.colorNode
      if ((part === reef || part === lagoon) && colour) layers.add(colour)
      return animal
    })
    const { scene, systems, family } = mount(8526, parts)
    try {
      for (const system of systems) await system.warmCpuDuringBatch?.(async () => {})
      // The octopus has a modelled pupil until the far level. The pupil
      // keeps its own patch even while the surrounding skin blushes.
      const coat = (name: string) => {
        const level = name === 'Day octopus' ? 'far' : 'middle'
        return scene.getObjectByName(name + ' 0, ' + level + ' coat') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardNodeMaterial>
      }
      const skin = coat('Pufferfish').material
      expect(layers.size).toBe(2)
      skin.colorNode?.traverse(node => { layers.delete(node) })
      expect(layers.size).toBe(0)
      for (const name of ['Pufferfish', 'Day octopus', 'Green sea turtle']) {
        const mesh = coat(name)
        expect(mesh.material).toBe(skin)
        const uv = mesh.geometry.getAttribute('uv')
        let painted = false
        for (let i = 0; i < uv.count; ++i) {
          const u = uv.getX(i)
          if (name === 'Green sea turtle' ? u < -4 : u > -2 && u < -1) { painted = true; break }
        }
        expect(painted, name).toBe(true)
      }
    } finally { family.dispose() }
  })

  it('draws whoever is near, answers where they are, holds every pose while paused and leaves nothing behind', () => {
    const sources = wildlifeSourceCount(), { scene, camera, systems, game, family } = mount(373048)
    let room = 500000
    setDayClock(() => room)
    const at = family.whereabouts('plain-fish', room)!
    expect(family.whereabouts('yeti', room)).toBeUndefined()
    // The far side of the seam: the nearest image is the one that is drawn.
    camera.position.set(at.x + family.plan().sea.size, at.y + 1, at.z + 4)
    camera.updateMatrixWorld(true)
    family.update(10)
    const root = scene.getObjectByName('Plain fish')!
    expect(root.visible).toBe(true)
    expect(root.position.distanceTo(camera.position)).toBeLessThan(6)
    expect(coats(scene).filter(mesh => mesh.visible).length).toBe(1)
    // Asked about another hour in between, as a link does.
    family.whereabouts('plain-fish', room + 5000)
    expect(told()).toEqual([[at.x, at.y, at.z, 0.8, 3, 'plain-fish', 'a plain fish', true, 0]])

    const bones = () => { scene.updateMatrixWorld(true); return coats(scene)[0].skeleton.bones.flatMap(b => b.matrixWorld.toArray()) }
    const held = bones()
    game.isPaused = true
    // Not a whole number of strokes later, or a moving tail would look held.
    room += 31.7
    family.update(40)
    expect(bones()).toEqual(held)
    game.isPaused = false
    family.update(40.1)
    expect(bones()).not.toEqual(held)
    // And from one frame to the next, as the game runs.
    for (let frame = 1; frame <= 30; frame++) {
      const before = bones()
      room += 1 / 60
      family.update(40.1 + frame / 60)
      expect(bones(), `frame ${frame}`).not.toEqual(before)
    }

    expect(systems.size).toBe(1)
    family.dispose()
    expect([systems.size, wildlifeSourceCount(), activeSeaFamily(), family.whereabouts('plain-fish', room)]).toEqual([0, sources, null, undefined])
    expect(coats(scene)).toEqual([])
  })

  it('goes on without a home when the sea is taken away in play, and no field stays lit where nobody is', () => {
    const { scene, family } = touched()
    // The host lets the lava in. The same frame plans again, and nobody has a home.
    params.set('world.seaKind', 0)
    family.update(10.1)
    expect(coats(scene).filter(mesh => mesh.visible)).toEqual([])
    expect(shields(scene)).toEqual([])
    expect(told()).toEqual([])
    expect(family.whereabouts('plain-fish', 500000)).toBeUndefined()
    params.set('world.seaKind', 1)
    family.update(10.15)
    expect(coats(scene).filter(mesh => mesh.visible).length).toBe(1)
    family.dispose()
  })

  it('takes its lit fields along when the animals are switched off, and when the world goes', () => {
    const off = touched()
    params.set('fauna.range', 0)
    off.family.update(10.1)
    expect(shields(off.scene)).toEqual([])
    off.family.dispose()
    params.set('fauna.range', faunaRange.def.default)
    const gone = touched()
    gone.family.dispose()
    expect(shields(gone.scene)).toEqual([])
    expect(gone.scene.children).toEqual([])
  })

  it('leaves no family, mist or map mark behind when a player changes worlds mid-build', () => {
    const { data } = worldFor('archipelago', 8526)
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const before = wildlifeSourceCount()
    const job = TROPIC_SEA_FAMILY.create({ data, game: { scene, camera } as unknown as Game })
    // One whale has a skin, the rest of the family is still loading.
    for (;;) {
      const step = job.next()
      if (step.done) {
        step.value.dispose()
        throw Error('No break during the whale build')
      }
      if (scene.getObjectByName('Tropic whale 0')) break
    }
    const mist = scene.getObjectByName('Whale breath') as THREE.Mesh
    const drop = vi.fn()
    mist.geometry.addEventListener('dispose', drop)
    job.return(undefined as never)
    expect(drop).toHaveBeenCalledOnce()
    expect(activeTropicWhales()).toBeNull()
    expect(wildlifeSourceCount()).toBe(before)
    expect(scene.children).toHaveLength(0)
  })

  it('keeps the other animals when one of them cannot be built', () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const broken: TropicSeaPart = ({ group, coat }) => {
      swimBody(coat, swimSpine(group, [0.2, -0.2], 1), [[-0.3, 0, 0.1, 0.1], [0.3, 0, 0.1, 0.1]], () => color(0x708090), [])
      throw Error('no such animal')
    }
    try {
      const { scene, systems, family } = touched([fish, broken])
      expect(said).toHaveBeenCalledTimes(1)
      expect(scene.children.filter(o => o.name === 'Tropic sea fauna').length).toBe(1)
      expect(systems.size).toBe(1)
      family.dispose()
      expect(scene.children).toEqual([])
    } finally { said.mockRestore() }
  })

  it('has every material it draws with in the loading cover', () => {
    const { scene, systems, family } = mount(373048), warmed = new Set<unknown>()
    for (const system of systems) for (const mesh of system.precompileMeshes?.() ?? []) warmed.add((mesh as THREE.Mesh).material)
    for (const mesh of coats(scene)) expect(warmed.has(mesh.material)).toBe(true)
    family.dispose()
  })

  it('keeps a skin whole where a fin grows out of it, at every distance and through a stroke', () => {
    const { scene, camera, family } = mount(373048), p = new THREE.Vector3(), still = new THREE.Matrix4()
    let room = 500000
    setDayClock(() => room)
    const at = family.whereabouts('plain-fish', room)!
    camera.position.set(at.x, at.y, at.z)
    camera.updateMatrixWorld(true)
    expect(coats(scene).length).toBe(3)
    for (const { geometry } of coats(scene)) {
      const faces = geometry.index!.array, edges = new Map<string, number>()
      for (let i = 0; i < faces.length; i += 3) for (let k = 0; k < 3; k++) {
        const a = faces[i + k], b = faces[i + (k + 1) % 3], key = a < b ? `${a} ${b}` : `${b} ${a}`
        edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1))
      }
      // Each edge is walked once each way, so nothing is open and no face is turned inside out.
      expect([...edges.values()].filter(Boolean)).toEqual([])
    }
    for (let second = 0; second < 8; second++) {
      room += 0.17
      family.update(10 + second * 0.17)
      scene.updateMatrixWorld(true)
      for (const mesh of coats(scene)) {
        const placed = skinPlacer(mesh, still)
        for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
          placed(i, p)
          if (!(p.distanceTo(mesh.skeleton.bones[0].getWorldPosition(new THREE.Vector3())) < 3)) throw Error(`${mesh.name}: a point left the body`)
        }
      }
    }
    family.dispose()
  })
})
