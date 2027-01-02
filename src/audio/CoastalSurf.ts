import { IdlePlug, unit } from './Engine'
import { surfTransition } from './UnderwaterAmbience'
import { swashCrest, swashPulse } from '../world/water/swash'
import { liquidWaves } from '../world/water/liquidWaves'
import { waterTime } from '../world/water/seaWaves'
import { INLAND_BODY, SEA_BODY } from '../world/water/localSurface'

export const SURF_RATE = 22050
export type SurfBand = 'body' | 'wash' | 'deep' | 'spray'
const bands: SurfBand[] = ['body', 'wash', 'deep', 'spray']

/** Render two decorrelated sides around a shared centre once. Two cascaded
 * poles strip the spray above 1 kHz below water. Normalise before mixing. */
export function renderSurf(band: SurfBand, left: Float32Array, right: Float32Array) {
  const deep = band === 'deep', bright = band === 'wash' || band === 'spray'
  const common = Math.sqrt(deep ? .97 : band === 'spray' ? 0 : .44)
  const side = Math.sqrt(1 - common * common)
  let seed = 1789 + bands.indexOf(band)
  const noise = () => ((seed = Math.imul(seed, 1664525) + 1013904223 | 0) / 2147483648)
  const pole = (hz: number) => 1 - Math.exp(-2 * Math.PI * hz / SURF_RATE)
  const a = pole(deep ? 690 : bright ? 3200 : 590), b = pole(bright ? 980 : 65)
  let power = 0
  for (const channel of [left, right]) {
    let low = 0, mid = 0, bass = 0
    let shared = 12345 + bands.indexOf(band)
    for (let i = 0; i < channel.length; i++) {
      shared = Math.imul(shared, 22695477) + 1 | 0
      const sample = common * (shared / 2147483648) + side * noise()
      low += a * (sample - low)
      mid += a * (low - mid)
      const filtered = bright ? low : mid
      bass += b * (filtered - bass)
      channel[i] = (filtered - bass) * Math.min(1, i / 64, (channel.length - i) / 64)
      power += channel[i] ** 2
    }
  }
  const norm = .06 * Math.sqrt(2 * left.length / Math.max(power, 1e-9))
  for (const channel of [left, right]) for (let i = 0; i < channel.length; i++) channel[i] *= norm
}

/** Relative to mid set, each dB of drive adds 1.26 dB below and .76 above. */
export function surfBandGain(band: SurfBand, pulse: number) {
  const db = 8 * (unit(pulse) - .5)
  if (band === 'spray') return 1
  const slope = band === 'wash' ? .76 : 1.26
  return (band === 'wash' ? .45 : band === 'deep' ? .282 : .893) * 10 ** (db * slope / 20)
}

export class CoastalSurf {
  private readonly bus: GainNode
  private readonly plug: IdlePlug
  private readonly voices: { band: SurfBand; source: AudioBufferSourceNode; gain: GainNode }[] = []
  private dipped = false
  private splashUntil = 0
  constructor(ctx: BaseAudioContext, output: AudioNode) {
    this.bus = ctx.createGain()
    this.plug = new IdlePlug(this.bus, output, .6)
    for (const band of bands) {
      const source = ctx.createBufferSource(), gain = ctx.createGain()
      const buffer = ctx.createBuffer(2, band === 'spray' ? 9216 : SURF_RATE * 2, SURF_RATE)
      renderSurf(band, buffer.getChannelData(0), buffer.getChannelData(1))
      source.buffer = buffer
      source.loop = true
      gain.gain.value = 0
      source.connect(gain).connect(this.bus)
      source.start()
      this.voices.push({ band, source, gain })
    }
  }

  silence() {
    if (!this.plug.connected) return
    this.plug.unplug()
    this.dipped = false
    this.splashUntil = 0
    for (const { gain } of this.voices) {
      gain.gain.cancelScheduledValues(0)
      gain.gain.value = 0
    }
  }

  update(now: number, x: number, z: number, shore: number, depth: number, level: number, underwater: number) {
    if (!Number.isFinite(now)) return
    underwater = unit(underwater)
    const near = unit(Math.abs(shore))
    const wet = surfTransition(depth)
    const active = near > 0 && level > 0 && Number.isFinite(level + x + z)
    const field = active ? liquidWaves(shore < 0 ? INLAND_BODY : SEA_BODY) : null
    const pulse = field ? swashPulse(waterTime(), swashCrest(field, x, z)) : 0
    const volume = active ? near * level : 0
    if (!active || !underwater) { this.dipped = false; this.splashUntil = 0 }
    if (active && underwater && wet > .8) this.dipped = true
    if (this.dipped && depth <= 0) {
      this.splashUntil = now + .32
      this.dipped = false
    }
    const burst = unit((this.splashUntil - now) / .32)
    const target = volume * (1 - wet + wet * underwater)
    this.plug.step(target, now)
    if (!this.plug.connected) return
    for (const { band, gain } of this.voices) {
      const share = band === 'spray' ? burst ** 3 * (1 - wet) : band === 'deep' ? wet * underwater : 1 - wet
      gain.gain.setTargetAtTime(volume * share * surfBandGain(band, pulse), now, band === 'spray' ? .009 : .055)
    }
  }

  dispose() {
    this.plug.unplug()
    for (const { source, gain } of this.voices) { source.stop(); source.disconnect(); gain.disconnect() }
  }
}
