import { DepthTexture, GreaterEqualCompare, LessEqualCompare, Matrix4, Vector2, Vector3, Vector4, type DirectionalLight, type Texture } from 'three/webgpu'
import { Fn, If, clamp, dot, float, floor, inverseSqrt, ivec2, smoothstep, step, texture, uniform, vec2, vec4, wgslFn } from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { recipeIdForLook } from '../../../shared/recipes'
import { fogDensity } from '../../world/sky/skyParams'
import { terrainLook } from '../../world/terrain/settings'
import { aerialHeightNow, fogLighting } from '../../world/weather/fog'
import { atmoLive } from '../../world/sky/planetaryAtmo'
import { addedMistDensity, type MistMatch } from '../../world/weather/mistLayer'
import { shaftLook } from '../../world/weather/shaftLooks'
import type { SunSource } from './PostChain'
import { postFogSunGreen, postVolumetricFogAmbient, postVolumetricFogAnisotropy, postVolumetricFogDistance, postVolumetricFogHeight, postVolumetricFogShafts, postVolumetricFogShade } from './params'
import { FROXEL_FAR } from './froxelGrid'
import { FOG_CASCADE_SLOTS, FOG_HAZE_GLOW, TERRAIN_SHADE_SOFT, fogSunShaftShare, usableCascades } from './volumetricFog'

type N = any // TSL node

const froxelSunDirectF16 = wgslFn(`
fn froxelSunDirectF16(
  hgIn: vec4<f32>, cosIn: f32, phaseCapIn: f32, visIn: f32, shadeDepthIn: f32,
  sunlightIn: vec3<f32>, extraIn: f32, shaftsIn: f32, carrierIn: f32
) -> vec3<f32> {
  let base = max(f16(hgIn.x) - f16(hgIn.y) * f16(clamp(cosIn, -1.0, 1.0)), 0.0001h);
  let inv = inverseSqrt(base);
  let phase = min(f16(hgIn.z) * inv * inv * inv, f16(phaseCapIn));
  let direct = clamp(1.0h - (1.0h - f16(visIn)) * f16(shadeDepthIn), 0.0h, 1.0h);
  let scatter = f16(extraIn * shaftsIn + carrierIn * ${FOG_HAZE_GLOW});
  return vec3<f32>(vec3<f16>(min(sunlightIn, vec3<f32>(60000.0))) * (phase * direct * scatter));
}
`)

export interface FroxelSunInputs {
  source: SunSource
  light(): DirectionalLight | null
  shadowsEnabled(): boolean
  reversedDepth: boolean
  cloudVisibility?(world: N): N
  covered?(): boolean
  /**
   * Who draws the added mist (mistLayer.ts), fixed when the volume is built. At 1 and 2 the volume only
   * lights it: the scene's fog has already coloured and hidden what the mist colours and hides.
   */
  mistMatch?: MistMatch
}

/** Derivative of the scene's squared-exponential weather optical depth (density * distance)^2. */
export function weatherExtinctionSlope(density: number): number { return 2 * density * density }

/** Raise a light's green toward the lesser of its red and blue, by `share` (post.fogSunGreen, #860). In place. */
export function sunGreenFloor(light: Vector3, share: number): Vector3 {
  const floor = Math.min(light.x, light.z)
  if (share > 0 && light.y < floor) light.y += (floor - light.y) * Math.min(1, share)
  return light
}

/**
 * How much of the green floor acts on a world: the Mire alone (#860). Low suns on Volcanic and the Badlands have
 * a little less green than red and blue too, and the owner chose this for the Mire only (25 December 2026).
 */
export function sunGreenShare(setting: number, look: unknown): number {
  return recipeIdForLook(look) === 'swamp' ? setting : 0
}

/** Camera backward axes in current world and previous view matrices. Translation is handled by reprojection. */
export function froxelTurnCut(world: Matrix4, previousView: Matrix4): boolean {
  const w = world.elements, p = previousView.elements
  return w[8] * p[2] + w[9] * p[6] + w[10] * p[10] < Math.cos(3 * Math.PI / 180)
}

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
  private readonly count = uniform(0)
  private readonly cascades: ReturnType<typeof usableCascades> = []
  private readonly slots

  constructor(readonly inputs: FroxelSunInputs) {
    this.slots = Array.from({ length: FOG_CASCADE_SLOTS }, () => {
      const fallback = new DepthTexture(1, 1)
      fallback.compareFunction = inputs.reversedDepth ? GreaterEqualCompare : LessEqualCompare
      return { fallback, map: texture(fallback) as N, matrix: uniform(new Matrix4()), bias: uniform(0), size: uniform(new Vector2(1, 1)) }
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
    sunGreenFloor(this.sunlight.value, sunGreenShare(postFogSunGreen.value, terrainLook.value))
    this.sky.value.set(ambient?.r ?? 0, ambient?.g ?? 0, ambient?.b ?? 0).add(fogLighting.scatter).multiplyScalar(postVolumetricFogAmbient.value * look.fill)
    // The material has already coloured the bank. Limit the extra sky illumination
    // in opaque carrier fog to 0.08 linear radiance per channel, even at high exposure inputs.
    const sky = this.sky.value
    this.carrierSky.value.set(sky.x / (1 + sky.x), sky.y / (1 + sky.y), sky.z / (1 + sky.z)).multiplyScalar(0.08)
    const g = Math.min(0.95, Math.max(-0.95, postVolumetricFogAnisotropy.value + look.forward))
    this.anisotropy.value = g
    this.hgParams.value.set(1 + g * g, 2 * g, (1 - g * g) / (4 * Math.PI), 0)
    this.phaseCap.value = look.phaseCap
    this.shafts.value = postVolumetricFogShafts.value * look.glow
    this.shadeDepth.value = postVolumetricFogShade.value
    this.reach.value = Math.min(FROXEL_FAR, Math.max(20, postVolumetricFogDistance.value))
    this.mist.value = addedMistDensity(air)
    // The layer the scene draws has the air's own height, and the light must lie where the mist does.
    const h = Math.max(1, this.inputs.mistMatch === 1 ? aerialHeightNow() : postVolumetricFogHeight.value)
    this.height.value = h
    this.invHeight.value = 1 / h
    this.weatherSlope.value = weatherExtinctionSlope(fogDensity.value * fogLighting.densityScale * air)
    this.weatherInvHeight.value = atmoLive.on > 0 ? 1 / aerialHeightNow() : 0
    const casts = air > 0 && strength > 0 && this.sunlight.value.lengthSq() > 0
    if (casts) source.terrainShade?.refresh(dir)
    usableCascades(this.inputs.light(), casts && this.inputs.shadowsEnabled(), this.cascades)
    this.count.value = this.cascades.length
    this.slots.forEach((slot, i) => {
      const cascade = this.cascades[i]
      const map = cascade?.map?.depthTexture ?? slot.fallback
      slot.map.value = map
      if (cascade) {
        slot.matrix.value.copy(cascade.matrix)
        slot.bias.value = cascade.bias
        const img = (map as Texture & { image?: { width?: number; height?: number } }).image
        slot.size.value.set(Math.max(1, img?.width ?? 1), Math.max(1, img?.height ?? 1))
      } else {
        slot.size.value.set(1, 1)
      }
    })
  }

  scattering(world: N, ray: N, carrier: N, extra: N, slabDepth: N): N {
    return Fn((_: unknown[], builder: N) => {
      const useF16 = useShaderF16(builder)
      if (useF16) enableF16(builder)
      const isWebGPU = Boolean(builder?.renderer?.backend?.isWebGPUBackend && typeof builder?.enableDirective === 'function')
      const hasCompare = builder?.renderer?.hasCompatibility?.('depthTextureCompare') !== false
      const useDirectLoad = isWebGPU && !hasCompare
      // Haze and banks already colour the scene. Only directional illumination is added to them.
      const radiance = (this.inputs.mistMatch ? this.carrierSky.mul(carrier) : this.sky.mul(extra).add(this.carrierSky.mul(carrier))).toVar()
      If(dot(this.sunlight, this.sunlight).greaterThan(0).and(extra.add(carrier).greaterThan(1e-7)), () => {
        const visibility = float(1).toVar()
        const shade = this.inputs.source.terrainShade
        if (shade) {
          const soft = slabDepth.mul(0.3).max(TERRAIN_SHADE_SOFT).toVar()
          if (shade.maxCeilingU) {
            If(world.y.lessThan(shade.maxCeilingU.add(soft)), () => {
              const top = shade.ceiling(world).toVar()
              visibility.assign(smoothstep(top.sub(soft), top.add(soft), world.y))
            })
          } else {
            const top = shade.ceiling(world).toVar()
            visibility.assign(smoothstep(top.sub(soft), top.add(soft), world.y))
          }
        }
        If(visibility.greaterThan(0.001), () => {
          const found = float(0).toVar()
          const world4 = vec4(world, 1).toVar()
          this.slots.forEach((slot, i) => {
            If(found.lessThan(0.5).and(this.count.greaterThan(i + 0.5)), () => {
              const c = slot.matrix.mul(world4).xyz.toVar()
              If(c.x.greaterThan(0.01).and(c.x.lessThan(0.99)).and(c.y.greaterThan(0.01)).and(c.y.lessThan(0.99)).and(c.z.greaterThan(0)).and(c.z.lessThan(1)), () => {
                const z = this.inputs.reversedDepth ? c.z.sub(slot.bias) : c.z.add(slot.bias)
                if (useDirectLoad) {
                  const sz = slot.size
                  const texel = clamp(floor(vec2(c.x, c.y.oneMinus()).mul(sz) as N) as N, vec2(0), sz.sub(1) as N) as N
                  const sampled = slot.map.load(ivec2(texel)).r
                  visibility.mulAssign(this.inputs.reversedDepth ? step(sampled, z) : step(z, sampled))
                } else {
                  visibility.mulAssign(slot.map.sample(vec2(c.x, c.y.oneMinus())).compare(z))
                }
                found.assign(1)
              })
            })
          })
          if (this.inputs.cloudVisibility) visibility.mulAssign(this.inputs.cloudVisibility(world))
        })
        const cosVal = dot(ray, this.direction)
        if (useF16) {
          radiance.addAssign(froxelSunDirectF16({
            hgIn: this.hgParams, cosIn: cosVal, phaseCapIn: this.phaseCap, visIn: visibility, shadeDepthIn: this.shadeDepth,
            sunlightIn: this.sunlight, extraIn: extra, shaftsIn: this.shafts, carrierIn: carrier,
          }) as N)
        } else {
          const base = this.hgParams.x.sub(this.hgParams.y.mul(cosVal.clamp(-1, 1))).max(1e-4)
          const inv = inverseSqrt(base).toVar()
          const phase = this.hgParams.z.mul(inv).mul(inv).mul(inv).min(this.phaseCap)
          const direct = visibility.oneMinus().mul(this.shadeDepth).oneMinus().clamp(0, 1)
          radiance.addAssign(this.sunlight.mul(phase).mul(direct).mul(extra.mul(this.shafts).add(carrier.mul(FOG_HAZE_GLOW))))
        }
      })
      return radiance
    })()
  }

  dispose(): void { for (const slot of this.slots) deferTextureDispose(slot.fallback) }
}
