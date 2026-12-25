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
let puff: WhaleBreath, great: WhaleBreath, now = 0

/** The cloud at that moment: how high it stands, and the light of its thickest part, or of that at least `over` metres up.
 * A great whale's puffs fray at the rim: here as much as they do on average. */
function cloud(from: Vec3, seconds: number, height: number, vents: 1 | 2 = 1, over = 0) {
  const mist = vents === 2 ? great : puff
  mist.clear()
  mist.add(vent, eye, ahead, from, seconds, 1, height, vents)
  mist.draw()
  const { position: p, color: c, aFray: f } = mist.mesh.geometry.attributes, quads = mist.mesh.visible ? mist.mesh.geometry.drawRange.count / 6 : 0
  const list = Array.from({ length: quads }, (_, k) => {
    const y0 = p.getY(k * 4), y1 = p.getY(k * 4 + 2), z0 = p.getZ(k * 4), z1 = p.getZ(k * 4 + 2)
    const shine = [0, 1, 2, 3].reduce((sum, j) => sum + luminance([c.getX(k * 4 + j), c.getY(k * 4 + j), c.getZ(k * 4 + j)]) / 4, 0)
    return { y: (y0 + y1) / 2, z: (z0 + z1) / 2, h: Math.abs(y1 - y0) / 2, w: Math.abs(z1 - z0) / 2, a: c.getW(k * 4), eaten: f ? f.getZ(k * 4) : 0, hard: f ? f.getW(k * 4) : 1, shine, top: y1 }
  })
  let light = 0
  for (const o of list) if (o.y - vent.y >= over) light = Math.max(light, list.reduce((sum, q) => {
    const round = ((o.y - q.y) / q.h) ** 2 + ((o.z - q.z) / q.w) ** 2
    const d = q.hard * round * (1 + q.eaten) + (1 - q.hard) * (.35 + .65 * round * round)
    return d < 1 ? sum + q.shine * q.a * (1 - d * d * (3 - 2 * d)) ** 2 : sum
  }, 0))
  return { light, top: Math.max(0, ...list.filter(o => o.a > .006).map(o => o.top - vent.y)) }
}

/** The game's tone curve (AgX, as three.js draws it) for a grey: exposed light to brightness on the screen, 0 to 1. */
function screen(light: number) {
  const x = Math.min(1, Math.max(0, (Math.log2(Math.max(light, 1e-10)) + 12.47393) / 16.5)), a = x * x, b = a * a
  const v = Math.max(0, 15.5 * b * a - 40.14 * b * x + 31.96 * b - 6.868 * a * x + .4298 * a + .1191 * x - .00232) ** 2.2
  return v <= .0031308 ? 12.92 * v : 1.055 * Math.min(1, v) ** (1 / 2.4) - .055
}

describe('the breath of whales and narwhals', () => {
  beforeAll(() => { applyPlanet('ice', 526290, { source: 'preset' }); puff = new WhaleBreath(group, true, 7); great = new WhaleBreath(group, true, 7, true); setWeatherClock(() => now) })
  afterAll(() => { puff.dispose(); great.dispose(); setWeatherClock(roomSeconds) })

  // The pictures of 25 December 2026 showed two white hairlines nobody could see, and then three times a cloud that
  // was darker than the sky or the water behind it and read as smoke. The open water of the frozen sea is as bright
  // here as in those pictures: .69 of the screen at noon and .59 at dusk.
  it('only ever adds light, plainly seen before the water and never a glow', () => {
    expect(puff.mesh.material.blending).toBe(THREE.AdditiveBlending)
    expect(puff.mesh.material.depthWrite).toBe(false)
    // The wind carries the cloud, so it is looked at in many winds: never in the one the test happens to run in.
    for (now = 0; now < 600; now += 50) for (const height of [1.8, 10]) for (const degrees of [30, 90, 150]) for (const [name, y, water] of [['noon', .45, .52], ['dusk', .03, .3]] as const) {
      const from = sun(y, degrees), { zenith, side } = horizonColors(from, currentSkyParams())
      const exposure = skyExposure.value * autoExposure(.5 * luminance(zenith) + .5 * luminance(side), skyAutoExposure.value)
      const lighter = screen(water + cloud(from, 1, height).light * exposure) - screen(water)
      expect(lighter, `${height} m at ${name}, sun ${degrees} degrees round`).toBeGreaterThan(.12)
      expect(lighter, `${height} m at ${name}, sun ${degrees} degrees round`).toBeLessThan(.25)
    }
  })

  // The pictures of the Tropic, 25 December 2026: ten metres of breath, and next to nothing to see of it. It stood before a sky of
  // .84 of the screen by day and .25 once the sun had gone (-.12), and at its foot nothing joined it to the whale.
  it('shows a great whale\'s breath before the sky by day and after sunset, thickest at the blowholes', () => {
    applyPlanet('archipelago', 8526, { source: 'preset' })
    for (now = 0; now < 600; now += 50) for (const degrees of [30, 90, 157]) for (const [name, y, sky, least] of [['day', .23, .84, .06], ['dusk', -.12, .25, .07]] as const) {
      const from = sun(y, degrees), { zenith, side } = horizonColors(from, currentSkyParams())
      const exposure = skyExposure.value * autoExposure(.5 * luminance(zenith) + .5 * luminance(side), skyAutoExposure.value)
      let behind = 1e-4
      while (screen(behind) < sky) behind *= 1.02
      const foot = cloud(from, .8, 10, 2).light, high = cloud(from, .8, 10, 2, 3).light
      expect(screen(behind + high * exposure) - screen(behind), `three metres up by ${name}, sun ${degrees} degrees round`).toBeGreaterThan(least)
      expect(foot, `at the blowholes by ${name}, sun ${degrees} degrees round`).toBeGreaterThan(1.3 * high)
    }
    applyPlanet('ice', 526290, { source: 'preset' })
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
      expect(cloud(light, breathLife(height), height).light).toBe(0)
    }
  })

  it('takes its place in the draw order across the water', () => {
    expect(trackedAcrossWater().get(puff.mesh)).toBe('above')
  })
})
