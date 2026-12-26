import { params, volcanicSkyRegime, worldSeed } from '../../../shared/params'

export type VolcanicSky = 0 | 1 | 2 | 3 | 4

function hash(seed: number): number {
  const n = Math.imul(seed ^ (seed >>> 16), 0x45d9f3b)
  return (n ^ (n >>> 16)) >>> 0
}

/** Zero is the ordinary sky graph. Fire keeps its red scattering under ash or storm. */
export function volcanicSky(look = Number(params.get('terrain.look')?.value), seed = worldSeed.value,
  choice = volcanicSkyRegime.value): VolcanicSky {
  if (look !== 0 && look !== 5) return 0
  if (choice >= 1 && choice <= 4 && Number.isInteger(choice)) return choice as VolcanicSky
  const roll = hash(seed)
  return (look === 0 ? 3 + (roll & 1) : 1 + (roll & 3)) as VolcanicSky
}

/** Room seconds. Jitter the onset inside each window and hold the same channel through the return stroke. */
export function discharge(seconds: number, seed: number) {
  const t = Number.isFinite(seconds) ? seconds : 0
  const cycle = Math.floor(t / 12)
  const salt = hash(Math.imul(cycle, 17137) ^ seed)
  const age = t - cycle * 12 - 1 - (salt % 6000) / 1000
  const pulse = (a: number, fall: number) => a < 0 ? 0 : Math.min(1, a * 90) * Math.exp(-a * fall)
  const flash = pulse(age, 6) + pulse(age - 0.19, 13) * 0.56
  return { cycle, age, flash, channel: (salt >>> 16) / 65536 }
}
