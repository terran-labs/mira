import { expect, it } from 'vitest'
import { Mesh, PerspectiveCamera, Raycaster, Scene, Vector3 } from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { createMountainGoats } from '../../src/world/creatures/worldFauna/goats'
import { goatBands, goatLinger, goatMineral, goatPace, goatScurry } from '../../shared/faunaParams'
import { BUGGY_EYE, BUGGY_REST } from '../../src/core/chaseStand'
import { drain } from '../../src/core/sliced'
import { creaturePose, newCreaturePose } from '../../src/world/creatures/pose'
import { planGoats } from '../../src/world/creatures/worldFauna/goatHabitat'
import { blockedSalt, saltPlaces, saltPose, saltTime, type SaltVisit } from '../../src/world/creatures/worldFauna/goatSalt'
import { applyPlanet } from '../../src/world/planets'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { GoatTrails, mineralLines, ribbon } from '../../src/world/terrain/goatTrails/GoatTrails'
import { mineralMesh, mineralSurface } from '../../src/world/terrain/goatTrails/mineral'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

it('the height a goat feels is the same surface the player sees', () => {
  const mesh = mineralMesh(), ground = (x: number, z: number) => x * .18 + z * .09
  try {
    const surface = mineralSurface({ x: 0, z: 0, hx: .6, hz: .8 }, ground, { x: .25, z: .1 }, { x: 3, z: -13 }, { x: -.32, z: .2 })
    surface.seat(mesh)
    const ray = new Raycaster(new Vector3(), new Vector3(0, -1, 0))
    for (let x = -.71; x < .7; x += .093) for (let z = -.81; z < .85; z += .11) {
      ray.ray.origin.set(x, 2, z)
      const hit = ray.intersectObject(mesh)[0]
      expect(surface.height(x, z)).toBeCloseTo(Math.max(ground(x, z), hit?.point.y ?? -Infinity), 5)
    }
  } finally { mesh.geometry.dispose(); mesh.material.dispose() }
})

it('the same four turns fit the existing pause and yield to a parked vehicle', () => {
  const seed = 373048
  applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
  const data = generateTerrain(seed, currentTerrainSettings()), sampler = new HeightSampler(data)
  const trees = forestOccupancy(data)
  const clear = (x: number, z: number, r: number) => !trees.overlaps(x, z, r)
  const { plan } = planGoats(data, sampler, { bands: goatBands.value, linger: goatLinger.value, pace: goatPace.value, scurry: goatScurry.value }, clear)
  const sites = new Map<typeof plan.groups[number], SaltVisit>()
  const group = plan.groups[0], cycle = group.cycle
  drain(saltPlaces({ data, sampler, clear, liquidHeightAt: () => -Infinity }, [group], sites))
  const site = sites.get(group)!
  expect(site).toBeDefined()
  expect(group.cycle).toBe(cycle)
  const land = (x: number, z: number) => sampler.heightAt(x, z)
  const car = (x: number, z: number) => ({ x, z, id: 1, y: land(x, z) + .69, hull: 2.5 })
  expect(blockedSalt(site, [car(site.x, site.z)], data.size)).toBe(true)
  expect(blockedSalt(site, [car(site.park.x, site.park.z)], data.size)).toBe(false)
  // The rock itself used to mask the kid's nose even with a clear view across terrain.
  const kid = site.walks[1].at, reach = goatMineral.reach * group.members[1].spec.scale
  const x = kid.x + kid.hx * reach, z = kid.z + kid.hz * reach
  const eye = land(site.park.x, site.park.z) + BUGGY_EYE + BUGGY_REST
  const nose = site.rock.height(x, z)
  const billy = site.walks[3].at, adult = goatMineral.reach * group.members[3].spec.scale
  expect(nose).toBeLessThan(site.rock.height(billy.x + billy.hx * adult, billy.z + billy.hz * adult))
  for (let i = 1; i <= 40; i++) {
    const t = i / 400
    const rim = site.rock.height(x + (site.park.x - x) * t, z + (site.park.z - z) * t)
    expect(rim).toBeLessThan(nose + .015 + (eye - nose) * t)
  }
  const turns = site.walks.map(w => w.down)
  const order = [...turns].sort((a, b) => a - b)
  expect(order.indexOf(turns[1])).toBe(order.indexOf(turns[3]) + 1)
  for (let i = 1; i < order.length; i++) expect(order[i] - order[i - 1]).toBeGreaterThanOrEqual(goatMineral.turn - 1e-6)
  for (const [i, walk] of site.walks.entries()) {
    const { at, start, end, down } = walk
    expect(blockedSalt(site, [car(at.x + data.size, at.z)], data.size)).toBe(true)
    const pose = newCreaturePose(4), member = group.members[i]
    for (const t of [start, end - 1e-6]) {
      creaturePose(plan, 0, i, site.first + t, land, pose)
      expect(pose.moving).toBe(false)
      const { x, z } = pose
      saltPose(member, walk, t, site.rock.height, pose)
      expect(Math.hypot(pose.x - x, pose.z - z)).toBeLessThan(.001)
    }
    for (const lap of [0, 1, 1000000]) {
      const t = saltTime(group, site, site.first + lap * cycle + down + goatMineral.turn / 2)
      const bite = saltPose(member, walk, t, site.rock.height, pose)
      expect(bite?.feed).toBeCloseTo(1)
      for (const foot of pose.feet) expect(foot.y).toBeCloseTo(site.rock.height(foot.x, foot.z))
    }
  }

  // A fold in the bare ring puts a second layer of soil over the first.
  const rim = ribbon([mineralLines(site, .2)[0]], () => 0)
  try {
    const p = rim.getAttribute('position'), indices = rim.getIndex()!.array
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i], b = indices[i + 1], c = indices[i + 2]
      const abx = p.getX(b) - p.getX(a), abz = p.getZ(b) - p.getZ(a)
      expect(abz * (p.getX(c) - p.getX(a)) - abx * (p.getZ(c) - p.getZ(a))).toBeGreaterThan(0)
    }
  } finally { rim.dispose() }

  // Only the arrival family is prepared under cover. Its visits extend the
  // map held by the existing grass and the same ribbon draw, exactly once.
  const covered = { scene: new Scene(), camera: new PerspectiveCamera(), isPaused: false, worldInView: false } as unknown as Game
  const family = createMountainGoats({ game: covered, data, sampler, clear, liquidHeightAt: () => -Infinity })
  const trails = new GoatTrails(covered.scene, sampler, { at: () => 0, sun: new Vector3(0, 1, 0) })
  try {
    trails.update(family.bands(), covered.camera, false)
    trails.finishEntry()
    const map = trails.map!, chunks = trails.group.children.length, triangles = trails.triangles()
    expect(family.seams.size).toBe(0)
    family.prepareSeam(site.park.x, site.park.z)
    expect(family.seams.size).toBe(1)
    trails.wearSeams(family)
    expect(trails.map).toBe(map)
    expect(trails.group.children.length).toBe(chunks)
    expect(map.wearAt(site.x + site.hx * goatMineral.halfLength, site.z + site.hz * goatMineral.halfLength)).toBeGreaterThan(0)
    const drawn = trails.triangles()
    expect(drawn).toBeGreaterThan(triangles)
    // A mineral ring with the ordinary hard-ground mask has no worn edge.
    expect(trails.group.children.some(mesh => {
      if (!(mesh instanceof Mesh)) return false
      const trail = mesh.geometry.getAttribute('trail'), lies = mesh.geometry.getAttribute('lies')
      for (let i = 0; i < trail.count; i++) {
        if (trail.getY(i) >= 2 && lies.getZ(i) < 0) return true
      }
      return false
    })).toBe(true)
    trails.wearSeams(family)
    expect(trails.triangles()).toBe(drawn)
  } finally { trails.dispose(); family.dispose() }

  // Join with a hole already cut across the stop, undo it, then cut it again.
  const heights = data.heights.slice()
  const cell = (p: number) => Math.round((p + data.size / 2) / data.cell)
  const r = Math.ceil(5 / data.cell)
  for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) {
    heights[(cell(site.z) + j) * data.resolution + cell(site.x) + i] -= 2
  }
  const cut = { ...data, made: data, heights }
  const game = { scene: new Scene(), camera: new PerspectiveCamera(), isPaused: false } as unknown as Game
  game.camera.position.set(site.park.x, eye, site.park.z)
  const ctx = { game, data: cut, sampler: new HeightSampler(cut), clear, asMade: { clear }, liquidHeightAt: () => -Infinity }
  const goats = createMountainGoats(ctx)
  try {
    expect(goats.bands().plan.groups).toHaveLength(plan.groups.length - 1)
    ctx.sampler.data = data
    goats.reseat!({ ...ctx, data })
    goats.update(1)
    const restored = goats.mineral(goats.bands().plan.groups[0])!
    expect(restored.rock.y).toBeCloseTo(site.rock.y)
    const stone = game.scene.getObjectByName('Goat mineral seam')!
    expect(stone.visible && stone.parent!.visible).toBe(true)
    ctx.sampler.data = cut
    goats.reseat!(ctx)
    goats.update(2)
    expect(stone.visible && stone.parent!.visible).toBe(false)
  } finally { goats.dispose() }
}, 30000)
