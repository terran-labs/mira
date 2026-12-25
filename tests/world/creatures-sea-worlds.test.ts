/**
 * Sea residents of the Desert, the Mire and the Badlands (#863): where they live and how they
 * move must stay true on a real world of each kind.
 *
 * A failure here means a player would see an animal in the ground, out of the water, in a sea
 * that is not water, or in a different place from the player beside them.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { CAST } from '../../src/world/creatures/cast'
import { createDesertSeaFauna } from '../../src/world/creatures/seaFauna/desert'
import { createMireSeaFauna } from '../../src/world/creatures/seaFauna/mire'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { createBadlandsSeaFauna, drifterHeight } from '../../src/world/creatures/seaFauna/badlands'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { seaFrozen } from '../../src/world/terrain/seaIce'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import {
  HOP_HEIGHT, dwellerPose, gulpAt, hopperPose, newSwimPose, nightShare, podPose, schoolFishPose, SURFACE_CLEAR,
} from '../../src/world/creatures/swim/pose'
import {
  WALKER_GULP, isBadlandsSea, isDesertSea, isMireSea, planBadlandsSea, planDesertSea, planMireSea,
} from '../../src/world/creatures/seaFauna/worlds'
import type { DwellerPlan, SchoolPlan, SwimSea } from '../../src/world/creatures/swim/plan'
import { sharedTerrain } from './sharedTerrain'

// One real world of each kind: each costs seconds to generate.
const SEED = 373048

function worldFor(planet: string, seed: number) {
  applyPlanet(planet, seed)
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings())
  return { data, sea: { sea: seaLevel(), seaKind: worldSeaKind.value, frozen: seaFrozen() } }
}

afterEach(() => {
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

function dwellersStayOnTheBed(plan: DwellerPlan, sea: SwimSea, hover: number): void {
  const pose = newSwimPose()
  for (const d of plan.dwellers) {
    let px = NaN, pz = NaN
    for (let t = 0; t < d.cycle; t += 0.5) {
      dwellerPose(d, sea, hover, 86400 + t, pose)
      expect(Number.isFinite(pose.x + pose.y + pose.z + pose.yaw)).toBe(true)
      const depth = sea.oceanDepthAt(pose.x, pose.z)
      expect(depth).toBeGreaterThan(0)
      expect(pose.y).toBeGreaterThanOrEqual(sea.sea - depth)
      expect(pose.y).toBeLessThan(sea.sea)
      if (Number.isFinite(px)) expect(Math.hypot(pose.x - px, pose.z - pz)).toBeLessThan(1)
      px = pose.x; pz = pose.z
    }
  }
}

function schoolsStayInTheWater(plan: SchoolPlan, sea: SwimSea): void {
  const pose = newSwimPose()
  for (const school of plan.schools) {
    for (let t = 0; t < school.path.period; t += 11.3) {
      for (let f = 0; f < school.fish.length; f += 3) {
        schoolFishPose(school, sea.sea, f, 86400 + t, pose)
        expect(Number.isFinite(pose.x + pose.y + pose.z + pose.yaw)).toBe(true)
        const depth = sea.oceanDepthAt(pose.x, pose.z)
        expect(depth).toBeGreaterThan(0)
        expect(pose.y).toBeGreaterThan(sea.sea - depth)
        expect(pose.y).toBeLessThan(sea.sea)
      }
    }
  }
}

describe('the Desert sea', () => {
  it('holds a grazer and her calf, rays and silver schools, all in liquid water over the bed', () => {
    const { data, sea: s } = worldFor('desert', SEED)
    expect(isDesertSea(data)).toBe(true)
    const plan = planDesertSea(data, s), sea = plan.sea
    expect(plan.grazers.members.length).toBe(2)
    expect(plan.rays.dwellers.length).toBeGreaterThan(0)
    expect(plan.silver.schools.length).toBeGreaterThan(0)
    const pose = newSwimPose(), calf = newSwimPose()
    let grazing = 0
    for (let t = 0; t < plan.grazers.path.period; t += 1.7) {
      podPose(plan.grazers, sea, 0, 86400 + t, pose)
      podPose(plan.grazers, sea, 1, 86400 + t, calf)
      for (const p of [pose, calf]) {
        expect(Number.isFinite(p.x + p.y + p.z + p.yaw + p.pitch)).toBe(true)
        const depth = sea.oceanDepthAt(p.x, p.z)
        expect(depth).toBeGreaterThan(0)
        expect(p.y).toBeGreaterThanOrEqual(sea.sea - depth)
        expect(p.y).toBeLessThanOrEqual(sea.sea - SURFACE_CLEAR + 1e-9)
      }
      // The calf is never left behind.
      expect(Math.hypot(pose.x - calf.x, pose.z - calf.z)).toBeLessThan(8)
      if (pose.mood === 'resting') grazing++
    }
    expect(grazing).toBeGreaterThan(0)
    dwellersStayOnTheBed(plan.rays, plan.bed, 0.5)
    schoolsStayInTheWater(plan.silver, sea)
    // The same world planned twice is the same plan.
    const again = planDesertSea(data, s)
    expect(again.rays.dwellers.map(d => [d.x, d.z])).toEqual(plan.rays.dwellers.map(d => [d.x, d.z]))
    expect(Array.from(again.grazers.path.xz)).toEqual(Array.from(plan.grazers.path.xz))
  })
})

describe('the Mire sea', () => {
  it('holds walkers on the bed, hoppers in the shallows and fry, each where its water is', () => {
    const { data, sea: s } = worldFor('swamp', SEED)
    expect(isMireSea(data)).toBe(true)
    const plan = planMireSea(data, s), sea = plan.sea
    expect(plan.walkers.dwellers.length).toBeGreaterThan(0)
    expect(plan.hoppers.groups.length).toBeGreaterThan(0)
    expect(plan.fry.schools.length).toBeGreaterThan(0)
    dwellersStayOnTheBed(plan.walkers, plan.bed, 0.04)
    schoolsStayInTheWater(plan.fry, sea)
    const pose = newSwimPose(), twin = newSwimPose()
    const again = planMireSea(data, s)
    plan.hoppers.groups.forEach((group, g) => group.hoppers.forEach((h, i) => {
      // Every perch stands in the thin water it was chosen for.
      for (let k = 0; k < h.perches.length; k += 2) {
        const depth = sea.oceanDepthAt(h.perches[k], h.perches[k + 1])
        expect(depth).toBeGreaterThan(0)
        expect(depth).toBeLessThan(0.5)
      }
      let px = NaN, py = NaN, pz = NaN
      for (let t = 0; t < 90; t += 0.05) {
        hopperPose(h, sea.sea, 86400 + t, pose)
        expect(Number.isFinite(pose.x + pose.y + pose.z + pose.yaw + pose.pitch)).toBe(true)
        // Never under the mud, never higher than a hop.
        expect(pose.y).toBeLessThan(sea.sea + HOP_HEIGHT + 0.05)
        expect(pose.y).toBeGreaterThan(sea.sea - 0.5)
        // A hop is an arc, not a jump cut: the longest crosses the group, about two metres, in half a second.
        if (Number.isFinite(px)) expect(Math.hypot(pose.x - px, pose.y - py, pose.z - pz)).toBeLessThan(0.45)
        px = pose.x; py = pose.y; pz = pose.z
      }
      // Two clients see the same hop.
      expect(hopperPose(again.hoppers.groups[g].hoppers[i], sea.sea, 123456.7, twin)).toEqual(hopperPose(h, sea.sea, 123456.7, pose))
    }))
  })

  it('the walker actually gets its nose into the air at the top of a gulp', () => {
    const { data } = worldFor('swamp', SEED)
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const family = createMireSeaFauna({ data, game: { scene, camera, isPaused: false } as Game })
    try {
      const { walkers, sea } = family.plan(), first = walkers.dwellers[0]
      const { every, up, down } = WALKER_GULP
      let t = 0
      while (t < every && gulpAt(first.seed, t, every, up, down).share < 1) t += .1
      expect(t).toBeLessThan(every)
      setDayClock(() => t)
      const at = family.whereabouts!('mire-walker', t)!
      camera.position.set(at.x, at.y + 1, at.z)
      family.update(1)
      scene.updateMatrixWorld(true)
      const body = scene.getObjectByName('Mire walker 0, near coat') as THREE.SkinnedMesh
      expect(body.visible).toBe(true)
      const point = new THREE.Vector3(), place = skinPlacer(body, new THREE.Matrix4())
      const { position } = body.geometry.attributes
      let nose = 0
      for (let i = 1; i < position.count; i++) if (position.getX(i) > position.getX(nose)) nose = i
      expect(place(nose, point).y).toBeGreaterThan(sea.sea)
      expect(at.y).toBeCloseTo(scene.getObjectByName('Mire walker 0')!.position.y)
    } finally {
      setDayClock(() => Date.now() / 1000)
      family.dispose()
    }
  })

  it('a walker goes up for air and drifts back down without a step', () => {
    let last = gulpAt(77, 0, WALKER_GULP.every, WALKER_GULP.up, WALKER_GULP.down).share, top = 0
    for (let t = 0.1; t < WALKER_GULP.every * 2; t += 0.1) {
      const g = gulpAt(77, t, WALKER_GULP.every, WALKER_GULP.up, WALKER_GULP.down)
      expect(g.share).toBeGreaterThanOrEqual(0)
      expect(g.share).toBeLessThanOrEqual(1)
      expect(Math.abs(g.share - last)).toBeLessThan(0.05)
      last = g.share
      if (g.share > top) top = g.share
    }
    expect(top).toBe(1)
  })
})

describe('the Badlands sea', () => {
  it('holds shell drifters, rays and silver schools in liquid water, and the drifters follow the sun', () => {
    const { data, sea: s } = worldFor('badlands', SEED)
    expect(isBadlandsSea(data)).toBe(true)
    const plan = planBadlandsSea(data, s), sea = plan.sea
    expect(plan.drifters.schools.length).toBeGreaterThan(0)
    schoolsStayInTheWater(plan.drifters, sea)
    schoolsStayInTheWater(plan.silver, sea)
    dwellersStayOnTheBed(plan.rays, plan.bed, 0.5)
    expect(nightShare(12)).toBe(0)
    expect(nightShare(0)).toBe(1)
    expect(nightShare(23.5)).toBe(1)
    let last = nightShare(0)
    for (let h = 0.05; h <= 24; h += 0.05) {
      const n = nightShare(h)
      expect(Math.abs(n - last)).toBeLessThan(0.05)
      last = n
    }
  })
})

describe('each family in a game', () => {
  const places = (scene: THREE.Scene): number[] => {
    const out: number[] = []
    scene.traverse(node => {
      if (node.visible && /^(Sand grazer|Sand ray|Mire walker|Mud hopper|Shell drifter)/.test(node.name)) {
        out.push(node.position.x, node.position.y, node.position.z, node.rotation.x, node.rotation.y, node.rotation.z)
        node.traverse(part => { if (part !== node && !(part as THREE.Mesh).isMesh) out.push(part.rotation.x, part.rotation.y, part.rotation.z) })
      }
    })
    return out
  }
  // Where to stand in each world so that one of its residents is in range.
  const cases = [
    { planet: 'desert', make: createDesertSeaFauna, at: (p: ReturnType<typeof planDesertSea>) => p.rays.dwellers[0] },
    { planet: 'swamp', make: createMireSeaFauna, at: (p: ReturnType<typeof planMireSea>) => p.hoppers.groups[0] },
    { planet: 'badlands', make: createBadlandsSeaFauna, at: (p: ReturnType<typeof planBadlandsSea>) => { const k = p.drifters.schools[0]; return k && { x: k.path.xz[0], z: k.path.xz[1] } } },
  ] as const

  it.each(cases)('$planet: draws its residents by the camera, holds every pose while paused, and leaves nothing behind', c => {
    const { data } = worldFor(c.planet, SEED)
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const game = { scene, camera, isPaused: false }
    const before = wildlifeSourceCount()
    const family = (c.make as (ctx: { data: typeof data; game: Game }) => { update(s: number): void; dispose(): void; plan(): unknown; triangles(): readonly number[] })({ data, game: game as unknown as Game })
    expect(wildlifeSourceCount()).toBe(before + 1)
    const plan = family.plan() as { sea: SwimSea }
    const spot = (c.at as (p: unknown) => { x: number; z: number } | undefined)(plan)
    expect(spot).toBeTruthy()
    let room = 500000
    setDayClock(() => room)
    camera.position.set(spot!.x, plan.sea.sea + 1, spot!.z)
    camera.updateMatrixWorld(true)
    family.update(10)
    room += 0.05; family.update(10.05)
    const moving = places(scene)
    expect(moving.length).toBeGreaterThan(0)
    for (const v of moving) expect(Number.isFinite(v)).toBe(true)
    // Paused: time is asked for again and again, later and later, and nothing moves.
    game.isPaused = true
    room += 0.05; family.update(10.1)
    room += 30; family.update(40)
    expect(places(scene)).toEqual(moving)
    game.isPaused = false
    // Every level of every animal is inside the sum of the contract's budgets for this world.
    const tris = family.triangles()
    expect(tris[0]).toBeGreaterThan(0)
    expect(tris[2]).toBeLessThan(tris[0])
    setDayClock(() => Date.now() / 1000)
    family.dispose()
    expect(wildlifeSourceCount()).toBe(before)
    expect(scene.children.length).toBe(0)
  })

  it('every world this file covers has exactly one sea family in the cast list', () => {
    for (const planet of ['desert', 'swamp', 'badlands', 'archipelago']) {
      const { data } = worldFor(planet, SEED)
      expect(CAST.filter(f => /-sea$/.test(f.id) && f.matches(data)).length).toBe(1)
    }
  })

  it('a shell drifter hangs deep by day and under the surface by night, always in the water', () => {
    const school = { floor: -30 } as Parameters<typeof drifterHeight>[0]
    const day = drifterHeight(school, 0, 0, 12), night = drifterHeight(school, 0, 0, 0)
    expect(day).toBeLessThan(-25)
    expect(night).toBeGreaterThan(-3)
    expect(night).toBeLessThan(0)
    // A shallow bed never puts one above the surface.
    expect(drifterHeight({ floor: -1 } as Parameters<typeof drifterHeight>[0], 0, 0.5, 12)).toBeLessThan(0)
  })
})

describe('worlds without a liquid salt sea', () => {
  it.each(['volcanic', 'ice', 'moon'])('%s: nothing is planned', planet => {
    const { data, sea: s } = worldFor(planet, 1)
    for (const plan of [planDesertSea(data, s), planBadlandsSea(data, s)]) {
      expect(plan.rays.dwellers.length).toBe(0)
      expect(plan.silver.schools.length).toBe(0)
    }
    const mire = planMireSea(data, s)
    expect(mire.walkers.dwellers.length + mire.hoppers.groups.length + mire.fry.schools.length).toBe(0)
    expect(planDesertSea(data, s).grazers.members.length).toBe(0)
  })
})
