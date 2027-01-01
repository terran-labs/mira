import { Color, MathUtils, Vector3 } from 'three/webgpu'
import type { ParticleBatch } from './ParticleBatch'
import { DUST_AMOUNTS, dustAmount, type DustSource } from './dustSource'
import { LOOK_GLACIAL } from '../../world/terrain/glacialFields'

const birth = new Vector3(), kick = new Vector3(), tint = new Color()
const saturate = (x: number) => Math.min(1, Math.max(0, x))

/** Ease the silver tyre tint down briefly as the ambient night fill takes over.
 * Apply at birth so the shared dust material and hovering cushions stay unchanged. */
export function tyrePowderGain(hour: number, night: number): number {
  const dusk = MathUtils.smoothstep(hour, 18.55, 19.55) * (1 - MathUtils.smoothstep(hour, 19.55, 20.85))
  return 1 - .12 * dusk * night
}

/** Powder on Glacial ice is windblown snow. The hard surface itself still produces no dust. */
export function snowLoad(look: number, source: DustSource): number {
  if (look !== LOOK_GLACIAL) return 0
  if (source.surface === 'snow') return source.amount / DUST_AMOUNTS.snow
  if (source.surface === 'ice') return .55 * dustAmount('snow') / DUST_AMOUNTS.snow
  return 0
}

interface SprayWorld {
  readonly dust: Pick<ParticleBatch, 'emit'>
  readonly clock: number
  noise(): number
}

/** One stream per contact. Distance carries across frames, including frames shorter than one
 * step. Each sample has its own birth time so a slow frame never leaves a row of identical puffs. */
export class SnowSpray {
  readonly previous = new Vector3()
  private last = -Infinity
  private fraction = 0
  private phase = 0

  reset() { this.last = -Infinity }

  sweep(world: SprayWorld, dt: number, point: Vector3, motion: Vector3, side: number,
    rear: boolean, slip: number, load: number, rate: number, source: DustSource, gain = 1) {
    const speed = Math.hypot(motion.x, motion.z)
    if (!(dt > 0 && load > 0 && speed > 1)) { this.reset(); return }
    const distance = point.distanceTo(this.previous)
    const continuous = Math.abs(world.clock - dt - this.last) < 1e-5 && distance <= speed * dt * 2.5 + 1
    this.last = world.clock
    if (!continuous) {
      this.previous.copy(point)
      this.fraction = 0
      this.phase = world.noise() * Math.PI * 2
      return
    }
    const slide = saturate(slip / 9)
    const drive = saturate((speed - 1) / 22)
    const power = saturate(drive + slide * .45)
    const density = Math.min(1.5, Math.sqrt(load * rate))
    // The front tyres brush a low sideways veil. The trailing axle feeds the rising wake.
    // Cap the work of a hitch and spend the samples evenly along the entire segment.
    const samples = Math.min(12, distance * density * (rear ? 2.8 + slide : 1.7 + slide * .6))
    const total = this.fraction + samples
    const size = (.48 + .61 * power) * Math.min(1.25, Math.pow(load, .35)) / Math.sqrt(rate)
    const x = motion.x / speed, z = motion.z / speed
    for (let i = 1; i <= total; i++) {
      const u = (i - this.fraction) / samples
      const roll = Math.sin(this.phase)
      this.phase += .29 + .19 * world.noise()
      const spread = side * (rear ? .55 + slide : 1.7 + slide) + roll * .75
      const back = (1 + power * 4) * (.85 + world.noise() * .3)
      const rise = (rear ? 1 + 3.4 * power : .6 + power) * (1 + .34 * roll)
      const life = (rear ? .54 + .38 * power : .28) * (.9 + world.noise() * .2)
      const width = size * (rear ? 1.14 : .68) * (.87 + world.noise() * .26 + .12 * roll)
      birth.lerpVectors(this.previous, point, u)
      birth.y += width * .12
      kick.set(-x * back - z * spread, rise, -z * back + x * spread)
      // Cool skylight in lifted powder counters the warm soil bounce built into dust lighting.
      tint.fromArray(source.rgb).multiplyScalar((1.32 + .32 * world.noise() + .15 * roll) * gain)
      tint.g *= 1.11
      tint.b *= 1.29
      // Start on the rising shoulder of the dust shader's fade, close to the tread. Wind,
      // drag, two scales of rotating noise, soft depth, shared air and both water halves
      // are already in the covered dust batch.
      world.dust.emit(birth, kick, life, width, width * 2.15 / life, tint, -dt * (1 - u) - .08 * life, true)
    }
    this.fraction = total - Math.floor(total)
    this.previous.copy(point)
  }
}
