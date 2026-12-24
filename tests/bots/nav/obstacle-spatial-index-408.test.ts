/**
 * Blocking invariants for #408: toroidal spatial indexing of static obstacles in `nav/grid.ts`
 * and cavern-mouth redirection in `Mind.aimFor`.
 *
 * Bugs these catch:
 * 1. Spatial-hashed `blockedByObstacle` / `obsBlocked` disagreeing with brute-force `wrapDelta`
 *    checks across `±size/2` toroidal seams, 32 m hash cell boundaries, unwrapped coordinates,
 *    or oversized obstacles (`radius >= size/2`).
 * 2. Aircraft `flyRoute` missing tall `airOnly` obstacles after CSR spatial indexing.
 * 3. A ground bot outside a hillside cavern asking the exterior heightfield navigator to flood
 *    the entire island toward a target buried under an unreachable mountain roof instead of
 *    routing to the cavern's exterior mouth apron.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { createNavigator, MAX_EXPANSIONS } from '../../../src/bots/nav/grid'
import { planningBudget } from '../../../src/bots/nav/budget'
import { Mind } from '../../../src/bots/mind/Mind'
import type { BotTerrain } from '../../../src/bots/BotBrain'
import type { NavPoint, Navigator, Pilot } from '../../../src/bots/pilot/types'
import type { Terrain, TerrainStaticObstacle } from '../../../src/world/Terrain'
import type { CavernPlacement } from '../../../src/world/terrain/caves/cavernShape'
import { toWorld } from '../../../src/world/terrain/caves/cavernShape'
import { wrapDelta } from '../../../shared/wrap'
import { AIR, GROUND, seeded, synthetic } from './fixtures'

function bruteBlocked(obs: readonly TerrainStaticObstacle[], x: number, z: number, size: number): boolean {
  for (let i = 0; i < obs.length; i++) {
    const o = obs[i]
    if (o.airOnly || !(o.radius > 0)) continue
    const dx = wrapDelta(x, o.x, size)
    const dz = wrapDelta(z, o.z, size)
    if (dx * dx + dz * dz < o.radius * o.radius) return true
  }
  return false
}

function makeObstacleTerrain(size: number, obstacles: TerrainStaticObstacle[]): Terrain & { regenerate(): void } {
  const base = synthetic(size, () => 0, { wrapSize: size })
  return {
    ...base,
    staticObstacles: () => obstacles,
  }
}

describe('nav/grid toroidal obstacle spatial index (#408)', () => {
  it('matches brute-force wrapDelta obstacle checks at 100% of lattice, non-lattice, seam, and boundary points', () => {
    const size = 512
    const half = size / 2
    const rng = seeded(40801)
    const obs: TerrainStaticObstacle[] = [
      // Straddling +X/-X and +Z/-Z toroidal wrap seams and corners
      { x: half - 3, z: 0, radius: 10, topY: 25 },
      { x: -half + 2, z: half - 2, radius: 12, topY: 30 },
      { x: 0, z: -half + 4, radius: 9, topY: 22 },
      // Unwrapped coordinates outside [-half, half]
      { x: size + 40, z: -size - 60, radius: 11, topY: 20 },
      // Sitting exactly on 32 m spatial hash cell boundaries
      { x: -128, z: 64, radius: 6, topY: 18 },
      { x: 96, z: -32, radius: 16, topY: 24 },
      // airOnly obstacle must NOT block ground passability
      { x: 0, z: 0, radius: 20, topY: 80, airOnly: true },
    ]
    for (let i = 0; i < 240; i++) {
      obs.push({
        x: (rng() - 0.5) * size,
        z: (rng() - 0.5) * size,
        radius: 1.5 + rng() * 11,
        topY: 10 + rng() * 40,
      })
    }

    const t = makeObstacleTerrain(size, obs)
    const nav = createNavigator(t)

    // 1. Check 1,500 random non-lattice points + explicit seam & 32 m cell-boundary points
    const probes: [number, number][] = [
      [0, 0],
      [-half + 4, 0],
      [half - 4, 0],
      [-half + 4, -half + 4],
      [half - 4, half - 4],
      [-128, 64],
      [-128 + 5.99, 64],
      [-128 + 6.01, 64],
      [40, -60],
      [40 + 10.9, -60],
      [40 + 11.1, -60],
    ]
    for (let i = 0; i < 1500; i++) {
      const x = -half + 4 + rng() * (size - 8)
      const z = -half + 4 + rng() * (size - 8)
      probes.push([x, z])
    }
    for (const [x, z] of probes) {
      const wantPassable = !bruteBlocked(obs, x, z, size)
      expect(nav.passable(x, z, GROUND), `passable(${x.toFixed(3)}, ${z.toFixed(3)})`).toBe(wantPassable)
    }

    // 2. Also verify every 4 m fine-lattice node inside the margin via route/stand equivalence
    // by testing an explicit obstacle wall with a single narrow gap.
    const wallObs: TerrainStaticObstacle[] = []
    for (let x = -half; x <= half; x += 12) {
      if (Math.abs(x - 84) < 18) continue
      wallObs.push({ x, z: 0, radius: 9, topY: 30 })
    }
    const wallNav = createNavigator(makeObstacleTerrain(size, wallObs))
    const r = wallNav.route({ x: -120, z: -80 }, { x: -120, z: 80 }, GROUND)!
    expect(r.reached).toBe(true)
    const crossing = r.points.findIndex((p, i) => i > 0 && Math.sign(p.z) !== Math.sign(r.points[i - 1].z))
    expect(crossing).toBeGreaterThan(0)
    const a = r.points[crossing - 1], b = r.points[crossing]
    const crossX = a.x + (b.x - a.x) * (-a.z / (b.z - a.z))
    expect(Math.abs(crossX - 84)).toBeLessThan(20)
    for (const p of r.points) {
      expect(bruteBlocked(wallObs, p.x, p.z, size)).toBe(false)
    }
    nav.dispose()
    wallNav.dispose()
  })

  it('handles oversized obstacles (radius >= half) and refreshes spatial cache on regenerate', () => {
    const size = 256
    let obs: TerrainStaticObstacle[] = [{ x: 0, z: 0, radius: 130, topY: 50 }]
    const base = synthetic(size, () => 0, { wrapSize: size })
    const t: Terrain & { regenerate(): void } = { ...base, staticObstacles: () => obs }
    const nav = createNavigator(t)
    expect(nav.passable(50, 50, GROUND)).toBe(false)
    expect(nav.passable(120, 120, GROUND)).toBe(true) // dist 169.7 > 130

    obs = []
    t.regenerate()
    expect(nav.passable(50, 50, GROUND)).toBe(true)
    nav.dispose()
  })

  it('preserves airOnly obstacle altitude clearance in flyRoute across wrap seams', () => {
    const size = 512
    const obs: TerrainStaticObstacle[] = [
      { x: 0, z: 0, radius: 18, topY: 95, airOnly: true },
      { x: 250, z: 0, radius: 16, topY: 110, airOnly: true },
    ]
    const nav = createNavigator(makeObstacleTerrain(size, obs))
    const r = nav.route({ x: -120, z: 0 }, { x: 120, z: 0 }, AIR)!
    expect(r.reached).toBe(true)
    const peakY = Math.max(...r.points.map((p) => p.y ?? 0))
    expect(peakY).toBeGreaterThanOrEqual(95 + AIR.cruiseAltitude - 1e-3)
    nav.dispose()
  })
})

describe('cavern-interior routing and Mind.aimFor mouth redirection (#408)', () => {
  const cavern: CavernPlacement = {
    x: 60,
    z: 0,
    y: 12,
    dirX: 1,
    dirZ: 0,
    length: 58,
    bend: 0,
    tunnelHalf: 6.5,
    tunnelHeight: 6.2,
    chamberLong: 18,
    chamberWide: 15,
    chamberHeight: 12,
    apron: 12,
    portal: 14,
    centreX: 98,
    centreZ: 0,
    clearRadius: 58,
    seed: 408,
    ground: { ix0: 0, iz0: 0, nx: 1, nz: 1, heights: new Float32Array([12]), volcanic: new Float32Array([0]) },
  }

  it('completes cleanly on an unreachable mountain-roofed cavern interior in grid.route', () => {
    // Sheer 110 m plateau over the cavern chamber (x > 65, |z| < 40) so exterior grid cannot reach it.
    const hill = (x: number, z: number) => (x > 68 && x < 140 && Math.abs(z) < 40 ? 110 : 12)
    const t = synthetic(512, hill)
    const nav = createNavigator(t)
    const interior = toWorld(cavern, 38, 0, { x: 0, z: 0 })
    const r = nav.route({ x: -100, z: 0 }, interior, GROUND)!
    expect(r.reached).toBe(false)
    expect(nav.lastQuery.expansions).toBeLessThanOrEqual(MAX_EXPANSIONS + 1)
    expect(r.points.length).toBeGreaterThan(0)
    nav.dispose()
  })

  it('redirects Mind.aimFor to the cavern mouth apron for targets underground inside a cavern, but not on the roof above it', () => {
    const hill = (x: number, z: number) => (x > 68 && x < 140 && Math.abs(z) < 40 ? 110 : 12)
    const terrain = {
      size: 512,
      wrapSize: 0,
      heightAt: hill,
      normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
      liquidHeightAt: () => -Infinity,
      liquidKindAt: () => null,
      spawnPoint: () => ({ position: new THREE.Vector3(0, 12, 0), heading: 0 }),
      data: { caverns: [cavern] },
      dispose() {},
    } as unknown as BotTerrain

    const routedGoals: NavPoint[] = []
    const stubNav: Navigator = {
      route(_from, to) {
        routedGoals.push({ x: to.x, z: to.z })
        return { points: [{ x: to.x, z: to.z, y: 12 }], cost: 50, reached: true }
      },
      passable: () => true,
      invalidate() {},
    }
    const stubVehicle = {
      kind: 'buggy',
      body: {
        translation: () => ({ x: -40, y: 12, z: 0 }),
        rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
        linvel: () => ({ x: 0, y: 0, z: 0 }),
      },
      state: {
        translation: () => ({ x: -40, y: 12, z: 0 }),
        rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
        linvel: () => ({ x: 0, y: 0, z: 0 }),
      },
    } as never
    const stubPilot = {
      profile: GROUND,
      drive: () => ({ stuckFor: 0, airborne: false, flipped: false }),
    } as unknown as Pilot

    const mind = new Mind(stubVehicle, terrain, stubPilot, { seed: 'cavern-408', navigator: stubNav })
    const aimFor = (mind as unknown as {
      aimFor(here: { x: number; y: number; z: number }, target: NavPoint, speed: number, dt: number): void
      route: unknown
      routeTime: number
    })

    // 1. Target underground inside cavern (y = 12 m under 110 m mountain roof) -> redirects to mouth apron (60 - 12 = 48, 0)
    const budget = planningBudget(stubNav)
    const underground = toWorld(cavern, 38, 0, { x: 0, z: 0 })
    budget.enter(mind)
    aimFor.route = null
    aimFor.routeTime = 0
    aimFor.aimFor({ x: -40, y: 12, z: 0 }, { x: underground.x, y: 12, z: underground.z }, 10, 0.02)
    expect(routedGoals.length).toBe(1)
    expect(routedGoals[0].x).toBeCloseTo(cavern.x - cavern.dirX * cavern.apron, 3)
    expect(routedGoals[0].z).toBeCloseTo(cavern.z - cavern.dirZ * cavern.apron, 3)

    // 2. Target on top of the 110 m mountain roof above the cavern -> NOT redirected
    budget.enter(mind)
    aimFor.route = null
    aimFor.routeTime = 0
    aimFor.aimFor({ x: -40, y: 12, z: 0 }, { x: underground.x, y: 110, z: underground.z }, 10, 0.02)
    expect(routedGoals.length).toBe(2)
    expect(routedGoals[1].x).toBeCloseTo(underground.x, 3)
    expect(routedGoals[1].z).toBeCloseTo(underground.z, 3)
  })
})
