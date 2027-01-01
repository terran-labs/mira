/**
 * #1835: at dawn and dusk a bright line lay across the clouds just above the horizon. Their light turned from the
 * sun to the moon at one exact place, while much of the camera's own sunrise light still shone there.
 */
import { afterAll, beforeAll, expect, it } from 'vitest'
import { float, vec3 } from 'three/tsl'
import { keptClouds } from '../../src/fx/post/cloudKept'
import { OUTLINE_STEPS } from '../../src/fx/post/cloudRelief'
import { LIGHT_KEYS, terminatorLive } from '../../src/world/sky/terminator'
import { placeLight } from '../../src/world/sky/terminatorNodes'
import { runShader } from '../lib/shaderSum'

const saved = { ...terminatorLive, sunKeys: terminatorLive.sunKeys.slice() }
beforeAll(() => {
  terminatorLive.on = 1
  terminatorLive.camLight = [0.5, 0.25, 0.1]
  terminatorLive.nightLight = [0.02, 0.03, 0.05]
  for (let i = 0; i < LIGHT_KEYS; i++) terminatorLive.sunKeys.set([2, 1.6, 1.2].map(v => v * (i / (LIGHT_KEYS - 1)) ** 2), i * 3)
})
afterAll(() => { Object.assign(terminatorLive, saved) })

/** How strongly a cloud facing each of six ways is lit: light times direction, as the eye gets it. */
function lit(height: number): number[] {
  const toward = terminatorLive.sun
  const read = (part: 'sunlight' | 'toward') => runShader(() =>
    placeLight(float(height), vec3(...terminatorLive.camLight), vec3(...toward), float(0.38))[part])
  const [light] = read('sunlight'), d = read('toward')
  return [...d, ...d.map(v => -v)].map(v => Math.max(0, v) * light)
}

// The old hand-over changed a side by half the camera's own light in one step: 0.25 here.
it.each([-0.03, 0.001, 0.03])('lights neighbouring clouds alike with the sun at height %s', (sunY) => {
  terminatorLive.sun = [Math.sqrt(1 - sunY * sunY), sunY, 0]
  terminatorLive.night = [-Math.sqrt(1 - 0.09), 0.3, 0]
  // The hand-over stands at a sun height of -0.04, and the camera's own light ends 0.08 from its sun's height.
  let last = lit(-0.12)
  for (let h = -0.118; h < 0.12; h += 0.002) {
    const now = lit(h)
    expect(now.every(Number.isFinite), `height ${h}`).toBe(true)
    now.forEach((v, i) => expect(Math.abs(v - last[i]), `height ${h.toFixed(4)}, side ${i}`).toBeLessThan(0.05))
    last = now
  }
})

it('leaves the light beside the camera exactly as it was', () => {
  terminatorLive.sun = [0.6, 0.8, 0]
  const d = runShader(() => placeLight(float(0.8), vec3(1, 1, 1), vec3(0.6, 0.8, 0)).toward)
  expect(d).toEqual([0.6, 0.8, 0])
})

it('keeps a computer\'s cloud outline when the other effects go, and never costs more than the level', () => {
  expect(keptClouds(false, 0.5, 24).steps).toBeGreaterThanOrEqual(OUTLINE_STEPS)
  expect(keptClouds(false, 0.25, 16)).toEqual({ scale: 0.25, steps: 16 })
  expect(keptClouds(true, 0.5, 24)).toEqual({ scale: 0.25, steps: 12 })
})
