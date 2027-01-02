import { Vector3 } from 'three/webgpu'
import { beforeAll, expect, it } from 'vitest'
import { Input } from '../../src/core/Input'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { chimeObstacles } from '../../src/world/chime/sites'
import { applyPlanet } from '../../src/world/planets'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { createTerrainColliders } from '../../src/world/terrain/collider'
import { fireBaseGround, fireSites } from '../../src/world/terrain/fireFlora/layout'
import { fireFootprint } from '../../src/world/terrain/fireFlora/plantFootprints'
import { generateTerrain } from '../../src/world/terrain/generate'
import { inLaunch, launchCorridor, touchesLaunch, type LaunchCorridor } from '../../src/world/terrain/launchCorridor'
import { plantBankStones } from '../../src/world/terrain/LavaBankRocks'
import { shelfColliderDesc, shelfProfile } from '../../src/world/terrain/obsidianBlades/shelf'
import { obsidianObstacles, sillSites } from '../../src/world/terrain/obsidianBlades/obstacles'
import { obsidianSites } from '../../src/world/terrain/obsidianFlora/grove'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)

it('gives a longer gap more run, including across the tile seam', () => {
  const lip = { x: -502, z: 0, dirX: 1, dirZ: 0, width: 22 }
  const short = launchCorridor(lip, 28, .7, 8, () => 0)!
  const long = launchCorridor(lip, 52, .7, 8, () => 0)!
  expect(long.run).toBeGreaterThan(short.run)
  const w = { size: 1024, fireShelves: [{ corridor: long }] }
  expect(inLaunch(w, lip.x - long.run + w.size + .1, 17.5)).toBe(true)
  expect(inLaunch(w, lip.x, 17.5)).toBe(false)
  expect(inLaunch(w, lip.x + long.end + 2, 0, 2.1)).toBe(true)
  expect(inLaunch(w, lip.x + long.fullEnd - 1, 12)).toBe(true)
  expect(inLaunch(w, lip.x + long.fullEnd + 1, 12)).toBe(false)
  expect(inLaunch(w, lip.x + long.fullEnd + 1, 12, 2)).toBe(true)
  expect(inLaunch(w, lip.x + long.end - 1, 5)).toBe(true)
})

// A standing start with both the terrain and every shelf collider in place.
// Throttle and steering are the only inputs after the initial pose.
function drive(ground: HeightSampler, c: LaunchCorridor, heavy = false, rollout = 0) {
  const d = ground.data, h = harness(undefined, false)
  try {
    const y = (x: number, z: number) => ground.heightAt(x, z)
    createTerrainColliders(h.world, d, c.x, c.z)
    for (const shelf of d.fireShelves!) h.world.createCollider(shelfColliderDesc(shelf, y, d.cell))
    const { liquid } = fireBaseGround(ground)
    Object.assign(h.terrain, {
      size: d.size, heightAt: y, normalAt: ground.normalAt.bind(ground),
      liquidLevelAt: liquid, liquidHeightAt: liquid,
      liquidKindAt: (x: number, z: number) => liquid(x, z) > y(x, z) ? 'lava' : null,
    })
    const input = new Input(new EventTarget() as unknown as Window)
    const game = h.game as unknown as { input: Input; time: number }
    game.input = input
    game.time = 0
    const u = c.dirX, v = c.dirZ, x = c.x - c.run * u, z = c.z - c.run * v
    const car = heavy
      ? new Cyber(h.game, h.terrain, new Vector3(x, y(x, z) + 2, z), 0, undefined, 3)
      : new MiraBuggy(h.game, h.terrain, new Vector3(x, y(x, z) + 1.1, z))
    car.isLocal = true
    const angle = Math.atan2(-u, -v)
    car.body.setRotation({ x: 0, y: Math.sin(angle / 2), z: 0, w: Math.cos(angle / 2) }, true)
    // Measure to the wet edge under the flight path. A wheel on the
    // rising bank can be dry well before the vehicle has crossed.
    let wetEdge = -1
    for (let step = 0; step <= c.gap * 10; step++) {
      const x = c.x + u * step / 10, z = c.z + v * step / 10
      if (liquid(x, z) > y(x, z)) wetEdge = step / 10
    }
    if (wetEdge < 0) return false
    let flew = false, landed = 0, first = Infinity
    for (let i = 0; i < 700; i++) {
      const p = car.body.translation(), q = car.body.rotation()
      const along = (p.x - c.x) * u + (p.z - c.z) * v, side = (p.x - c.x) * v - (p.z - c.z) * u
      if (p.y <= liquid(p.x, p.z) || car.lavaDepth > 0 || Math.abs(side) > c.width / 2) return false
      const contact = car.wheelsGrounded > 0
      if (along > c.gap * .3 && along < c.gap * .7) {
        if (contact) return false
        flew = true
      }
      if (contact && flew) first = Math.min(first, along)
      landed = contact && along > c.gap ? landed + 1 : 0
      if (flew && landed >= 8 && along >= first + rollout) return first >= wetEdge + 2
      const a = -2 * (q.x * q.z + q.w * q.y), b = 2 * (q.x * q.x + q.y * q.y) - 1
      const error = Math.atan2(v + side * .045 * u, u - side * .045 * v) - Math.atan2(b, a)
      input.state.x = contact ? Math.max(-1, Math.min(1, Math.atan2(Math.sin(error), Math.cos(error)) * 2.5)) : 0
      input.state.y = contact && i >= 45 ? 1 : 0
      h.step(car)
      game.time += FIXED_DT
    }
    return false
  } finally {
    h.world.free()
  }
}

it.each([255104, 982014, 151831, 397952, 3, 7])('leaves the jump clear and drives across the lava from rest on %i', seed => {
  applyPlanet('volcanic', seed, { nameSeed: seed === 255104 ? 453823853 : 0, fresh: true, resetWorld: true, source: 'preset' })
  const d = generateTerrain(seed, currentTerrainSettings())
  sealSeam(d)
  const sealed = new HeightSampler({ ...d, heights: d.heights.slice() })
  applyRealHoleOpenings(d)
  const ground = new HeightSampler(d), base = fireBaseGround(ground)
  // A restored patch can lift the deck at the toe or undo the grading
  // under the wheels even when the centre of the lip is clear.
  for (const shelf of d.fireShelves ?? []) {
    const c = shelf.corridor!
    const deck = (sampler: HeightSampler) => {
      const p = shelfProfile(shelf, sampler.heightAt.bind(sampler), d.cell)
      return p.indices.slice(0, p.walls).map(i => p.points[i].y)
    }
    expect(deck(ground)).toEqual(deck(sealed))
    for (const [from, to] of [[-c.run, 0], [c.gap, c.fullEnd]]) {
      for (let i = 0; i <= Math.ceil((to - from) * 2); i++) for (let w = -6; w <= 6; w++) {
        const t = Math.min(to, from + i * .5)
        const x = c.x + t * c.dirX + w * c.dirZ, z = c.z + t * c.dirZ - w * c.dirX
        if (ground.heightAt(x, z) !== sealed.heightAt(x, z)) throw new Error(`Cave changed launch ground at ${x}, ${z}`)
      }
    }
  }
  const plants = fireSites(ground, base.liquid, base.banks)
  // A trunk beside a graded lane must still sit on the finished ground.
  expect(plants.filter(p => p.y !== ground.heightAt(p.x, p.z))).toEqual([])
  const obstacles = [
    ...(d.bladeClusters ?? []), ...sillSites(d.lava.rivers), ...chimeObstacles(d, 'route'),
    ...plants.map(fireFootprint).filter(p => p.trunkRadius > 0).map(p => ({ ...p, radius: p.reach })),
    ...obsidianSites(ground, [], base).filter(p => p.trunkRadius > 0),
    ...plantBankStones(base.banks, { world: d, size: d.size, heightAt: ground.heightAt.bind(ground),
      roadDistanceAt: () => Infinity }, seed).map(p => ({ ...p, radius: Math.max(p.sx, p.sz) })),
  ]
  expect(obstacles.filter(p => inLaunch(d, p.x, p.z, p.radius))).toEqual([])
  const crossings = (d.fireShelves ?? []).filter(s => s.overRiver)
  const near = (c: LaunchCorridor) => Math.hypot(c.x + c.dirX * c.gap / 2 + 213.7, c.z + c.dirZ * c.gap / 2 + 47.1)
  const routes = crossings.map(s => s.corridor!)
  const distinct = new Set(routes.map(c => [
    Math.round(c.x + c.gap * .5 * c.dirX), Math.round(c.z + c.gap * .5 * c.dirZ),
  ].join(',')))
  expect(distinct.size).toBeGreaterThanOrEqual(2)
  if (seed === 255104) {
    routes.sort((a, b) => near(a) - near(b))
    expect(near(routes[0])).toBeLessThan(55)
    // At this fork the trees used to block the return. Clearing them
    // must still leave a jump from that bank, with room to stop.
    const out = routes[0]
    const back = crossings.find(s => Math.hypot(s.x + 190, s.z + 33) < 80 &&
      s.dirX * out.dirX + s.dirZ * out.dirZ < -.65)
    if (!back?.corridor) throw new Error('No return jump at the river fork')
    // Neither landing may run into the other deck.
    const [forwardPlate, returnPlate] = obsidianObstacles([], [crossings.find(s => s.corridor === out)!, back])
    expect(touchesLaunch(out, returnPlate.x, returnPlate.z, returnPlate.radius, d.size)).toBe(false)
    expect(touchesLaunch(back.corridor, forwardPlate.x, forwardPlate.z, forwardPlate.radius, d.size)).toBe(false)
    expect(drive(ground, back.corridor, false, 30)).toBe(true)
  }
  expect(drive(ground, routes[0])).toBe(true)
  expect(routes.some(c => drive(ground, c, true))).toBe(true)
})
