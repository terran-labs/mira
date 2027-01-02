import { expect, it } from 'vitest'
import { CoastalSurf, renderSurf, surfBandGain, SURF_RATE, type SurfBand } from '../../src/audio/CoastalSurf'
import { surfTransition } from '../../src/audio/UnderwaterAmbience'
import { swashPulse } from '../../src/world/water/swash'
import { coastProximity } from '../../src/audio/WorldAudio'

function measure(band: SurfBand) {
  const l = new Float32Array(SURF_RATE), r = new Float32Array(l.length)
  renderSurf(band, l, r)
  let ll = 0, rr = 0, lr = 0, high = 0
  // Sum neighbouring Fourier bins to compare equal bandwidths around
  // 1 and 4 kHz without depending on the phase of any one frequency.
  const power = (hz: number) => {
    let total = 0
    for (let f = hz - 120; f <= hz + 120; f += 15) {
      const a = 2 * Math.cos(2 * Math.PI * f / SURF_RATE)
      let prev = 0, older = 0
      for (const x of l) {
        const s = x + a * prev - older
        older = prev
        prev = s
      }
      total += prev ** 2 + older ** 2 - a * prev * older
    }
    return total
  }
  for (let i = 1; i < l.length; i++) {
    ll += l[i] ** 2
    rr += r[i] ** 2
    lr += l[i] * r[i]
    high += (l[i] - l[i - 1]) ** 2
  }
  return { trebleDb: 10 * Math.log10(power(4000) / power(1000)), rms: Math.sqrt(ll / l.length), stereo: lr / Math.sqrt(ll * rr), high: high / ll }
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
  expect(wet.trebleDb).toBeLessThan(-16)
  expect(wet.trebleDb).toBeLessThan(high.trebleDb)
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

it('bursts once on a real ascent and disconnects the coastal graph inland', () => {
  const levels: number[] = []
  let connected = false
  const master = {}
  const ctx = {
    createGain() {
      const i = levels.push(0) - 1
      return {
        gain: { value: 0, setTargetAtTime(value: number) { levels[i] = value } },
        connect(to: unknown) { if (to === master) connected = true; return to },
        disconnect(to: unknown) { if (to === master) connected = false },
      }
    },
    createBuffer: (_: number, n: number) => ({ getChannelData: () => new Float32Array(n) }),
    createBufferSource: () => ({ connect: (to: unknown) => to, disconnect() {}, start() {}, stop() {} }),
  }
  const voice = new CoastalSurf(ctx as never, master as AudioNode)
  const move = (time: number, shore: number, depth: number) => voice.update(time, 0, 0, shore, depth, 1, 1)
  move(0, 1, 0)
  expect(connected).toBe(true)
  expect(levels[4]).toBe(0)
  move(1, 1, 1)
  expect(levels[1] + levels[2]).toBe(0)
  expect(levels[3]).toBeGreaterThan(0)
  move(2, 1, 0)
  expect(levels[4]).toBeGreaterThan(0)
  move(2.5, 1, 0)
  expect(levels[4]).toBe(0)
  move(3, 0, 0)
  move(4, 0, 0)
  expect(connected).toBe(false)
  voice.dispose()
})
