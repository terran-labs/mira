import { drawnWaterLift } from '../../water/drawnWaterLift'
import * as THREE from 'three/webgpu'
import {
  Fn,
  attribute,
  bumpMap,
  cameraPosition,
  cos,
  diffuseColor,
  faceDirection,
  float,
  length,
  mix,
  modelWorldMatrix,
  normalView,
  normalViewGeometry,
  normalWorld,
  positionLocal,
  positionGeometry,
  positionPrevious,
  positionViewDirection,
  positionWorld,
  sin,
  smoothstep,
  texture,
  uniform,
  uv,
  vec3,
  vec4,
} from 'three/tsl'
import type { Node } from 'three/webgpu'
import { ARCHIPELAGO_LOOK } from '../../../../shared/water/surfBreaks'
import { applyCurve } from '../../curve'
import { lodDitherKeep } from '../../lod/lodFadeNode'
import { BARK_FADE, BarkMaterial, barkForm, fillBarkToGround, lightBarkAtNight, plantIndirectSpecular } from '../barkGround'
import { landChainPosition, stationaryHistory } from '../chainSlots'
import { ditherThreshold } from '../../lod/ditherThreshold'
import { qualityBudget } from '../../../core/quality'
import { PlantShadowReach, plantShadowMask } from '../plantShadows'
import { SubsurfaceLighting, subsurfaceU } from '../surfaceLook'
import { rootInGround, usePlantIrradiance } from '../vegBlend'
import {
  TROPIC_ALPHA_CUTOFF,
  TROPIC_ATLAS_H,
  TROPIC_ATLAS_W,
  paintTropicAtlasLevels,
  tropicAtlasByteSize,
  type TropicAtlasLevels,
} from './tropicAtlasPaint'

export interface TropicAtlasHandle {
  texture: THREE.DataTexture
  levels: TropicAtlasLevels
  paintMs: number
  bytes: number
}

export function createTropicAtlasTexture(res = 1): TropicAtlasHandle {
  const t0 = performance.now()
  const levels = paintTropicAtlasLevels(res)
  const paintMs = performance.now() - t0
  const tex = new THREE.DataTexture(levels[0].data, TROPIC_ATLAS_W * res, TROPIC_ATLAS_H * res, THREE.RGBAFormat)
  tex.name = 'Tropic botanical atlas'
  tex.colorSpace = THREE.SRGBColorSpace
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.generateMipmaps = false
  tex.anisotropy = 4
  tex.mipmaps = levels as unknown as THREE.DataTexture['mipmaps']
  tex.needsUpdate = true
  return { texture: tex, levels, paintMs, bytes: tropicAtlasByteSize(levels) }
}

/** Metres a floating leaf stands clear of the water under it: the sea's mesh runs straight between its vertices. */
const FREEBOARD = 0.02

const makeFloatUniform = (v: number) => uniform(v)
export type TropicFloatUniform = ReturnType<typeof makeFloatUniform>

/** Shared uniforms driven per-frame by `TropicFlora` (mirrors `CONIFER_FADE`). */
export const TROPIC_UNIFORMS = {
  time: makeFloatUniform(0),
  dusk: makeFloatUniform(0),
  /** Outer edge of the canopy draw range. */
  near: makeFloatUniform(1e9),
  band: makeFloatUniform(20),
  /** Distance where floating lagoon flora dissolves cleanly out. */
  lagoonFar: makeFloatUniform(240),
  lagoonBand: makeFloatUniform(28),
}

/** Whole to 67 m at High and 76 m from Cinematic, as the drawn trees' shadows were. */
export const TROPIC_SHADOWS = new PlantShadowReach(() => 90 * qualityBudget().detail - 14)

/** Grass throws less of the night's light back up at a trunk than snow or sand does. */
const GRASS_BOUNCE = 0.6
/** The same for a leaf seen from its unlit side at night: a crown over the driver was a black lid. Its colour stays its own. */
const LEAF_BOUNCE = 0.85
const TROPIC_BOUNCE = vec3(1.0, 0.88, 0.56)
/**
 * The turf's colour as a Sunscroll's trunk has to be painted to look like it. In the ground's own paint it stood lime
 * green on its hill for two metres above its foot (#1067). A Cathedral Fig keeps the ground's own: its roots spread in
 * the shade of its crown, where the turf shows less blue, and in this colour they were teal.
 */
const TURF_ON_PALM = new THREE.Color(0.22, 0.385, 0.135)
const TROPIC_SSS_TINT: readonly [number, number, number] = [1.18, 1.05, 0.44]

class TropicBotanicalLighting extends SubsurfaceLighting {
  constructor(
    private readonly leafWeight: Node<'float'>,
    private readonly sheenStrength: number,
    /** Bark's share of the night (barkGround.ts), on a plant that has any. */
    private readonly barkNight?: Node<'float'>,
  ) {
    super(leafWeight, TROPIC_SSS_TINT, false)
  }

  override direct(input: Parameters<SubsurfaceLighting['direct']>[0], builder: THREE.NodeBuilder): void {
    super.direct(input, builder)
    const { lightDirection, lightColor, reflectedLight } = input as unknown as {
      lightDirection: Node<'vec3'>
      lightColor: Node<'vec3'>
      reflectedLight: { directDiffuse: Node<'vec3'> }
    }
    const leaf = this.leafWeight.clamp()
    const nl = normalView.dot(lightDirection).clamp()
    const rim = float(1).sub(normalView.dot(positionViewDirection).abs()).clamp()
    const rim3 = rim.mul(rim).mul(rim)
    ;(reflectedLight.directDiffuse as any).addAssign(
      (lightColor as any).mul(leaf.mul(nl.add(0.25)).mul(rim3).mul(this.sheenStrength)),
    )
    if (this.barkNight) lightBarkAtNight(input, this.barkNight, builder)
  }

  override indirectSpecular(builder: THREE.NodeBuilder): void { plantIndirectSpecular(this, builder) }

  override indirect(builder: THREE.NodeBuilder): void {
    super.indirect(builder)
    const { irradiance, reflectedLight } = (
      builder as unknown as {
        context: { irradiance: Node<'vec3'>; reflectedLight: { indirectDiffuse: Node<'vec3'> } }
      }
    ).context
    const leaf = this.leafWeight.clamp()
    const down = float(0.5).sub(normalWorld.y.mul(0.5))
    const lift = vec3(0.18).add(TROPIC_BOUNCE.mul(down.mul(0.32)))
    ;(reflectedLight.indirectDiffuse as any).addAssign(
      (irradiance as any).mul(diffuseColor.rgb).mul(lift).mul(leaf),
    )
    if (this.barkNight) fillBarkToGround(builder, leaf.oneMinus(), barkForm)
  }
}

/**
 * Land canopy material for Sunscroll and Cathedral Fig,
 * shared by all three tiers.
 */
export function createTropicLandMaterial(atlas: THREE.Texture, mobile: boolean): THREE.MeshStandardNodeMaterial {
  const material = new BarkMaterial({
    vertexColors: true,
    roughness: 0.56,
    metalness: 0.0,
    side: THREE.DoubleSide,
    map: atlas,
    alphaTest: TROPIC_ALPHA_CUTOFF,
  })
  material.name = 'Tropic canopy flora'
  material.userData.foliage = true
  material.alphaToCoverage = true
  if (mobile) material.userData.leanFog = 'fx'

  const botanics = attribute('botanics', 'vec2')
  // The same two as a pixel reads them, and how far the tree is through a change of level.
  const seen = material.sharedInput(vec3(botanics, attribute('lodFade', 'float')))
  const leaf = seen.x.max(0)
  const wood = float(1).sub(leaf)
  const leafAt = botanics.x.max(0), woodAt = float(1).sub(leafAt)
  // Its ground is grass: moss at the foot, and brown wood above. A fig's trunk is short and wide, and its mesh ends the moss sooner.
  material.bark(woodAt, ARCHIPELAGO_LOOK, TROPIC_UNIFORMS.dusk, { upright: wood, top: 0.15, fade: botanics.x.min(0).add(BARK_FADE), standing: { soil: TURF_ON_PALM, ragged: 5, on: seen.x.add(1).clamp(0, 1) } })
  material.emissiveNode = diffuseColor.rgb.mul(seen.y).mul(TROPIC_UNIFORMS.dusk.mul(0.9).add(0.2))
  const t = TROPIC_UNIFORMS.time

  // The far fig's limbs and roots are flat strips, seen from either side. Bark turns its normal to
  // the viewer, or a strip seen from its back is lit from its far side and takes the haze meant for
  // surfaces facing the sun: the pale far bark of #1013 again (#1015).
  const barkNormal = normalViewGeometry.mul(faceDirection)
  // Bark bump relief on desktop trunks (omitted on phones to save 3 texture reads, mirroring coniferMaterial.ts)
  if (!mobile) {
    const barkBump = bumpMap(texture(atlas, uv()).g, float(3.4), barkNormal)
    material.normalNode = leaf.greaterThan(0.35).select(normalViewGeometry, barkBump)
  } else {
    material.normalNode = leaf.greaterThan(0.35).select(normalViewGeometry, barkNormal)
  }

  const frondTip = leafAt.mul(smoothstep(2.0, 6.0, positionGeometry.xz.length()))
  const bowed = landChainPosition(frondTip)
  // Gentle trade-wind sway derived analytically from height, radial frond reach, and `leaf`
  // (zero extra vertex buffers: keeps InstancedMesh strictly at 7 buffers <= WebGPU limit of 8!)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  material.positionNode = Fn((_: unknown[], builder: any) => {
    const p = bowed.toVar()
    const wp = modelWorldMatrix.mul(vec4(p, 1.0)).xyz
    const hWeight = smoothstep(0.5, 6.2, positionGeometry.y)
    const frondReach = smoothstep(0.25, 3.6, positionGeometry.xz.length())
    const sway = hWeight.mul(mix(float(0.16), float(0.28).add(frondReach.mul(0.85)), leafAt))
    const phase = wp.x.mul(0.23).add(wp.z.mul(0.19)).add(wp.y.mul(0.32))
    const gustX = sin(t.mul(1.35).add(phase))
      .mul(0.1)
      .add(sin(t.mul(2.6).add(phase.mul(1.6))).mul(0.03))
    const gustZ = cos(t.mul(1.12).add(phase.mul(1.15))).mul(0.07)
    const amp = sway
    p.x.addAssign(gustX.mul(amp))
    p.z.addAssign(gustZ.mul(amp))
    p.y.addAssign(sin(t.mul(1.95).add(phase)).mul(0.024).mul(amp))
    // Keep TAA motion vectors aligned with the displaced vertex (matches chainSlots.ts & landParting.ts)
    if (builder.needsPreviousData()) positionPrevious.addAssign(p.sub(bowed))
    return p
  })()

  // Dissolve the outermost fronds into the air
  const coverage = texture(atlas, uv()).bias(float(0.1)).a
  const dist = length(positionWorld.sub(cameraPosition))
  const fade = dist.sub(TROPIC_UNIFORMS.near).div(TROPIC_UNIFORMS.band).clamp()
  // A tree changing level is drawn at both levels for the fade, each pixel kept by one (#1015).
  // Both scatters drop pixels outright. The leaf's cutout is read above, outside both: read inside
  // a per-pixel choice, it loses pixels that should stay (#1158).
  material.maskNode = fade.lessThanEqual(ditherThreshold()).and(lodDitherKeep(seen.z))
  material.opacityNode = coverage

  material.maskShadowNode = plantShadowMask(TROPIC_SHADOWS)

  rootInGround(material, { layers: { shore: true }, wood: woodAt })
  material.setupLightingModel = () => new TropicBotanicalLighting(leaf, 0.09, TROPIC_UNIFORMS.dusk.mul(mix(float(LEAF_BOUNCE), float(GRASS_BOUNCE), wood)))
  ;(material as unknown as { __miraSubsurface?: { grazing: boolean; active: unknown } }).__miraSubsurface = {
    grazing: false,
    active: subsurfaceU,
  }
  usePlantIrradiance(material)
  Object.assign(material, { stationaryPositionHistory: stationaryHistory() })
  applyCurve(material, 'instance')
  return material
}

/**
 * Single shared TSL material for Tropic floating lagoon flora (Tidewheel and Moonfire). Shares the same 1024x1024 Tropic atlas texture.
 */
export function createTropicLagoonMaterial(atlas: THREE.Texture, mobile: boolean): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial({
    vertexColors: true,
    roughness: 0.32,
    metalness: 0.0,
    side: THREE.DoubleSide,
    map: atlas,
    alphaTest: TROPIC_ALPHA_CUTOFF,
  })
  material.name = 'Tropic lagoon flora'
  material.userData.foliage = true
  material.alphaToCoverage = true
  if (mobile) material.userData.leanFog = 'fx'

  const botanics = attribute('botanics', 'vec2')
  const leaf = botanics.x
  const glow = botanics.y
  const t = TROPIC_UNIFORMS.time

  // Every point of a leaf rides the water drawn under it, wakes and chop included, so none closes over it (#1011).
  // Over that, a gentle breathing float: never lower than the water.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  material.positionNode = Fn((_: unknown[], builder: any) => {
    const p = positionLocal.toVar()
    const wp = modelWorldMatrix.mul(vec4(p, 1.0)).xyz
    const bob = sin(t.mul(1.25).add(wp.x.mul(0.42)).add(wp.z.mul(0.36))).mul(0.009).add(FREEBOARD).add(drawnWaterLift(wp.xz))
    const rock = cos(t.mul(1.05).add(wp.x.mul(0.52))).mul(0.014)
    p.y.addAssign(bob)
    p.x.addAssign(rock)
    if (builder.needsPreviousData()) positionPrevious.addAssign(p.sub(positionLocal))
    return p
  })()

  // Smooth distance dither fade-out at far lagoon reach
  const coverage = texture(atlas, uv()).bias(float(0.08)).a
  const dist = length(positionWorld.sub(cameraPosition))
  const farFade = dist
    .sub(TROPIC_UNIFORMS.lagoonFar.sub(TROPIC_UNIFORMS.lagoonBand))
    .div(TROPIC_UNIFORMS.lagoonBand)
    .clamp()
  material.maskNode = farFade.lessThanEqual(ditherThreshold()).and(lodDitherKeep(attribute('lodFade', 'float')))
  material.opacityNode = coverage

  // Warm golden heart radiance on lotus receptacles & stamens
  material.emissiveNode = Fn(() => {
    // Three has already applied the atlas and instance tint to diffuseColor.
    const pulse = float(0.88).add(sin(t.mul(1.2).add(positionWorld.x.mul(0.35))).mul(0.12))
    return diffuseColor.rgb.mul(glow).mul(TROPIC_UNIFORMS.dusk.mul(4).add(0.21)).mul(pulse)
  })()

  material.setupLightingModel = () => new TropicBotanicalLighting(leaf, 0.11)
  ;(material as unknown as { __miraSubsurface?: { grazing: boolean; active: unknown } }).__miraSubsurface = {
    grazing: false,
    active: subsurfaceU,
  }
  usePlantIrradiance(material)
  Object.assign(material, { stationaryPositionHistory: stationaryHistory() })
  applyCurve(material, 'instance')
  return material
}
