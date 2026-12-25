import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { roomSeconds } from '../../src/core/clock'
import { breathLife, WhaleBreath } from '../../src/world/creatures/seaFauna/whaleBreath'
import { applyPlanet } from '../../src/world/planets'
import { autoExposure, horizonColors, luminance, type Vec3 } from '../../src/world/sky/skyMath'
import { currentSkyParams, skyAutoExposure, skyExposure } from '../../src/world/sky/skyParams'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { setWeatherClock } from '../../src/world/weather/wind'

const group = new THREE.Group(), vent = new THREE.Vector3(15, .4, 0), eye = new THREE.Vector3(0, 1.6, 0), ahead = new THREE.Quaternion()
const sun = (y: number, degrees: number): Vec3 => { const a = degrees * Math.PI / 180, c = Math.sqrt(1 - y * y); return [Math.cos(a) * c, y, Math.sin(a) * c] }
let puff: WhaleBreath, now = 0

/** The cloud at that moment: how high it stands, how much of the view its thickest part covers, and its light there. */
function cloud(light: Vec3, seconds: number, height: number) {
  puff.clear()
  puff.add(vent, eye, ahead, light, seconds, 1, height, 1)
  puff.draw()
  const { position: p, color: c } = puff.mesh.geometry.attributes, quads = puff.mesh.visible ? puff.mesh.geometry.drawRange.count / 6 : 0
  const list = Array.from({ length: quads }, (_, k) => {
    const y0 = p.getY(k * 4), y1 = p.getY(k * 4 + 2), z0 = p.getZ(k * 4), z1 = p.getZ(k * 4 + 2)
    const shine = [0, 1, 2, 3].reduce((sum, j) => sum + luminance([c.getX(k * 4 + j), c.getY(k * 4 + j), c.getZ(k * 4 + j)]) / 4, 0)
    return { y: (y0 + y1) / 2, z: (z0 + z1) / 2, h: Math.abs(y1 - y0) / 2, w: Math.abs(z1 - z0) / 2, a: c.getW(k * 4), shine, top: y1 }
  })
  let cover = 0, shine = 0
  for (const o of list) {
    let through = 1, sum = 0, weight = 0
    for (const q of list) {
      const d = ((o.y - q.y) / q.h) ** 2 + ((o.z - q.z) / q.w) ** 2
      if (d >= 1) continue
      const a = q.a * (1 - d * d * (3 - 2 * d)) ** 2
      through *= 1 - a; sum += a * q.shine; weight += a
    }
    if (1 - through > cover) { cover = 1 - through; shine = sum / weight }
  }
  return { cover, shine, top: Math.max(0, ...list.filter(o => o.a > .02).map(o => o.top - vent.y)) }
}

/** The game's tone curve (AgX, as three.js draws it) for a grey: exposed light to brightness on the screen, 0 to 1. */
function screen(light: number) {
  const x = Math.min(1, Math.max(0, (Math.log2(Math.max(light, 1e-10)) + 12.47393) / 16.5)), a = x * x, b = a * a
  const v = Math.max(0, 15.5 * b * a - 40.14 * b * x + 31.96 * b - 6.868 * a * x + .4298 * a + .1191 * x - .00232) ** 2.2
  return v <= .0031308 ? 12.92 * v : 1.055 * Math.min(1, v) ** (1 / 2.4) - .055
}

describe('the breath of whales and narwhals', () => {
  beforeAll(() => { applyPlanet('ice', 526290, { source: 'preset' }); puff = new WhaleBreath(group, true, 7); setWeatherClock(() => now) })
  afterAll(() => { puff.dispose(); setWeatherClock(roomSeconds) })

  // The pictures of 25 December 2026 showed two white hairlines nobody could see, then a cloud darker than the water
  // that read as smoke. The horizon and the open water are as bright here as in those pictures: .91 and .69 of the
  // screen at noon, .83 and .59 at dusk.
  it('is white droplets: plainly lighter than the water, and no more than pearl grey before a bright horizon', () => {
    // The wind carries the cloud, so it is looked at in many winds: never in the one the test happens to run in.
    for (now = 0; now < 600; now += 50) for (const height of [1.8, 10]) for (const degrees of [30, 90, 150]) {
      for (const [name, light, horizon, water] of [['noon', sun(.45, degrees), 2.93, .52], ['dusk', sun(.03, degrees), 1.32, .3]] as const) {
        const { zenith, side } = horizonColors(light, currentSkyParams()), seen = cloud(light, 1, height)
        const exposure = skyExposure.value * autoExposure(.5 * luminance(zenith) + .5 * luminance(side), skyAutoExposure.value)
        const before = (behind: number) => screen(seen.cover * seen.shine * exposure + (1 - seen.cover) * behind) - screen(behind)
        const where = `${height} m at ${name}, sun ${degrees} degrees round`
        expect(before(water), `${where}, before the water`).toBeGreaterThan(.12)
        // Flat water mirrors the sky, .83 of the screen in the phone's picture: there it must only never be the darker one.
        expect(before(.42 * horizon), `${where}, before flat water`).toBeGreaterThanOrEqual(0)
        expect(before(horizon), `${where}, before the horizon`).toBeGreaterThan(-.15)
      }
    }
  })

  it('stands as high as it is asked to, small and great, and is gone in two to three seconds', () => {
    const light = sun(.45, 90)
    for (const height of [1.8, 10]) {
      let top = 0
      for (let t = .05; t < 4; t += .05) top = Math.max(top, cloud(light, t, height).top)
      expect(top / height).toBeGreaterThan(.85)
      expect(top / height).toBeLessThan(1.15)
      expect(breathLife(height)).toBeGreaterThanOrEqual(2)
      expect(breathLife(height)).toBeLessThanOrEqual(3)
      expect(cloud(light, breathLife(height), height).cover).toBe(0)
    }
  })

  it('takes its place in the draw order across the water', () => {
    expect(trackedAcrossWater().get(puff.mesh)).toBe('above')
  })
})
