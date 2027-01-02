import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import '../../src/world/terrain/settings'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { sealSeam } from '../../src/world/terrain/sampler'
import {
  buildCavernVolume,
  createCavernVolumeStepper,
  MAGMA_LIGHT,
} from '../../src/world/terrain/caves/cavernVolume'
import {
  floorAt,
  isVolcanoChamber,
  toLocal,
  type CavernPlacement,
} from '../../src/world/terrain/caves/cavernShape'
import {
  collectMagmaLightPools,
  ellipseEmissionPoint,
  evaluateMagmaPoolBounce,
  magmaPoolShoreMetrics,
  type CavernWithOptionalDeepPools,
  type MagmaLightPool,
} from '../../src/world/terrain/caves/magmaPoolLight'
import { magmaLightCompiled } from '../../src/world/terrain/caves/magmaLight'

afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})

function buildWorld(planet: string, seed: number) {
  applyPlanet(planet, seed, { nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  return data
}

function makePool(overrides: Partial<MagmaLightPool> = {}): MagmaLightPool {
  const long = overrides.long ?? 4
  const wide = overrides.wide ?? 4
  return {
    s: 80,
    t: 0,
    x: 80,
    z: 0,
    surface: 10,
    dirS: 1,
    dirT: 0,
    long,
    wide,
    radius: Math.sqrt(long * wide),
    sight: 64,
    ...overrides,
  }
}

describe('#2109: Magma pools in Fire deep caves light surrounding cave rock', () => {
  it('weights downward-facing ceilings and inner walls strongly while keeping back-facing and upward-facing rock unlit', () => {
    const pool = makePool({ long: 5, wide: 5, surface: 10 })

    // Downward-facing vaulted ceiling directly above the magma pool (n = (0, -1, 0)).
    const ceiling = evaluateMagmaPoolBounce(pool, 80, 18, 0, 0, -1, 0)
    // Vertical inner chamber wall at the same 8 m distance from the emitting edge, facing the pool.
    const emitEdgeS = 80 + 5 * 0.78
    const wall = evaluateMagmaPoolBounce(pool, emitEdgeS + 8, 12, 0, -1, 0, 0)
    // Overhang ledge angled downward toward the pool.
    const overhang = evaluateMagmaPoolBounce(pool, emitEdgeS + 5, 16, 0, -0.707, -0.707, 0)
    // Upward-facing horizontal shelf directly above the pool (n = (0, +1, 0)) faces away from magma below.
    const upShelf = evaluateMagmaPoolBounce(pool, 80, 18, 0, 0, 1, 0)
    // Outer wall facing away from the pool.
    const backWall = evaluateMagmaPoolBounce(pool, emitEdgeS + 8, 12, 0, 1, 0, 0)

    expect(ceiling).toBeGreaterThan(0.1)
    expect(wall).toBeGreaterThan(0.05)
    expect(overhang).toBeGreaterThan(wall)
    expect(ceiling).toBeGreaterThan(wall)
    expect(upShelf).toBe(0)
    expect(backWall).toBe(0)
  })

  it('falls off monotonically with distance and drops strictly to zero outside magma chamber reach', () => {
    const pool = makePool({ long: 4, wide: 4, surface: 10, sight: 48 })
    const emitS = 80 + 4 * 0.78
    const near = evaluateMagmaPoolBounce(pool, emitS + 4, 13, 0, -1, 0, 0)
    const mid = evaluateMagmaPoolBounce(pool, emitS + 14, 13, 0, -1, 0, 0)
    const far = evaluateMagmaPoolBounce(pool, emitS + 32, 13, 0, -1, 0, 0)
    const outside = evaluateMagmaPoolBounce(pool, emitS + 60, 13, 0, -1, 0, 0)
    const highExterior = evaluateMagmaPoolBounce(pool, 80, 10 + 70, 0, 0, -1, 0)

    expect(near).toBeGreaterThan(mid)
    expect(mid).toBeGreaterThan(far)
    expect(far).toBeGreaterThan(0)
    expect(outside).toBe(0)
    expect(highExterior).toBe(0)
  })

  it('reads oval lava pools from deep-cave pool lists while ignoring cold water pools', () => {
    // Mirrors #1999 Hall of Fire oval pool (long=15, wide=11, dirS=0, dirT=1) alongside water pools.
    const cavern = {
      x: 100,
      z: -50,
      dirX: 1,
      dirZ: 0,
      deep: {
        pools: [
          { liquid: 'water', s: 199.5, t: -38, dirS: 1, dirT: 0, long: 26.5, wide: 14, surface: -62.3 },
          { liquid: 'lava', s: 231, t: 53.4, dirS: 0, dirT: 1, long: 15, wide: 11, surface: -72.3 },
        ],
      },
    } as unknown as CavernWithOptionalDeepPools

    const pools = collectMagmaLightPools(cavern)
    expect(pools).toHaveLength(1)
    const oval = pools[0]
    expect(oval.long).toBe(15)
    expect(oval.wide).toBe(11)
    expect(oval.sight).toBeGreaterThanOrEqual(80)

    // Wall 4 m past the elongated T-axis end (t = 53.4 + 15 + 4 = 72.4) catches strong light from the oval tip.
    const tipEmit = ellipseEmissionPoint(oval, 231, 72.4)
    expect(tipEmit.t).toBeGreaterThan(53.4 + 10)
    const tipWall = evaluateMagmaPoolBounce(oval, 231, -69, 72.4, 0, 0, -1)
    // Wall 4 m past the narrower S-axis flank (s = 231 + 11 + 4 = 246).
    const sideWall = evaluateMagmaPoolBounce(oval, 246, -69, 53.4, -1, 0, 0)
    // High vaulted ceiling 28 m directly above the deep magma pool.
    const deepVault = evaluateMagmaPoolBounce(oval, 231, -72.3 + 28, 53.4, 0, -1, 0)

    expect(tipWall).toBeGreaterThan(0.15)
    expect(sideWall).toBeGreaterThan(0.15)
    expect(deepVault).toBeGreaterThan(0.1)

    // Floor shore metrics respect elliptical perimeter: 1 m outside the tip glows warmly; 30 m away is zero.
    const nearTipShore = magmaPoolShoreMetrics(pools, 231, 53.4 + 16)
    const farShore = magmaPoolShoreMetrics(pools, 231, 53.4 + 45)
    expect(nearTipShore.hearth).toBeGreaterThan(0.25)
    expect(nearTipShore.poolLight).toBeGreaterThan(0.45)
    expect(farShore.hearth).toBe(0)
    expect(farShore.poolLight).toBe(0)
  })

  it('stays strictly finite under degenerate inputs and gates shader compilation to lava worlds', () => {
    const pool = makePool()
    expect(evaluateMagmaPoolBounce(pool, Number.NaN, 12, 0, -1, 0, 0)).toBe(0)
    expect(evaluateMagmaPoolBounce(pool, 80, Number.POSITIVE_INFINITY, 0, 0, -1, 0)).toBe(0)
    expect(evaluateMagmaPoolBounce(pool, 80, 10, 0, 0, 0, 0)).toBe(0)
    expect(magmaLightCompiled(true)).toBe(true)
    expect(magmaLightCompiled(false)).toBe(false)
  })

  it('lights Fire magma chamber walls and vaulted ceilings while keeping exterior rock and zero-magma caves dark', () => {
    const volcanic = buildWorld('volcanic', 3)
    const magmaCave = (volcanic.caverns ?? []).find(c => isVolcanoChamber(c) && Boolean(c.magmaPool))
    expect(magmaCave, 'Volcanic seed 3 has a magma-pool volcano chamber').toBeDefined()

    const vol = buildCavernVolume(volcanic, magmaCave!, 1)
    expect(vol.rock.glow.every(Number.isFinite)).toBe(true)

    // Verify wall bounce, downward-facing ceiling bounce, and strictly zero exterior daylight glow.
    let litWalls = 0
    let litCeilings = 0
    let peakWallBounce = 0
    let peakCeilingBounce = 0
    const local = { s: 0, t: 0 }

    for (let i = 0; i < vol.rock.glow.length; i++) {
      const g = vol.rock.glow[i]
      if (vol.rock.skin[i] >= 0.5) {
        expect(g, 'exterior daylight rock receives zero magma bounce').toBe(0)
        continue
      }
      if (g >= 0) continue
      const bounce = -g
      const lx = vol.rock.positions[i * 3]
      const ly = vol.rock.positions[i * 3 + 1]
      const lz = vol.rock.positions[i * 3 + 2]
      const ny = vol.rock.normals[i * 3 + 1]
      toLocal(magmaCave!, lx + magmaCave!.centreX, lz + magmaCave!.centreZ, local)
      const hAbove = ly - floorAt(magmaCave!, Math.max(0, Math.min(magmaCave!.length, local.s)))
      if (hAbove < 1.2) continue

      if (ny < -0.35) {
        litCeilings++
        if (bounce > peakCeilingBounce) peakCeilingBounce = bounce
      } else if (Math.abs(ny) <= 0.45) {
        litWalls++
        if (bounce > peakWallBounce) peakWallBounce = bounce
      }
    }

    expect(litWalls, 'inner magma chamber walls catch warm bounce').toBeGreaterThan(25)
    expect(litCeilings, 'downward-facing cave ceilings and overhangs catch magma under-glow').toBeGreaterThan(15)
    expect(peakWallBounce).toBeGreaterThan(MAGMA_LIGHT * 0.05)
    expect(peakCeilingBounce).toBeGreaterThan(MAGMA_LIGHT * 0.03)

    // Sliced worker/page stepper produces bit-identical magma lighting to synchronous build.
    const stepper = createCavernVolumeStepper(volcanic, magmaCave!, 1)
    let sliced = null
    let slices = 0
    while (!sliced) {
      sliced = stepper.step(2)
      slices++
      expect(slices).toBeLessThan(2000)
    }
    expect(sliced.rock.glow.length).toBe(vol.rock.glow.length)
    for (let i = 0; i < vol.rock.glow.length; i++) {
      expect(sliced.rock.glow[i]).toBe(vol.rock.glow[i])
    }

    // Zero-magma cave on the same hot world: removing magmaPool leaves walls and ceilings completely dark.
    const noPoolCave: CavernPlacement = { ...magmaCave!, magmaPool: undefined }
    const dryVol = buildCavernVolume(volcanic, noPoolCave, 1)
    for (let i = 0; i < dryVol.rock.glow.length; i++) {
      expect(dryVol.rock.glow[i], 'zero-magma cave emits no negative wall bounce').toBeGreaterThanOrEqual(0)
      if (dryVol.rock.skin[i] >= 0.5) expect(dryVol.rock.glow[i]).toBe(0)
      const lx = dryVol.rock.positions[i * 3]
      const ly = dryVol.rock.positions[i * 3 + 1]
      const lz = dryVol.rock.positions[i * 3 + 2]
      toLocal(noPoolCave, lx + noPoolCave.centreX, lz + noPoolCave.centreZ, local)
      if (ly - floorAt(noPoolCave, Math.max(0, Math.min(noPoolCave.length, local.s))) >= 1.5) {
        expect(dryVol.rock.glow[i], 'zero-magma cave walls stay dark').toBe(0)
      }
    }

    // Cold-world caves stay completely unlit (zero positive or negative glow everywhere).
    const alpine = buildWorld('alpine', 7)
    const coldCave = (alpine.caverns ?? []).find(isVolcanoChamber)
    expect(coldCave).toBeDefined()
    const coldVol = buildCavernVolume(alpine, coldCave!, 1)
    for (let i = 0; i < coldVol.rock.glow.length; i++) {
      expect(coldVol.rock.glow[i]).toBe(0)
    }
  }, 60000)
})
