/**
 * Issues 1080 and 1151: shaded grass was near black under a bright morning sky, and a dark meadow was darkest just
 * before sunset and brightened into the night. `light.skySum` gives the ground the whole sky's light and keeps the
 * ground's night minimum in at every hour.
 *
 * What must stay true, however it is tuned: the night and a low sun do not move; the whole sky never takes light
 * away from an overhead noon in the setting that promises to keep it; dark ground never shows less than it does at
 * night; and no ground brightens more than it does today as the sun goes down, dark Alpine soil in a hill's shade
 * not at all. Ground in the open still brightens a little between 15 and 10 degrees, where today's low sun light
 * takes over from the sum.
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
import { caveMinimum, exposedForShown, nightGroundMinimum, nightGroundRelief, nightMinimumShare, openGroundTarget, shownFor } from '../../src/world/terrain/caves/skyAccessParams'
import { landShadowAmount, landShadowSky, landShadowStrength } from '../../src/world/weather/terrainShade'

type World = keyof typeof BIOME_LOOKS
const sine = (degrees: number) => Math.sin(degrees * Math.PI / 180)
/** The same to 2 percent. An aurora's trace moves with its own clock by a tenth of one, and the Moon has next to no sky light. */
const same = (now: number, today: number, where: string) => expect(Math.abs(now / today - 1), where).toBeLessThan(0.02)
/** Dark soil, darker turf and turf, as reflectance. */
const PAINTS = [0.02, 0.06, 0.09]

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
    const night = skyAccessLight.keyIsSky > 0
    /**
     * What level ground of this paint shows on screen, 0 to 255: in the open, or in the shadow of a hill. The least
     * brightness fills what the sky's light falls short by (alpineCliffs/surface.ts outdoorMinimum); at night the
     * starlight key is part of that light, by day the sun comes on top.
     */
    const shows = (paint: number, shade: boolean) => {
      const amount = shade && !night ? landShadowAmount(1, landShadowStrength.def.default, height) : 0, skyShare = 1 - amount * landShadowSky.def.default / landShadowStrength.def.default
      const drawn = paint * dimGain(paint, dimLight.reference, dimLight.exponent * DIM_GROUND_PART) * exposure, key = drawn * direct
      const filled = minimum * nightMinimumShare(paint, 0, nightGroundRelief.def.default)
      return 255 * shownFor((night ? 0 : key * (1 - amount)) + Math.max(drawn * skyLight * skyShare + (night ? key : 0), filled), grade, tone)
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
        const night = sky.at(setting, -0.7), dark = PAINTS.map(paint => night.shows(paint, false))
        for (const degrees of [-5, 0, 5, 10, 20, 45, 90]) {
          const now = sky.at(setting, sine(degrees))
          PAINTS.forEach((paint, i) => { for (const shade of [true, false]) expect(now.shows(paint, shade), `${world}, setting ${setting}, paint ${paint}, sun ${degrees}, shade ${shade}`).toBeGreaterThanOrEqual(dark[i] - 0.01) })
        }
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

  it('brightens no ground more than today as the sun goes down, and dark Alpine soil in shade not at all', () => {
    for (const world of Object.keys(BIOME_LOOKS) as World[]) {
      const sky = skyOver(world)
      /** The most each paint brightens after its lowest point, in shade and in the open, from mid afternoon to night. */
      const most = (setting: number) => {
        const rows = PAINTS.flatMap(paint => [true, false].map(shade => ({ paint, shade, low: Infinity, rise: 0 })))
        for (let degrees = 45; degrees >= -20; degrees -= 5) {
          const now = sky.at(setting, sine(degrees))
          for (const row of rows) { const level = now.shows(row.paint, row.shade); row.rise = Math.max(row.rise, level - row.low); row.low = Math.min(row.low, level) }
        }
        return rows
      }
      const today = most(0)
      for (const setting of [1, 2]) most(setting).forEach((now, i) => {
        const where = `${world}, setting ${setting}, paint ${now.paint}, shade ${now.shade}`
        // Half a level of 255 is less than the screen can show.
        expect(now.rise, where).toBeLessThanOrEqual(today[i].rise + 0.5)
        if (world === 'alpine' && now.shade && now.paint < 0.09) expect(now.rise, where).toBeLessThanOrEqual(0.5)
      })
      sky.end()
    }
  })
})
