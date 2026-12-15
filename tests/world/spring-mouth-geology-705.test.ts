/**
 * Blocking invariants for #705 Phase 1:
 *  1. `cavernPass` preserves upstream carved spring outlets and still places mountain caverns
 *     and through-tunnels on Alpine 373048 and other worlds with carved outlets.
 *  2. Seeded geological opening profiles (`arch`, `cleft`, `karst-ledge`, `terrace`, `catenary`,
 *     `burrow`) produce distinct, asymmetric cross-sections with exact `rockField`/`rockFieldColumn`
 *     parity and unobstructed vehicle drive corridors.
 *  3. Dome-like spring mouths are retired: steep-cliff springs carve directly via
 *     `planCarvedSpringOutlet()`, and gentle-slope springs use 4 non-dome geological hood styles
 *     (`cleft`, `karst-ledge`, `terrace`, `arch-fault`) with a slope-blended crown clamp
 *     (`outerCrown <= refHill + 1.8 m` over covered hillside chambers) and seamless `joinGap < 0`.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import {
  OPENING_PROFILES,
  deriveOpeningParams,
  isSpringOutlet,
  rockField,
  rockFieldColumn,
  type CavernPlacement,
  type OpeningProfile,
  type RockSample,
} from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import {
  MAX_SPRING_CROWN_ABOVE_SLOPE,
  SPRING_MOUTH_STYLES,
  buildSpringHood,
  springCaveMouthStyle,
  springCaveVaultSdf,
} from '../../src/world/terrain/caves/hoodVolume'
import type { SpringCavePlacement } from '../../src/world/terrain/springCaveLayout'

afterEach(() => {
  applyPlanet('volcanic', 1)
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})

function syntheticCavern(profile: OpeningProfile, seed: number): CavernPlacement {
  const style = deriveOpeningParams(seed, 'cavern', 2)
  return {
    x: 0,
    z: 0,
    y: 10,
    dirX: 0,
    dirZ: 1,
    length: 48,
    bend: 6,
    tunnelHalf: 6.0,
    tunnelHeight: 6.4,
    chamberLong: 14,
    chamberWide: 12,
    chamberHeight: 11,
    apron: 10,
    portal: 6,
    centreX: 0,
    centreZ: 24,
    clearRadius: 42,
    seed,
    kind: 'cavern',
    ...style,
    profile,
    ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: new Float32Array(0), volcanic: new Float32Array(0) },
  }
}

describe('#705 Phase 1: geological opening profiles & cavernPass coexistence', () => {
  it('places mountain caverns/tunnels alongside the #572 carved spring outlet on Alpine 373048', () => {
    applyPlanet('alpine', 373048)
    params.set(terrainCaves.def.id, 1)
    const data = generateTerrain(373048, currentTerrainSettings())
    sealSeam(data)
    const caverns = data.caverns ?? []

    // #572 surveyed pilot stays at index 0 with outletPilot: true, and cavernPass no longer returns early.
    expect(caverns.length).toBeGreaterThan(1)
    expect(caverns[0].outletPilot).toBe(true)
    expect(isSpringOutlet(caverns[0])).toBe(true)
    expect(caverns.some(c => !isSpringOutlet(c))).toBe(true)

    // Every cavern carries a seeded geological profile and builds clean finite geometry.
    for (const c of caverns) {
      expect(OPENING_PROFILES).toContain(c.profile)
      expect(Math.abs(c.asymmetry ?? 0)).toBeGreaterThan(0.1)
      const vol = buildCavernVolume(data, c, 2)
      expect(vol.rock.positions.length).toBeGreaterThan(0)
      for (let i = 0; i < vol.rock.positions.length; i++) expect(Number.isFinite(vol.rock.positions[i])).toBe(true)
      for (let i = 0; i < vol.rock.normals.length; i++) expect(Number.isFinite(vol.rock.normals[i])).toBe(true)
    }

    // Alpine 417 never sets the #572-exclusive outletPilot flag.
    applyPlanet('alpine', 417)
    const a417 = generateTerrain(417, currentTerrainSettings())
    expect((a417.caverns ?? []).some(c => c.outletPilot)).toBe(false)
  })

  it('produces distinct geological cross-sections across all 6 profiles with exact rockField/rockFieldColumn parity', () => {
    const seenAll = new Set<OpeningProfile>()
    const seenOutlet = new Set<OpeningProfile>()
    for (let s = 1; s <= 40; s++) {
      for (const look of [0, 2, 3, 6]) {
        seenAll.add(deriveOpeningParams(s * 97, 'cavern', look).profile)
        seenOutlet.add(deriveOpeningParams(s * 97, 'spring-outlet', look).profile)
      }
    }
    expect(seenAll.size).toBe(OPENING_PROFILES.length)
    expect(seenOutlet.has('arch')).toBe(false)
    expect(seenOutlet.size).toBeGreaterThanOrEqual(4)

    const sample: RockSample = { value: 0, skin: 0 }
    const colOut = new Float32Array(20)
    const profilesSig = new Map<OpeningProfile, number[]>()

    for (const profile of OPENING_PROFILES) {
      const c = syntheticCavern(profile, 1337)
      // 1. Exact rockField vs rockFieldColumn parity across portal, interior wall, and ceiling.
      for (const [s, t] of [[c.portal, -3], [c.portal, 0], [c.portal, 3], [22, 4.5]]) {
        const ground = 32
        const y0 = 8, voxel = 1, ny = 20
        rockFieldColumn(c, s, t, y0, voxel, ny, ground, colOut, 0, 1)
        for (let j = 0; j < ny; j++) {
          const y = y0 + j * voxel
          const scalar = rockField(c, s, t, y, ground, sample).value
          expect(Math.abs(colOut[j] - scalar), `${profile} parity s=${s} t=${t} y=${y}`).toBeLessThan(1e-4)
        }
      }

      // 2. Full vehicle driving envelope stays cleanly open inside every profile.
      for (const dt of [-3.5, 0, 3.5]) {
        for (const dy of [1.0, 2.5, 3.6]) {
          const v = rockField(c, c.portal + 4, dt, c.y + dy, 32, sample).value
          expect(v, `${profile} drive clearance dt=${dt} dy=${dy}`).toBeLessThan(-0.35)
        }
      }

      // 3. Collect upper mouth silhouette signature across (dt, dy).
      const sig: number[] = []
      for (const dt of [-5.2, -3.5, -1.8, 0, 1.8, 3.5, 5.2]) {
        for (const dy of [4.2, 5.4, 6.4]) {
          sig.push(rockField(c, c.portal + 2, dt, c.y + dy, 32, sample).value)
        }
      }
      profilesSig.set(profile, sig)
    }

    // Every pair of profiles must produce a distinct cross-section silhouette.
    for (let i = 0; i < OPENING_PROFILES.length; i++) {
      for (let j = i + 1; j < OPENING_PROFILES.length; j++) {
        const a = profilesSig.get(OPENING_PROFILES[i])!
        const b = profilesSig.get(OPENING_PROFILES[j])!
        let maxDiff = 0
        for (let k = 0; k < a.length; k++) maxDiff = Math.max(maxDiff, Math.abs(a[k] - b[k]))
        expect(maxDiff, `${OPENING_PROFILES[i]} vs ${OPENING_PROFILES[j]}`).toBeGreaterThan(0.25)
      }
    }
  })
})

describe('#705 Phase 1: non-dome spring mouths and planet-wide carved cliff outlets', () => {
  it('replaces uniform dome shells with 4 distinct non-dome styles clamped to slope + 1.8 m over covered chambers', () => {
    // 1. All 4 non-dome mouth styles produce distinct vault silhouettes while keeping Leviathan drive clearance.
    const baseCave: SpringCavePlacement = {
      x: 0, y: 10, z: 0, surfaceY: 11.5, frontSurfaceY: 11.4,
      dirX: 1, dirZ: 0, halfWidth: 6.2, archHeight: 7.4,
      depthBack: 32, depthFront: 3.6, poolCenterBack: 18,
      poolX: -18, poolZ: 0, chamberRadius: 14, chamberHeight: 11.4,
      poolRadius: 7.2, outletHalfWidth: 2.8, wallThick: 4.8, roofThick: 2.6,
      clearRadius: 34, hot: false, seed: 42,
      preMouthHill: 8.5, preBackHill: 14.5, preSideSlope: 0.05,
    }
    const styleSigs = new Map<string, number[]>()
    for (const style of SPRING_MOUTH_STYLES) {
      const c: SpringCavePlacement = { ...baseCave, mouthStyle: style }
      expect(springCaveMouthStyle(c)).toBe(style)
      for (const lx of [-2.2, 0, 2.2]) {
        for (const lz of [-c.poolCenterBack, 0, c.depthFront]) {
          expect(springCaveVaultSdf(c, lx, lz, 3.5), `${style} drive lx=${lx} lz=${lz}`).toBeLessThan(-0.8)
        }
      }
      const sig: number[] = []
      for (const lx of [-4.6, -2.8, 0, 2.8, 4.6]) {
        for (const y of [5.2, 6.8, 7.6]) sig.push(springCaveVaultSdf(c, lx, 0, y))
      }
      styleSigs.set(style, sig)
    }
    for (let i = 0; i < SPRING_MOUTH_STYLES.length; i++) {
      for (let j = i + 1; j < SPRING_MOUTH_STYLES.length; j++) {
        const a = styleSigs.get(SPRING_MOUTH_STYLES[i])!
        const b = styleSigs.get(SPRING_MOUTH_STYLES[j])!
        let maxDiff = 0
        for (let k = 0; k < a.length; k++) maxDiff = Math.max(maxDiff, Math.abs(a[k] - b[k]))
        expect(maxDiff, `${SPRING_MOUTH_STYLES[i]} vs ${SPRING_MOUTH_STYLES[j]}`).toBeGreaterThan(0.2)
      }
    }

    // 2. Across real multi-biome worlds: steep springs carve directly into cliffs (kind='spring-outlet'),
    // and gentle-slope springs carry non-dome styles, seamless joinGap < -0.05, and slope-clamped crowns
    // (<= refHill + 1.8 m wherever pre-carve hillside covers the chamber).
    const worlds: readonly (readonly [string, number])[] = [
      ['alpine', 1],
      ['alpine', 7],
      ['archipelago', 8526],
      ['volcanic', 1],
      ['ice', 1],
      ['swamp', 1],
    ]
    const observedStyles = new Set<string>()
    let carvedOutlets = 0
    let coveredCrownChecks = 0

    for (const [planet, seed] of worlds) {
      applyPlanet(planet, seed)
      params.set(terrainCaves.def.id, 1)
      const data = generateTerrain(seed, currentTerrainSettings())
      sealSeam(data)
      const sampler = new HeightSampler(data)

      for (const cv of data.caverns ?? []) {
        if (cv.kind === 'spring-outlet') {
          carvedOutlets++
          expect(OPENING_PROFILES).toContain(cv.profile)
          expect(cv.profile).not.toBe('arch')
        }
      }

      for (const c of data.caves ?? []) {
        const style = springCaveMouthStyle(c)
        observedStyles.add(style)
        expect(c.preMouthHill).toBeDefined()
        expect(c.preBackHill).toBeDefined()
        const hood = buildSpringHood(data, sampler, c)
        expect(hood.joinGap, `${planet} ${seed} joinGap`).toBeLessThan(-0.05)

        // Over the interior chamber (where pre-carve hillside overburden covers vault + MIN_ROOF_COVER),
        // outer rock vertices stay strictly within `refHill + MAX_SPRING_CROWN_ABOVE_SLOPE` (zero dome blister).
        if ((c.preBackHill ?? 0) >= c.chamberHeight + 1.8) {
          const slopeZ = ((c.preMouthHill ?? 0) - (c.preBackHill ?? 0)) / Math.max(4, c.poolCenterBack)
          const sideSlope = c.preSideSlope ?? 0
          let maxOverSlope = -Infinity
          for (let i = 0; i < hood.positions.length; i += 3) {
            const v = i / 3
            if (hood.skin[v] > 0.5) continue
            const dx = hood.positions[i], wy = hood.positions[i + 1], dz = hood.positions[i + 2]
            const lx = dx * c.dirZ - dz * c.dirX
            const lz = dx * c.dirX + dz * c.dirZ
            if (lz > -c.poolCenterBack * 0.45) continue
            const carved = sampler.heightAt(c.x + dx, c.z + dz) - c.y
            const est = (c.preMouthHill ?? 0) + slopeZ * lz + sideSlope * lx
            const refHill = Math.max(carved, est)
            const over = (wy - c.y) - refHill
            if (over > maxOverSlope) maxOverSlope = over
          }
          if (maxOverSlope > -Infinity) {
            coveredCrownChecks++
            expect(maxOverSlope, `${planet} ${seed} ${style} crown over pre-carve slope`).toBeLessThanOrEqual(
              MAX_SPRING_CROWN_ABOVE_SLOPE,
            )
          }
        }
      }
    }

    expect(observedStyles.size).toBeGreaterThanOrEqual(2)
    expect(carvedOutlets + coveredCrownChecks).toBeGreaterThan(0)
  })
})
