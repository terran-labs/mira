/**
 * Blocking invariants for #705 Phase 1:
 *  1. `cavernPass` preserves upstream carved spring outlets and still places mountain caverns
 *     and through-tunnels on Alpine 373048 and other worlds with carved outlets.
 *  2. Seeded geological opening profiles (`arch`, `cleft`, `karst-ledge`, `terrace`, `catenary`,
 *     `burrow`) produce distinct, asymmetric cross-sections with exact `rockField`/`rockFieldColumn`
 *     parity and unobstructed vehicle drive corridors.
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
