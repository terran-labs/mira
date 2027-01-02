import { Vector3 } from 'three/webgpu'
import type { Vec3Like } from '../terrain/sampler'
import { bays } from './bays'
import { deck } from './site'

const period = 54
export const arrival = 11
const stagger = period / bays.length
function pulse(age: number) {
  return age > 0 && age < 1.7 ? Math.sin(Math.PI * age / 1.7) ** 2 : 0
}

/** Metres relative to the centre of the court. No access to a vehicle body. */
export class Flight {
  readonly craft = [new Vector3(), new Vector3()]
  readonly visitors = bays.map(() => ({ position: new Vector3(), lift: 0, beacon: 0, reply: 0 }))
  time = 0
  responding = 0
  strength = 0
  pitch = 196
  private started = -Infinity
  private visiting = false
  private horn = 0
  private waveX = NaN
  private waveZ = NaN

  wave(x: number, z: number) { this.waveX = x; this.waveZ = z }

  honk(hz: number) { this.horn = hz }

  step(dt: number, player: Readonly<Vec3Like>, ground: (x: number, z: number) => number) {
    const t = this.time += dt
    const [manta, scout] = this.craft
    manta.set(4 * Math.sin(.18 * t), 17 + .9 * Math.sin(.59 * t), 23 + 1.5 * Math.cos(.27 * t))
    const a = t * .14 + .32
    const x = 39 * Math.cos(a), z = 37 * Math.sin(a)
    scout.set(x, ground(x, z) + 12 + 1.15 * Math.sin(.84 * t), z)
    const range = (p: Vector3) => Math.hypot(p.x - player.x, p.z - player.z)
    const nearest = range(manta) <= range(scout) ? 0 : 1
    const near = range(this.craft[nearest])
    const above = this.craft[nearest].y > player.y
    const visiting = above && (near < 6 || Math.hypot(player.x, player.z) <= deck)
    const wave = Number.isFinite(this.waveX)
    const answer = (visiting && !this.visiting || this.horn > 0 && above && near < 65 || wave) && t - this.started > 4
    if (answer) {
      this.started = t
      this.responding = wave ? Number(Math.hypot(manta.x-this.waveX, manta.z-this.waveZ) >
        Math.hypot(scout.x-this.waveX, scout.z-this.waveZ)) : nearest
      this.pitch = this.horn || 196
    }
    this.horn = 0
    this.waveX = NaN
    this.visiting = visiting
    const phase = Math.min(1, (t - this.started) / 4)
    this.strength = phase >= 1 ? 0 : Math.sin(Math.PI * phase) ** 2
    this.docking(t)
    return answer
  }

  private docking(t: number) {
    // One ship arrives every third of a cycle. The berth calls before
    // contact, then the arriving ship and its two neighbours answer in turn.
    const landing = (t + period - arrival) % stagger
    for (let i = 0; i < bays.length; i++) {
      const bay = bays[i], v = this.visitors[i]
      const phase = (t + i*stagger) % period
      const ascent = Math.max(0, 1 - Math.min(phase, period-phase)/arrival)
      const lift = v.lift = ascent*ascent*(3-2*ascent)
      const idle = .32*Math.sin(1.2*t + i*2)
      const order = Math.floor(((phase + period - arrival) % period)/stagger)
      const hello = pulse(t - this.started - i*.56)
      v.beacon = Math.max(pulse(phase-arrival+1.5), pulse(t-this.started-i*.56+.4))
      v.reply = Math.max(hello, pulse(landing-order*.78))
      const angle = bay.angle + .29*Math.sin(phase*2*Math.PI/period)*lift
      const r = bay.r + 57*lift*lift
      v.position.set(r*Math.cos(angle), bay.y + 5.8 + idle + lift*94 + 1.35*v.reply, r*Math.sin(angle))
    }
  }
}
