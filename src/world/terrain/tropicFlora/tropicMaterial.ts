/**
 * Shared WebGPU TSL botanical materials for live Tropic (`archipelago`) worlds (#802).
 *
 * Strictly honors all Mira rendering invariants:
 *  - #772 texture budget: samples ONLY 1 DataTexture (the single 1024x1024 Tropic atlas).
 *  - #775 nested TSL loops: zero Loop() constructs.
 *  - #728 single-applied instanceColor: never multiplies instanceColor manually in colorNode.
 *  - #736 water sort order: opaque alpha-tested pass (`transparent: false`), writes depth cleanly.
 *  - #743 unified distance fog: participates automatically in scene `weatherFog` (`materialAir`),
 *    with `leanFog = 'fx'` on mobile.
 *  - Planetary curvature (`applyCurve(..., 'instance')`), `usePlantIrradiance`, and `stationaryHistory`.
 *  - Matched screen-door dither fade into hemi-octahedral impostors (`ditherThreshold`).
 */
import * as THREE from 'three/webgpu'
import {
  Fn,
  attribute,
  bumpMap,
  cameraPosition,
  cos,
  diffuseColor,
  float,
  length,
  mix,
  modelWorldMatrix,
  normalView,
  normalViewGeometry,
  normalWorld,
  positionLocal,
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
import { applyCurve } from '../../curve'
import { stationaryHistory } from '../chainSlots'
import { ditherThreshold } from '../conifers/coniferImpostor'
import { SubsurfaceLighting, subsurfaceU } from '../surfaceLook'
import { usePlantIrradiance } from '../vegBlend'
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

const makeFloatUniform = (v: number) => uniform(v)
export type TropicFloatUniform = ReturnType<typeof makeFloatUniform>

/** Shared uniforms driven per-frame by `TropicFlora` (mirrors `CONIFER_FADE`). */
export const TROPIC_UNIFORMS = {
  time: makeFloatUniform(0),
  windStrength: makeFloatUniform(1.0),
  /** Distance where land tree meshes dissolve into baked hemi-octahedral impostors. */
  near: makeFloatUniform(1e9),
  band: makeFloatUniform(20),
  /** Camera position + shadow dissolve reach so shadows thin out smoothly. */
  eye: uniform(new THREE.Vector3()),
  shadowFar: makeFloatUniform(1e9),
  shadowBand: makeFloatUniform(14),
  /** Distance where floating lagoon flora dissolves cleanly out. */
  lagoonFar: makeFloatUniform(240),
  lagoonBand: makeFloatUniform(28),
}

const TROPIC_BOUNCE = vec3(1.0, 0.88, 0.56)
const TROPIC_SSS_TINT: readonly [number, number, number] = [1.18, 1.05, 0.44]

class TropicBotanicalLighting extends SubsurfaceLighting {
  constructor(private readonly leafWeight: Node<'float'>, private readonly sheenStrength: number) {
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
  }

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
    ;(reflectedLight.indirectDiffuse as any).addAssign((irradiance as any).mul(diffuseColor.rgb).mul(lift).mul(leaf))
  }
}

/**
 * Single shared TSL material for Tropic land canopy (Giant Tree Ferns + Cretaceous Palms),
 * spanning both Hero and Mid instanced LODs with matched screen-door impostor handover.
 */
export function createTropicLandMaterial(
  atlas: THREE.Texture,
  mobile: boolean,
): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial({
    vertexColors: true,
    roughness: 0.56,
    metalness: 0.0,
    side: THREE.DoubleSide,
    map: atlas,
    alphaTest: TROPIC_ALPHA_CUTOFF,
  })
  material.name = 'Tropic canopy flora'
  material.alphaToCoverage = true
  if (mobile) material.userData.leanFog = 'fx'

  const leaf = attribute('leaf', 'float')
  const t = TROPIC_UNIFORMS.time
  const wind = TROPIC_UNIFORMS.windStrength

  // Bark bump relief on desktop trunks (omitted on phones to save 3 texture reads, mirroring coniferMaterial.ts)
  if (!mobile) {
    const barkBump = bumpMap(texture(atlas, uv()).g, float(3.4), normalViewGeometry)
    material.normalNode = leaf.greaterThan(0.35).select(normalViewGeometry, barkBump)
  } else {
    material.normalNode = normalViewGeometry
  }

  // Gentle trade-wind sway derived analytically from height, radial frond reach, and `leaf`
  // (zero extra vertex buffers: keeps InstancedMesh strictly at 7 buffers <= WebGPU limit of 8!)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  material.positionNode = Fn((_: unknown[], builder: any) => {
    const p = positionLocal.toVar()
    const wp = modelWorldMatrix.mul(vec4(p, 1.0)).xyz
    const hWeight = smoothstep(0.5, 6.2, p.y)
    const frondReach = smoothstep(0.25, 3.6, p.xz.length())
    const sway = hWeight.mul(mix(float(0.16), float(0.28).add(frondReach.mul(0.85)), leaf))
    const phase = wp.x.mul(0.23).add(wp.z.mul(0.19)).add(wp.y.mul(0.32))
    const gustX = sin(t.mul(1.35).add(phase)).mul(0.1).add(sin(t.mul(2.6).add(phase.mul(1.6))).mul(0.03))
    const gustZ = cos(t.mul(1.12).add(phase.mul(1.15))).mul(0.07)
    const amp = sway.mul(wind)
    p.x.addAssign(gustX.mul(amp))
    p.z.addAssign(gustZ.mul(amp))
    p.y.addAssign(sin(t.mul(1.95).add(phase)).mul(0.024).mul(amp))
    // Keep TAA motion vectors aligned with the displaced vertex (matches chainSlots.ts & landParting.ts)
    if (builder.needsPreviousData()) positionPrevious.addAssign(p.sub(positionLocal))
    return p
  })()

  // Matched screen-door dither dissolve into baked hemi-octahedral impostors
  const coverage = texture(atlas, uv()).bias(float(0.1)).a
  const dist = length(positionWorld.sub(cameraPosition))
  const toImpostor = dist.sub(TROPIC_UNIFORMS.near).div(TROPIC_UNIFORMS.band).clamp()
  material.opacityNode = toImpostor.greaterThan(ditherThreshold()).select(float(0), coverage)

  const fromEye = length(positionWorld.sub(TROPIC_UNIFORMS.eye))
  const shadowOut = fromEye
    .sub(TROPIC_UNIFORMS.shadowFar.sub(TROPIC_UNIFORMS.shadowBand))
    .div(TROPIC_UNIFORMS.shadowBand)
    .clamp()
  material.maskShadowNode = shadowOut.lessThanEqual(ditherThreshold())

  material.setupLightingModel = () => new TropicBotanicalLighting(leaf, 0.09)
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
 * Single shared TSL material for Tropic floating lagoon flora (Victoria Lily Pads, Natural Lotus,
 * Oversized Fantasy Lotus). Shares the same 1024x1024 Tropic atlas texture.
 */
export function createTropicLagoonMaterial(
  atlas: THREE.Texture,
  mobile: boolean,
): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial({
    vertexColors: true,
    roughness: 0.32,
    metalness: 0.0,
    side: THREE.DoubleSide,
    map: atlas,
    alphaTest: TROPIC_ALPHA_CUTOFF,
  })
  material.name = 'Tropic lagoon flora'
  material.alphaToCoverage = true
  if (mobile) material.userData.leanFog = 'fx'

  const botanics = attribute('botanics', 'vec3')
  const leaf = botanics.x
  const sway = botanics.y
  const glow = botanics.z
  const t = TROPIC_UNIFORMS.time

  // Gentle sheltered-lagoon wave bobbing & breathing float
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  material.positionNode = Fn((_: unknown[], builder: any) => {
    const p = positionLocal.toVar()
    const wp = modelWorldMatrix.mul(vec4(p, 1.0)).xyz
    const bob = sin(t.mul(1.25).add(wp.x.mul(0.42)).add(wp.z.mul(0.36))).mul(0.022).mul(sway)
    const rock = cos(t.mul(1.05).add(wp.x.mul(0.52))).mul(0.014).mul(sway)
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
  material.opacityNode = farFade.greaterThan(ditherThreshold()).select(float(0), coverage)

  // Warm golden heart radiance on lotus receptacles & stamens
  material.emissiveNode = Fn(() => {
    const tex = texture(atlas, uv()).rgb
    const pulse = float(0.88).add(sin(t.mul(1.2).add(positionWorld.x.mul(0.35))).mul(0.12))
    return tex.mul(vec3(1.0, 0.84, 0.38)).mul(glow).mul(0.24).mul(pulse)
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
