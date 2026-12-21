/**
 * Shared interleaved mesh builder and TSL botanical material for Mira's live biome flora engine (#802).
 *
 * Key hardware & rendering invariants:
 *  - Interleaves all 6 per-vertex attributes (position, normal, color, uv, leaf, fx) into ONE
 *    `THREE.InterleavedBuffer` (stride 16 floats) so an `InstancedMesh` binds strictly <= 3 vertex
 *    buffers (well within WebGPU's 8-buffer hardware limit, even with TAAU motion history).
 *  - Full attribute compatibility with `bakeImpostors()` in `coniferImpostor.ts` (`position`,
 *    `normal`, `color`, `uv`, `leaf`) so every species bakes directly into Mira's hemi-octahedral
 *    far-impostor pipeline.
 *  - Single-applied `instanceColor` (#728): relies strictly on Three's standard `vertexColors: true`
 *    + `InstancedMesh.instanceColor` path (never manually multiplies `instanceColor` in `colorNode`).
 *  - Unified distance fog (#743 / #681): inherits `scene.fogNode` (`weatherFog`) on desktop and sets
 *    `userData.leanFog = 'fx'` on mobile, matching `coniferMaterial.ts` and `SucculentGroves.ts`.
 *  - Zero TSL loops (#775), 1 sampled texture (`atlas`, #772), matched screen-door dither hand-over
 *    between Mid meshes and Far baked impostors plus distance-dissolved mesh shadows.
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
import { BIOME_FLORA_ALPHA_CUTOFF } from './biomeFloraAtlasPaint'

export interface Vec { x: number; y: number; z: number }
export const v3 = (x: number, y: number, z: number): Vec => ({ x, y, z })
export const add = (a: Vec, b: Vec, s = 1): Vec => v3(a.x + b.x * s, a.y + b.y * s, a.z + b.z * s)
export const sub = (a: Vec, b: Vec): Vec => v3(a.x - b.x, a.y - b.y, a.z - b.z)
export const len = (a: Vec): number => Math.hypot(a.x, a.y, a.z)
export const norm = (a: Vec): Vec => {
  const l = len(a) || 1
  return v3(a.x / l, a.y / l, a.z / l)
}
export const cross3 = (a: Vec, b: Vec): Vec =>
  v3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x)
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
export const clamp01 = (x: number): number => Math.max(0, Math.min(1, x))

export type RGB = readonly [number, number, number]
export const hexLin = (hex: number): RGB => {
  const c = new THREE.Color(hex)
  return [c.r, c.g, c.b]
}
export const mixRGB = (a: RGB, b: RGB, t: number): RGB => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
]
export const scaleRGB = (a: RGB, s: number): RGB => [a[0] * s, a[1] * s, a[2] * s]

export interface FxFlags {
  /** Epicuticular powdery wax bloom / grazing sheen (0..1). */
  wax?: number
  /** Warm blossom / ember / heart radiance (0..1.5). */
  glow?: number
  /** Crystalline translucency & iridescent rim shimmer (0..1). */
  crystal?: number
  /** Per-vertex roughness offset (-0.65 glossy crystal/wax .. +0.2 matte bark). */
  rough?: number
}

const VERTEX_STRIDE = 16 // pos(3) + norm(3) + col(3) + uv(2) + leaf(1) + fx(4)

/** Indexed mesh builder emitting ONE interleaved vertex buffer compatible with WebGPU 8-buffer limits and bakeImpostors. */
export class BiomeFloraMesh {
  private readonly verts: number[] = []
  readonly index: number[] = []

  get vertexCount(): number {
    return this.verts.length / VERTEX_STRIDE
  }

  vertex(
    p: Vec,
    n: Vec,
    col: RGB,
    texUV: [number, number],
    leaf: number,
    fx: FxFlags = {},
  ): number {
    const i = this.verts.length / VERTEX_STRIDE
    this.verts.push(
      p.x, p.y, p.z,
      n.x, n.y, n.z,
      col[0], col[1], col[2],
      texUV[0], texUV[1],
      leaf,
      fx.wax ?? 0, fx.glow ?? 0, fx.crystal ?? 0, fx.rough ?? 0,
    )
    return i
  }

  tri(a: number, b: number, c: number): void {
    this.index.push(a, b, c)
  }

  quad(a: number, b: number, c: number, d: number): void {
    this.index.push(a, b, c, a, c, d)
  }

  build(name?: string): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    if (name) g.name = name
    const ib = new THREE.InterleavedBuffer(new Float32Array(this.verts), VERTEX_STRIDE)
    g.setAttribute('position', new THREE.InterleavedBufferAttribute(ib, 3, 0))
    g.setAttribute('normal', new THREE.InterleavedBufferAttribute(ib, 3, 3))
    g.setAttribute('color', new THREE.InterleavedBufferAttribute(ib, 3, 6))
    g.setAttribute('uv', new THREE.InterleavedBufferAttribute(ib, 2, 9))
    g.setAttribute('leaf', new THREE.InterleavedBufferAttribute(ib, 1, 11))
    g.setAttribute('fx', new THREE.InterleavedBufferAttribute(ib, 4, 12))
    g.setIndex(this.index)
    g.computeBoundingBox()
    g.computeBoundingSphere()
    return g
  }
}

/** Shared uniforms driving smooth screen-door dither hand-over between Mid meshes, Far impostors, and shadows. */
export const BIOME_FLORA_FADE = {
  near: uniform(1e9),
  band: uniform(20),
  eye: uniform(new THREE.Vector3()),
  shadowFar: uniform(1e9),
  shadowBand: uniform(14),
}

export interface BiomeFloraMaterialOptions {
  /** Ambient dusk boost for subtle blossom/vein/heart radiance (0 = bright day, 1 = twilight). */
  dusk?: number
  /** Subtle glow tint blended with diffuseColor for blossoms / hearts / veins. */
  glowColor?: number
  /** Epicuticular wax bloom tint (powdery sage-blue for Desert). */
  waxColor?: number
  /** Warm ground bounce tint for indirect foliage lift. */
  bounceColor?: number
  /** Bark bump strength; 0 omits bumpMap on phones for fewer texture taps. */
  relief?: number
  /** Dissolve Mid meshes smoothly into Far impostors across BIOME_FLORA_FADE.near..near+band. */
  fade?: boolean
}

class BiomeBotanicalLighting extends SubsurfaceLighting {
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

    // Epicuticular powdery wax bloom sheen (Cathedral Agave, Candelabra Cactus, Dragon-Tree rosettes)
    const waxSheen = this.waxWeight.mul(fresnel3).mul(nl.mul(0.75).add(0.25)).mul(0.52)
    ;(reflectedLight.directDiffuse as any).addAssign(
      (lightColor as any).mul(this.waxTint).mul(waxSheen),
    )

    // Crystalline translucency hook (ready for future Glacial Ice-Lotus plug-in)
    const back = lightDirection.dot(positionViewDirection).negate().clamp()
    const backPow = back.mul(back).mul(0.42).add(fresnel3.mul(0.55))
    const iridescence = mix(vec3(0.32, 0.74, 1.0), vec3(1.0, 0.9, 0.55), fresnel.mul(0.7).add(nl.mul(0.3)))
    const crystalLift = this.crystalWeight.mul(backPow).mul(0.36)
    ;(reflectedLight.directDiffuse as any).addAssign(
      (lightColor as any).mul(iridescence).mul(crystalLift),
    )
  }

  override indirect(builder: THREE.NodeBuilder): void {
    super.indirect(builder)
    const { irradiance, reflectedLight } = (builder as unknown as {
      context: { irradiance: Node<'vec3'>; reflectedLight: { indirectDiffuse: Node<'vec3'> } }
    }).context
    const leaf = this.leafWeight.clamp()
    const down = float(0.5).sub(normalWorld.y.mul(0.5))
    const lift = vec3(0.16).add(this.bounceTint.mul(down.mul(0.34)))
    ;(reflectedLight.indirectDiffuse as any).addAssign(
      (irradiance as any).mul(diffuseColor.rgb).mul(lift).mul(leaf),
    )

    const viewDot = normalView.dot(positionViewDirection).abs().clamp()
    const rim = float(1).sub(viewDot).clamp()
    const rim2 = rim.mul(rim)
    ;(reflectedLight.indirectDiffuse as any).addAssign(
      (irradiance as any).mul(this.waxTint).mul(this.waxWeight).mul(rim2).mul(0.34),
    )
    ;(reflectedLight.indirectDiffuse as any).addAssign(
      (irradiance as any).mul(diffuseColor.rgb).mul(vec3(0.45, 0.85, 1.1)).mul(this.crystalWeight).mul(rim2.mul(0.32).add(0.08)),
    )
  }
}

export function createBiomeFloraMaterial(
  atlas: THREE.Texture,
  options: BiomeFloraMaterialOptions = {},
): THREE.MeshStandardNodeMaterial {
  const {
    dusk = 0.12,
    glowColor = 0xffb838,
    waxColor = 0xc2e2dc,
    bounceColor = 0xe6a856,
    relief = 2.8,
    fade = true,
  } = options

  const cWax = new THREE.Color(waxColor)
  const cGlow = new THREE.Color(glowColor)
  const cBounce = new THREE.Color(bounceColor)
  const waxTint = vec3(cWax.r, cWax.g, cWax.b)
  const glowTint = vec3(cGlow.r, cGlow.g, cGlow.b)
  const bounceTint = vec3(cBounce.r, cBounce.g, cBounce.b)

  const material = new THREE.MeshStandardNodeMaterial({
    vertexColors: true,
    roughness: 0.76,
    metalness: 0.02,
    side: THREE.DoubleSide,
    map: atlas,
    alphaTest: BIOME_FLORA_ALPHA_CUTOFF,
  })
  material.name = 'Biome flora'
  material.alphaToCoverage = true

  const leafAttr = attribute('leaf', 'float')
  const fxAttr = attribute('fx', 'vec4')
  const waxW = fxAttr.x
  const glowW = fxAttr.y
  const crystalW = fxAttr.z
  const roughOff = fxAttr.w

  material.roughnessNode = float(0.76).add(roughOff).clamp(0.16, 0.96)
  material.metalnessNode = crystalW.mul(0.08).add(roughOff.lessThan(-0.35).select(float(0.1), float(0.02)))

  if (relief > 0) {
    const texRelief = bumpMap(texture(atlas, uv()).g, float(relief), normalViewGeometry)
    const smoothSurface = leafAttr.greaterThan(0.85).or(crystalW.greaterThan(0.45))
    material.normalNode = smoothSurface.select(normalViewGeometry, texRelief)
  } else {
    material.normalNode = normalViewGeometry
  }

  // Edge-on fade strictly on dense tree-canopy spray cards (leaf >= 0.91); solid blades & blossoms stay solid.
  const face = normalize(cross(dFdx(positionView), dFdy(positionView)))
  const facing = face.dot(normalize(positionView)).abs()
  const isSprayCard = leafAttr.greaterThan(0.91).select(float(1), float(0))
  const isShell = leafAttr.greaterThan(0.91).and(leafAttr.lessThan(0.97)).select(float(1), float(0))
  const edge = smoothstep(0.03, 0.14, facing).mul(mix(float(1), smoothstep(0.22, 0.48, facing), isShell))
  // Dissolve canopy cards right at the camera lens so driving inside a grove never paints a green wall
  const nearCam = smoothstep(0.9, 2.2, positionView.length())
  const keepNear = nearCam.greaterThanEqual(ditherThreshold()).select(float(1), float(0))
  const coverage = texture(atlas, uv()).bias(float(0.35)).a.mul(mix(float(1), edge.mul(keepNear), isSprayCard))

  if (fade) {
    const distance = length(positionWorld.sub(cameraPosition))
    const toImpostor = distance.sub(BIOME_FLORA_FADE.near).div(BIOME_FLORA_FADE.band).clamp()
    material.opacityNode = toImpostor.greaterThan(ditherThreshold()).select(float(0), coverage)
    const fromEye = length(positionWorld.sub(BIOME_FLORA_FADE.eye))
    const shadowOut = fromEye
      .sub(BIOME_FLORA_FADE.shadowFar.sub(BIOME_FLORA_FADE.shadowBand))
      .div(BIOME_FLORA_FADE.shadowBand)
      .clamp()
    material.maskShadowNode = shadowOut.lessThanEqual(ditherThreshold())
  } else {
    material.opacityNode = coverage
  }

  // Self-tinted emissive keeps magenta cactus crowns vivid magenta & agave star-flowers sunlit gold
  const viewDot = normalView.dot(positionViewDirection).abs().clamp()
  const crystalRim = float(1).sub(viewDot).clamp()
  const duskBoost = float(0.42 + dusk * 1.1)
  const tintedGlow = mix(diffuseColor.rgb, glowTint, float(0.28))
  const baseGlow = tintedGlow.mul(glowW).mul(duskBoost)
  const crystalShimmer = mix(vec3(0.22, 0.65, 1.0), vec3(0.92, 0.96, 0.72), crystalRim)
    .mul(crystalW)
    .mul(crystalRim.mul(crystalRim).mul(crystalRim).mul(0.24).add(0.02))
  material.emissiveNode = baseGlow.add(crystalShimmer)

  material.setupLightingModel = () =>
    new BiomeBotanicalLighting(leafAttr, waxW, crystalW, waxTint, bounceTint)
  ;(material as unknown as { __miraSubsurface?: { grazing: boolean; active: unknown } }).__miraSubsurface = {
    grazing: false,
    active: subsurfaceU,
  }

  return material
}
