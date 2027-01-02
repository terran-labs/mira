import { Vector3 } from 'three/webgpu'
import { beforeAll, expect, it } from 'vitest'
import { Input } from '../../src/core/Input'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Omega } from '../../src/vehicles/omega/Omega'
import { applyPlanet } from '../../src/world/planets'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { createTerrainColliders } from '../../src/world/terrain/collider'
import { fireBaseGround } from '../../src/world/terrain/fireFlora/layout'
import { generateTerrain } from '../../src/world/terrain/generate'
import type { LaunchCorridor } from '../../src/world/terrain/launchCorridor'
import { shelfColliderDesc } from '../../src/world/terrain/obsidianBlades/shelf'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { LONG_SWEEPS, sweepName } from '../longSweeps'
import { harness } from '../vehicles2/harness'
import { sharedTerrain } from './sharedTerrain'

beforeAll(initPhysics)

type VehicleKind = 'buggy' | 'leviathan' | 'cyber0' | 'cyber1' | 'cyber2' | 'omega'

interface DriveOutcome {
  flew: boolean
  landed: boolean
  wet: boolean
  first: number
  wetEdge: number
  rollout: number
  maxDrift: number
  offLane: boolean
}

function driveLavaJump(ground: HeightSampler, c: LaunchCorridor, kind: VehicleKind, rollout = 30): DriveOutcome {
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
    const car = kind === 'buggy'
      ? new MiraBuggy(h.game, h.terrain, new Vector3(x, y(x, z) + 1.1, z))
      : kind === 'omega'
        ? new Omega(h.game, h.terrain, new Vector3(x, y(x, z) + 1.5, z), 0, 0)
        : new Cyber(
            h.game,
            h.terrain,
            new Vector3(x, y(x, z) + 2, z),
            0,
            undefined,
            kind === 'leviathan' ? 3 : kind === 'cyber2' ? 2 : kind === 'cyber1' ? 1 : 0,
          )
    car.isLocal = true
    const angle = Math.atan2(-u, -v)
    car.body.setRotation({ x: 0, y: Math.sin(angle / 2), z: 0, w: Math.cos(angle / 2) }, true)
    let wetEdge = -1
    for (let step = 0; step <= c.gap * 10; step++) {
      const px = c.x + u * step / 10, pz = c.z + v * step / 10
      if (liquid(px, pz) > y(px, pz)) wetEdge = step / 10
    }
    let flew = false, landedTicks = 0, landed = false, first = Infinity, maxAlong = -Infinity, maxDrift = 0
    let wet = false, offLane = false
    const laneHalf = c.width / 2 + 6
    for (let i = 0; i < 700; i++) {
      const p = car.body.translation(), q = car.body.rotation()
      const along = (p.x - c.x) * u + (p.z - c.z) * v, side = (p.x - c.x) * v - (p.z - c.z) * u
      maxDrift = Math.max(maxDrift, Math.abs(side))
      if (p.y <= liquid(p.x, p.z) || car.lavaDepth > 0) {
        wet = true
        break
      }
      const contact = car.wheelsGrounded > 0
      if (along > c.gap * .3 && along < c.gap * .7) {
        if (contact) break
        flew = true
      }
      if (contact && flew) {
        first = Math.min(first, along)
        maxAlong = Math.max(maxAlong, along)
      }
      landedTicks = contact && along > c.gap ? landedTicks + 1 : 0
      if (flew && landedTicks >= 8) landed = true
      if (Math.abs(side) > laneHalf) {
        offLane = true
        break
      }
      if (landed && contact && along >= first + rollout) break
      const a = -2 * (q.x * q.z + q.w * q.y), b = 2 * (q.x * q.x + q.y * q.y) - 1
      const error = Math.atan2(v + side * .045 * u, u - side * .045 * v) - Math.atan2(b, a)
      input.state.x = contact ? Math.max(-1, Math.min(1, Math.atan2(Math.sin(error), Math.cos(error)) * 2.5)) : 0
      input.state.y = contact && i >= 45 ? 1 : 0
      h.step(car)
      game.time += FIXED_DT
    }
    const doneRollout = Number.isFinite(first) && Number.isFinite(maxAlong) ? Math.max(0, maxAlong - first) : 0
    return { flew, landed, wet, first, wetEdge, rollout: doneRollout, maxDrift, offLane }
  } finally {
    h.world.free()
  }
}

function buildFireWorld(seed: number, fresh = false) {
  applyPlanet('volcanic', seed, { nameSeed: seed === 255104 ? 453823853 : 0, fresh: true, resetWorld: true, source: 'preset' })
  const settings = currentTerrainSettings()
  const d = fresh ? generateTerrain(seed, settings) : structuredClone(sharedTerrain(seed, settings))
  sealSeam(d)
  applyRealHoleOpenings(d)
  return new HeightSampler(d)
}

function distinctCrossings(routes: readonly LaunchCorridor[]) {
  const keys = new Set<string>()
  for (const c of routes) {
    keys.add(`${Math.round(c.x + c.gap * .5 * c.dirX)},${Math.round(c.z + c.gap * .5 * c.dirZ)}`)
  }
  return keys.size
}

// The six worlds from #2170 where Leviathan previously ended in lava, plus the owner's world 255104.
it.each([1, 8, 10, 13, 16, 151831, 255104])(
  'gives both Buggy and Cyber Leviathan a dry landing on every Fire river jump on seed %i (#2170)',
  seed => {
    const ground = buildFireWorld(seed)
    const routes = (ground.data.fireShelves ?? []).filter(s => s.overRiver).map(s => s.corridor!)
    expect(distinctCrossings(routes)).toBeGreaterThanOrEqual(2)
    for (const c of routes) {
      const buggy = driveLavaJump(ground, c, 'buggy', 30)
      expect(buggy.wet, `seed ${seed} lip (${Math.round(c.x)}, ${Math.round(c.z)}) buggy wet`).toBe(false)
      expect(buggy.landed, `seed ${seed} lip (${Math.round(c.x)}, ${Math.round(c.z)}) buggy landed`).toBe(true)
      expect(buggy.first, `seed ${seed} lip (${Math.round(c.x)}, ${Math.round(c.z)}) buggy past wet edge`).toBeGreaterThanOrEqual(buggy.wetEdge + 2)
      expect(buggy.rollout, `seed ${seed} lip (${Math.round(c.x)}, ${Math.round(c.z)}) buggy 30m rollout`).toBeGreaterThanOrEqual(29.5)

      const levi = driveLavaJump(ground, c, 'leviathan', 30)
      expect(levi.wet, `seed ${seed} lip (${Math.round(c.x)}, ${Math.round(c.z)}) leviathan wet`).toBe(false)
      expect(levi.landed, `seed ${seed} lip (${Math.round(c.x)}, ${Math.round(c.z)}) leviathan landed`).toBe(true)
      expect(levi.first, `seed ${seed} lip (${Math.round(c.x)}, ${Math.round(c.z)}) leviathan past wet edge`).toBeGreaterThanOrEqual(levi.wetEdge + 2)
    }
  },
  30_000,
)

it('preserves dry clearance for Cyber Standard, Behemoth, Tracks and Omega on Fire river jumps (#2170)', () => {
  const ground = buildFireWorld(255104)
  const routes = (ground.data.fireShelves ?? []).filter(s => s.overRiver).map(s => s.corridor!)
  const target = [...routes].sort((a, b) => a.gap - b.gap)[0]
  for (const kind of ['cyber0', 'cyber1', 'cyber2', 'omega'] as const) {
    const out = driveLavaJump(ground, target, kind, 30)
    expect(out.wet, `${kind} wet`).toBe(false)
    expect(out.landed, `${kind} landed`).toBe(true)
    expect(out.first, `${kind} past wet edge`).toBeGreaterThanOrEqual(out.wetEdge + 2)
  }
}, 20_000)

const SURVEY_24_SEEDS = [
  255104, 982014, 151831, 397952, 3, 7, 504515,
  1, 2, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
] as const

it.runIf(LONG_SWEEPS)(
  sweepName(true, '24-world Fire drive survey: zero Leviathans in lava and zero lost Buggy jumps (#2170)'),
  () => {
    let totalJumps = 0
    let buggyDry = 0
    let buggyRoll30 = 0
    let leviDry = 0
    let leviRoll30 = 0
    let leviWet = 0
    const wetList: string[] = []
    const perWorld: string[] = []

    for (const seed of SURVEY_24_SEEDS) {
      const ground = buildFireWorld(seed, true)
      const bladesMs = ground.data.timings.blades ?? 0
      const routes = (ground.data.fireShelves ?? []).filter(s => s.overRiver).map(s => s.corridor!)
      const sites = distinctCrossings(routes)
      expect(sites, `seed ${seed} distinct river crossings`).toBeGreaterThanOrEqual(2)
      let wBuggy = 0, wLevi = 0, wLevi30 = 0, wWet = 0
      for (const c of routes) {
        totalJumps++
        const b = driveLavaJump(ground, c, 'buggy', 30)
        if (!b.wet && b.landed && b.first >= b.wetEdge + 2) {
          buggyDry++
          wBuggy++
          if (b.rollout >= 29.5) buggyRoll30++
        }
        const h = driveLavaJump(ground, c, 'leviathan', 30)
        if (h.wet) {
          leviWet++
          wWet++
          wetList.push(`seed=${seed} (${Math.round(c.x)},${Math.round(c.z)}) gap=${c.gap} first=${Number.isFinite(h.first) ? h.first.toFixed(1) : 'none'} roll=${h.rollout.toFixed(1)}`)
        } else if (h.landed && h.first >= h.wetEdge + 2) {
          leviDry++
          wLevi++
          if (h.rollout >= 29.5) {
            leviRoll30++
            wLevi30++
          }
        }
      }
      perWorld.push(`seed=${seed} jumps=${routes.length} sites=${sites} buggy=${wBuggy}/${routes.length} leviDry=${wLevi}/${routes.length} levi30m=${wLevi30}/${routes.length} wet=${wWet} bladesMs=${bladesMs.toFixed(1)}`)
    }
    console.log('SURVEY_24_SUMMARY', { totalJumps, buggyDry, buggyRoll30, leviDry, leviRoll30, leviWet, wetList })
    for (const line of perWorld) console.log('SURVEY_24_WORLD', line)

    expect(wetList, 'Leviathan lava hits across 24 worlds').toEqual([])
    expect(leviWet).toBe(0)
    expect(buggyDry).toBe(totalJumps)
    expect(leviDry).toBe(totalJumps)
    expect(totalJumps).toBeGreaterThanOrEqual(102)
  },
  240_000,
)
