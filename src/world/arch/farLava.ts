/**
 * Lava in the ring's picture. Black rafts of crust drift on a dull red melt, by the function that draws Fire's own lava
 * (fx/lavaRafts.ts `raftSurface`) over the same places of that world, in the colours the lava itself would have at that
 * world's hour and exposure (fx/lavaLight.ts). Nothing here has a strength of its own.
 *
 * What the real lava has besides and the picture leaves out: bubbles, the swell, what a vehicle stirs up, and a river's
 * own course. A river carries the sea's rafts here. A world whose lava wears another look than Fire's has Fire's too.
 */
import { Vector2, Vector3 } from 'three/webgpu'
import { float, max, mix, smoothstep, uniform, vec2 } from 'three/tsl'
import { type LavaLight, type LavaValues, emptyLavaLight, lavaDims, lavaLight } from '../../fx/lavaLight'
import { raftSurface } from '../../fx/lavaRafts'
import { LAVA_SHORE_CHILL } from '../../fx/material'
import { SURFACE_LOOKS, crustAmount, crustGlow, flowDirection, flowSpeed, glowBlue, glowGreen, glowIntensity, glowRed, surfaceStyle } from '../../fx/params'
import type { PlanetRecipe } from '../planetRecipes'
import { BANK_CRUST_RGB, bankLookNow } from '../terrain/lavaBanks'
import type { FarHourNumbers } from './farHour'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any // TSL node

/** A bank this wide, as `raftSurface` counts it, has lava past its shore crust that is open melt: the middle of a pool. */
const OPEN_BANK = 6
/** Where a pool's edge lies between a dry sample of the ground (1) and a molten one (0). */
export const LAVA_EDGE = [0.4, 0.6] as const

export class FarLava {
  private readonly colours = Object.fromEntries(Object.keys(emptyLavaLight()).map(name => [name, uniform(new Vector3())])) as Record<keyof LavaLight, N>
  /** The way the lava creeps, and how fast its clock runs. */
  private readonly drift: N = uniform(new Vector2(1, 0))
  private readonly pace: N = uniform(1)
  private readonly lit = emptyLavaLight()
  private values: LavaValues = { red: 1, green: 0, blue: 0, glow: 0, crust: 0, crustGlow: 0 }
  private surfaceLook = SURFACE_LOOKS[surfaceStyle.def.default]
  private day = 1

  /** The far world's own settings for its lava. */
  read(recipe: PlanetRecipe): void {
    const of = (p: { def: { id: string; default: number } }): number => { const v = recipe.values[p.def.id]; return typeof v === 'number' && Number.isFinite(v) ? v : p.def.default }
    this.values = { red: of(glowRed), green: of(glowGreen), blue: of(glowBlue), glow: of(glowIntensity), crust: of(crustAmount), crustGlow: of(crustGlow) }
    this.surfaceLook = SURFACE_LOOKS[Math.round(of(surfaceStyle))] ?? this.surfaceLook
    this.drift.value.set(Math.cos(of(flowDirection)), Math.sin(of(flowDirection)))
    this.pace.value = of(flowSpeed)
    const day = recipe.values['sky.exposure']
    this.day = typeof day === 'number' && day > 0 ? day : 0.3
  }

  show(at: Pick<FarHourNumbers, 'exposure' | 'key' | 'keyLight' | 'fillSky'>): void {
    const [melt, crust] = lavaDims(at.exposure[0], this.day), up = Math.max(0, at.key[1])
    const [x, y, z] = [0, 1, 2].map(i => (at.keyLight[i] * up + at.fillSky[i]) / Math.PI)
    lavaLight(this.values, melt, crust, { colour: BANK_CRUST_RGB, light: { x, y, z }, sheen: 1 + bankLookNow().crustSheen * 6 }, this.surfaceLook, this.lit)
    for (const name of Object.keys(this.colours) as (keyof LavaLight)[]) this.colours[name].value.fromArray(this.lit[name])
  }

  /** `place`: metres on that world, `share` 1 over its size, `bank` the lava's depth at its shore as the rafts count it. Call inside an `Fn`. */
  private surface(place: N, share: N, bank: N, dist: N, time: N): N {
    const c = this.colours
    return raftSurface(place, vec2(0), share, this.drift, time.mul(this.pace), float(1), bank, dist.mul(dist), float(0), c.bankCrust, c.crustFloor, c.hot, c.amber, c.white)
  }

  /** The sea's, `depth` metres of it: far out its rafts melt into one glow, as the game's do. */
  sea(place: N, share: N, depth: N, dist: N, time: N): N {
    const fade = smoothstep(0.24, 1, smoothstep(250, 1400, dist))
    return mix(this.surface(place, share, max(depth, 0).div(LAVA_SHORE_CHILL.riverScale), dist, time), this.colours.far, fade)
  }

  /** A pool's or a river's, by how dry the ground's nearest samples are: a chilled rim at the edge, and open melt past it. */
  inland(place: N, share: N, dry: N, dist: N, time: N): N {
    return this.surface(place, share, max(float(LAVA_EDGE[1]).sub(dry), 0).mul(OPEN_BANK / LAVA_EDGE[1]), dist, time)
  }
}
