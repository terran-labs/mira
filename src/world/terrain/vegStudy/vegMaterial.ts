/**
 * WebGPU TSL botanical materials for the Tropic & Mire study (#802).
 *
 * Mirrors Mira's proven `coniferMaterial.ts` architecture:
 *  - Shared DataTexture atlas with pre-computed coverage-preserving mips
 *  - SubsurfaceLighting for backlit foliage and translucent petals
 *  - Bark bump relief on trunks (leaf < 0.5)
 *  - Smooth TSL trade-wind / wetland sway driven by `sway` vertex attribute
 *  - Bioluminescent emissive veining/glow driven by `glow` vertex attribute + `nightGlow` uniform
 *  - Dedicated `createStarBloomMaterial` that smoothly animates the Mire Alien Star-Bloom's
 *    8 deeply-ribbed outer petals, swirling inner petal-whorl corolla, and S-curved luminous
 *    stamen-tendrils purely in TSL vertex/normal shaders!
 */
import * as THREE from 'three/webgpu'
import {
  Fn,
  attribute,
  bumpMap,
  cameraViewMatrix,
  cos,
  cross,
  diffuseColor,
  float,
  mix,
  modelWorldMatrix,
  normalLocal,
  normalView,
  normalViewGeometry,
  normalWorld,
  normalize,
  positionLocal,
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
import { SubsurfaceLighting, subsurfaceU } from '../surfaceLook'
import {
  VEG_ALPHA_CUTOFF,
  VEG_ATLAS_H,
  VEG_ATLAS_W,
  paintMireAtlasLevels,
  paintTropicAtlasLevels,
} from './vegAtlasPaint'

export interface VegAtlasHandle {
  texture: THREE.DataTexture
  levels: { data: Uint8Array; width: number; height: number }[]
  paintMs: number
  bytes: number
}

export function buildVegAtlas(kind: 'tropic' | 'mire', res = 1): VegAtlasHandle {
  const t0 = performance.now()
  const levels = kind === 'tropic' ? paintTropicAtlasLevels(res) : paintMireAtlasLevels(res)
  const paintMs = performance.now() - t0
  const tex = new THREE.DataTexture(levels[0].data, VEG_ATLAS_W * res, VEG_ATLAS_H * res, THREE.RGBAFormat)
  tex.name = kind === 'tropic' ? 'Tropic botanical atlas' : 'Mire botanical atlas'
  tex.colorSpace = THREE.SRGBColorSpace
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.generateMipmaps = false
  tex.anisotropy = 4
  tex.mipmaps = levels as unknown as THREE.DataTexture['mipmaps']
  tex.needsUpdate = true
  let bytes = 0
  for (const lvl of levels) bytes += lvl.data.byteLength
  return { texture: tex, levels, paintMs, bytes }
}

export type FloatUniform = ReturnType<typeof makeFloatUniform>
const makeFloatUniform = (v: number) => uniform(v)

export interface VegMaterialUniforms {
  time: FloatUniform
  windStrength: FloatUniform
  nightGlow: FloatUniform
  /** Used by Star-Bloom instances when bloomOverride >= 0; if < 0, animates via breathing cycle. */
  bloomOverride: FloatUniform
}

export function createVegUniforms(): VegMaterialUniforms {
  return {
    time: makeFloatUniform(0),
    windStrength: makeFloatUniform(1.0),
    nightGlow: makeFloatUniform(0.0),
    bloomOverride: makeFloatUniform(-1.0),
  }
}

const TROPIC_BOUNCE = vec3(1.0, 0.88, 0.56)
const MIRE_BOUNCE = vec3(0.45, 0.95, 0.78)

/**
 * Botanical subsurface + waxy rim sheen lighting model (mirrors coniferMaterial.ts FoliageLighting).
 */
class BotanicalLighting extends SubsurfaceLighting {
  constructor(
    private readonly leafWeight: Node<'float'>,
    tint: readonly [number, number, number],
    private readonly bounceTint: Node<'vec3'>,
    private readonly sheenStrength: number,
  ) {
    super(leafWeight, tint, false)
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
    const lift = vec3(0.18).add(this.bounceTint.mul(down.mul(0.32)))
    ;(reflectedLight.indirectDiffuse as any).addAssign((irradiance as any).mul(diffuseColor.rgb).mul(lift).mul(leaf))
  }
}

export interface VegMaterialOptions {
  biome: 'tropic' | 'mire'
  uniforms: VegMaterialUniforms
  roughness?: number
  barkRelief?: number
  emissiveColor?: [number, number, number]
  waterBob?: boolean
  name?: string
}

/**
 * Standard procedural botanical material for tree ferns, palms, cycads, lily pads, and lotus blossoms.
 */
export function createVegMaterial(
  atlas: THREE.Texture,
  opts: VegMaterialOptions,
): THREE.MeshStandardNodeMaterial {
  const isTropic = opts.biome === 'tropic'
  const material = new THREE.MeshStandardNodeMaterial({
    vertexColors: true,
    roughness: opts.roughness ?? (isTropic ? 0.56 : 0.44),
    metalness: 0.0,
    side: THREE.DoubleSide,
    map: atlas,
    alphaTest: VEG_ALPHA_CUTOFF,
  })
  material.name = opts.name ?? (isTropic ? 'Tropic botanical' : 'Mire botanical')
  material.alphaToCoverage = true

  const leaf = attribute('leaf', 'float')
  const sway = attribute('sway', 'float')
  const glow = attribute('glow', 'float')
  const t = opts.uniforms.time
  const wind = opts.uniforms.windStrength
  const night = opts.uniforms.nightGlow

  // Bark relief on woody trunks (leaf < 0.5), smooth curved normals on fronds/petals
  const relief = opts.barkRelief ?? 3.6
  if (relief > 0) {
    const barkBump = bumpMap(texture(atlas, uv()).g, float(relief), normalViewGeometry)
    material.normalNode = leaf.greaterThan(0.35).select(normalViewGeometry, barkBump)
  }

  // Smooth trade-wind / wetland sway or gentle floating water bob
  material.positionNode = Fn(() => {
    const p = positionLocal.toVar()
    const wp = modelWorldMatrix.mul(vec4(p, 1.0)).xyz
    if (opts.waterBob) {
      const bob = sin(t.mul(1.35).add(wp.x.mul(0.45)).add(wp.z.mul(0.38))).mul(0.022).mul(sway)
      const tilt = cos(t.mul(1.1).add(wp.x.mul(0.6))).mul(0.014).mul(sway)
      p.y.addAssign(bob)
      p.x.addAssign(tilt)
    } else {
      const phase = wp.x.mul(0.27).add(wp.z.mul(0.21)).add(wp.y.mul(0.35))
      const gust = sin(t.mul(1.45).add(phase)).mul(0.11).add(sin(t.mul(2.8).add(phase.mul(1.7))).mul(0.035))
      const gustZ = cos(t.mul(1.18).add(phase.mul(1.15))).mul(0.075)
      const amp = sway.mul(wind)
      p.x.addAssign(gust.mul(amp))
      p.z.addAssign(gustZ.mul(amp))
      p.y.addAssign(sin(t.mul(2.1).add(phase)).mul(0.028).mul(amp))
    }
    return p
  })()

  // Crisp alpha-tested foliage with gentle mip bias so fine pinnae & horsetail whorls stay sharp
  material.opacityNode = texture(atlas, uv()).bias(float(0.08)).a

  // Subtle pearlescent/golden heart or Mire bioluminescence
  const emRGB = opts.emissiveColor ?? (isTropic ? [1.0, 0.84, 0.36] : [0.46, 0.96, 0.94])
  material.emissiveNode = Fn(() => {
    const tex = texture(atlas, uv()).rgb
    const pulse = float(0.84).add(sin(t.mul(1.3).add(positionWorld.x.mul(0.4)).add(positionWorld.z.mul(0.35))).mul(0.16))
    const baseStrength = isTropic ? float(0.14).add(night.mul(0.35)) : float(0.22).add(night.mul(1.55))
    return tex.mul(vec3(emRGB[0], emRGB[1], emRGB[2])).mul(glow).mul(baseStrength).mul(pulse)
  })()

  const sssTint: readonly [number, number, number] = isTropic ? [1.18, 1.05, 0.44] : [0.68, 1.15, 0.98]
  material.setupLightingModel = () =>
    new BotanicalLighting(leaf, sssTint, isTropic ? TROPIC_BOUNCE : MIRE_BOUNCE, isTropic ? 0.09 : 0.14)
  ;(material as unknown as { __miraSubsurface?: { grazing: boolean; active: unknown } }).__miraSubsurface = {
    grazing: false,
    active: subsurfaceU,
  }
  return material
}

/**
 * Animated TSL material for the Mire Alien Star-Bloom (`alien-star-bloom`):
 *
 * Vertex attributes:
 *  - `animA`: vec4(partType, phaseOffset, tAlong, azimuth)
 *      partType 0 = basal root-buttresses & pore-rimmed calyx collar
 *      partType 1 = 8 deeply-ribbed bulbous outer petals (hinge open/closed smoothly)
 *      partType 2 = swirling spiraled inner petal-whorl corolla
 *      partType 3 = slender S-curved luminous stamen-tendrils & pollen-bulb tips
 *  - `animB`: vec4(pivotRadius, pivotY, maxOpenAngle, swayOrTwist)
 */
export function createStarBloomMaterial(
  atlas: THREE.Texture,
  uniforms: VegMaterialUniforms,
  /** Optional per-material fixed open phase [0..1] for multi-phase daylight comparison shots; < 0 uses time cycle. */
  fixedOpen = -1,
): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial({
    vertexColors: true,
    roughness: 0.36,
    metalness: 0.04,
    side: THREE.DoubleSide,
    map: atlas,
    alphaTest: 0.38,
  })
  material.name = 'Mire Alien Star-Bloom'
  material.alphaToCoverage = true

  const animA = attribute('animA', 'vec4')
  const animB = attribute('animB', 'vec4')
  const leaf = attribute('leaf', 'float')
  const glow = attribute('glow', 'float')
  const t = uniforms.time
  const night = uniforms.nightGlow
  const fixedU = uniform(fixedOpen)

  // Compute smooth bloom openness [0..1]
  const computeOpen = (phaseOff: Node<'float'>): Node<'float'> => {
    // 5-second hypnotic breathing cycle: starts slightly poised at 0.06, opens smoothly to full 1.0 star-rosette, lingers gracefully, then breathes back
    const cycle = sin(t.mul(1.256637).add(phaseOff).sub(1.570796)).mul(0.5).add(0.5)
    const smoothCycle = smoothstep(0.04, 0.94, cycle)
    const useOverride = uniforms.bloomOverride.greaterThanEqual(0)
    const useFixed = fixedU.greaterThanEqual(0)
    return useOverride.select(uniforms.bloomOverride, useFixed.select(fixedU, smoothCycle)).toFloat() as Node<'float'>
  }

  // Rotate vector `v` around unit tangent axis `ax` by angle `ang` (Rodrigues formula)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rotateAround = (v: any, ax: any, ang: any): Node<'vec3'> => {
    const c = cos(ang)
    const s = sin(ang)
    return v.mul(c).add(cross(ax, v).mul(s)).add(ax.mul(ax.dot(v).mul(float(1).sub(c)))) as Node<'vec3'>
  }

  material.positionNode = Fn(() => {
    const p = positionLocal.toVar()
    const partType = animA.x
    const phaseOff = animA.y
    const tAlong = animA.z
    const az = animA.w
    const pivotR = animB.x
    const pivotY = animB.y
    const maxAngle = animB.z
    const extra = animB.w

    const open = computeOpen(phaseOff)
    const radDir = vec3(cos(az), float(0), sin(az))
    // Right-handed circumferential tangent axis: cross(tanAxis, +Y) = +radDir,
    // so positive angle smoothly swings petals OUTWARD from the closed vertical bud into a wide 8-pointed star-rosette!
    const tanAxis = vec3(sin(az), float(0), cos(az).negate())
    const pivot = vec3(radDir.x.mul(pivotR), pivotY, radDir.z.mul(pivotR))

    // Part 0: subtle breathing pulse on the scalloped calyx collar
    const collarPulse = sin(t.mul(1.256637).add(phaseOff)).mul(0.025).mul(tAlong)
    const p0 = p.add(radDir.mul(collarPulse))

    // Part 1: 8 deeply-ribbed outer petals unfurling smoothly OUTWARD from bulbous bud to dramatic 8-petal star-rosette
    const rel1 = p.sub(pivot)
    const petalWave = sin(t.mul(1.8).add(az.mul(2.0)).add(phaseOff)).mul(0.022).mul(open).mul(tAlong)
    // Add graceful outward tip arch/reflex as the star unfurls
    const ang1 = maxAngle.mul(open).add(tAlong.mul(tAlong).mul(0.28).mul(open)).add(petalWave)
    const p1 = pivot.add(rotateAround(rel1, tanAxis, ang1))

    // Part 2: swirling inner petal-whorl corolla unfurling gracefully slightly after the outer star petals
    const openInner = smoothstep(0.18, 0.98, open)
    const rel2 = p.sub(pivot)
    const ang2 = maxAngle.mul(openInner).add(sin(t.mul(2.1).add(az.mul(3.0))).mul(0.028).mul(openInner).mul(tAlong))
    const p2 = pivot.add(rotateAround(rel2, tanAxis, ang2))

    // Part 3: slender S-curved luminous stamen-tendrils emerging upward and weaving hypnotically in 3D!
    const emerge = smoothstep(0.16, 0.88, open)
    const rel3 = p.sub(pivot)
    // When bud is closed, tendrils tuck neatly inward and down inside the bud cavity
    const radialScale = mix(float(0.18), float(1.0), emerge)
    const heightScale = mix(float(0.42), float(1.0), emerge)
    const tucked = vec3(rel3.x.mul(radialScale), rel3.y.mul(heightScale), rel3.z.mul(radialScale))
    // Multi-harmonic 3D hypnotic S-wave weave along each tendril
    const swayAmt = tAlong.mul(tAlong).mul(emerge).mul(extra)
    const wRad = sin(t.mul(2.3).add(az.mul(2.0)).sub(tAlong.mul(3.8)).add(phaseOff)).mul(0.22).mul(swayAmt)
    const wTan = cos(t.mul(1.85).add(az.mul(3.0)).sub(tAlong.mul(3.1)).add(phaseOff)).mul(0.26).mul(swayAmt)
    const wUp = sin(t.mul(2.6).add(az.mul(1.5)).sub(tAlong.mul(2.4))).mul(0.08).mul(swayAmt)
    const p3 = pivot
      .add(tucked)
      .add(radDir.mul(wRad))
      .add(tanAxis.mul(wTan))
      .add(vec3(float(0), wUp, float(0)))

    const is1 = partType.greaterThan(0.5).and(partType.lessThan(1.5))
    const is2 = partType.greaterThan(1.5).and(partType.lessThan(2.5))
    const is3 = partType.greaterThan(2.5)
    return is3.select(p3, is2.select(p2, is1.select(p1, p0)))
  })()

  // Rotate vertex normals consistently with the outer/inner petal hinge angles, then transform to view space
  material.normalNode = Fn(() => {
    const partType = animA.x
    const phaseOff = animA.y
    const tAlong = animA.z
    const az = animA.w
    const maxAngle = animB.z
    const open = computeOpen(phaseOff)
    const tanAxis = vec3(sin(az), float(0), cos(az).negate())
    const is1 = partType.greaterThan(0.5).and(partType.lessThan(1.5))
    const is2 = partType.greaterThan(1.5).and(partType.lessThan(2.5))
    const openInner = smoothstep(0.18, 0.98, open)
    const ang = is1.select(maxAngle.mul(open).add(tAlong.mul(0.26).mul(open)), is2.select(maxAngle.mul(openInner), float(0)))
    const rotLocal = normalize(rotateAround(normalLocal, tanAxis, ang))
    const rotWorld = normalize(modelWorldMatrix.mul(vec4(rotLocal, float(0))).xyz)
    return normalize(cameraViewMatrix.mul(vec4(rotWorld, float(0))).xyz)
  })()

  // Iridescent daylight sheen + mesmerizing bioluminescent inner-corolla / calyx-pore / tendril-bulb glow at dusk
  material.emissiveNode = Fn(() => {
    const tex = texture(atlas, uv()).rgb
    const partType = animA.x
    const phaseOff = animA.y
    const tAlong = animA.z
    const az = animA.w
    const open = computeOpen(phaseOff)
    const pulse = float(0.82).add(sin(t.mul(2.2).sub(tAlong.mul(4.0)).add(az).add(phaseOff)).mul(0.18))
    const isTendril = partType.greaterThan(2.5)
    const isCorolla = partType.greaterThan(1.5).and(partType.lessThan(2.5))

    // Daylight shows subtle iridescent pearlescent sheen; dusk reveals rich saturated aqua-cyan & orchid-violet bioluminescence without white blowout
    const dayBoost = isTendril.select(float(0.32), isCorolla.select(float(0.24), float(0.12)))
    const duskBoost = isTendril.select(float(1.55), isCorolla.select(float(1.38), float(0.88)))
    const intensity = mix(dayBoost, duskBoost, night)
    const openGlow = mix(float(0.45), float(1.12), open)
    const bioTint = isTendril.select(
      mix(vec3(0.18, 0.94, 0.92), vec3(0.88, 0.45, 1.0), smoothstep(0.72, 1.0, tAlong)),
      isCorolla.select(vec3(0.76, 0.48, 1.0), vec3(0.18, 0.92, 0.84)),
    )
    return tex.mul(bioTint).mul(glow).mul(intensity).mul(openGlow).mul(pulse)
  })()

  material.setupLightingModel = () =>
    new BotanicalLighting(leaf, [0.64, 1.12, 1.04], MIRE_BOUNCE, 0.22)
  ;(material as unknown as { __miraSubsurface?: { grazing: boolean; active: unknown } }).__miraSubsurface = {
    grazing: false,
    active: subsurfaceU,
  }
  return material
}
