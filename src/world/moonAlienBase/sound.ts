import type { Vec3Like } from '../terrain/sampler'
import { bays } from './bays'
import type { Flight } from './flight'

/** Route all voices, including the horn reply, through the game's music
 * and master gains. Stop the oscillators when the listener leaves. */
export class Resonance {
  private sources: OscillatorNode[] = []
  private panners: PannerNode[] = []
  private signals: AudioParam[] = []
  private readonly level: GainNode
  constructor(private ctx: AudioContext, readonly bus: GainNode) {
    this.level = ctx.createGain()
    this.level.gain.value = 0
    this.level.connect(bus)
    const voices = [[73.42, 110, 147.14], [440, 441.3], [659, 661], ...bays.map((_, i) => [220 + i*110])]
    for (const tones of voices) {
      const p = ctx.createPanner()
      p.refDistance = 12
      p.rolloffFactor = 1.6
      p.connect(this.level)
      this.panners.push(p)
      for (const hz of tones) {
        const osc = ctx.createOscillator(), gain = ctx.createGain()
        osc.frequency.value = hz
        if (tones.length === 1) {
          gain.gain.value = 0
          this.signals.push(gain.gain)
        } else gain.gain.value = hz < 200 ? .035 : .006
        osc.connect(gain).connect(p)
        osc.start()
        this.sources.push(osc)
      }
    }
  }

  update(site: Vec3Like, flight: Flight, gain: number, answer: boolean) {
    const now = this.ctx.currentTime
    this.level.gain.setTargetAtTime(gain, now, .08)
    this.panners.forEach((p, i) => {
      const ship = flight.visitors[i-3]
      if (ship) this.signals[i-3].setTargetAtTime(ship.reply*.06, now, .04)
      const offset = ship?.position ?? flight.craft[i - 1]
      p.positionX.value = site.x + (offset?.x ?? 0)
      p.positionY.value = site.y + (offset?.y ?? 4)
      p.positionZ.value = site.z + (offset?.z ?? 0)
    })
    if (!answer) return
    for (const ratio of [1, 1.5, 2, 2.5, 3.01]) {
      const osc = this.ctx.createOscillator(), env = this.ctx.createGain()
      osc.frequency.value = flight.pitch * ratio
      env.gain.setValueAtTime(0, now)
      env.gain.linearRampToValueAtTime(.085 / ratio, now + .15 * ratio)
      env.gain.exponentialRampToValueAtTime(.0001, now + 3.5)
      osc.connect(env).connect(this.panners[1 + flight.responding])
      osc.start(now)
      osc.stop(now + 3.6)
    }
  }

  dispose() {
    for (const osc of this.sources) osc.stop()
    for (const p of this.panners) p.disconnect()
    this.level.disconnect()
  }
}
