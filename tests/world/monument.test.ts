import { describe, expect, it } from 'vitest'
import { SPAWN_BLEND_RADIUS, defaultPasses, generateTerrain, shapePass, terrainChecksum, type TerrainData } from '../../src/world/terrain/generate'
import { TREE_STRIDE } from '../../src/world/terrain/forest'
import { ARCHETYPE_MAX_HEIGHT, ARCHETYPE_RADIUS, monumentForceAt, monumentHorizonDistance, monumentPass } from '../../src/world/terrain/monumentLayout'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { MONUMENT_PAVING_RADIUS, MONUMENT_VARIANT_COUNT, buildMonumentShape, monumentVariantBeside, resolveMonumentVariant } from '../../src/world/terrain/monumentShapes'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import { lobbyOrbitPlanets } from '../../src/world/planetRecipes'
import { canonicalSeed } from '../../src/core/publicWorlds'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { wrapDelta } from '../../shared/wrap'
import { RECIPE_IDS } from '../../shared/recipes'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { roadsPass } from '../../src/world/terrain/roads'
import { lavaPass } from '../../src/world/terrain/lava'

const placementPasses = [shapePass, roadsPass, lavaPass, monumentPass]
function placementSummary(world: TerrainData) {
  const sampler = new HeightSampler(world)
  return {
    size: world.size,
    monument: world.monument,
    pads: world.layout.spawns.map(pad => ({ ...pad, y: sampler.heightAt(pad.x, pad.z) })),
  }
}

// Keep measurements across tests without retaining every planet's heightfield.
const worlds = new Map<string, ReturnType<typeof placementSummary>>()
let obsidianWorld: TerrainData | null = null

function placementTerrain(seed: number, settings: ReturnType<typeof currentTerrainSettings>) {
  const key = JSON.stringify([seed, settings])
  let world = worlds.get(key)
  if (!world) {
    world = placementSummary(generateTerrain(seed, settings, { passes: placementPasses }))
    worlds.set(key, world)
  }
  return world
}

describe('seed-driven procedural biome monuments', () => {
  it('places one deterministic monument on every biome recipe clear of spawns, roads, and sea', () => {
    for (const planet of PLANETS) {
      applyPlanet(planet.id, 17)
      const settings17 = currentTerrainSettings()
      // The monument can add its own avenue after choosing a site clear of existing roads.
      let existingRoads: TerrainData['roads'] = []
      let preHeights: Float32Array | null = null
      let preRoadDist: Float32Array | null = null
      const data = generateTerrain(17, settings17, { passes: [
        shapePass, roadsPass, lavaPass,
        {
          name: 'snapshot pre-monument',
          run: world => {
            existingRoads = world.roads.slice()
            preHeights = world.heights.slice()
            preRoadDist = world.roadDist.slice()
          },
        },
        monumentPass,
      ] })
      if (planet.id === 'obsidian') obsidianWorld = data
      const a = placementSummary(data)
      worlds.set(JSON.stringify([17, settings17]), a)
      const m = a.monument!
      expect(m).toBeTruthy()
      if (planet.id === "alpine") {
        expect(a).toEqual(placementSummary(generateTerrain(17, settings17)))
      }
      // Verify monumentPass determinism against the exact pre-monument state on every planet
      // without rebuilding shapePass/roadsPass/lavaPass nine extra times.
      const replay: TerrainData = {
        ...data,
        heights: preHeights!,
        roadDist: preRoadDist!,
        roads: existingRoads.slice(),
        monument: null,
      }
      monumentPass.run(replay)
      expect(m).toEqual(replay.monument)
      for (const road of existingRoads) {
        expect(distanceToPolyline(road.points, road.closed, m.x, m.z)).toBeGreaterThanOrEqual(22)
      }
      expect(m.kind).toBe(settings17.look)
      if (!settings17.dry) expect(m.y).toBeGreaterThan(0.5)
      for (const pad of a.pads) {
        const d = Math.hypot(wrapDelta(m.x, pad.x, a.size), wrapDelta(m.z, pad.z, a.size))
        expect(d).toBeGreaterThan(SPAWN_BLEND_RADIUS)
      }
    }
    applyPlanet('volcanic', 1)
  })

  it('grades the same terrain on every build and clears trees from the monument footprint', () => {
    applyPlanet('alpine', 5)
    const settings = currentTerrainSettings()
    const passes = defaultPasses().filter(p => p.name !== "architecture")
    const full = generateTerrain(5, settings, { passes })
    const repeat = generateTerrain(5, settings, { passes })
    expect(terrainChecksum(full)).toBe(terrainChecksum(repeat))

    const m = full.monument!
    expect(m).toBeTruthy()
    for (let i = 0; i < full.trees.length; i += TREE_STRIDE) {
      const dx = wrapDelta(full.trees[i], m.x, full.size)
      const dz = wrapDelta(full.trees[i + 2], m.z, full.size)
      expect(Math.hypot(dx, dz)).toBeGreaterThanOrEqual(m.radius + 5.9)
    }
    applyPlanet('volcanic', 1)
  })

  it('produces a gentle bounded resonance force inside the monument aperture and zero far away', () => {
    const d = obsidianWorld ?? (() => {
      applyPlanet('obsidian', 17)
      return generateTerrain(17, currentTerrainSettings(), { passes: placementPasses })
    })()
    const m = d.monument!
    const out = { x: 0, y: 0, z: 0 }
    expect(monumentForceAt(d, 10, m.x, m.y + 2, m.z, out, 1)).toBe(true)
    expect(out.y).toBeGreaterThan(1)
    expect(out.y).toBeLessThanOrEqual(9.5)
    expect([out.x, out.y, out.z].every(Number.isFinite)).toBe(true)

    const off = { x: 0, y: 0, z: 0 }
    expect(monumentForceAt(d, 10, m.x + m.radius + 25, m.y + 2, m.z, off, 1)).toBe(false)
    expect(off).toEqual({ x: 0, y: 0, z: 0 })

    const muted = { x: 0, y: 0, z: 0 }
    expect(monumentForceAt(d, 10, m.x, m.y + 2, m.z, muted, 0)).toBe(false)
    applyPlanet('volcanic', 1)
  })

  const SEEDS = [1, 12345, 0x9e3779b1, 4242424242, 77, 2026]
  const placed = (kind: number, seed: number) => ({ x: 0, y: 10, z: 0, dirX: 0, dirZ: 1, kind, radius: 15, scale: 1.1, seed })
  const slope = (x: number, z: number): number => 0.05 * x - 0.03 * z
  const shapeCache = new Map<string, ReturnType<typeof buildMonumentShape>>()
  const cachedShape = (kind: number, seed: number) => {
    const key = `${kind}:${seed}`
    let shape = shapeCache.get(key)
    if (!shape) {
      shape = buildMonumentShape(placed(kind, seed), -1, slope)
      shapeCache.set(key, shape)
    }
    return shape
  }

  it('gives the rings to drive through an opening for their glow, and no other design one (#225)', () => {
    // Bug this catches: a column of light rising through the middle of a ring.
    for (let kind = 0; kind < MONUMENT_VARIANT_COUNT; kind++) {
      for (const seed of SEEDS) {
        const shape = cachedShape(kind, seed), ap = shape.aperture
        const where = `design ${kind} seed ${seed}`
        expect(Boolean(ap), where).toBe(kind === 2 || kind === 7)
        if (!ap) continue
        expect([...ap.c, ...ap.u, ...ap.v, ap.r].every(Number.isFinite), where).toBe(true)
        expect(ap.r, where).toBeGreaterThan(8)
        // The opening's top is under the design's crown: the glow stays inside the ring.
        expect(ap.c[1] + ap.r * ap.v[1], where).toBeLessThan(shape.height)
        expect(Math.hypot(...ap.u), where).toBeCloseTo(1, 5)
        expect(Math.hypot(...ap.v), where).toBeCloseTo(1, 5)
      }
    }
  })

  it('builds every world\'s design, on every seed, as finite outward-facing geometry with real colliders', () => {
    // Bugs this catches: a design drawn inside-out (lit from the wrong side, see-through with
    // culling), and a non-finite, empty or skewed collider handed to the physics.
    expect(MONUMENT_VARIANT_COUNT).toBe(RECIPE_IDS.length)
    for (let kind = 0; kind < MONUMENT_VARIANT_COUNT; kind++) {
      for (const seed of SEEDS) {
        const shape = cachedShape(kind, seed)
        const p = shape.position, n = shape.normal, idx = shape.index
        const where = `design ${kind} seed ${seed}`
        expect(idx.length, where).toBeGreaterThan(300)
        expect(idx.length % 3, where).toBe(0)
        expect(p.length % 3, where).toBe(0)
        expect(p.every(Number.isFinite) && n.every(Number.isFinite), where).toBe(true)
        expect(shape.color.every(Number.isFinite) && shape.surf.every(Number.isFinite), where).toBe(true)
        expect(shape.height, where).toBeGreaterThan(10)
        let against = 0
        for (let t = 0; t < idx.length; t += 3) {
          const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3
          const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
          const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
          const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx
          // Every corner's shading normal lies on the side its triangle is wound to face.
          for (const v of [a, b, c]) if (gx * n[v] + gy * n[v + 1] + gz * n[v + 2] <= 0) against++
        }
        expect(against, where).toBe(0)
        // The paving faces up, both as drawn and as its one-sided collider mesh reads it (#484).
        const pv = shape.paving!.position, pi = shape.paving!.index
        let down = 0
        for (let t = 0; t < pi.length; t += 3) {
          const a = pi[t] * 3, b = pi[t + 1] * 3, c = pi[t + 2] * 3
          const ux = pv[b] - pv[a], uz = pv[b + 2] - pv[a + 2], vx = pv[c] - pv[a], vz = pv[c + 2] - pv[a + 2]
          if (uz * vx - ux * vz <= 0) down++
        }
        expect(down, where).toBe(0)
        const mesh = shape.fitted.find(c => c.kind === 'mesh')!
        const mp = mesh.points!, mi = mesh.indices!
        let meshDown = 0
        for (let t = 0; t < mi.length; t += 3) {
          const a = mi[t] * 3, b = mi[t + 1] * 3, c = mi[t + 2] * 3
          if ((mp[b + 2] - mp[a + 2]) * (mp[c] - mp[a]) - (mp[b] - mp[a]) * (mp[c + 2] - mp[a + 2]) <= 0) meshDown++
        }
        expect(meshDown, where).toBe(0)
        expect(shape.colliders.length + shape.fitted.length, where).toBeGreaterThan(1)
        for (const c of [...shape.colliders, ...shape.fitted]) {
          expect([...c.p, ...c.h, ...(c.q ?? [0, 0, 0, 1]), ...(c.points ?? [])].every(Number.isFinite), where).toBe(true)
          expect(c.h[0], where).toBeGreaterThan(0)
          expect(c.h[1], where).toBeGreaterThan(0)
          if (c.kind === 'box') expect(c.h[2], where).toBeGreaterThan(0)
          if (c.q) expect(Math.hypot(...c.q), where).toBeCloseTo(1, 5)
        }
      }
    }
  })

  it('shapes each design from the seed, and the same seed always gives the same landmark', () => {
    // Bugs this catches: a design that ignores the planet's seed (every world of a kind gets
    // the same landmark), and one that differs between two builds of one world, which would
    // put its colliders somewhere else for each player in a room.
    const fingerprint = (s: ReturnType<typeof buildMonumentShape>): string => {
      let sum = 0
      for (let i = 0; i < s.position.length; i++) sum += s.position[i] * ((i % 7) + 1)
      const col = [...s.colliders, ...s.fitted].map(c => [...c.p, ...c.h, ...(c.q ?? []), ...(c.points ?? [])].map(v => v.toFixed(3)).join(',')).join(';')
      return `${s.position.length}|${sum.toFixed(1)}|${col}`
    }
    for (let kind = 0; kind < MONUMENT_VARIANT_COUNT; kind++) {
      const prints = SEEDS.map(seed => fingerprint(cachedShape(kind, seed)))
      expect(new Set(prints).size, `design ${kind} varies with the seed`).toBe(SEEDS.length)
      expect(new Set(prints.map(x => x.split('|')[2])).size, `design ${kind} colliders vary with the seed`).toBe(SEEDS.length)
      expect(fingerprint(buildMonumentShape(placed(kind, SEEDS[1]), -1, slope)), `design ${kind} repeats`).toBe(prints[1])
    }
  })

  it('draws the world\'s own design unless another is asked for, and clears room for its paving', () => {
    // Bugs this catches: a world drawing another world's landmark by default, and trees or
    // ground cover standing in the paving because the clearing is smaller than the design.
    for (let kind = 0; kind < MONUMENT_VARIANT_COUNT; kind++) {
      expect(resolveMonumentVariant(-1, kind)).toBe(kind)
      expect(resolveMonumentVariant(Number.NaN, kind)).toBe(kind)
      expect(resolveMonumentVariant(3, kind)).toBe(3)
      expect(ARCHETYPE_RADIUS[kind]).toBeGreaterThanOrEqual(MONUMENT_PAVING_RADIUS[kind] + 0.7)
      const own = buildMonumentShape(placed(kind, 9), -1)
      expect(own.position).toEqual(buildMonumentShape(placed(kind, 9), kind).position)
    }
    expect(resolveMonumentVariant(99, 2)).toBe(MONUMENT_VARIANT_COUNT - 1)
  })

  it('gives every open world a landmark no other has, beside the ring between worlds too (#993)', () => {
    // Bugs this catches: two worlds sharing a landmark, Alpine keeping a second ring that leads
    // nowhere beside the one that does, and a world with no arch losing the landmark it has today.
    const looks = lobbyOrbitPlanets().map(planet => Number(planet.values['terrain.look']))
    for (const arch of [false, true]) {
      const designs = looks.map(kind => resolveMonumentVariant(monumentVariantBeside(arch, -1, kind), kind))
      expect(new Set(designs).size, arch ? 'with the arch' : 'without').toBe(looks.length)
      for (const [i, kind] of looks.entries()) expect(designs[i]).toBe(arch && kind === 2 ? 6 : kind)
    }
    // A design asked for by number is drawn as asked, and a world with no landmark has nothing to swap.
    expect(monumentVariantBeside(true, 2, 2)).toBe(2)
    expect(monumentVariantBeside(true, -1, -1)).toBe(-1)
    // What takes the ring's place fits the clearing and the height Alpine's landmark was placed by.
    expect(ARCHETYPE_RADIUS[2]).toBeGreaterThanOrEqual(MONUMENT_PAVING_RADIUS[6] + 0.7)
    expect(ARCHETYPE_MAX_HEIGHT[2]).toBeGreaterThanOrEqual(ARCHETYPE_MAX_HEIGHT[6])
  })

  it('places every monolith remotely beyond the visible horizon of spawn and varies locations by seed', () => {
    // Bugs this catches: monoliths placed within eyesight of the spawn pad instead of encouraging
    // remote exploration across each planet, or pinned to the same coordinates on every seed.
    const all8Guaranteed = new Set(['volcanic', 'desert', 'archipelago', 'ice', 'obsidian', 'badlands', 'moon', 'swamp'])
    let all8Passed = 0
    let worldsChecked = 0
    for (const planet of PLANETS) {
      const checkSeeds = [17, canonicalSeed(planet.id)]
      const coords = new Set<string>()
      const subSeeds = new Set<number>()
      for (const seed of checkSeeds) {
        applyPlanet(planet.id, seed)
        const d = placementTerrain(seed, currentTerrainSettings())
        const m = d.monument!
        expect(m, `${planet.id} seed ${seed} places a monument`).toBeTruthy()
        const h = (ARCHETYPE_MAX_HEIGHT[m.kind] ?? 48) * m.scale
        let minPadDist = Infinity
        let pad0Dist = Infinity
        let pad0Horizon = 0
        let all8Clear = true
        for (let pi = 0; pi < d.pads.length; pi++) {
          const pad = d.pads[pi]
          const dp = Math.hypot(wrapDelta(m.x, pad.x, d.size), wrapDelta(m.z, pad.z, d.size))
          const horizon = monumentHorizonDistance(d.size, pad.y, m.y, h, m.radius)
          if (pi === 0) {
            pad0Dist = dp
            pad0Horizon = horizon
          }
          if (dp <= horizon) all8Clear = false
          if (dp < minPadDist) minPadDist = dp
        }
        expect(pad0Dist, `${planet.id} seed ${seed} clears Spawn Pad 0 horizon`).toBeGreaterThan(pad0Horizon)
        if (all8Guaranteed.has(planet.id)) {
          expect(all8Clear, `${planet.id} seed ${seed} clears all 8 spawn pad horizons (minPadDist=${minPadDist.toFixed(0)})`).toBe(true)
        }
        if (all8Clear) all8Passed++
        worldsChecked++
        coords.add(`${Math.round(m.x)},${Math.round(m.z)}`)
        subSeeds.add(m.seed)
      }
      expect(coords.size, `${planet.id} places monuments in distinct locations across seeds`).toBe(checkSeeds.length)
      expect(subSeeds.size, `${planet.id} produces distinct monument seed variants across seeds`).toBe(checkSeeds.length)
    }
    expect(all8Passed).toBeGreaterThanOrEqual(worldsChecked * 0.95)
    applyPlanet('volcanic', 1)
  })

  it('anchors every design below depressed or steeply sloped ground with outward winding and finite colliders', () => {
    const steepSlope = (x: number, z: number): number => 0.45 * x - 0.35 * z
    const depressedSlope = (x: number, z: number): number => -8 + 0.25 * x - 0.2 * z
    for (let kind = 0; kind < MONUMENT_VARIANT_COUNT; kind++) {
      for (const seed of [1, 17, 2026]) {
        const sSteep = buildMonumentShape(placed(kind, seed), -1, steepSlope)
        const sDep = buildMonumentShape(placed(kind, seed), -1, depressedSlope)
        for (const [label, s] of [['steep', sSteep], ['depressed', sDep]] as const) {
          const p = s.position, n = s.normal, idx = s.index
          let against = 0
          let minSolidY = Infinity
          for (let t = 0; t < idx.length; t += 3) {
            const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3
            const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
            const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
            const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx
            for (const v of [a, b, c]) if (gx * n[v] + gy * n[v + 1] + gz * n[v + 2] <= 0) against++
          }
          for (let i = 1; i < p.length; i += 3) if (p[i] < minSolidY) minSolidY = p[i]
          expect(against, `${label} design ${kind} seed ${seed}`).toBe(0)
          expect(s.colliders.length + s.fitted.length, `${label} design ${kind} seed ${seed}`).toBeGreaterThan(1)
          for (const c of [...s.colliders, ...s.fitted]) {
            expect([...c.p, ...c.h, ...(c.q ?? [0, 0, 0, 1]), ...(c.points ?? [])].every(Number.isFinite)).toBe(true)
            expect(c.h[0]).toBeGreaterThan(0)
            expect(c.h[1]).toBeGreaterThan(0)
            if (c.kind === 'box') expect(c.h[2]).toBeGreaterThan(0)
          }
          if (label === 'depressed') {
            expect(minSolidY, `depressed footing depth for design ${kind} seed ${seed}`).toBeLessThan(-12 * 1.1)
          }
        }
      }
    }
  })

  it('keeps canonical world monoliths well beyond the horizon of Spawn Pad 0 across all 9 planets', () => {
    for (const planet of PLANETS) {
      const seed = canonicalSeed(planet.id)
      applyPlanet(planet.id, seed)
      const d = placementTerrain(seed, currentTerrainSettings())
      const m = d.monument!
      const h = (ARCHETYPE_MAX_HEIGHT[m.kind] ?? 48) * m.scale
      const pad0 = d.pads[0]
      const dp = Math.hypot(wrapDelta(m.x, pad0.x, d.size), wrapDelta(m.z, pad0.z, d.size))
      const horizon = monumentHorizonDistance(d.size, pad0.y, m.y, h, m.radius)
      expect(dp, `${planet.id} canonical Pad 0 distance (${dp.toFixed(0)}m vs horizon ${horizon.toFixed(0)}m)`).toBeGreaterThan(horizon + 15)
    }
    applyPlanet('volcanic', 1)
  })
})
