import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { roomSeconds } from '../../src/core/clock'
import { breathLife, WhaleBreath } from '../../src/world/creatures/seaFauna/whaleBreath'
import { applyPlanet } from '../../src/world/planets'
import { horizonColors, luminance, type Vec3 } from '../../src/world/sky/skyMath'
import { currentSkyParams } from '../../src/world/sky/skyParams'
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

describe('the breath of whales and narwhals', () => {
  beforeAll(() => { applyPlanet('ice', 526290, { source: 'preset' }); puff = new WhaleBreath(group, true, 7); setWeatherClock(() => now) })
  afterAll(() => { puff.dispose(); setWeatherClock(roomSeconds) })

  // In the pictures of 25 December 2026 nobody could see it: two white hairlines on a white sky.
  it('stands out from what is behind it: darker than a bright sky, brighter than dark water and a dusk sky', () => {
    // The wind carries the cloud, so it is looked at in many winds: never in the one the test happens to run in.
    for (now = 0; now < 600; now += 50) for (const height of [1.8, 10]) for (const degrees of [30, 90, 150]) {
      const noon = sun(.45, degrees), day = horizonColors(noon, currentSkyParams()), seen = cloud(noon, 1, height), sky = luminance(day.mean)
      // The share of the sky's light it takes away at its thickest. The two white hairlines took .24 at most, this cloud .7 and more.
      expect(seen.cover * (1 - seen.shine / sky), `${height} m against the noon sky, sun ${degrees} degrees round`).toBeGreaterThan(.4)
      expect(seen.shine / (.12 * sky), `${height} m before dark water`).toBeGreaterThan(1.2)
    }
    const low = sun(.03, 160), dusk = horizonColors(low, currentSkyParams())
    expect(cloud(low, 1, 1.8).shine / luminance(dusk.away)).toBeGreaterThan(1.2)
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
