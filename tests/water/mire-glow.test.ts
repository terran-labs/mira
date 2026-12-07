/**
 * The Mire's night glow under water (issue #402, src/world/water/mireGlow.ts). Each case names
 * what a player would see if it failed: the glow in daylight, on another planet or in lava; a
 * flash as the sun sets; a band of light at the wrong depth or a black hole in one; a neon
 * colour in a moody swamp; plankton blinking in step; a vent drawn from across the world; the
 * motes drawn over the water's surface; or the preview on in production.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { applyChannelDefaults, params } from '../../shared/params'
import { waterMireNightGlow } from '../../shared/previewParams'
import { RECIPE_IDS } from '../../shared/recipes'
import { LEVELS, presetCell, presetFor, type QualityLevel } from '../../src/core/quality'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { Motes } from '../../src/world/water/motes'
import {
  ALGAL_BANDS, ALGAL_FROM, ALGAL_TO, MIRE_AMBER, MIRE_JADE, MIRE_LOOK, MIRE_OLIVE, MIST_HEIGHT, VENT_COUNT, VENT_HEIGHT, algalBands, biofilmMats,
  mireGlowStrength, mireGlowUniforms, mireNight, mireSkyGlow, mistPath, planktonPulse, seabedMist, setMireVents, ventWisp,
} from '../../src/world/water/mireGlow'

const night = { setting: 1, look: MIRE_LOOK, sunY: -0.5, kind: 'water' as const }

describe('when the glow is out', () => {
  it('is the Mire\'s alone: no other planet, no daylight, no lava, no air, and not with the setting off', () => {
    expect(RECIPE_IDS[MIRE_LOOK]).toBe('swamp')
    expect(mireGlowStrength(night)).toBe(1)
    for (let look = 0; look < RECIPE_IDS.length; look++) if (look !== MIRE_LOOK) expect(mireGlowStrength({ ...night, look }), RECIPE_IDS[look]).toBe(0)
    for (const off of [{ sunY: 0.5 }, { sunY: 1 }, { kind: 'lava' as const }, { kind: null }, { setting: 0 }, { sunY: Number.NaN }]) {
      expect(mireGlowStrength({ ...night, ...off }), JSON.stringify(off)).toBe(0)
    }
  })

  it('comes up as the daylight goes with no jump, and never passes the setting', () => {
    let previous = 0
    for (let sunY = 1; sunY >= -1; sunY -= 0.002) {
      const glow = mireNight(sunY)
      expect(glow).toBeGreaterThanOrEqual(previous)
      expect(glow - previous).toBeLessThan(0.02)
      previous = glow
    }
    expect(previous).toBe(1)
    for (const setting of [0.3, 1, 7]) expect(mireGlowStrength({ ...night, setting })).toBeLessThanOrEqual(Math.min(1, setting))
  })
})

describe('where the light lies', () => {
  it('gathers algae into level bands between 15 and 60 m down and nowhere else', () => {
    for (let depth = -10; depth < 120; depth += 0.25) {
      const amount = algalBands(depth)
      expect(amount).toBeGreaterThanOrEqual(0)
      expect(amount).toBeLessThanOrEqual(1)
      if (depth <= ALGAL_FROM || depth >= ALGAL_TO) expect(amount).toBe(0)
    }
    for (const [at] of ALGAL_BANDS) {
      expect(at).toBeGreaterThanOrEqual(15)
      expect(at).toBeLessThanOrEqual(60)
      // A band is brighter than the water between it and the next.
      expect(algalBands(at)).toBeGreaterThan(0.6)
    }
    expect(algalBands((ALGAL_BANDS[0][0] + ALGAL_BANDS[1][0]) / 2)).toBeLessThan(algalBands(ALGAL_BANDS[0][0]) * 0.6)
  })

  it('lays the mist on the bed, thinning upward and gone by its top', () => {
    let previous = seabedMist(0)
    expect(previous).toBe(1)
    for (let h = 0.25; h < 30; h += 0.25) {
      const amount = seabedMist(h)
      expect(amount).toBeLessThanOrEqual(previous)
      expect(amount).toBeGreaterThanOrEqual(0)
      if (h >= MIST_HEIGHT) expect(amount).toBe(0)
      previous = amount
    }
    // A grazing sight line cannot gather mist without end, and none is gathered behind the eye.
    for (const viewY of [0, 1e-6, -0.02, 0.5, -1]) expect(mistPath(500, viewY)).toBeLessThanOrEqual(MIST_HEIGHT / 0.12)
    expect(mistPath(3, 0)).toBe(3)
    expect(mistPath(-5, 0.5)).toBe(0)
  })

  it('mottles the bed with mats and bare mud, never one flat glow', () => {
    let bare = 0, matted = 0
    for (let x = -300; x < 300; x += 7) for (let z = -300; z < 300; z += 7) {
      const m = biofilmMats(x, z)
      expect(m).toBeGreaterThanOrEqual(0)
      expect(m).toBeLessThanOrEqual(1)
      if (m < 0.1) bare++
      if (m > 0.7) matted++
    }
    expect(bare).toBeGreaterThan(400)
    expect(matted).toBeGreaterThan(400)
  })

  it('stands a vent\'s wisp on its fissure: brightest on its axis, gone above its top and at the bed', () => {
    expect(ventWisp(0, 0)).toBe(0)
    expect(ventWisp(VENT_HEIGHT, 0)).toBe(0)
    expect(ventWisp(-3, 0)).toBe(0)
    for (let h = 0.5; h < VENT_HEIGHT; h += 0.5) {
      expect(ventWisp(h, 0)).toBeGreaterThanOrEqual(ventWisp(h, 2))
      expect(ventWisp(h, 30)).toBeLessThan(1e-6)
      expect(ventWisp(h, 0)).toBeLessThanOrEqual(1)
    }
  })
})

describe('the Mire\'s palette', () => {
  it('is olive, jade and amber: green or warm, never blue, violet or neon', () => {
    for (const [name, c] of [['jade', MIRE_JADE], ['olive', MIRE_OLIVE], ['amber', MIRE_AMBER]] as const) {
      // Blue is never a colour's strongest channel, and none is saturated to a pure primary.
      expect(c[2], name).toBeLessThan(Math.max(c[0], c[1]))
      expect(Math.max(...c), name).toBeLessThan(0.8)
      expect(Math.min(...c), name).toBeGreaterThan(0.1)
    }
    expect(MIRE_JADE[1]).toBeGreaterThan(MIRE_JADE[0])
    expect(MIRE_AMBER[0]).toBeGreaterThan(MIRE_AMBER[1])
  })

  it('pulses each plankton mote on its own slow rhythm, calm most of the time', () => {
    let sum = 0, count = 0, differ = 0
    for (let t = 0; t < 600; t += 0.5) {
      const a = planktonPulse(t, 0.1, 0.3), b = planktonPulse(t, 0.8, 0.9)
      for (const v of [a, b]) { expect(v).toBeGreaterThanOrEqual(0.22 - 1e-9); expect(v).toBeLessThanOrEqual(1 + 1e-9); sum += v; count++ }
      if (Math.abs(a - b) > 0.2) differ++
      // Slow: a mote never goes from dark to bright inside half a second.
      expect(Math.abs(planktonPulse(t + 0.5, 0.1, 0.3) - a)).toBeLessThan(0.3)
    }
    expect(sum / count).toBeLessThan(0.5)
    expect(differ).toBeGreaterThan(200)
  })
})

describe('the sky seen up through the water', () => {
  it('takes the glow too, so gaps between the waves are not black, and takes none with the glow off', () => {
    expect(mireSkyGlow(0, 30, 0.06)).toEqual([0, 0, 0])
    for (const depth of [0, 10, 33, 60, 200]) {
      const c = mireSkyGlow(1, depth, 0.06)
      for (const v of c) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeGreaterThan(0); expect(v).toBeLessThan(0.2) }
      // Green leads and blue trails, as in the water round it.
      expect(c[1]).toBeGreaterThan(c[0])
      expect(c[1]).toBeGreaterThan(c[2])
    }
    // The surface's sheen fades with the water above the lens.
    expect(mireSkyGlow(1, 5, 0.06)[1]).toBeGreaterThan(mireSkyGlow(1, 70, 0.06)[1])
  })
})

describe('vents the fog draws', () => {
  const sites = [{ x: 0, y: -40, z: 0 }, { x: 300, y: -30, z: 0 }, { x: -950, y: -50, z: 0 }, { x: 10, y: -1, z: 10 }, { x: 60, y: -45, z: 40 }, { x: 500, y: -35, z: 500 }, { x: -400, y: -38, z: 300 }]
  const slot = (i: number) => mireGlowUniforms.vents[i].value as THREE.Vector4

  it('takes the nearest submerged ones, through the world\'s seam, and clears the rest', () => {
    setMireVents(sites, 900, 0, 0, 2000)
    // Nearest to x = 900 on a 2 km world: the one at -950 (150 m through the seam), drawn beside the camera.
    expect(slot(0).x).toBeCloseTo(1050, 6)
    expect(slot(0).y).toBe(-50)
    expect(slot(0).w).toBe(1)
    for (let i = 0; i < VENT_COUNT; i++) {
      // The one a metre under the surface is not a deep vent and is never drawn.
      expect(slot(i).y).not.toBe(-1)
      expect(Math.abs(slot(i).x - 900)).toBeLessThanOrEqual(1000)
    }
    setMireVents([sites[0]], 0, 0, 0, 2000)
    expect(slot(0).w).toBe(1)
    for (let i = 1; i < VENT_COUNT; i++) expect(slot(i).w).toBe(0)
    setMireVents(undefined, 0, 0, 0)
    for (let i = 0; i < VENT_COUNT; i++) expect(slot(i).w).toBe(0)
  })
})

describe('the plankton veils in the water\'s draw order', () => {
  it('are the mote batch, registered below the surface so the water refracts them', () => {
    const scene = new THREE.Scene()
    const motes = new Motes(scene)
    try {
      expect(trackedAcrossWater().get(motes.mesh)).toBe('below')
      expect(motes.mesh.material.transparent).toBe(true)
      expect(motes.mesh.material.depthWrite).toBe(false)
    } finally {
      motes.dispose()
    }
    expect(trackedAcrossWater().has(motes.mesh)).toBe(false)
  })
})

describe('the setting', () => {
  it('ships off in production and on in the beta, for the player\'s own device', () => {
    expect(waterMireNightGlow.def.default).toBe(0)
    expect(waterMireNightGlow.def.betaDefault).toBe(1)
    expect(waterMireNightGlow.def.scope).toBe('client')
  })

  it('stays off at Minimal and Low and follows the setting above them', () => {
    for (let level = 0; level < LEVELS.length; level++) expect(presetCell('water.mireNightGlow', level as QualityLevel), LEVELS[level].name).toBe(level < 2 ? 0 : undefined)
    try {
      applyChannelDefaults('beta')
      expect(LEVELS.map((_, i) => presetFor(i as QualityLevel)['water.mireNightGlow'])).toEqual([0, 0, 1, 1, 1, 1])
      applyChannelDefaults('production')
      expect(LEVELS.map((_, i) => presetFor(i as QualityLevel)['water.mireNightGlow'])).toEqual([0, 0, 0, 0, 0, 0])
    } finally {
      applyChannelDefaults('production')
      params.set('water.mireNightGlow', waterMireNightGlow.def.default)
    }
  })
})
