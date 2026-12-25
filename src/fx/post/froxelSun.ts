import { DepthTexture, GreaterEqualCompare, LessEqualCompare, Matrix4, Vector2, Vector3, Vector4, type DirectionalLight, type Texture } from 'three/webgpu'
import { Fn, If, dot, float, inverseSqrt, max, smoothstep, texture, uniform, vec2, vec3 } from 'three/tsl'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { fogDensity } from '../../world/sky/skyParams'
import { aerialHeightNow, fogLighting } from '../../world/weather/fog'
import { atmoLive } from '../../world/sky/planetaryAtmo'
import { shaftLook } from '../../world/weather/shaftLooks'
import { MIST_GROUND } from '../../world/weather/skyShade'
import type { SunSource } from './PostChain'
import { postVolumetricFogAmbient, postVolumetricFogAnisotropy, postVolumetricFogDensity, postVolumetricFogDistance, postVolumetricFogHeight, postVolumetricFogShafts, postVolumetricFogShade } from './params'
import { cascadeAxis, cascadeLight, overLand } from './cascadeLight'
import { FROXEL_FAR } from './froxelGrid'
import { FOG_CASCADE_SLOTS, FOG_HAZE_GLOW, TERRAIN_SHADE_SOFT, beamShare, beamShareNode, fogSunShaftShare, usableCascades } from './volumetricFog'

type N = any // TSL node

export interface FroxelSunInputs {
  source: SunSource
  light(): DirectionalLight | null
  shadowsEnabled(): boolean
  reversedDepth: boolean
  cloudVisibility?(world: N): N
  covered?(): boolean
}

/** Derivative of the scene's squared-exponential weather optical depth (density * distance)^2. */
export function weatherExtinctionSlope(density: number): number { return 2 * density * density }

/** Camera backward axes in current world and previous view matrices. Translation is handled by reprojection. */
export function froxelTurnCut(world: Matrix4, previousView: Matrix4): boolean {
  const w = world.elements, p = previousView.elements
  return w[8] * p[2] + w[9] * p[6] + w[10] * p[10] < Math.cos(3 * Math.PI / 180)
}

/**
 * How much of the sun's glow a sight line shows, from its slabs in order outward. One that crosses shadow
 * and comes out into sunlit air again keeps all of it, so a beam stands out. One through open sunlit air
 * keeps only the look's `open` share, so neither the sky nor a peak under the sun is veiled (#890). The
 * shade a surface itself lies in, with no lit air past it, is no beam's edge: without that, the wedge of
 * shade on the near face of a summit would bring back the whole veil in front of it.
 */
export function keptGlow(slabs: readonly { lit: number; shade: number }[], open: number): number {
  let lit = 0, shade = 0, waiting = 0
  for (const slab of slabs) {
    const share = slab.lit / Math.max(slab.lit + slab.shade, 1e-9)
    shade += waiting * share
    waiting = waiting * (1 - share) + slab.shade
    lit += slab.lit
  }
  return lit * beamShare(shade / Math.max(lit + shade, 1e-6), open)
}

/**
 * How much of a cell's shade counts as a beam's edge, from its own and the mean of the eight cells round
 * it in its slab. A shaft or a rock's shadow is at least two cells wide, so the cell on its edge has half
 * its neighbours in shade with it and counts whole. A quarter of them or fewer, and it counts for nothing:
 * that is a stray answer from the shadow maps, which lifted a single sight line to full glow and hung a
 * pale disc on the rock behind it. Its neighbours are often faintly shaded too, from the blend with the
 * last frames, so asking only that they are not all sunlit let it through (#890).
 */
export const sharedShade = (own: number, around: number): number => Math.min(own, Math.max(0, 4 * around - own))

/**
 * How much of a cell's shade may count as a beam's edge. `land` is the light the land lets through to it,
 * `object` what trees, rocks and the like let through of that, `over` how clear of the ground it lies
 * (`overLand`). The land's own shade counts only clear of the ground: a valley floor in shadow is no beam.
 * An object's shade counts right down to it, or the shafts between low trunks go with the haze (#890).
 */
export const edgeShade = (land: number, object: number, over: number): number => land * (1 - object) + (1 - land) * over

/** Resources of the injection material only. Live cascade textures remain owned by the renderer. */
export class FroxelSun {
  readonly mist = uniform(0)
  readonly height = uniform(1)
  readonly invHeight = uniform(1)
  readonly weatherSlope = uniform(0)
  readonly weatherInvHeight = uniform(0)
  readonly reach = uniform(FROXEL_FAR)
  private readonly direction = uniform(new Vector3())
  private readonly sunlight = uniform(new Vector3())
  private readonly sky = uniform(new Vector3())
  private readonly carrierSky = uniform(new Vector3())
  private readonly anisotropy = uniform(0)
  /** Precomputed Henyey-Greenstein scalars: (1 + g^2, 2g, (1 - g^2)/(4*pi), 0). */
  private readonly hgParams = uniform(new Vector4(1, 0, 1 / (4 * Math.PI), 0))
  private readonly phaseCap = uniform(1)
  private readonly shafts = uniform(1)
  private readonly shadeDepth = uniform(1)
  /** Share of its glow a sight line through open sunlit air keeps (weather/shaftLooks.ts). */
  private readonly open = uniform(1)
  private readonly count = uniform(0)
  private readonly cascades: ReturnType<typeof usableCascades> = []
  private readonly slots

  constructor(readonly inputs: FroxelSunInputs) {
    this.slots = Array.from({ length: FOG_CASCADE_SLOTS }, () => {
      const fallback = new DepthTexture(1, 1)
      fallback.compareFunction = inputs.reversedDepth ? GreaterEqualCompare : LessEqualCompare
      return { fallback, map: texture(fallback) as N, matrix: uniform(new Matrix4()), bias: uniform(0), size: uniform(new Vector2(1, 1)), axis: uniform(new Vector4(0, 1, 0, 0)) }
    })
  }

  update(air: number): void {
    const { source } = this.inputs
    const look = shaftLook()
    const dir = source.lightDirection ?? source.sunDirection
    this.direction.value.copy(dir)
    const direct = source.sunColor, ambient = source.horizonColor
    // Match volumetricFog.ts: fade directional air shafts to zero at night so starlight/moon
    // keys do not paint a milky forward-scattered corona across the upper night sky (#603).
    const strength = fogSunShaftShare(source.sunDirection.y, dir.y)
    this.sunlight.value.set((direct?.r ?? 0) * look.tint[0], (direct?.g ?? 0) * look.tint[1], (direct?.b ?? 0) * look.tint[2]).multiplyScalar(strength)
    this.sky.value.set(ambient?.r ?? 0, ambient?.g ?? 0, ambient?.b ?? 0).add(fogLighting.scatter).multiplyScalar(postVolumetricFogAmbient.value * look.fill)
    // The material has already coloured the bank. Limit the extra sky illumination
    // in opaque carrier fog to 0.08 linear radiance per channel, even at high exposure inputs.
    const sky = this.sky.value
    this.carrierSky.value.set(sky.x / (1 + sky.x), sky.y / (1 + sky.y), sky.z / (1 + sky.z)).multiplyScalar(0.08)
    const g = Math.min(0.95, Math.max(-0.95, postVolumetricFogAnisotropy.value + look.forward))
    this.anisotropy.value = g
    this.hgParams.value.set(1 + g * g, 2 * g, (1 - g * g) / (4 * Math.PI), 0)
    this.phaseCap.value = look.phaseCap
    this.open.value = Math.min(1, Math.max(0, look.open))
    this.shafts.value = postVolumetricFogShafts.value * look.glow
    this.shadeDepth.value = postVolumetricFogShade.value
    this.reach.value = Math.min(FROXEL_FAR, Math.max(20, postVolumetricFogDistance.value))
    this.mist.value = postVolumetricFogDensity.value * air * look.mist
    const h = Math.max(1, postVolumetricFogHeight.value)
    this.height.value = h
    this.invHeight.value = 1 / h
    this.weatherSlope.value = weatherExtinctionSlope(fogDensity.value * fogLighting.densityScale * air)
    this.weatherInvHeight.value = atmoLive.on > 0 ? 1 / aerialHeightNow() : 0
    const casts = air > 0 && strength > 0 && this.sunlight.value.lengthSq() > 0
    if (casts) {
      source.terrainShade?.refresh(dir)
      if (source.skyShade) source.skyShade.wanted = true
    }
    usableCascades(this.inputs.light(), casts && this.inputs.shadowsEnabled(), this.cascades)
    this.count.value = this.cascades.length
    this.slots.forEach((slot, i) => {
      const cascade = this.cascades[i]
      const map = cascade?.map?.depthTexture ?? slot.fallback
      slot.map.value = map
      if (cascade) {
        slot.matrix.value.copy(cascade.matrix)
        slot.bias.value = cascade.bias
        cascadeAxis(cascade.matrix, this.inputs.reversedDepth, slot.axis.value)
        const img = (map as Texture & { image?: { width?: number; height?: number } }).image
        slot.size.value.set(Math.max(1, img?.width ?? 1), Math.max(1, img?.height ?? 1))
      } else {
        slot.size.value.set(1, 1)
      }
    })
  }

  /** The sky's light scattered by a cell's air: everything but the sun's and the lamps'. */
  fill(carrier: N, extra: N): N {
    // Haze and banks already colour the scene. Only illumination is added to them.
    return this.sky.mul(extra).add(this.carrierSky.mul(carrier))
  }

  /**
   * A cell's glow in the sun, before the sun's colour and the angle to it, which are the same all along
   * a sight line: x what the sun reaches, y what land or an object keeps from it. A cloud's shade is
   * broad and soft and draws no beam, so it dims x and leaves y; so do the shadow the ground wears, which
   * reaches into the last metres of mist over it, and shade the shadow maps cannot prove (cascadeLight.ts).
   * Kept apart from the cell's other light because how much of it is drawn depends on the whole sight
   * line (`kept`).
   */
  glow(world: N, carrier: N, extra: N, slabDepth: N): N {
    return Fn((_: unknown[], builder: N) => {
      const isWebGPU = Boolean(builder?.renderer?.backend?.isWebGPUBackend && typeof builder?.enableDirective === 'function')
      const hasCompare = builder?.renderer?.hasCompatibility?.('depthTextureCompare') !== false
      const glow = vec2(0).toVar(), clouds = float(1).toVar()
      If(dot(this.sunlight, this.sunlight).greaterThan(0).and(extra.add(carrier).greaterThan(1e-7)), () => {
        const visibility = float(1).toVar()
        const shade = this.inputs.source.terrainShade, air = this.inputs.source.skyShade
        if (shade) {
          // The ground's shadow map only holds on the ground; over it the mist takes the drawn sky's (#890).
          const topHere = () => { const flat = shade.ceiling(world).toVar(); return air ? air.ceiling(world, flat) : flat }
          const soft = slabDepth.mul(0.3).max(TERRAIN_SHADE_SOFT).toVar()
          if (shade.maxCeilingU) {
            If(world.y.lessThan((air ? max(shade.maxCeilingU, air.highestU) : shade.maxCeilingU).add(soft)), () => {
              const top = topHere().toVar()
              visibility.assign(smoothstep(top.sub(soft), top.add(soft), world.y))
            })
          } else {
            const top = topHere().toVar()
            visibility.assign(smoothstep(top.sub(soft), top.add(soft), world.y))
          }
        }
        const proven = visibility.toVar(), landLit = visibility.toVar()
        If(visibility.greaterThan(0.001), () => {
          const through = cascadeLight(world, this.slots, this.count, {
            reversedDepth: this.inputs.reversedDepth, webgpu: isWebGPU, hasCompare,
            land: air ? () => overLand(world.y.sub(air.land(world)), MIST_GROUND) : undefined,
          }).toVar()
          visibility.mulAssign(through.x)
          proven.mulAssign(through.y)
          if (this.inputs.cloudVisibility) clouds.assign(this.inputs.cloudVisibility(world))
        })
        const direct = (share: N) => share.oneMinus().mul(this.shadeDepth).oneMinus().clamp(0, 1)
        const edge = direct(proven).oneMinus().toVar()
        // `edgeShade`: near the ground the land's own shade is no beam's edge, an object's is.
        if (air) If(landLit.lessThan(1), () => {
          const near = overLand(world.y.sub(air.land(world)), MIST_GROUND).oneMinus()
          edge.assign(edge.sub(direct(landLit).oneMinus().mul(near)).max(0))
        })
        const all = extra.mul(this.shafts).add(carrier.mul(FOG_HAZE_GLOW)).toVar()
        glow.assign(all.mul(vec2(direct(visibility.mul(clouds)), edge)))
      })
      return glow
    })()
  }

  /** The sun's light scattered toward the eye along `ray`, for a unit of glow. */
  toward(ray: N): N {
    const base = this.hgParams.x.sub(this.hgParams.y.mul(dot(ray, this.direction).clamp(-1, 1))).max(1e-4)
    const inv = inverseSqrt(base).toVar()
    return this.sunlight.mul(this.hgParams.z.mul(inv).mul(inv).mul(inv).min(this.phaseCap))
  }

  /** Add one slab's glow to a sight line's: `keptGlow` step by step. x lit, y shade with lit air past it, z shade with none yet. */
  gather(line: N, slab: N): void {
    const lit = slab.x.div(slab.x.add(slab.y).max(1e-9)).toVar()
    line.assign(vec3(line.x.add(slab.x), line.y.add(line.z.mul(lit)), line.z.mul(lit.oneMinus()).add(slab.y)))
  }

  /** The glow drawn, of what was gathered along a sight line (`keptGlow`). */
  kept(line: N): N { return line.x.mul(beamShareNode(line.x, line.x.add(line.y), this.open)) }

  keptBy(line: N, wide: N): N { return line.x.mul(beamShareNode(wide.x, wide.x.add(wide.y), this.open)) }

  dispose(): void { for (const slot of this.slots) deferTextureDispose(slot.fallback) }
}
