/**
 * World arch (#993): the shade that a far world's hills cast on its land.
 *
 * The game lays this shade over its own ground, its sea and what stands on them
 * (`weather/terrainShade.ts`, `light.landShadow`). Without it the picture showed the ground beyond the
 * arch about twice as bright as a driver found it, wherever a hill stood before the sun. It is made
 * here by the game's own functions, from that world's own heights at the same places, so a slope lies
 * in shade in the picture where it lies in shade when the driver is there.
 *
 * One sweep of the land for each new far day, a stage at a time (`step`), after the day's own steps.
 * The texture holds two, as the game's does: the one before in red and green, the newest in blue and
 * alpha, and the light's slide from day to day (farHour.ts) carries the shade from one to the other.
 * How strong it is, and how soft, goes with the day's other numbers (`farHill`). Where the player's
 * setting or graphics level has the shade off nothing is swept, held or read.
 *
 * On the main thread: the game's functions come with its renderer, which the far world's worker does
 * without. The worker sends the heights they need (`FarWorld.shade`).
 */
import * as THREE from 'three/webgpu'
import { If, float, mix, smoothstep, texture, uniform, vec3 } from 'three/tsl'
import {
  LAND_EDGE_FROM, LAND_EDGE_TO, blurShade, landEdgeSpan, landShadow, landShadowAmount, landShadowGround, landShadowSky, landShadowSoftHeight, landShadowSoftness, landShadowStrength, sweepTerrainShade,
} from '../weather/terrainShade'
import { shaftLook } from '../weather/shaftLooks'
import { FAR_SHADE_CELLS } from './farWorld'

type N = any // TSL node

const COUNT = FAR_SHADE_CELLS * FAR_SHADE_CELLS

/**
 * What hills take of a day's light, as `TerrainShade.cast` has it: the share of the sun, the share of
 * the sky's fill, the height over which the shade's top fades, the clearance its edge spans, metres, and the
 * share of the light from below, which only the sun's shade takes.
 * `key`: toward the light. `casts`: how much of a full shadow that light throws, 1 for the sun (FarLight.casts). `sunUp`: 1 by day.
 */
export function farHill(key: readonly number[], casts: number, sunUp: number): number[] {
  const strength = landShadowStrength.value, soft = landShadowSoftness.value, of = (share: number) => Math.min(1, Math.max(0, share) / Math.max(0.05, strength))
  const sun = casts > 0 ? landShadowAmount(landShadow.value, strength, key[1], shaftLook().land) * Math.min(1, casts) : 0
  return [sun, sun * of(landShadowSky.value), landShadowSoftHeight(soft, key[1]), landEdgeSpan(soft, key[1]), sun * sunUp * of(landShadowGround.value)]
}

const shadeTexture = (side: number): THREE.DataTexture => {
  const tex = new THREE.DataTexture(new Uint16Array(side * side * 4), side, side, THREE.RGBAFormat, THREE.HalfFloatType)
  tex.name = 'World arch far land shade'
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.minFilter = tex.magFilter = THREE.LinearFilter
  tex.generateMipmaps = false
  tex.needsUpdate = true
  return tex
}

export class FarShade {
  /** Milliseconds of script the longest stage of a sweep took, and the sweeps so far. For the capture tools. */
  readonly work = { sweeps: 0, longest: 0 }
  /** A stand-in of one texel until there is a shade to show: the same kind of texture, so no pipeline knows the difference. */
  private tex = shadeTexture(1)
  private readonly map: N = texture(this.tex)
  /** Where the shade is between the two sweeps in the texture, and whether it holds any at all (0, 1). */
  private readonly uAt: N = uniform(new THREE.Vector2(1, 0))
  /** The land and the light the newest sweep is for, the stages it still has to go, and whether it waits to be shown. */
  private land: Float32Array | null = null
  private key: readonly number[] = [0, 0, 0]
  private stages: Generator<void, void, void> | null = null
  private waits = false
  /** The two sweeps in the texture differ. */
  private apart = false
  private room: { top: Float32Array<ArrayBuffer>; spare: Float32Array<ArrayBuffer>; signed: Float32Array<ArrayBuffer>; next: Uint16Array } | null = null

  /** True once the newest sweep is of this land under this light, whole: on show, or waiting for `show`. */
  has(land: Float32Array, key: readonly number[]): boolean { return this.stages === null && this.isFor(land, key) }
  private isFor(land: Float32Array, key: readonly number[]): boolean { return this.land === land && this.key[0] === key[0] && this.key[1] === key[1] && this.key[2] === key[2] }

  /** One stage of the sweep of `land`, a tile `size` metres across on a planet of 1 / `invRadius`, for a light toward `key`. Begun again where either is not what it was. */
  step(land: Float32Array, key: readonly number[], size: number, invRadius: number): void {
    if (!this.stages || !this.isFor(land, key)) {
      this.land = land; this.key = [key[0], key[1], key[2]]
      this.stages = this.sweep(land, this.key, size, invRadius)
      this.waits = false
    }
    const from = performance.now()
    if (this.stages.next().done) { this.stages = null; this.waits = true; this.work.sweeps++ }
    this.work.longest = Math.max(this.work.longest, performance.now() - from)
  }

  private *sweep(land: Float32Array, key: readonly number[], size: number, invRadius: number): Generator<void, void, void> {
    const { top, spare, signed, next } = this.room ??= { top: new Float32Array(COUNT), spare: new Float32Array(COUNT), signed: new Float32Array(COUNT), next: new Uint16Array(COUNT * 2) }
    const half = THREE.DataUtils.toHalfFloat
    sweepTerrainShade(land, FAR_SHADE_CELLS, size, { x: key[0], y: key[1], z: key[2] }, invRadius, top, spare, signed)
    yield
    // Each smoothed where it lies: how far the shade stands clear of the ground, then its edge.
    blurShade(top, land, FAR_SHADE_CELLS, false, top, spare)
    yield
    blurShade(top, land, FAR_SHADE_CELLS, signed, signed, spare)
    yield
    for (let i = 0; i < COUNT; i++) next[i * 2] = half(land[i] + top[i])
    yield
    for (let i = 0; i < COUNT; i++) next[i * 2 + 1] = half(signed[i])
  }

  /**
   * Put the sweep that waits on show, if it is of `land`. `slide`: the one on show stays, and `blend`
   * carries the shade over from it; else it is there at once.
   */
  show(land: Float32Array | null, slide: boolean): void {
    const fresh = this.waits && this.land === land
    if (!land || !(fresh || this.apart)) return
    if (this.tex.image.width !== FAR_SHADE_CELLS) { this.tex.dispose(); this.map.value = this.tex = shadeTexture(FAR_SHADE_CELLS) }
    // A sweep's two half floats lie side by side: one whole number each.
    const held = this.tex.image.data as unknown as Uint16Array, all = new Uint32Array(held.buffer), next = this.room && new Uint32Array(this.room.next.buffer)
    this.apart = fresh && slide && this.uAt.value.y > 0
    for (let i = 0; i < COUNT; i++) {
      const newest = fresh && next ? next[i] : all[i * 2 + 1]
      all[i * 2] = this.apart ? all[i * 2 + 1] : newest
      all[i * 2 + 1] = newest
    }
    this.tex.needsUpdate = true
    this.waits = this.waits && !fresh
    if (fresh) this.uAt.value.y = 1
    this.blend = this.apart ? 0 : 1
  }

  /** The land on show goes: what was swept for it shades nothing else. */
  hide(): void { this.uAt.value.y = 0; this.apart = false }

  /** How far the light has slid from the day before to the newest, 0 to 1. */
  set blend(k: number) { this.uAt.value.x = k }

  /**
   * What hills leave of the light at a place `at` on that world, metres: x of the sun, y of the sky's
   * fill, z of the light from below. `hill`, `below`: the day's numbers (`farHill`); `invSize`: 1 / the tile's size. The game's own sums
   * (`landSunlightAt`), and as there one read, or none where there is no shade. Call inside an `Fn`.
   */
  left(at: N, invSize: N, hill: N, below: N): N {
    const out: N = vec3(1, 1, 1).toVar()
    If(hill.x.mul(this.uAt.y).greaterThan(0.001), () => {
      const two: N = this.map.sample(at.xz.mul(invSize).add(0.5)).level(float(0)).toVar(), now: N = mix(two.xy, two.zw, this.uAt.x).toVar()
      const edge = smoothstep(LAND_EDGE_FROM, LAND_EDGE_TO, now.y.div(hill.w)), under = smoothstep(0, 1, now.x.add(hill.z).sub(at.y).div(hill.z))
      out.subAssign(vec3(hill.xy, below).mul(edge.mul(under)))
    })
    return out
  }

  dispose(): void { this.stages = null; this.room = null; this.tex.dispose() }
}
