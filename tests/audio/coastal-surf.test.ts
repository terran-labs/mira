import { expect, it } from 'vitest'
import { renderSurf, surfBandGain, SURF_RATE, type SurfBand } from '../../src/audio/CoastalSurf'
import { surfTransition } from '../../src/audio/UnderwaterAmbience'
import { swashPulse } from '../../src/world/water/swash'
import { coastProximity } from '../../src/audio/WorldAudio'

function measure(band: SurfBand) {
  const l = new Float32Array(SURF_RATE), r = new Float32Array(l.length)
  renderSurf(band, l, r)
  let ll = 0, rr = 0, lr = 0, high = 0
  for (let i = 1; i < l.length; i++) {
    ll += l[i] ** 2
    rr += r[i] ** 2
    lr += l[i] * r[i]
    high += (l[i] - l[i - 1]) ** 2
  }
  return { rms: Math.sqrt(ll / l.length), stereo: lr / Math.sqrt(ll * rr), high: high / ll }
}

it('follows moving crests, recedes between sets and goes silent inland', () => {
  expect(swashPulse(2, 1)).toBeGreaterThan(swashPulse(2, -1))
  expect(swashPulse(2, 0)).toBeGreaterThan(swashPulse(5, 0))
  expect(swashPulse(6.4, 0)).toBeCloseTo(swashPulse(0, 0))
  const water = { kind: 'sea', liquid: 'water', frozen: false }
  const terrain = { liquidBodyAt: (x: number) => x > 0 ? water : null, liquidLevelAt: () => 0, heightAt: () => -1 } as never
  expect(coastProximity(terrain, { x: -2, y: 2, z: 0 })).toBeGreaterThan(0)
  expect(coastProximity(terrain, { x: -50, y: 2, z: 0 })).toBe(0)
  for (const v of [Infinity, NaN, -Infinity]) {
    expect(surfTransition(v)).toBe(0)
    expect(Number.isFinite(surfBandGain('body', swashPulse(v, v)))).toBe(true)
  }
})

it('renders darker loud sets, a muted narrow dive and independent splash channels', () => {
  const low = measure('body'), high = measure('wash'), wet = measure('deep'), spray = measure('spray')
  const lift = (b: SurfBand) => surfBandGain(b, 1) / surfBandGain(b, 0)
  expect(low.high).toBeLessThan(high.high)
  expect(lift('body')).toBeGreaterThan(lift('wash'))
  expect(wet.high).toBeLessThan(high.high * .2)
  const dry = Math.hypot(low.rms * surfBandGain('body', .5), high.rms * surfBandGain('wash', .5))
  const drop = 20 * Math.log10(dry / (wet.rms * surfBandGain('deep', .5)))
  expect(drop).toBeGreaterThan(10)
  expect(drop).toBeLessThan(12)
  expect(wet.stereo).toBeGreaterThan(.94)
  expect(low.stereo).toBeLessThan(.65)
  expect(Math.abs(spray.stereo)).toBeLessThan(.08)
  console.log('Surf offline', { dry, drop, wet, low, high, spray })
})
