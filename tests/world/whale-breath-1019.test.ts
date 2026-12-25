import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { roomSeconds } from '../../src/core/clock'
import { breathLife, WhaleBreath } from '../../src/world/creatures/seaFauna/whaleBreath'
import { applyPlanet } from '../../src/world/planets'
import { autoExposure, horizonColors, luminance, skyRadiance, type Vec3 } from '../../src/world/sky/skyMath'
import { currentSkyParams, skyAutoExposure, skyExposure } from '../../src/world/sky/skyParams'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { setWeatherClock } from '../../src/world/weather/wind'

const group = new THREE.Group(), vent = new THREE.Vector3(15, .4, 0), ahead = new THREE.Quaternion()
const sun = (y: number, degrees: number): Vec3 => { const a = degrees * Math.PI / 180, c = Math.sqrt(1 - y * y); return [Math.cos(a) * c, y, Math.sin(a) * c] }
let puff: WhaleBreath, now = 0

/** The cloud at that moment, from an eye that high: how high it stands, how much of the view its thickest part covers, and that part's light and place. */
function cloud(light: Vec3, seconds: number, height: number, eyeUp = 1.6) {
  const eye = new THREE.Vector3(0, eyeUp, 0)
  puff.clear()
  puff.add(vent, eye, ahead, light, seconds, 1, height, 1)
  puff.draw()
  const { position: p, color: c } = puff.mesh.geometry.attributes, quads = puff.mesh.visible ? puff.mesh.geometry.drawRange.count / 6 : 0
  const list = Array.from({ length: quads }, (_, k) => {
    const y0 = p.getY(k * 4), y1 = p.getY(k * 4 + 2), z0 = p.getZ(k * 4), z1 = p.getZ(k * 4 + 2)
    const shine = [0, 1, 2].map(i => [0, 1, 2, 3].reduce((sum, j) => sum + c.getComponent(k * 4 + j, i) / 4, 0)) as Vec3
    return { y: (y0 + y1) / 2, z: (z0 + z1) / 2, h: Math.abs(y1 - y0) / 2, w: Math.abs(z1 - z0) / 2, a: c.getW(k * 4), shine, top: y1 }
  })
  let cover = 0, shine: Vec3 = [0, 0, 0], up = 0
  for (const o of list) {
    if (o.y < eyeUp && eyeUp < 1) continue
    let through = 1, weight = 0
    const sum: Vec3 = [0, 0, 0]
    for (const q of list) {
      const d = ((o.y - q.y) / q.h) ** 2 + ((o.z - q.z) / q.w) ** 2
      if (d >= 1) continue
      const a = q.a * (1 - d * d * (3 - 2 * d)) ** 2
      through *= 1 - a; weight += a
      for (let i = 0; i < 3; i++) sum[i] += a * q.shine[i]
    }
    if (1 - through > cover) { cover = 1 - through; shine = sum.map(v => v / weight) as Vec3; up = o.y - eyeUp }
  }
  return { cover, shine, up, top: Math.max(0, ...list.filter(o => o.a > .02).map(o => o.top - vent.y)) }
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
  // that read as smoke, then a brown one before a pale dusk sky. The open water is as bright here as in those
  // pictures: .69 of the screen at noon and .59 at dusk, and .83 where flat water mirrors the noon sky.
  const winds = Array.from({ length: 12 }, (_, i) => i * 50), hours = [['noon', .45, .52, 1.23], ['dusk', .03, .3, .55]] as const
  const exposed = (light: Vec3) => {
    const { zenith, side } = horizonColors(light, currentSkyParams())
    return skyExposure.value * autoExposure(.5 * luminance(zenith) + .5 * luminance(side), skyAutoExposure.value)
  }
  const worlds = (look: (where: string, light: Vec3, height: number, water: number, flat: number) => void) => {
    for (const planet of ['ice', 'archipelago'] as const) {
      applyPlanet(planet, 526290, { source: 'preset' })
      for (now of winds) for (const height of [1.8, 10]) for (const degrees of [30, 90, 150]) for (const [name, y, water, flat] of hours)
        look(`${planet}, ${height} m at ${name}, sun ${degrees} degrees round`, sun(y, degrees), height, water, flat)
    }
    applyPlanet('ice', 526290, { source: 'preset' })
  }

  it('is plainly lighter than the water, and never darker than flat water that mirrors the sky', () => {
    worlds((where, light, height, water, flat) => {
      const seen = cloud(light, 1, height, height * 3), own = seen.cover * luminance(seen.shine) * exposed(light)
      expect(screen(own + (1 - seen.cover) * water) - screen(water), where).toBeGreaterThan(.12)
      expect(screen(own + (1 - seen.cover) * flat) - screen(flat), `${where}, flat water`).toBeGreaterThanOrEqual(0)
    })
  })

  it('is a soft veil before a brighter sky: hardly darker than the sky right behind it, and never browner', () => {
    worlds((where, light, height) => {
      const seen = cloud(light, 1, height, .5), far = Math.hypot(15, seen.up), e = exposed(light)
      const sky = skyRadiance([15 / far, seen.up / far, 0], light, currentSkyParams())
      const both = sky.map((v, i) => seen.cover * seen.shine[i] + (1 - seen.cover) * v) as Vec3
      expect(screen(luminance(both) * e) - screen(luminance(sky) * e), where).toBeGreaterThan(-.05)
      // Before a darker sky it stands out by its light, and is white to pale rose.
      const red = (c: Vec3) => c[0] / c[2]
      expect(red(both), `${where}, red beside blue`).toBeLessThan(Math.max(1.05 * red(sky), 1.45))
    })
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
