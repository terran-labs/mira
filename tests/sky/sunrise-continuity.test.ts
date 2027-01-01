/**
 * Sunrise and sunset (issues 414 and 415), what must stay true:
 *
 *  - The one direct light turns from the sun to the moon only while it is black, and nothing
 *    keyed on the light's height (land shade, cloud shadows, fog shafts) changes by a visible
 *    step from one sun height to the next. The bug: the light turned while the sun still had a
 *    trace of light, its height jumped from under the horizon to high in the sky, and those
 *    three went from nothing to most of their strength in one frame. The owner saw the whole
 *    scene flash as the sun crossed the horizon.
 *  - A full-screen pass can tell the open ocean from the sky without a depth value for the
 *    water. The bug: past the seabed's own horizon the depth buffer holds the far plane, so
 *    fog, shafts and glare were laid over the sea as if it were sky.
 *  - The sea takes the horizon's haze only near its own horizon, whatever the camera's height.
 *  - The sky's reflections refresh in finer steps through twilight.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import {
  EARTH_RAYLEIGH, MOON_RISE, lightHandover, moonAmount, sunE, sunlightColor, type SkyParams,
} from '../../src/world/sky/skyMath'
import { SUN_SET_HEIGHT, directLightAt } from '../../src/world/sky/terminator'
import { fogSunShaftShare } from '../../src/fx/post/volumetricFog'
import { landShadowAmount } from '../../src/world/weather/terrainShade'
import { cloudShadowStrength } from '../../src/world/weather/cloudShadow'
import { SUN_GONE } from '../../src/fx/post/cloudLook'
import { SEA_SHIELD_DROP, SEA_SHIELD_NONE, seaShieldDistance } from '../../src/world/water/seaShield'
import { HORIZON_MELT_FLAT, HORIZON_MELT_FROM, horizonMeltGrazing } from '../../src/world/curve'
import { SkyEnvironmentMap, TWILIGHT_BAND, fireRefreshDue, skyRefreshDue } from '../../src/world/sky/SkyEnvironmentMap'

const earth: SkyParams = {
  rayleighColor: [...EARTH_RAYLEIGH], rayleigh: 1, turbidity: 2,
  mieCoefficient: 0.005, mieDirectionalG: 0.8, nightBrightness: 1,
}

/** The sun heights of a slow sunrise: a thousandth of the sky at a time, through the horizon and the cutoff. */
const heights: number[] = []
for (let i = -250; i <= 250; i++) heights.push(i / 1000)

/**
 * Environment.ts's choice of light, reduced to what matters here. A moon opposite the sun
 * (`fixedMoonY` undefined) or a fixed night light high in the sky, as a world with moons has.
 */
function lightAt(sunY: number, fixedMoonY?: number): { y: number; strength: number } {
  const moon = moonAmount(sunY)
  if (moon > 0) return { y: fixedMoonY ?? -sunY, strength: moon }
  const c = sunlightColor([Math.sqrt(1 - sunY * sunY), sunY, 0], earth)
  return { y: sunY, strength: Math.max(c[0], c[1], c[2]) }
}

describe('the light hands over from the sun to the moon in the dark', () => {
  it('the moon starts strictly below the height the sun goes out at', () => {
    expect(MOON_RISE).toBeLessThan(SUN_SET_HEIGHT)
    // The clouds hand over at the same height, so the ground and the sky agree.
    expect(SUN_GONE).toBeLessThanOrEqual(MOON_RISE)
    for (let y = -1; y <= 1; y += 0.0005) {
      if (moonAmount(y) > 0) expect(sunE(y), `sun height ${y}`).toBe(0)
    }
    // Between the two, neither lights the scene: that is where the direction turns.
    const between = (MOON_RISE + SUN_SET_HEIGHT) / 2
    expect(sunE(between)).toBe(0)
    expect(moonAmount(between)).toBe(0)
  })

  it('the light itself never changes by a visible step', () => {
    for (const fixedMoonY of [undefined, 0.48]) {
      let previous = lightAt(heights[0], fixedMoonY).strength
      for (const y of heights) {
        const now = lightAt(y, fixedMoonY).strength
        expect(Math.abs(now - previous), `sun height ${y}`).toBeLessThan(0.05)
        previous = now
      }
    }
  })

  it('the handover weight is 1 under the sun and starts the moon from nothing', () => {
    expect(lightHandover(0.3)).toBe(1)
    expect(lightHandover(SUN_SET_HEIGHT)).toBe(1)
    expect(lightHandover(MOON_RISE - 1e-6)).toBeLessThan(1e-6)
    expect(lightHandover(-0.5)).toBe(1)
    expect(lightHandover(Number.NaN)).toBe(1)
  })

  it('land shade, cloud shadows and fog shafts never step as the light turns', () => {
    // Each ramps over a few hundredths of sun height at most; the bug was a step of 0.4 to 0.9.
    const most = 0.08
    for (const fixedMoonY of [undefined, 0.48]) {
      let land = 0, cloud = 0, shafts = 0, first = true
      for (const y of heights) {
        const light = lightAt(y, fixedMoonY), handover = lightHandover(y)
        const landNow = landShadowAmount(1, 0.86, light.y) * handover
        const cloudNow = cloudShadowStrength({ setting: 1, lightY: light.y, handover, cover: 0.5, atmosphere: 1, matchesClouds: true })
        const shaftsNow = fogSunShaftShare(y, light.y)
        const label = `sun height ${y}, moon at ${fixedMoonY ?? 'opposite'}`
        if (!first) {
          expect(Math.abs(landNow - land), `land shade, ${label}`).toBeLessThan(most)
          expect(Math.abs(cloudNow - cloud), `cloud shadow, ${label}`).toBeLessThan(most)
          expect(Math.abs(shaftsNow - shafts), `fog shafts, ${label}`).toBeLessThan(most)
        }
        land = landNow; cloud = cloudNow; shafts = shaftsNow; first = false
      }
    }
  })

  it('the shadows are back in full under a full moon and by day', () => {
    expect(landShadowAmount(1, 0.86, 0.48) * lightHandover(-0.5)).toBeCloseTo(0.86, 6)
    expect(cloudShadowStrength({ setting: 1, lightY: 0.8, handover: lightHandover(0.8), cover: 0.5, atmosphere: 1, matchesClouds: true }))
      .toBe(cloudShadowStrength({ setting: 1, lightY: 0.8, cover: 0.5, atmosphere: 1, matchesClouds: true }))
  })

  it('far round the planet the night light starts from nothing at the same height', () => {
    const live = { sunKeys: new Float32Array(36).fill(0), nightLight: [1, 1, 1] as [number, number, number], camLight: [0, 0, 0] as [number, number, number], softness: 1 }
    // A place far from the camera's own sun height, so the lookup is all its own.
    for (const h of [SUN_SET_HEIGHT - 1e-4, (MOON_RISE + SUN_SET_HEIGHT) / 2, MOON_RISE]) {
      expect(directLightAt(h, 0.9, live)[0], `height ${h}`).toBe(0)
    }
    expect(directLightAt(-0.3, 0.9, live)[0]).toBeGreaterThan(0.9)
  })
})

describe('the sea, for a pass that reads depth', () => {
  const invR = 1 / 2000, level = 3

  it('a downward ray meets the sea where the sphere is', () => {
    for (const h of [0.5, 2, 20, 300]) for (const share of [1, 0.5, 0.05]) {
      // From straight down to just under the sea's limb.
      const limb = Math.sqrt(1 - ((1 / invR + level) / (1 / invR + level + h)) ** 2), dirY = -(limb + (1 - limb) * share)
      const t = seaShieldDistance(level + h, dirY, level, invR)
      expect(t).toBeLessThan(SEA_SHIELD_NONE)
      // The hit point's distance from the planet's centre is the sea's radius.
      const ro = 1 / invR + level, across = Math.sqrt(1 - dirY * dirY) * t, up = ro + h + dirY * t
      expect(Math.hypot(across, up)).toBeCloseTo(ro, 6)
    }
  })

  it('the sea ends at its limb: a ray over it reaches the sky, one under it does not', () => {
    for (const h of [0.5, 2, 20, 300]) {
      const ro = 1 / invR + level
      // Sine of the limb's depression under the level, from a camera h over the sea.
      const limb = Math.sqrt(1 - (ro / (ro + h)) ** 2)
      expect(seaShieldDistance(level + h, -limb * 0.98, level, invR), `h ${h}, over`).toBe(SEA_SHIELD_NONE)
      expect(seaShieldDistance(level + h, -limb * 1.02, level, invR), `h ${h}, under`).toBeLessThan(SEA_SHIELD_NONE)
    }
  })

  it('intercepts the reported Desert ramp ray in front of the submerged bed', () => {
    // Desert 2, red ramp take at 11 s. The HDR depth buffer reaches the bed 168 m out.
    const bedDistance = 168
    const cameraHeight = 21.32
    const viewY = -0.342
    const desertInvRadius = 1 / 770.31
    const sea = seaShieldDistance(cameraHeight, viewY, 0, desertInvRadius)
    const shield = seaShieldDistance(cameraHeight, viewY, -SEA_SHIELD_DROP, desertInvRadius)
    expect(shield).toBeGreaterThan(sea)
    expect(shield).toBeLessThan(bedDistance)
  })

  it('is off with no sea, from under the surface, looking up, and for anything not finite', () => {
    expect(seaShieldDistance(10, -0.5, null, invR)).toBe(SEA_SHIELD_NONE)
    expect(seaShieldDistance(level - 1, -0.5, level, invR)).toBe(SEA_SHIELD_NONE)
    expect(seaShieldDistance(level, -0.5, level, invR)).toBe(SEA_SHIELD_NONE)
    expect(seaShieldDistance(10, 0.2, level, invR)).toBe(SEA_SHIELD_NONE)
    expect(seaShieldDistance(10, 0, level, invR)).toBe(SEA_SHIELD_NONE)
    expect(seaShieldDistance(Number.NaN, -0.5, level, invR)).toBe(SEA_SHIELD_NONE)
    expect(seaShieldDistance(10, Number.NaN, level, invR)).toBe(SEA_SHIELD_NONE)
  })

  it('on a flat world it is the plane', () => {
    expect(seaShieldDistance(13, -0.5, 3, 0)).toBeCloseTo(20, 9)
  })
})

describe('where the sea melts into the horizon', () => {
  it('is the last quarter of the way to the horizon, from any height', () => {
    const invR = 1 / 2000
    for (const h of [1, 2, 20, 200]) {
      const width = horizonMeltGrazing(h, invR)
      // The grazing sine of a sea point d metres out: h / d - d / 2R, 0 on the horizon.
      const horizon = Math.sqrt(2 * h / invR)
      const grazing = (d: number) => h / d - d * invR / 2
      expect(grazing(horizon)).toBeCloseTo(0, 9)
      expect(grazing(horizon * HORIZON_MELT_FROM)).toBeCloseTo(width, 9)
      // Half way to the horizon the sea keeps its own colour.
      expect(grazing(horizon * 0.5)).toBeGreaterThan(width)
    }
  })

  it('never takes in the sea at the shore from a low camera, as the fixed band did', () => {
    // 2 m up on a 2 km planet, the sea 30 m out: the old band (0.18) had it; the horizon is 89 m off.
    const grazing = 2 / 30 - 30 / 4000
    expect(grazing).toBeLessThan(HORIZON_MELT_FLAT)
    expect(grazing).toBeGreaterThan(horizonMeltGrazing(2, 1 / 2000))
  })

  it('keeps the flat world\'s band, and is finite for any input', () => {
    expect(horizonMeltGrazing(2, 0)).toBe(HORIZON_MELT_FLAT)
    expect(horizonMeltGrazing(-5, 1 / 2000)).toBe(0)
  })
})

describe('the sky\'s reflections through twilight', () => {
  const cos = (degrees: number) => Math.cos(degrees * Math.PI / 180)

  it('follow a moving sun without waiting, in steps too small to see', () => {
    expect(skyRefreshDue(cos(0.2), 0.02, 0.05, 1)).toBe(true)
    expect(skyRefreshDue(cos(0.2), -0.1, 0.05, 1)).toBe(true)
    // By day the same travel is not due, and a larger one waits its interval.
    expect(skyRefreshDue(cos(0.2), 0.6, 60, 1)).toBe(false)
    expect(skyRefreshDue(cos(7), 0.6, 1, 1)).toBe(false)
    expect(skyRefreshDue(cos(7), 0.6, 4.1, 1)).toBe(true)
    expect(TWILIGHT_BAND).toBeGreaterThan(-MOON_RISE)
  })

  it('cost nothing while the sun is still', () => {
    expect(skyRefreshDue(1, 0.02, 60, 1)).toBe(false)
    expect(skyRefreshDue(cos(0.01), 0.02, 60, 1)).toBe(false)
    expect(skyRefreshDue(1, 0.6, 60, 1)).toBe(false)
  })

  it('follows Fire\'s storm and its horizon while the sun stands still (#1813)', () => {
    expect(fireRefreshDue(1, 0, 0, 0, 5)).toBe(true)
    expect(fireRefreshDue(0, 0.1, 0.1, 0.1, 2)).toBe(true)
    expect(fireRefreshDue(0.4, 0.4, 0.1, 0.3, 2)).toBe(true)
    // Not every frame of a slow change, and never on a world without them.
    expect(fireRefreshDue(0, 0.1, 0, 0, 0.5)).toBe(false)
    expect(fireRefreshDue(0, 0, 0, 0, 600)).toBe(false)
  })

  /**
   * The sun's disc is half a degree across; a texel of the 64 px reflection map is 1.4 degrees.
   * With the disc in the capture, the light a capture held depended on where the disc fell among
   * the texels, and the scene pulsed as the sun moved (5 to 13 percent, a second or more at a
   * time, through sun heights 0 to 0.16 in Chrome). The capture must leave the disc out, and
   * put the player's own setting back, also when a draw throws.
   */
  it('are captured without the sun\'s disc, at every sun height of a morning', () => {
    const scene = new THREE.Scene()
    const sky = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicNodeMaterial()) as unknown as AlienSkyMesh
    const sun = new THREE.Vector3(1, 0, 0)
    Object.assign(sky, { sunDirection: { value: sun }, cloudLayerVisible: false, showSunDisc: { value: 1 } })
    const discAtCapture: number[] = []
    let fail = false
    const renderer = {
      coordinateSystem: THREE.WebGPUCoordinateSystem, xr: { enabled: false }, autoClear: false, autoClearColor: false,
      getMRT: () => null, setMRT() {}, getRenderTarget: () => null, getActiveMipmapLevel: () => 0, getActiveCubeFace: () => 0, setRenderTarget() {},
      render(object: THREE.Object3D) {
        if (object instanceof THREE.Scene) { discAtCapture.push(sky.showSunDisc.value); if (fail) throw new Error('lost device') }
      },
    }
    const map = new SkyEnvironmentMap(scene, renderer as unknown as THREE.WebGPURenderer, sky)
    map.update(0, 2)
    // A morning from the horizon past the band the pulse was first seen in (0.08 to 0.15), a twentieth of a degree a frame.
    for (let degrees = 0; degrees <= 10; degrees += 0.05) {
      const a = degrees * Math.PI / 180
      sun.set(Math.cos(a), Math.sin(a), 0)
      map.update(1 / 60, 2)
      expect(sky.showSunDisc.value, `sun at ${degrees} degrees`).toBe(1)
    }
    // Six faces a capture, and the sun was followed: many captures, none with the disc.
    expect(discAtCapture.length).toBeGreaterThan(6 * 20)
    expect(discAtCapture.every(v => v === 0)).toBe(true)
    // The player's setting comes back when a draw throws, and when it was off to begin with.
    sky.showSunDisc.value = 0
    fail = true
    sun.set(0, 1, 0)
    for (let i = 0; i < 12; i++) { try { map.update(1, 2) } catch { /* the draw that threw */ } }
    expect(sky.showSunDisc.value).toBe(0)
    map.dispose()
  })
})
