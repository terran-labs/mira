/**
 * Pure procedural TSL materials and animated biosphere dome FX for Space Bases (#542).
 *
 * Four shared materials cover an entire multi-structure space base station (4 draw calls total):
 *  1. `solidMaterial`: vertex-coloured opaque architecture, guard railings, Buckminster struts,
 *     and biosphere gardens (ferns, succulents, soil, glowing blossoms) driven by `aPaint`.
 *  2. `glassMaterial`: crystal Buckminster Fuller geodesic glass with Fresnel rim glint so
 *     interior gardens, swirling mist, and butterflies stay clearly visible through the dome.
 *  3. `mistMaterial`: gently swirling procedural interior atmosphere layers drifting inside each
 *     biosphere greenhouse dome ceiling.
 *  4. `butterflyMaterial`: GPU-instanced fluttering glowing butterflies with vertex-shader wing
 *     flapping and smooth 3D garden orbital paths inside every biosphere dome.
 *
 * Zero bitmap textures, zero DynamicDrawUsage, zero WGSL reserved keywords, and every
 * transparent mesh registers cleanly with `WATER_RENDER_ORDER` via `registerAcrossWater`.
 */
import * as THREE from 'three/webgpu'
import {
  abs,
  attribute,
  clamp,
  cos,
  dot,
  float,
  Fn,
  mix,
  normalLocal,
  normalView,
  normalWorld,
  positionLocal,
  positionViewDirection,
  positionWorld,
  pow,
  sin,
  smoothstep,
  uniform,
  vec3,
} from 'three/tsl'
import type { BiosphereDomeAnchor } from './meshBuilder'
import { archRng, range, type ArchPalette } from './grammar'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { qualityProfile, resolvedQualityProfile } from '../../core/quality'
import { useAdaptiveRoughEnvironment } from '../terrain/vegBlend'
import { SPACE_BASE_FINISH } from './meshBuilder'
import { spaceBaseFinish, spaceBasePaint } from './spaceBaseFinish'
import { volcanicGlassNormal } from './volcanicGlass'
import { arrivalSweep } from './baseArrival'
import { applySpaceBaseNightFloor } from './spaceBaseNightFloor'
import { WINDOW_WARMTH, nightGlassWarmth, nightSolidGlow } from './baseNight'
import {
  archLampMask,
  holidaySolidColor,
  holidaySolidEmissive,
  type SpaceBaseHolidayUniforms,
} from './baseHolidayLamps'
import { sampleDdgiNode } from '../../fx/gi/ddgiNodes'
import { ddgiCompiledEnabled, gfxDdgi } from '../../fx/gi/ddgiParams'
import { params } from '../../../shared/params'

const _sampleFloatUniform = () => uniform(0)
const _sampleColorUniform = () => uniform(new THREE.Color())
export type UniformFloat = ReturnType<typeof _sampleFloatUniform>
export type UniformColor = ReturnType<typeof _sampleColorUniform>

/** What the build-in sweep reads (baseArrival.ts). Absent, a material has no sweep branch at all. */
export interface ArrivalUniforms {
  readonly clock: UniformFloat
  readonly look: UniformFloat
  readonly seconds: UniformFloat
  readonly gain: UniformFloat
  readonly tint: UniformColor
}

/**
 * Shared opaque PBR + breathing emissive material for space base architecture & biosphere flora.
 * Reads each vertex's colour, surface and finish from its packed `aPaint` (spaceBaseFinish.ts).
 * Optional `emissiveScale` adapts warm lantern / spire glow smoothly from noon to twilight/night
 * without blowing out bright desert noon highlights.
 */
export function createSpaceBaseSolidMaterial(
  clock: UniformFloat,
  emissiveScale?: UniformFloat,
  night?: UniformFloat,
  holiday?: SpaceBaseHolidayUniforms,
  arrival?: ArrivalUniforms,
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    side: THREE.DoubleSide,
  })
  mat.name = 'space-base-solid'
  // Share the existing FrontSide Sun cascade depth pipeline instead of compiling a separate DoubleSide shadow shader (#151).
  mat.shadowSide = THREE.FrontSide
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'underwater'
  useAdaptiveRoughEnvironment(mat, 0.84)
  const { color: baseCol, surface: surfAttr, finish: role } = spaceBasePaint()
  const finish = spaceBaseFinish(role).toVar()
  const pearl = dot(baseCol, vec3(0.2126, 0.7152, 0.0722))
  const architecture = role.greaterThan(0.5)
  const concrete = role.equal(SPACE_BASE_FINISH.concrete)
  const asphalt = role.equal(SPACE_BASE_FINISH.asphalt)
  const glass = role.lessThan(-0.5)
  const mineral = vec3(pearl).mul(vec3(1.05, 1.02, 0.97))
  const mineralWeight = asphalt.select(0.64, concrete.select(0.48, architecture.select(0.17, 0.0)))
  const weathered = mix(baseCol, mineral, mineralWeight).mul(finish.x.add(1))
  const pulse = sin(clock.mul(1.45)).mul(surfAttr.w).add(1.0)
  const gain = emissiveScale ?? float(1.0)
  const isLamp = holiday ? archLampMask(surfAttr) : null
  const finalColor = holiday ? holidaySolidColor(weathered, isLamp, clock, holiday) : weathered
  // A newly placed piece resolves under a rising lit edge: vec4(glow.rgb, shade), (0, 0, 0, 1) at rest.
  const sweep = arrival ? arrivalSweep(arrival.clock, arrival.look, arrival.seconds, arrival.gain, arrival.tint).toVar() : null
  mat.colorNode = skipInNormalsPrePass(sweep ? finalColor.mul(sweep.w) : finalColor, vec3(0.5))
  const roughness = surfAttr.x.sub(concrete.select(0.07, 0.0)).add(finish.y)
  mat.roughnessNode = skipInNormalsPrePass(clamp(roughness, glass.select(0.1, 0.24), 0.96), float(0.5))
  const metalness = clamp(surfAttr.y, 0.0, 0.92)
  mat.metalnessNode = skipInNormalsPrePass(metalness, float(0.0))
  mat.normalNode = skipInNormalsPrePass(volcanicGlassNormal(glass), normalView)
  const baseOwn = baseCol.mul(surfAttr.z).mul(pulse).mul(gain)
  const own = holiday ? holidaySolidEmissive(baseOwn, baseCol, isLamp, surfAttr.z, pulse, gain, clock, holiday) : baseOwn
  const baseEmissive = night ? own.add(nightSolidGlow(clock, night, baseCol, surfAttr.z, holiday)) : own
  // 2-cascade toroidal DDGI diffuse bounce & spatial overhang occlusion (#1339).
  // Keep the warmed graph on a drop. ToroidalDDGI zeros uGlobal.x before
  // drawing, so the shader skips the probe reads. Decide at first use so a
  // preset applied after construction still gets the lean graph (#1932).
  let hasDdgi = false
  const useDdgi = () => hasDdgi ||= ddgiCompiledEnabled()
  const ddgi = Fn(() => sampleDdgiNode(positionWorld, normalWorld, useDdgi()))().toVar()
  const ddgiBounce = finalColor.mul(float(1.0).sub(metalness)).mul(ddgi.xyz)
  mat.aoNode = skipInNormalsPrePass(ddgi.w, float(1.0))
  // After dusk: landing lights along the glow inlays and the beacon (baseNight.ts). Nothing by day.
  const lit = baseEmissive.add(ddgiBounce)
  // What the edge has not reached yet gives off no light of its own: the shade to the fourth
  // power is 1 at rest and next to nothing ahead of the edge, so bloom cannot bring it back.
  const built = sweep ? sweep.w.mul(sweep.w).mul(sweep.w).mul(sweep.w) : null
  mat.emissiveNode = skipInNormalsPrePass(sweep && built ? lit.mul(built).add(sweep.xyz) : lit, vec3(0.0))
  applySpaceBaseNightFloor(mat, finalColor)
  mat.customProgramCacheKey = () => `space-base-solid:ddgi${useDdgi() ? 1 : 0}`
  const stopDdgi = params.onChange(id => {
    if (id === qualityProfile.def.id) {
      hasDdgi = false
      mat.needsUpdate = true
    } else if (id === gfxDdgi.def.id && !hasDdgi && ddgiCompiledEnabled()) mat.needsUpdate = true
  })
  const origDispose = mat.dispose.bind(mat)
  mat.dispose = () => { stopDdgi(); origDispose() }
  return mat
}

/**
 * Shared faceted Buckminster Fuller geodesic glass & reflective oasis basin water material:
 * crystal clear near face-on (so interior ferns, succulents, mist, and butterflies shine through)
 * with a crisp architectural Fresnel highlight and gentle procedural water shimmer on horizontal
 * oasis pool surfaces (`normalLocal.y > 0.85`).
 */
export function createGeodesicGlassMaterial(
  glassTint: UniformColor,
  clock?: UniformFloat,
  night?: UniformFloat,
  holiday?: SpaceBaseHolidayUniforms,
  arrival?: ArrivalUniforms,
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
  mat.name = 'space-base-glass'
  mat.forceSinglePass = true
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'fx'
  const ndv = clamp(abs(dot(normalView.normalize(), positionViewDirection.normalize())), 0.0, 1.0)
  const fresnel = pow(float(1.0).sub(ndv), 2.4)
  const poolMask = smoothstep(0.82, 0.96, abs(normalLocal.y))
  const tNow = clock ?? float(0.0)
  const waveA = sin(positionLocal.x.mul(1.35).add(positionLocal.z.mul(0.95)).add(tNow.mul(1.6)))
  const waveB = cos(positionLocal.x.mul(0.85).sub(positionLocal.z.mul(1.45)).sub(tNow.mul(1.25)))
  const poolShimmer = waveA.mul(waveB).mul(0.5).add(0.5).mul(poolMask)

  // Glass lit from inside after dusk: 0 by day, so the day look is untouched.
  const warmth = night ? nightGlassWarmth(night, poolMask) : null
  const windowTone = holiday?.window ?? WINDOW_WARMTH
  const cool = mix(
    glassTint.mul(0.85),
    vec3(0.95, 0.99, 1.0),
    clamp(fresnel.mul(0.35).add(poolShimmer.mul(0.25)), 0.0, 1.0),
  )
  mat.colorNode = warmth ? mix(cool, windowTone, warmth.mul(0.5)) : cool
  mat.roughnessNode = mix(float(0.20), float(0.12), poolMask)
  mat.metalnessNode = float(0.0)
  const coolGlow = glassTint.mul(fresnel.mul(0.16).add(0.035).add(poolShimmer.mul(0.16)))
  const glassGlow = warmth ? coolGlow.add(windowTone.mul(warmth.mul(0.55))) : coolGlow
  const dayOpacity = clamp(fresnel.mul(0.46).add(0.14).add(poolMask.mul(0.32)), 0.12, 0.78)
  const opacity = warmth ? dayOpacity.add(warmth.mul(0.12)) : dayOpacity
  // Glass not yet reached by the build-in edge is a faint pane; the edge itself lights it.
  const sweep = arrival ? arrivalSweep(arrival.clock, arrival.look, arrival.seconds, arrival.gain, arrival.tint).toVar() : null
  mat.emissiveNode = sweep ? glassGlow.mul(sweep.w.mul(sweep.w).mul(sweep.w).mul(sweep.w)).add(sweep.xyz.mul(0.6)) : glassGlow
  mat.opacityNode = sweep ? opacity.mul(sweep.w.max(0.2)) : opacity
  return mat
}

/**
 * Shared swirling volumetric-style interior biosphere atmosphere mist material.
 * Reads static per-vertex `aMistCoord` (`vec4(azimuth, elev, layerIdx, seedPhase)`) and
 * `aMistColor` (`vec3`) to render drifting bioluminescent greenhouse clouds inside each dome.
 */
export function createBiosphereMistMaterial(clock: UniformFloat): THREE.MeshBasicNodeMaterial {
  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
  })
  mat.name = 'space-base-mist'
  mat.forceSinglePass = true
  const mistCoord = attribute('aMistCoord', 'vec4')
  const mistHue = attribute('aMistColor', 'vec3')

  const azim = mistCoord.x
  const elev = mistCoord.y
  const layerSpin = mix(float(0.32), float(-0.24), mistCoord.z)
  const phase = mistCoord.w

  const driftA = azim.mul(3.0).add(clock.mul(layerSpin)).add(elev.mul(4.5)).add(phase)
  const driftB = azim.mul(5.0).sub(clock.mul(layerSpin.mul(1.35))).add(elev.mul(7.0)).sub(phase.mul(1.7))
  const wispA = sin(driftA).mul(0.5).add(0.5)
  const wispB = cos(driftB).mul(0.5).add(0.5)
  const swirl = smoothstep(0.24, 0.86, wispA.mul(0.62).add(wispB.mul(0.38)))

  // Softly fade near dome floor and apex so mist hangs like a dreamy living sky canopy.
  const bandMask = smoothstep(0.08, 0.34, elev).mul(smoothstep(0.98, 0.56, elev))
  const ndv = clamp(abs(dot(normalView.normalize(), positionViewDirection.normalize())), 0.0, 1.0)
  const edgeSoft = smoothstep(0.08, 0.55, ndv)

  mat.colorNode = mix(mistHue.mul(0.95), vec3(1.0, 1.0, 1.0), swirl.mul(0.35))
  mat.opacityNode = clamp(swirl.mul(bandMask).mul(edgeSoft).mul(0.26), 0.0, 0.30)
  return mat
}

/**
 * Build merged interior swirling atmosphere domes for every biosphere dome in a station (1 draw call).
 * Each dome gets 2 counter-rotating concentric translucent atmospheric veil shells inside the glass.
 */
export function buildBiosphereMistGeometry(domes: readonly BiosphereDomeAnchor[]): THREE.BufferGeometry | null {
  if (domes.length === 0) return null
  const pos: number[] = []
  const norm: number[] = []
  const coords: number[] = []
  const cols: number[] = []
  const idx: number[] = []
  const tmpCol = new THREE.Color()

  const latSegs = 8
  const lonSegs = 20

  for (const dome of domes) {
    tmpCol.set(dome.mistColor)
    const phase = ((dome.seed & 1023) / 1023) * Math.PI * 2
    for (let layer = 0; layer < 2; layer++) {
      const rScale = layer === 0 ? 0.84 : 0.66
      const rad = dome.radius * rScale
      const baseV = pos.length / 3
      for (let il = 0; il <= latSegs; il++) {
        const elev = 0.08 + (il / latSegs) * 0.88 // 0..1 elevation fraction inside dome
        const phi = elev * (Math.PI * 0.48)
        const ringR = Math.cos(phi) * rad
        const ringY = Math.sin(phi) * rad
        for (let jl = 0; jl <= lonSegs; jl++) {
          const azim = (jl / lonSegs) * Math.PI * 2
          const nx = Math.cos(azim) * Math.cos(phi)
          const ny = Math.sin(phi)
          const nz = Math.sin(azim) * Math.cos(phi)
          pos.push(dome.x + Math.cos(azim) * ringR, dome.y + ringY, dome.z + Math.sin(azim) * ringR)
          norm.push(nx, ny, nz)
          coords.push(azim, elev, layer, phase + layer * 2.1)
          cols.push(tmpCol.r, tmpCol.g, tmpCol.b)
        }
      }
      const stride = lonSegs + 1
      for (let il = 0; il < latSegs; il++) {
        for (let jl = 0; jl < lonSegs; jl++) {
          const a = baseV + il * stride + jl
          const b = a + 1
          const c = a + stride
          const d = c + 1
          idx.push(a, c, b, b, c, d)
        }
      }
    }
  }

  const geom = new THREE.BufferGeometry()
  geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3))
  geom.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(norm), 3))
  geom.setAttribute('aMistCoord', new THREE.BufferAttribute(new Float32Array(coords), 4))
  geom.setAttribute('aMistColor', new THREE.BufferAttribute(new Float32Array(cols), 3))
  geom.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1))
  geom.computeBoundingBox()
  geom.computeBoundingSphere()
  return geom
}

/**
 * Shared GPU-instanced fluttering butterfly material (zero CPU per-frame loop, zero DynamicDrawUsage).
 * Reads per-instance static attributes:
 *  - `aOrbitOrigin`: vec4(domeX, domeY, domeZ, orbitRadius)
 *  - `aFlightMotion`: vec4(phase, orbitSpeed, bobHeight, flapRate)
 *  - `aButterflyHue`: vec3(r, g, b)
 */
export function createBiosphereButterflyMaterial(clock: UniformFloat): THREE.MeshBasicNodeMaterial {
  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
  mat.name = 'space-base-butterflies'
  mat.forceSinglePass = true

  const orbitOrigin = attribute('aOrbitOrigin', 'vec4')
  const flightMotion = attribute('aFlightMotion', 'vec4')
  const butterflyHue = attribute('aButterflyHue', 'vec3')

  const phase = flightMotion.x
  const orbitSpeed = flightMotion.y
  const baseAlt = flightMotion.z
  const flapRate = flightMotion.w
  const orbitR = orbitOrigin.w

  // Graceful wandering orbital + figure-eight garden path strictly inside the dome volume.
  const theta = clock.mul(orbitSpeed).add(phase)
  const wobbleR = orbitR.mul(sin(theta.mul(2.0).add(phase)).mul(0.22).add(0.78))
  const px = orbitOrigin.x.add(cos(theta).mul(wobbleR))
  const pz = orbitOrigin.z.add(sin(theta).mul(wobbleR))
  const py = orbitOrigin.y.add(baseAlt).add(sin(clock.mul(1.85).add(phase.mul(2.3))).mul(0.65))

  // Forward heading tangent along circular orbit
  const fwdX = sin(theta).negate()
  const fwdZ = cos(theta)
  const rightX = cos(theta)
  const rightZ = sin(theta)

  // Symmetric wing-flapping around the butterfly's spine (positionLocal.x sign picks left/right wing)
  const wingSign = positionLocal.x.greaterThanEqual(0.0).select(float(1.0), float(-1.0))
  const wingSpan = abs(positionLocal.x)
  const flapAng = sin(clock.mul(flapRate).add(phase.mul(4.1))).mul(0.92).add(0.18)
  const lx = cos(flapAng).mul(wingSpan).mul(wingSign)
  const ly = sin(flapAng).mul(wingSpan).add(positionLocal.y)
  const lz = positionLocal.z

  const worldX = px.add(rightX.mul(lx)).add(fwdX.mul(lz))
  const worldY = py.add(ly)
  const worldZ = pz.add(rightZ.mul(lx)).add(fwdZ.mul(lz))

  mat.positionNode = vec3(worldX, worldY, worldZ)

  // Luminous jewel-toned wings brighter toward tips with gentle shimmer
  const tipGlow = clamp(wingSpan.mul(2.8), 0.0, 1.0)
  const shimmer = sin(clock.mul(flapRate.mul(0.5)).add(phase)).mul(0.18).add(1.0)
  mat.colorNode = mix(butterflyHue.mul(0.85), butterflyHue.mul(1.55).add(vec3(0.22, 0.22, 0.22)), tipGlow).mul(shimmer)
  mat.opacityNode = float(0.92)
  return mat
}

const BUTTERFLY_HUES: readonly string[] = [
  '#ffd84d', // sunlit monarch gold
  '#5bf4ff', // electric morpho cyan
  '#ff7ce0', // orchid magenta
  '#82ff8e', // emerald swallowtail
  '#ff9b52', // amber sunset
  '#b494ff', // violet glasswing
]

/**
 * Build one static `InstancedBufferGeometry` containing sculpted twin-wing butterflies for
 * every biosphere dome in a station (1 draw call, zero DynamicDrawUsage).
 */
export function buildBiosphereButterflyGeometry(domes: readonly BiosphereDomeAnchor[], palette?: ArchPalette): THREE.InstancedBufferGeometry | null {
  let totalCount = 0
  for (const d of domes) totalCount += Math.max(0, d.butterflies)
  if (totalCount === 0) return null

  const colors = palette?.id === 'moon' ? [palette.glow, palette.blossom, palette.glass] : BUTTERFLY_HUES
  // Sculpted 4-triangle butterfly wingspan (~0.52 m so clearly visible from outside the glass dome!)
  const wingPositions = new Float32Array([
    // Right forewing
    0.0, 0.0, 0.06,
    0.26, 0.02, 0.16,
    0.20, 0.0, -0.02,
    // Right hindwing
    0.0, 0.0, 0.01,
    0.19, 0.0, -0.02,
    0.11, -0.01, -0.18,
    // Left forewing
    0.0, 0.0, 0.06,
    -0.20, 0.0, -0.02,
    -0.26, 0.02, 0.16,
    // Left hindwing
    0.0, 0.0, 0.01,
    -0.11, -0.01, -0.18,
    -0.19, 0.0, -0.02,
  ])

  const geom = new THREE.InstancedBufferGeometry()
  geom.setAttribute('position', new THREE.BufferAttribute(wingPositions, 3))
  geom.instanceCount = totalCount

  const origins = new Float32Array(totalCount * 4)
  const motions = new Float32Array(totalCount * 4)
  const hues = new Float32Array(totalCount * 3)
  const tmpCol = new THREE.Color()

  let cursor = 0
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  let minX = Infinity, minY = Infinity, minZ = Infinity

  for (const dome of domes) {
    const next = archRng(dome.seed ^ 0x71c4b21)
    minX = Math.min(minX, dome.x - dome.radius)
    maxX = Math.max(maxX, dome.x + dome.radius)
    minY = Math.min(minY, dome.y)
    maxY = Math.max(maxY, dome.y + dome.radius)
    minZ = Math.min(minZ, dome.z - dome.radius)
    maxZ = Math.max(maxZ, dome.z + dome.radius)

    for (let i = 0; i < dome.butterflies; i++) {
      const orbitR = dome.radius * range(next, 0.18, 0.66)
      const baseAlt = range(next, 1.4, Math.max(2.2, dome.radius * 0.66))
      const phase = range(next, 0, Math.PI * 2)
      const dir = next() < 0.5 ? 1 : -1
      const orbitSpeed = dir * range(next, 0.24, 0.58)
      const flapRate = range(next, 9.5, 16.5)

      origins[cursor * 4] = dome.x
      origins[cursor * 4 + 1] = dome.y
      origins[cursor * 4 + 2] = dome.z
      origins[cursor * 4 + 3] = orbitR

      motions[cursor * 4] = phase
      motions[cursor * 4 + 1] = orbitSpeed
      motions[cursor * 4 + 2] = baseAlt
      motions[cursor * 4 + 3] = flapRate

      tmpCol.set(colors[Math.floor(next() * colors.length) % colors.length])
      hues[cursor * 3] = tmpCol.r
      hues[cursor * 3 + 1] = tmpCol.g
      hues[cursor * 3 + 2] = tmpCol.b
      cursor++
    }
  }

  geom.setAttribute('aOrbitOrigin', new THREE.InstancedBufferAttribute(origins, 4))
  geom.setAttribute('aFlightMotion', new THREE.InstancedBufferAttribute(motions, 4))
  geom.setAttribute('aButterflyHue', new THREE.InstancedBufferAttribute(hues, 3))
  geom.boundingBox = new THREE.Box3(new THREE.Vector3(minX, minY, minZ), new THREE.Vector3(maxX, maxY, maxZ))
  geom.boundingSphere = geom.boundingBox.getBoundingSphere(new THREE.Sphere())
  return geom
}
