import { Vector3 } from 'three/webgpu'
import type { Vec3Like } from '../terrain/sampler'
import { deck } from './site'

/** Metres relative to the centre of the court. No access to a vehicle body. */
export class Flight {
  readonly craft = [new Vector3(), new Vector3()]
  time = 0
  responding = 0
  strength = 0
  pitch = 196
  private started = -Infinity
  private visiting = false
  private horn = 0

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
    const answer = (visiting && !this.visiting || this.horn > 0 && above && near < 65) && t - this.started > 1
    if (answer) {
      this.started = t
      this.responding = nearest
      this.pitch = this.horn || 196
    }
    this.horn = 0
    this.visiting = visiting
    const phase = Math.min(1, (t - this.started) / 4)
    this.strength = phase >= 1 ? 0 : Math.sin(Math.PI * phase) ** 2
    return answer
  }
}
