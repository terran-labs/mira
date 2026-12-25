/**
 * Issues 1080 and 1151: shaded grass was near black under a bright morning sky, and a dark meadow was darkest just
 * before sunset and brightened into the night. `light.skySum` gives the ground the whole sky's light and keeps the
 * ground's night minimum in at every hour.
 *
 * What must stay true, however it is tuned: the night and a low sun do not move; the whole sky never takes light
 * away from an overhead noon in the setting that promises to keep it; dark ground never shows less than it does at
 * night; and on the Alpine meadow dark soil never gets lighter as the sun goes down.
 */
import { DirectionalLight, HemisphereLight, PerspectiveCamera, Scene } from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyChannelDefaults, params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { BIOME_LOOKS, gradeFor } from '../../src/fx/post/looks'
import { postToneMap } from '../../src/fx/post/params'
import { createEnvironment } from '../../src/world/Environment'
import { applyPlanet } from '../../src/world/planets'
import { DIM_GROUND_PART, dimGain, dimLight } from '../../src/world/sky/dimLight'
import * as orbit from '../../src/world/sky/ephemeris'
import { luminance } from '../../src/world/sky/skyMath'
import { SUM_FROM, SUM_KEYS, groundMinimumAmount, lightSkySum } from '../../src/world/sky/skySum'
import { skyAccessLight } from '../../src/world/terrain/caves/skyAccessNodes'
import { caveMinimum, exposedForShown, nightGroundMinimum, openGroundTarget, shownFor } from '../../src/world/terrain/caves/skyAccessParams'
import { landShadowAmount, landShadowSky, landShadowStrength } from '../../src/world/weather/terrainShade'

type World = keyof typeof BIOME_LOOKS
const sine = (degrees: number) => Math.sin(degrees * Math.PI / 180)
/** The same to half a percent: an aurora's trace on the sky light moves with its own clock by a tenth of one. */
const same = (now: number, today: number, where: string) => expect(now / today, where).toBeCloseTo(1, 2)

/** The real sky and lights of a world, read with the sun held at any height and the eye settled. */
function skyOver(world: World) {
  applyPlanet(world, 894493, { timeOfDay: 12 })
  params.set('sun.dayLength', 0)
  let sunY = 1
  const spy = vi.spyOn(orbit, 'surfaceSky').mockImplementation((_id, _t, _h, _lat, _az, sun) => { sun.splice(0, 3, Math.sqrt(1 - sunY * sunY), sunY, 0); return [] })
  const scene = new Scene(), renderer = { toneMappingExposure: 1 }
  const env = createEnvironment({ scene, camera: new PerspectiveCamera(), renderer, worldDrawDue: () => false } as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
  const sun = scene.children.find((o): o is DirectionalLight => o instanceof DirectionalLight)!, sky = scene.children.find((o): o is HemisphereLight => o instanceof HemisphereLight)!
  const look = gradeFor(BIOME_LOOKS[world], 1, { contrast: 0, saturation: 1, warmth: 0 })
  const grade = { gain: luminance(look.gain), lift: luminance(look.lift), contrast: look.contrast }, tone = Number(postToneMap.def.default)
  const least = exposedForShown(openGroundTarget(nightGroundMinimum.def.default, caveMinimum.def.default), grade, tone)
  const at = (setting: number, height: number) => {
    params.set(lightSkySum.def.id, setting)
    sunY = height
    for (let frame = 0; frame < SUM_KEYS + 2; frame++) env.update!(1, 0)
    const exposure = renderer.toneMappingExposure, skyLight = luminance([sky.color.r, sky.color.g, sky.color.b]) / Math.PI
    const direct = luminance([sun.color.r, sun.color.g, sun.color.b]) * Math.max(0, sun.position.y / sun.position.length()) / Math.PI
    const minimum = least * groundMinimumAmount(skyAccessLight.night, skyAccessLight.day, skyAccessLight.water)
    /** What ground of this paint shows on screen, 0 to 255: in the open, or in the shadow of a hill. */
    const shows = (paint: number, shade: boolean) => {
      const amount = shade ? landShadowAmount(1, landShadowStrength.def.default, height) : 0, skyShare = 1 - amount * landShadowSky.def.default / landShadowStrength.def.default
      const drawn = paint * dimGain(paint, dimLight.reference, dimLight.exponent * DIM_GROUND_PART) * exposure
      return 255 * shownFor(drawn * direct * (1 - amount) + Math.max(drawn * skyLight * skyShare, minimum), grade, tone)
    }
    return { exposure, skyLight, shows }
  }
  return { at, end: () => { env.dispose?.(); spy.mockRestore() } }
}

afterEach(() => { vi.restoreAllMocks(); params.set(lightSkySum.def.id, lightSkySum.def.default); applyChannelDefaults('production'); applyPlanet('volcanic', 1) })

describe('the whole sky lights the ground', () => {
  it('leaves the night and a low sun as they are, on every world', () => {
    for (const world of Object.keys(BIOME_LOOKS) as World[]) {
      const sky = skyOver(world)
      for (const y of [SUM_FROM, 0.05, 0, -0.1, -0.7]) {
        const today = sky.at(0, y)
        for (const setting of [1, 2]) { const now = sky.at(setting, y), where = `${world}, sun ${y}, setting ${setting}`; same(now.skyLight, today.skyLight, where); same(now.exposure, today.exposure, where) }
      }
      sky.end()
    }
  })

  it('never takes light from the ground at setting 1, and keeps an overhead noon', () => {
    for (const world of Object.keys(BIOME_LOOKS) as World[]) {
      const sky = skyOver(world)
      for (const degrees of [12, 20, 35, 50, 65, 80, 90]) expect(sky.at(1, sine(degrees)).skyLight, `${world} at ${degrees}`).toBeGreaterThanOrEqual(sky.at(0, sine(degrees)).skyLight * 0.999)
      const today = sky.at(0, 1), now = sky.at(1, 1)
      same(now.skyLight, today.skyLight, world); same(now.exposure, today.exposure, world)
      sky.end()
    }
  })

  it('shows dark ground no darker at any hour than at night, wherever there is air', () => {
    for (const world of Object.keys(BIOME_LOOKS) as World[]) {
      if (world === 'moon' || world === 'ares') continue
      const sky = skyOver(world)
      for (const setting of [1, 2]) {
        const night = sky.at(setting, -0.7).shows(0.02, false)
        for (const degrees of [0, 5, 10, 20, 45, 90]) for (const shade of [true, false]) expect(sky.at(setting, sine(degrees)).shows(0.02, shade), `${world}, setting ${setting}, sun ${degrees}, shade ${shade}`).toBeGreaterThanOrEqual(night - 0.01)
      }
      sky.end()
    }
  })

  it('leaves the shadows of an airless world to light.airlessFloor, and lets a bed sink with the water over it', () => {
    const sky = skyOver('moon')
    sky.at(2, 0.7)
    expect(skyAccessLight.day).toBe(0)
    sky.end()
    expect(groundMinimumAmount(0, 1, 0.2)).toBeCloseTo(0.2)
    expect(groundMinimumAmount(1, 1, 0.2)).toBe(1)
  })

  it('never lets Alpine soil or turf get lighter as the sun goes down', () => {
    const sky = skyOver('alpine')
    for (const setting of [1, 2]) for (const paint of [0.06, 0.09]) for (const shade of [true, false]) {
      let least = Infinity
      for (let degrees = 45; degrees >= -20; degrees -= 2.5) {
        const now = sky.at(setting, sine(degrees)).shows(paint, shade)
        // One level of 255 is less than the eye or the screen can tell.
        expect(now, `setting ${setting}, paint ${paint}, shade ${shade}, sun ${degrees}`).toBeLessThanOrEqual(least + 1)
        least = Math.min(least, now)
      }
    }
    sky.end()
  })
})
