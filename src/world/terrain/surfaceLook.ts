/**
 * Two looks the land's materials share. The local runup reads the existing breaker tile.
 *
 * Wet shores (issue 429, terrain.wetShores). A beach ran dry and chalky straight into the
 * waterline. Sand and rock just above the water are wet: darker and richer (water fills the
 * pores, so less light comes back out) and glossy. A band up to WET_REACH metres above the sea,
 * its top edge ragged by the ground's own noise, fades from wet at the water to dry. Sea water
 * only: a lava shore, a frozen sea and dry land are left alone.
 *
 * Light through thin things (issue 430, terrain.subsurfaceLook). Grass already glows with the
 * sun behind it (vegBlend.ts PlantLighting). Tree canopies beside it were opaque, and snow and
 * sea ice took no light past the terminator. SubsurfaceLighting is the standard lighting plus,
 * for each direct light: a wrap, so the surface is lit a little way past where its normal
 * turns from the light, and a glow when the light is behind it. For leaves the glow comes
 * through whatever the normal; for snow and ice only near grazing, where light skims in under
 * the surface. Shadows are already in a light's colour, so nothing in shade glows.
 *
 * Plain numbers first (the tests hold them), then the same sums as shader nodes.
 */
import * as THREE from 'three/webgpu'
import { BRDF_GGX, Fn, If, diffuseColor, dot, float, mix, normalView, positionViewDirection, renderGroup, roughness, smoothstep, specularColorBlended, specularF90, uniform, vec3 } from 'three/tsl'
import { varying, textureLoad, ivec2, abs, max, positionWorld } from 'three/tsl'
import { resolvedQualityProfile } from '../../core/quality'
import { shorelineMap, shoreWindow } from '../water/shorelineFoam'
import { terrainSubsurfaceLook, terrainWetShores } from '../../../shared/previewParams'
import { addPoolHeadlightDiffuse } from '../../vehicles/effects/poolLight'

type N = any // TSL node

const clamp01 = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0)
const ease = (lo: number, hi: number, x: number) => { const t = clamp01((x - lo) / (hi - lo)); return t * t * (3 - 2 * t) }

// Wet shores -------------------------------------------------------------------------------------

/** Interpolate a single wetness value from the near terrain grid. The
 * fragment stage needs neither a sampler nor a texture binding. */
export function swashWetness() {
  return Fn((_: unknown[], builder: N) => {
    if (resolvedQualityProfile() !== 'desktop' || typeof builder?.enableDirective !== 'function' || builder.renderer?.backend?.isWebGPUBackend === false) return float(0)
    return varying(Fn(() => {
      const wet = float(0).toVar()
      const delta = positionWorld.xz.sub(shoreWindow.xy).toVar()
      const edge = max(abs(delta.x), abs(delta.y)).toVar()
      If(shoreWindow.w.greaterThan(.5).and(edge.lessThan(32)), () => {
        const cell = ivec2(delta.add(32).mul(4))
        const data = textureLoad(shorelineMap(), cell).rg.toVar()
        wet.assign(data.x.mul(smoothstep(.47, .5, data.y).oneMinus()).mul(smoothstep(22, 31, edge).oneMinus()))
      })
      return wet
    })())
  })()
}

/** The highest the wet band reaches above the sea, metres, and the least, where the ground's noise is lowest. */
export const WET_REACH = 1.65, WET_REACH_LEAST = 0.55
/** The share of the band, from the water up, that is fully wet. */
export const WET_FULL_SHARE = 0.19
/** Concave feathering exponent for the upper dry-out tail so shorelines blend organically (#524). */
export const WET_FEATHER = 1.65
/** Below this depth the bed is under water, and the water's own look takes over: the band fades out from WET_UNDER_FROM down to WET_UNDER_GONE. */
export const WET_UNDER_FROM = -0.1, WET_UNDER_GONE = -0.5
/** Wet ground's colour: each channel to this power, times this. Darker and more saturated, never grey. */
export const WET_POWER = 1.28, WET_GAIN = 0.72
/** Wet ground's roughness, by the ground's noise: a sheen, not a mirror. */
export const WET_ROUGHNESS: readonly [number, number] = [0.14, 0.26]

/** How wet the ground is `height` metres above the sea where the ground's noise is `noise` (-1 to 1): 0 dry to 1 wet. */
export function shoreWetness(height: number, noise: number): number {
  if (!Number.isFinite(height + noise)) return 0
  const top = WET_REACH_LEAST + (WET_REACH - WET_REACH_LEAST) * clamp01(noise * 0.5 + 0.5)
  const upper = 1 - ease(top * WET_FULL_SHARE, top, height)
  return Math.pow(upper, WET_FEATHER) * ease(WET_UNDER_GONE, WET_UNDER_FROM, height)
}
/** One channel of the ground's colour at a wetness. */
export function wetColour(channel: number, wet: number): number {
  const c = Number.isFinite(channel) ? Math.max(0, channel) : 0
  return c + (Math.pow(c, WET_POWER) * WET_GAIN - c) * clamp01(wet)
}
/** The ground's roughness at a wetness, where the ground's noise is `noise`. */
export function wetRoughness(roughness: number, wet: number, noise: number): number {
  const r = Number.isFinite(roughness) ? roughness : 1
  const target = WET_ROUGHNESS[0] + (WET_ROUGHNESS[1] - WET_ROUGHNESS[0]) * clamp01(noise * 0.5 + 0.5)
  return r + (target - r) * clamp01(wet)
}
/** Whether the band is drawn at all: the setting on, a water sea (not lava, not frozen). */
export const wetShoresActive = (setting: number, lava: boolean, frozen: boolean): boolean => setting > 0.5 && !lava && !frozen

// Light through thin things --------------------------------------------------------------------

/** How far past its normal's turn a thin surface is still lit (the grass's own figure, vegBlend.ts TIP_WRAP). */
export const SUBSURFACE_WRAP = 0.6
/** The wrap's and the glow's strength, as multiples of the light times the surface's colour over pi. */
export const SUBSURFACE_WRAP_GAIN = 0.55, SUBSURFACE_GLOW_GAIN = 0.9
/** What the light takes on coming through: leaves warm it to gold-green, snow and ice cool it to pale cyan. */
export const LEAF_TINT: readonly [number, number, number] = [1.12, 1.0, 0.5]
export const SNOW_TINT: readonly [number, number, number] = [0.8, 0.97, 1.12]
/** How much of the look each surface takes: a canopy all of it, snow and sea ice a share. */
export const CANOPY_SHARE = 1, SNOW_SHARE = 0.45, ICE_SHARE = 0.55
/** Snow and ice glow only where the light skims the surface: gone once the surface faces this far from it (as a cosine). */
export const GRAZE_REACH = 0.25
/** A tree's vertex is foliage by how much greener than red it is: bark and char are 0, every leaf colour 1. */
export const CANOPY_GREEN = 24

/** A tree vertex's share of canopy from its colour (linear red and green). */
export const canopyWeight = (red: number, green: number): number => clamp01((green - red) * CANOPY_GREEN)

/**
 * What the look adds to one light's diffuse term, as a multiple of the light times the
 * surface's colour over pi, per channel. `weight` is the surface's share (0 none), `nDotL` the
 * cosine between its normal and the light, `lightBehind` how far the light is behind it from
 * the camera (0 to 1). `grazing` is snow and ice: the glow only near the light's skim.
 */
export function subsurfaceLight(weight: number, nDotL: number, lightBehind: number, tint: readonly [number, number, number], grazing: boolean, strength = 1): [number, number, number] {
  const w = clamp01(weight) * clamp01(strength)
  if (!(w > 0) || !Number.isFinite(nDotL + lightBehind)) return [0, 0, 0]
  const wrap = clamp01((nDotL + SUBSURFACE_WRAP) / (1 + SUBSURFACE_WRAP)) - clamp01(nDotL)
  const b = clamp01(lightBehind)
  const skim = grazing ? clamp01(nDotL / GRAZE_REACH + 1) : 1
  const glow = b * b * b * SUBSURFACE_GLOW_GAIN * skim
  return [w * (wrap * SUBSURFACE_WRAP_GAIN + glow * tint[0]), w * (wrap * SUBSURFACE_WRAP_GAIN + glow * tint[1]), w * (wrap * SUBSURFACE_WRAP_GAIN + glow * tint[2])]
}

// Shader nodes -----------------------------------------------------------------------------------

/** 1 while terrain.subsurfaceLook is on. */
export const subsurfaceU: N = (uniform(0) as N).setGroup(renderGroup).onRenderUpdate(() => (terrainSubsurfaceLook.value > 0.5 ? 1 : 0))
/** The setting for the wet band, before the world's own conditions (a material adds lava and frozen seas). */
export const wetShoresSetting = (): number => terrainWetShores.value

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DirectInput = any

/**
 * One light on a leaf that wears its crown's normal on both sides. Turned to the sky and seen against a low light,
 * the whole crown is one mirror at a grazing angle and goes white, so only this light's highlight is filtered. The
 * atlas and vertex shading keep the tips brighter than the dense core, even on baked trees.
 */
export function lightLeaf(physical: (input: DirectInput) => void, input: DirectInput, weight: N): void {
  const { lightDirection, reflectedLight } = input
  const highlight = vec3(0).toVar()
  physical({ ...input, reflectedLight: { ...reflectedLight, directSpecular: highlight } })
  const behind = lightDirection.dot(positionViewDirection).mul(-2).clamp()
  const backlit = behind.mul(weight.mul(2).clamp())
  const filtered = highlight.min(0.6).mul(diffuseColor.rgb).mul(vec3(3.3, 1.4, 0.2))
  reflectedLight.directSpecular.addAssign(mix(highlight, filtered, backlit))
}

/** The standard lighting with only that filter, for a plant that lets daylight through by a rule of its own. */
class LeafLighting extends THREE.PhysicalLightingModel {
  readonly hasPoolHeadlight = true
  constructor(private readonly weight: N) { super() }

  override direct(input: DirectInput, builder: THREE.NodeBuilder): void {
    lightLeaf((leaf) => super.direct(leaf, builder), input, this.weight)
  }

  override indirect(builder: THREE.NodeBuilder): void {
    super.indirect(builder)
    addPoolHeadlightDiffuse(builder)
  }
}

export function useLeafLighting(material: THREE.MeshStandardNodeMaterial, weight: N): void {
  material.setupLightingModel = () => new LeafLighting(weight)
  // As under three's own model a face turned from a light gets none of it: no shadow is looked up there (terminatorNodes.ts).
  ;(material as unknown as { __miraSubsurface?: { grazing: boolean; active: N } }).__miraSubsurface = { grazing: false, active: float(0) }
}

/** The standard lighting plus the look above. `weight` is the surface's share as a node. */
export class SubsurfaceLighting extends THREE.PhysicalLightingModel {
  /** Foliage (grazing = false) samples the shared phone headlight pool; terrain snow and sea ice (grazing = true) already have GroundPools. */
  readonly hasPoolHeadlight: boolean
  constructor(
    /** Null leaves the extra light out of the shader; a plain number (above 0, at most 1) is written in as it is. */
    private readonly weight: N | number | null,
    private readonly tint: readonly [number, number, number],
    private readonly grazing: boolean,
    /** Or a normal for the lights' own highlights alone. */
    private readonly highlights?: 'needles' | (() => N),
    /** Optional sunlit microfacet snow glint reflectance added to directional-sun directSpecular (#1473). */
    private readonly sunGlint: N | null = null,
  ) {
    super()
    this.hasPoolHeadlight = !grazing
  }

  private facet: N
  /** Outside every light's own scope, so all of them share one tilted normal. */
  override start(builder: THREE.NodeBuilder): void {
    if (this.highlights && this.highlights !== 'needles') this.facet = this.highlights().toVar()
    super.start(builder)
  }

  override direct(input: DirectInput, builder: THREE.NodeBuilder): void {
    const { lightDirection, lightColor, reflectedLight } = input
    if (this.highlights === 'needles') {
      lightLeaf((leaf) => super.direct(leaf, builder), input, this.weight)
    } else if (this.highlights) {
      // The standard highlight is dropped before it reaches the shader; the shading and the sky's mirror image keep the plain normal.
      super.direct({ ...input, reflectedLight: { ...reflectedLight, directSpecular: { addAssign() {} } } }, builder)
      const facet = this.facet
      reflectedLight.directSpecular.addAssign(facet.dot(lightDirection).clamp().mul(lightColor)
        .mul(BRDF_GGX({ lightDirection, f0: specularColorBlended, f90: specularF90, roughness, normalView: facet } as N))
        .mul((this as N).multiScatteringCompensation))
    } else {
      super.direct(input, builder)
    }
    if (this.sunGlint && input.lightNode?.light?.isDirectionalLight) {
      // Compare shadowed sun against unshadowed key so crystals never flash under vehicle,
      // tree, mountain, or cloud shadows (same zero-binding visibility ratio as IceLighting).
      const key = input.lightNode.baseColorNode ?? input.lightNode.colorNode
      const visible = smoothstep(0.4, 0.85, lightColor.g.div(key.g.max(0.001)))
      const incidence = dot(normalView, lightDirection).max(0)
      reflectedLight.directSpecular.addAssign(lightColor.mul(this.sunGlint).mul(visible).mul(incidence))
    }
    const weight = this.weight, tint = this.tint, grazing = this.grazing
    if (!weight) return
    const extra = Fn(() => {
      const out = vec3(0).toVar()
      // One uniform skips all of it while the preview is off: nothing is added to the light.
      If(subsurfaceU.greaterThan(0.5), () => {
        const fixed = typeof weight === 'number', w = fixed ? float(weight) : weight.clamp().toVar()
        const lit = lightColor.r.add(lightColor.g).add(lightColor.b).greaterThan(1e-5)
        If(fixed ? lit : w.greaterThan(0.001).and(lit), () => {
          const nl = normalView.dot(lightDirection).toVar()
          const wrap = nl.add(SUBSURFACE_WRAP).mul(1 / (1 + SUBSURFACE_WRAP)).clamp().sub(nl.clamp())
          const behind = lightDirection.dot(positionViewDirection).negate().clamp().toVar()
          const through = behind.mul(behind).mul(behind).mul(grazing ? nl.mul(1 / GRAZE_REACH).add(1).clamp() : float(1))
          out.assign(lightColor.mul(diffuseColor.rgb).mul(w)
            .mul(vec3(wrap.mul(SUBSURFACE_WRAP_GAIN / Math.PI)).add(vec3(tint[0], tint[1], tint[2]).mul(through.mul(SUBSURFACE_GLOW_GAIN / Math.PI)))))
        })
      })
      return out
    })()
    reflectedLight.directDiffuse.addAssign(extra)
  }

  override indirect(builder: THREE.NodeBuilder): void {
    super.indirect(builder)
    if (!this.grazing) addPoolHeadlightDiffuse(builder)
  }
}

/** Give a material the lighting above. Call before its first build. */
export function useSubsurfaceLighting(material: THREE.MeshStandardNodeMaterial, weight: N | number, tint: readonly [number, number, number], grazing: boolean, highlights?: 'needles' | (() => N), sunGlint: N | null = null): void {
  material.setupLightingModel = () => new SubsurfaceLighting(weight, tint, grazing, highlights, sunGlint)
  ;(material as unknown as { __miraSubsurface?: { grazing: boolean; active: N } }).__miraSubsurface = { grazing, active: subsurfaceU }
}
