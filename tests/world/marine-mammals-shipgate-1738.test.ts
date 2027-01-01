import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { flashSwitches } from '../../src/core/flashSwitches'
import type { Game, System } from '../../src/core/Game'
import { seaSkin, SEA_SKIN_ROUGHNESS } from '../../src/world/creatures/seaFauna/skin'
import { turtleDetail } from '../../src/world/creatures/seaFauna/models/turtle'
import { iceSkin, ICE_SKIN_ROUGHNESS } from '../../src/world/creatures/iceFauna/skin'
import { MONK_SEAL_NEAR_DESKTOP, MONK_SEAL_NEAR_MOBILE } from '../../src/world/creatures/monkSeals'
import { sealAt } from '../../src/world/creatures/monkSeals/round'
import type { Beach } from '../../src/world/creatures/monkSeals/beach'
import { NARWHAL_LEVELS, SEAL_LEVELS } from '../../src/world/creatures/iceFauna'
import { walrusLife } from '../../src/world/creatures/iceFauna/walrus'
import { DOLPHIN_NEAR, TURTLE_NEAR } from '../../src/world/creatures/seaFauna/lagoon'
import { OCTOPUS_NEAR, EEL_NEAR } from '../../src/world/creatures/seaFauna/dwellers'
import { PUFFER_NEAR } from '../../src/world/creatures/seaFauna/puffers'
import { BowRide, Visit, waterPointClear } from '../../src/world/creatures/swim/behave'
import type { SwimSea } from '../../src/world/creatures/swim/plan'
import { newSwimPose } from '../../src/world/creatures/swim/pose'

const ROOT = resolve(__dirname, '../..')
const prevMeet = flashSwitches.meet ?? null
afterEach(() => {
  ;(flashSwitches as { meet: string | null }).meet = prevMeet
})

describe('Marine mammals Creature Ship Gate overhaul (#1738)', () => {
  it('enforces >= 25 m close hero LOD thresholds across Monk Seals, Walruses, Weddell Seals, Belugas, Narwhals, Dolphins, and Turtles', () => {
    expect(MONK_SEAL_NEAR_DESKTOP).toBeGreaterThanOrEqual(25)
    expect(MONK_SEAL_NEAR_MOBILE).toBeGreaterThanOrEqual(25)
    expect(SEAL_LEVELS[0]).toBeGreaterThanOrEqual(25)
    expect(NARWHAL_LEVELS[0]).toBeGreaterThanOrEqual(25)
    expect(DOLPHIN_NEAR).toBeGreaterThanOrEqual(25)
    expect(TURTLE_NEAR).toBeGreaterThanOrEqual(25)
    expect(OCTOPUS_NEAR).toBeGreaterThanOrEqual(16)
    expect(EEL_NEAR).toBeGreaterThanOrEqual(16)
    expect(PUFFER_NEAR).toBeGreaterThanOrEqual(16)
  })

  it.each([false, true])('equips seaSkin, turtle-chained seaSkin, and iceSkin with procedural dermal normalNode and roughnessNode (mobile=%s)', mobile => {
    expect(SEA_SKIN_ROUGHNESS).toBeGreaterThanOrEqual(0.64)
    expect(ICE_SKIN_ROUGHNESS).toBeGreaterThanOrEqual(0.64)

    const sea = seaSkin(mobile)
    const ice = iceSkin(mobile, true)
    try {
      expect(sea.fur.normalNode).toBeTruthy()
      expect(sea.fur.roughnessNode).toBeTruthy()
      expect(sea.fur.colorNode).toBeTruthy()
      const priorNormal = sea.fur.normalNode
      turtleDetail(sea.fur)
      expect(sea.fur.normalNode).toBeTruthy()
      expect(sea.fur.normalNode).not.toBe(priorNormal)

      expect(ice.fur.normalNode).toBeTruthy()
      expect(ice.fur.roughnessNode).toBeTruthy()
      expect(ice.fur.colorNode).toBeTruthy()
    } finally {
      sea.dispose()
      ice.dispose()
    }

    for (const rel of [
      'src/world/creatures/dermalDetail.ts',
      'src/world/creatures/seaFauna/skin.ts',
      'src/world/creatures/iceFauna/skin.ts',
    ]) {
      const src = readFileSync(resolve(ROOT, rel), 'utf8')
      expect(src).not.toMatch(/\.dFdx\s*\(/)
      expect(src).not.toMatch(/\.dFdy\s*\(/)
      expect(src).not.toMatch(/\.fwidth\s*\(/)
      expect(src).not.toMatch(/sin\([^)]+\)\s*\.\s*mul\(\s*cos\(/)
    }
  })

  it('keeps offshore swimming Monk Seals clear of submerged rocks and boulders via solidClear', () => {
    const beach: Beach = {
      x: 0, z: 0, ux: 1, uz: 0, sea: 0, size: 2048, offshore: 18,
      clear: () => true,
    }
    const ground = (_x: number, z: number) => Math.max(-4.5, Math.min(0.6, z * 0.28 + 0.4))
    // Inject a submerged boulder right along the offshore crossing line at (8, -18) with 2.2 m radius.
    const rockX = 8, rockZ = -18, rockR = 2.2
    const solidClear = (wx: number, wz: number, r: number) => Math.hypot(wx - rockX, wz - rockZ) >= rockR + r
    let prev: ReturnType<typeof sealAt> | undefined
    let maxJump = 0
    for (let k = 0; k <= 20 * 96; k++) {
      const t = k / 20
      const p = sealAt(beach, 3, t, ground, [], undefined, undefined, solidClear)
      expect(Math.hypot(p.x - rockX, p.z - rockZ)).toBeGreaterThanOrEqual(rockR + 1.15 - 1e-4)
      if (prev) maxJump = Math.max(maxJump, Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z))
      prev = p
    }
    expect(maxJump).toBeLessThan(0.5)
  })

  it('keeps visiting and bow-riding Spinner Dolphins clear of underwater boulders and steep cliffs', () => {
    const rockX = 5, rockZ = 0, rockR = 2.5
    const sea = {
      sea: 0,
      size: 2048,
      oceanDepthAt: (x: number, z: number) => (Math.hypot(x - rockX, z - rockZ) < rockR ? 0.2 : 6),
    } as unknown as SwimSea
    const clear = (x: number, z: number, r: number) => Math.hypot(x - rockX, z - rockZ) >= rockR + r

    expect(waterPointClear(sea, rockX, rockZ, 1.4, 1.2, clear)).toBe(false)
    expect(waterPointClear(sea, rockX + 3.0, rockZ, 1.4, 1.2, clear)).toBe(false)
    expect(waterPointClear(sea, rockX + 10, rockZ, 1.4, 1.2, clear)).toBe(true)

    const visit = new Visit(123, 0.95)
    const guest = { id: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, radius: 2 }
    // Ring radius is 2 + 2.5 + 0.95 = 5.45 m, which crosses rock at (5, 0) -> visit must decline!
    for (let f = 0; f < 80; f++) visit.update(0.1, sea, 0, -10, [guest], false, clear)
    expect(visit.guest).toBe(-1)

    // Bow-ride target placed inside the boulder must be skipped cleanly by apply().
    const ride = new BowRide(456)
    ride.weight = 1
    const boat = { id: 2, x: rockX - 4.2, y: 0, z: rockZ, vx: 8, vy: 0, vz: 0, radius: 2 }
    ride.update(0.1, sea, boat.x, boat.z, [boat], clear)
    const pose = newSwimPose()
    pose.x = -20; pose.y = -1; pose.z = 0; pose.hx = 1; pose.hz = 0
    ride.apply(pose, sea, 0, 4, clear)
    expect(Math.hypot(pose.x - rockX, pose.z - rockZ)).toBeGreaterThanOrEqual(rockR + 1.35)
  })

  it('warms Walruses shaders under cover on ?meet=walrus instead of deferring to FarGroup', () => {
    ;(flashSwitches as { meet: string | null }).meet = 'walrus'
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const systems: System[] = []
    const game = {
      scene,
      camera,
      worldInView: false,
      add: (s: System) => systems.push(s),
      remove: () => {},
    } as unknown as Game
    const parent = new THREE.Group()
    scene.add(parent)
    const walruses = walrusLife(
      { data: { seed: 1, size: 2048 } as never, game, sampler: { heightAt: () => 0 } as never },
      parent,
      () => null,
      false,
      SEAL_LEVELS,
      () => {},
      () => {},
    )
    try {
      const walrusSys = systems.find(s => typeof s.farGroups === 'function')
      expect(walrusSys).toBeDefined()
      expect([...walrusSys!.farGroups!()]).toHaveLength(0)
    } finally {
      walruses.dispose()
    }
  })
})
