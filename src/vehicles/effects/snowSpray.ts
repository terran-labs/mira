import { Color, MathUtils, Vector3 } from 'three/webgpu'
import { snowWakeDensity } from '../../../shared/params'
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
  if (source.surface === 'track') return .63 * source.amount / DUST_AMOUNTS.track * dustAmount('snow') / DUST_AMOUNTS.snow
  if (source.surface === 'ice') return .55 * dustAmount('snow') / DUST_AMOUNTS.snow
  return 0
}

interface SprayWorld {
  readonly dust: Pick<ParticleBatch, 'emit'>
  readonly clock: number
  noise(): number
}

// Study only. Select before the drive so the ring contains just one look.
const looks = {
  A: { width: 1, rise: 1, linger: 1, jets: .68, throw: 1, front: .14 },
  B: { width: .72, rise: .72, linger: .72, jets: 1.45, throw: 1.38, front: 1.45 },
  C: { width: 1.42, rise: 2.05, linger: 1.36, jets: .5, throw: .92, front: .1 },
}
let look = looks.A
export function setSnowStudy(key: keyof typeof looks) { look = looks[key] }

/** Samples are measured along the wheel path. Keep the unspent fraction between
 * frames and distribute even the capped births across the full swept segment. */
export class SnowSpray {
  readonly previous = new Vector3()
  private last = -Infinity
  private fraction = 0
  private spray = 0
  private phase = 0

  reset() { this.last = -Infinity }

  sweep(world: SprayWorld, dt: number, point: Vector3, motion: Vector3, side: number,
    rear: boolean, slip: number, load: number, source: DustSource, gain = 1, night = 0,
    braking = false, cushion = false) {
    const speed = Math.hypot(motion.x, motion.z)
    const rate = snowWakeDensity.value
    if (!(dt > 0 && load > 0 && rate > 0 && speed > 1)) { this.reset(); return }
    const distance = point.distanceTo(this.previous)
    const continuous = Math.abs(world.clock - dt - this.last) < 1e-5 && distance <= speed * dt * 2.5 + 1
    this.last = world.clock
    if (!continuous) {
      this.previous.copy(point)
      this.fraction = 0
      this.spray = world.noise()
      this.phase = world.noise() * Math.PI * 2
      return
    }
    const slide = saturate(slip / 9)
    const power = saturate((speed - 1) / 28 + slide * .36)
    const density = Math.min(1.3, Math.sqrt(load)) * Math.sqrt(rate)
    const sprayRate = cushion ? 0 : (rear ? look.jets : look.front) * power * rate
    const samples = Math.min(sprayRate > 1 ? 4 : 6, distance * density * (rear ? 2.95 + slide : 1.9 + slide * .6))
    const total = this.fraction + samples
    const scale = (.54 + .54 * power) * Math.min(1.2, Math.pow(load, .3))
    const dx = motion.x / speed, dz = motion.z / speed
    const packed = source.surface === 'track'
    // Glacial road albedo describes compacted ice. Loose crystals above it catch sky light.
    if (packed) tint.setRGB(.87, .93, 1)
    else tint.fromArray(source.rgb)
    tint.multiplyScalar(gain * (1.08 + .34 * night))
    tint.g *= 1.04
    tint.b *= 1.12
    if (!cushion && rear) tint.r *= 1 + (braking ? .5 : .12) * night
    for (let i = 1; i <= total; i++) {
      const u = (i - this.fraction) / samples
      const delay = -dt * (1 - u)
      // A correlated roll over several metres breaks up both the height and the
      // entrainment of the sheet. Rear streams converge, front ones skim outwards.
      const roll = Math.sin(this.phase)
      this.phase += (.27 + .18 * world.noise()) / density
      const spread = side * (rear ? -1.45 * power + .95 * roll : 1.35 + slide) + .46 * roll
      const back = (.7 + power * 2.8) * (.8 + world.noise() * .4)
      const rise = (rear ? .68 + 1.64 * power : .42 + .58 * power) * (1 + .39 * roll) * look.rise
      const life = (rear ? .52 + .58 * power : .32) * look.linger * (.83 + world.noise() * .32)
      const width = scale * (rear ? 1 : .72) * look.width * (.88 + world.noise() * .26 + .1 * roll)
      birth.lerpVectors(this.previous, point, u)
      birth.y += .12 * width
      kick.set(-dx * back - dz * spread, rise, -dz * back + dx * spread)
      world.dust.emit(birth, kick, life, width, width * 1.78 / life, tint, delay, true)
      if (cushion) continue
      // The spray has a separate budget. At most two narrow fans per sample and
      // no more than twelve births in total per contact, even after a long hitch.
      this.spray += sprayRate
      while (this.spray >= 1) {
        this.spray--
        const launch = (.65 + power * 4.7) * look.throw * (.62 + .66 * world.noise())
        const eject = (.8 + power * 10) * (.6 + world.noise() * .65)
        const lateral = side * (1.1 + power * 3.6) * world.noise() + (world.noise() - .5) * 2
        kick.set(-dx * eject - dz * lateral, launch, -dz * eject + dx * lateral)
        const flight = (2 * launch / (9.81 + launch)) * (.67 + world.noise() * .32)
        const fan = (.075 + .115 * world.noise()) * scale
        world.dust.emit(birth, kick, flight, fan, fan * .55 / flight, tint, delay, 'spray')
      }
    }
    this.fraction = total - Math.floor(total)
    this.previous.copy(point)
  }
}
