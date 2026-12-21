/**
 * Single shared TSL vegetation material for live Glacial flora (#802).
 *
 * Drives both Frost-Crowned Bristlecones and Crystalline Ice-Lotuses across Hero and Mid LODs
 * from one runtime-painted 1024x1024 procedural atlas, with:
 *   - Subsurface foliage translucency, epicuticular frost-wax grazing sheen, and sapphire-alabaster
 *     crystalline translucency + cyan-gold rim shimmer.
 *   - Screen-door dithered mesh-to-impostor handover matched to coniferImpostor.ts, plus near-camera
 *     foliage dissolve so driving through non-collider bristlecone stands stays clear.
 *   - Single-applied instanceColor (#728: vertexColors + map without manual instanceColor multiply).
 *   - Full #743 unified distance fog / #771 air volume compatibility and zero extra texture bindings.
 */
import * as THREE from 'three/webgpu'
import {
  attribute,
  bumpMap,
  cameraPosition,
  cross,
  dFdx,
  dFdy,
  diffuseColor,
  float,
  length,
  mix,
  normalView,
  normalViewGeometry,
  normalWorld,
  normalize,
  positionView,
  positionViewDirection,
  positionWorld,
  smoothstep,
  texture,
  uniform,
  uv,
  vec3,
} from 'three/tsl'
import type { Node } from 'three/webgpu'
import { LEAF_TINT, SubsurfaceLighting, subsurfaceU } from '../surfaceLook'
import { ditherThreshold } from '../conifers/coniferImpostor'
import { GLACIAL_ALPHA_CUTOFF } from './glacialAtlasPaint'

export const GLACIAL_FADE = {
  near: uniform(1e9),
  band: uniform(20),
  eye: uniform(new THREE.Vector3()),
  shadowFar: uniform(1e9),
  shadowBand: uniform(14),
  dusk: uniform(0.25),
}

class GlacialBotanicalLighting extends SubsurfaceLighting {
  constructor(
    private readonly leafWeight: Node<'float'>,
    private readonly waxWeight: Node<'float'>,
    private readonly crystalWeight: Node<'float'>,
    private readonly waxTint: Node<'vec3'>,
    private readonly bounceTint: Node<'vec3'>,
  ) {
    super(leafWeight, LEAF_TINT, false)
  }

  override direct(
    input: Parameters<SubsurfaceLighting['direct']>[0],
    builder: THREE.NodeBuilder,
  ): void {
    super.direct(input, builder)
    const { lightDirection, lightColor, reflectedLight } = input as unknown as {
      lightDirection: Node<'vec3'>
      lightColor: Node<'vec3'>
      reflectedLight: { directDiffuse: Node<'vec3'> }
    }
    const nl = normalView.dot(lightDirection).clamp()
    const viewDot = normalView.dot(positionViewDirection).abs().clamp()
    const fresnel = float(1).sub(viewDot).clamp()
    const fresnel3 = fresnel.mul(fresnel).mul(fresnel)

    const waxSheen = this.waxWeight.mul(fresnel3).mul(nl.mul(0.75).add(0.25)).mul(0.55)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(reflectedLight.directDiffuse as any).addAssign((lightColor as any).mul(this.waxTint).mul(waxSheen))

    const back = lightDirection.dot(positionViewDirection).negate().clamp()
    const backPow = back.mul(back).mul(0.42).add(fresnel3.mul(0.55))
    const iridescence = mix(vec3(0.32, 0.74, 1.0), vec3(1.0, 0.9, 0.55), fresnel.mul(0.7).add(nl.mul(0.3)))
    const crystalLift = this.crystalWeight.mul(backPow).mul(0.36)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(reflectedLight.directDiffuse as any).addAssign((lightColor as any).mul(iridescence).mul(crystalLift))
  }

  override indirect(builder: THREE.NodeBuilder): void {
    super.indirect(builder)
    const { irradiance, reflectedLight } = (builder as unknown as {
      context: { irradiance: Node<'vec3'>; reflectedLight: { indirectDiffuse: Node<'vec3'> } }
    }).context
    const leaf = this.leafWeight.clamp()
    const down = float(0.5).sub(normalWorld.y.mul(0.5))
    const lift = vec3(0.16).add(this.bounceTint.mul(down.mul(0.34)))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(reflectedLight.indirectDiffuse as any).addAssign((irradiance as any).mul(diffuseColor.rgb).mul(lift).mul(leaf))

    const viewDot = normalView.dot(positionViewDirection).abs().clamp()
    const rim = float(1).sub(viewDot).clamp()
    const rim2 = rim.mul(rim)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(reflectedLight.indirectDiffuse as any).addAssign((irradiance as any).mul(this.waxTint).mul(this.waxWeight).mul(rim2).mul(0.34))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(reflectedLight.indirectDiffuse as any).addAssign(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (irradiance as any).mul(diffuseColor.rgb).mul(vec3(0.45, 0.85, 1.1)).mul(this.crystalWeight).mul(rim2.mul(0.32).add(0.08)),
    )
  }
}

export interface GlacialMaterialOptions {
  /** Bark relief bump strength; 0 skips extra bump taps on mobile. */
  relief?: number
  /** Dissolve smoothly into far impostors beyond GLACIAL_FADE.near. */
  fade?: boolean
}

export function createGlacialFloraMaterial(
  atlas: THREE.Texture,
  options: GlacialMaterialOptions = {},
): THREE.MeshStandardNodeMaterial {
  const { relief = 2.8, fade = true } = options
  const cWax = new THREE.Color(0xd2eefc)
  const cGlow = new THREE.Color(0x88f0ff)
  const cBounce = new THREE.Color(0xa6cee4)
  const waxTint = vec3(cWax.r, cWax.g, cWax.b)
  const glowTint = vec3(cGlow.r, cGlow.g, cGlow.b)
  const bounceTint = vec3(cBounce.r, cBounce.g, cBounce.b)

  const material = new THREE.MeshStandardNodeMaterial({
    vertexColors: true,
    roughness: 0.78,
    metalness: 0.02,
    side: THREE.DoubleSide,
    map: atlas,
    alphaTest: GLACIAL_ALPHA_CUTOFF,
  })
  material.name = 'Glacial Flora Material (#802)'
  material.alphaToCoverage = true

  const leafAttr = attribute('leaf', 'float')
  const fxAttr = attribute('fx', 'vec4')
  const waxW = fxAttr.x
  const glowW = fxAttr.y
  const crystalW = fxAttr.z
  const roughOff = fxAttr.w

  material.roughnessNode = float(0.76).add(roughOff).clamp(0.14, 0.96)
  material.metalnessNode = crystalW.mul(0.08).add(roughOff.lessThan(-0.35).select(float(0.12), float(0.02)))

  if (relief > 0) {
    const texRelief = bumpMap(texture(atlas, uv()).g, float(relief), normalViewGeometry)
    const smoothSurface = leafAttr.greaterThan(0.85).or(crystalW.greaterThan(0.45))
    material.normalNode = smoothSurface.select(normalViewGeometry, texRelief)
  } else {
    material.normalNode = normalViewGeometry
  }

  // Edge-on fade only on dense bristlecone needle spray cards (leaf >= 0.91) + gentle windshield dissolve
  const face = normalize(cross(dFdx(positionView), dFdy(positionView)))
  const facing = face.dot(normalize(positionView)).abs()
  const isSprayCard = leafAttr.greaterThan(0.91).select(float(1), float(0))
  const isShell = leafAttr.greaterThan(0.91).and(leafAttr.lessThan(0.97)).select(float(1), float(0))
  const edge = smoothstep(0.03, 0.14, facing).mul(mix(float(1), smoothstep(0.22, 0.48, facing), isShell))
  const nearCam = smoothstep(0.9, 2.3, positionView.length())
  const keepNear = nearCam.greaterThanEqual(ditherThreshold()).select(float(1), float(0))
  const baseCoverage = texture(atlas, uv()).bias(float(0.35)).a.mul(mix(float(1), edge.mul(keepNear), isSprayCard))

  if (fade) {
    const dist = length(positionWorld.sub(cameraPosition))
    const toImpostor = dist.sub(GLACIAL_FADE.near).div(GLACIAL_FADE.band).clamp()
    material.opacityNode = toImpostor.greaterThan(ditherThreshold()).select(float(0), baseCoverage)
    const fromEye = length(positionWorld.sub(GLACIAL_FADE.eye))
    const shadowOut = fromEye.sub(GLACIAL_FADE.shadowFar.sub(GLACIAL_FADE.shadowBand)).div(GLACIAL_FADE.shadowBand).clamp()
    material.maskShadowNode = shadowOut.lessThanEqual(ditherThreshold())
  } else {
    material.opacityNode = baseCoverage
  }

  // Self-tinted crystalline radiance: gentle sapphire-cyan-gold heart glow and rim shimmer
  const viewDot = normalView.dot(positionViewDirection).abs().clamp()
  const crystalRim = float(1).sub(viewDot).clamp()
  const duskBoost = float(0.48).add(GLACIAL_FADE.dusk.mul(1.05))
  const tintedGlow = mix(diffuseColor.rgb, glowTint, float(0.28))
  const baseGlow = tintedGlow.mul(glowW).mul(duskBoost)
  const crystalShimmer = mix(vec3(0.22, 0.65, 1.0), vec3(0.92, 0.96, 0.72), crystalRim)
    .mul(crystalW)
    .mul(crystalRim.mul(crystalRim).mul(crystalRim).mul(0.26).add(0.02))
  material.emissiveNode = baseGlow.add(crystalShimmer)

  material.setupLightingModel = () =>
    new GlacialBotanicalLighting(leafAttr, waxW, crystalW, waxTint, bounceTint)
  ;(material as unknown as { __miraSubsurface?: { grazing: boolean; active: unknown } }).__miraSubsurface = {
    grazing: false,
    active: subsurfaceU,
  }

  return material
}
