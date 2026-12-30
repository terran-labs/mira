/**
 * The view from inside a liquid: a place, not an abyss.
 *
 * Water. A scattering medium in the planet's own water colour, bright near the top and falling
 * off with depth only to a floor (UNDERWATER_LIGHT_FLOOR), so the bed and the shore stay in
 * view. Objects lose their own colour toward the water's along the sight line (water.underVisibility
 * is the distance at which a tenth survives), lights are dimmed only to that same floor, moving
 * caustics play over everything under the surface (seen from above the surface too, on the
 * bed of the sea), and shafts of sunlight hang in the water when the camera is in it.
 *
 * Lava. Only when the camera itself is in lava (the cockpit view, the free camera); the chase
 * camera stays above it. An incandescent medium: orange and yellow all round, brighter
 * convection cells drifting past, darker crust fragments, brightest toward the surface so up
 * is always readable, visibility a few metres.
 *
 * All of it lives in the scene's fog node, which every material evaluates for its own pixels,
 * so there is no extra pass and nothing new to compile on a crossing: the medium blends in by
 * uniforms only.
 *
 * At a surface (within LENS_BAND of the sea, a lake, a river or lava) the medium is decided per
 * pixel where its sight line leaves the lens (drawnSurface.ts mediumHere): a half-submerged lens
 * shows a split frame, the water's fog, tint and dimmed light below the line and the air above.
 * There the light's dimming is applied per pixel in the fog node instead of to the lights.
 */
import * as T from 'three/webgpu'
import {
  Fn, If, cameraPosition, cameraWorldMatrix, cos, exp, faceDirection, float, inverseSqrt, max, min, mix, output, positionView, positionWorld,
  renderGroup, select, sin, smoothstep, time, uniform, vec2, vec3, vec4, wgslFn,
} from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { defineParam, params } from '../../../shared/params'
import { waterDepthZones, waterMireNightGlow } from '../../../shared/previewParams'
import {
  ALGAL_BANDS, ALGAL_FROM, ALGAL_TO, BAND_LEVEL, BIOFILM_LEVEL, BOUNCE_LEVEL, MIRE_AMBER, MIRE_JADE, MIRE_LOOK, MIRE_OLIVE, MIST_FALLOFF, MIST_HEIGHT,
  MIST_LEVEL, MURK_LEVEL, UNDERSIDE_LEVEL, VENT_HEIGHT, VENT_LEVEL, VENT_RADIUS, VENT_SPREAD, mireGlowStrength, mireGlowUniforms, mireSkyGlow, setMireVents,
} from './mireGlow'
import { seaLevel } from '../seaLevel'
import { DRY_POCKETS, dryPockets, pocketSurface } from './dryPocket'
import type { Game } from '../../core/Game'
import type { Terrain } from '../Terrain'
import { paletteFor } from '../terrain/palettes'
import { cameraInLava, cameraInPocket, cameraInWater, cameraInWaterNode, liquidDaylight } from './daylight'
import { LENS_BAND, drawnSeaNearNow, lensBlend, lensCockpitDryNode, lensCoverNow, lensNearSeaNow, mediumHere, resetDrawnSea, setLensCamera, setLensCockpitDry, setLensPlane, undersideHaze, waterSplitView } from './drawnSurface'
import { activeCockpitTopY, isInsideActiveCockpit, outsideCockpit, syncCutout } from './vehicleCutout'
import { callLavaMedium } from './lavaMedium'
import { underwaterShafts } from './shafts'
import { liquidsAhead } from './liquidsAhead'
import { waterSceneCopy } from './refraction'
import { sunCoverLight, syncSunCover } from './sunCover'
import { shadeAt } from '../terrain/seamShift'
import { caveAccessAt } from '../sky/terminatorNodes'
import { waterClarity, waterNightLight, waterCausticDepth } from './params'
import { fogLayersOf, fogSource, materialAir, scaleSourceFog, type FogLayerValues } from '../weather/fog'
import { seaLeadsWanted } from '../../../shared/seaLeadParams'
import { resetWaterSplitSurface, setWaterSplitSurface } from './sideOfSurface'
import { waterField } from '../weather/waterLevelMap'
import { resetWaterSight, waterSight } from './sight'
import { CAUSTIC_FACE_FROM, CAUSTIC_FACE_TO, CAUSTIC_FADE_FROM, CAUSTIC_FADE_TO, CAUSTIC_NO_LEVEL, CAUSTIC_RIVER_SLOTS, CAUSTIC_SKY_FROM, CAUSTIC_SKY_TO, CAUSTIC_WATERFALL_MAX_SLOPE, UNDERWATER_DEFAULTS, type UnderwaterSettings, underwaterExposureScale, underwaterLook, underwaterRamp, causticDepthRange, underwaterLighting } from './waterEffectsMath'
import { type WaterBody, primaryWaterBody, waterBodyAt } from './waterBody'
import type { TerrainData } from '../terrain/generate'
import { riverCaustics, riverCausticScale, waterCausticRefine, waterCausticSky, waterCausticSpeed } from './caustics'
import { wetShare } from './projectedLight'
import {
  CAUSTIC_FOCUS_REACH, CAUSTIC_LOOP_SECONDS, CAUSTIC_PEAK, CAUSTIC_PIXEL_BLUR, CAUSTIC_PIXEL_SOFT, CAUSTIC_PIXEL_WAVES, WATER_BEND,
  causticSunPath, causticSunShare,
} from './causticOptics'
import { WakeCaustics, wakeTier } from './wakeCaustics'
import {
  CAUSTIC_FRUSTUM_TURN_PAD_MAX_RAD, CAUSTIC_VISIBILITY_HOLD_S, CausticMap, WetBedGrid,
  type CausticBedVisibilityInput, type CausticVisibilityCavern,
  causticBedVisible, causticMapCompiled, causticMapLight, causticMapOn,
} from './causticMap'
import { alpineIceLine } from '../terrain/alpineIce'
import { KIND_VOLCANIC, isLandlocked } from '../terrain/settings'
import { nearestImage, wrapCoord } from '../../../shared/wrap'

type N = any // TSL node

export const waterUnderwater = defineParam<boolean>({ id: 'water.underwater', label: 'Underwater camera', group: 'Water', scope: 'client', default: true })
/** How much light there is under water. 1 ships; the floor with depth holds at any setting. */
export const waterUnderBrightness = defineParam({ id: 'water.underBrightness', label: 'Underwater brightness', group: 'Water', scope: 'client', default: 1, min: 0.3, max: 2, step: 0.05 })
/** Metres at which a tenth of an object's colour survives under water. */
export const waterUnderVisibility = defineParam({ id: 'water.underVisibility', label: 'Underwater visibility (m)', group: 'Water', scope: 'client', default: 38, min: 8, max: 120, step: 1 })
/** Caustics and light shafts under water. 0 turns both off. */
export const waterCaustics = defineParam({ id: 'water.caustics', label: 'Caustics and light shafts', group: 'Water', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })

/** Snell's window in cosine space, softened around the critical angle (cos 48.6 degrees). */
export const SNELL_EDGE_LO = 0.62
export const SNELL_EDGE_HI = 0.7

// The sky, distant land and the wave underside must agree even when no light from
// the object survives. Use the drawn ray before refraction on all three (#1584).
export function openWaterLight(viewY: T.Node<'float'>, sunY: T.Node<'float'>, shafts: T.Node<'float'>) {
  const downwelling = smoothstep(-0.15, SNELL_EDGE_HI, viewY).mul(0.55).mul(smoothstep(0, 0.25, sunY))
  return downwelling.add(1).mul(shafts.add(1))
}

/** Surface contrast remaining after the water column, including the soft last tenth. */
export function submergedContrast(kept: T.Node<'float'>) {
  return kept.mul(smoothstep(0, 0.1, kept))
}

export function submergedColour(incident: T.Node<'vec3'>, open: T.Node<'vec3'>, kept: T.Node<'float'>, emerges?: T.Node<'bool'>) {
  const residual = submergedContrast(kept)
  return mix(open, incident, emerges ? select(emerges, kept, residual) : residual)
}

// Post effects run after scene fog. Share its eased amount by camera so they can fade
// atmospheric overlays without changing their graph or affecting reflection captures.
const cameraAmounts = new WeakMap<T.Camera, number>()
export function underwaterAmountForCamera(camera: T.Camera): number { return cameraAmounts.get(camera) ?? 0 }
const cameraMedia = new WeakMap<T.Camera, CameraMedium>()
export function cameraMediumFor(camera: T.Camera): Readonly<CameraMedium> | undefined { return cameraMedia.get(camera) }

/**
 * Which liquid the camera's lens is in, and how deep: the hook for the audio system's
 * submerged state (muffling) and anything else that should change with the view rather than
 * with the vehicle. `amount` is the eased 0..1 blend the picture uses.
 */
export interface CameraMedium { kind: 'water' | 'lava' | null; depth: number; amount: number }
const medium: CameraMedium = { kind: null, depth: 0, amount: 0 }
export function cameraMedium(): Readonly<CameraMedium> { return medium }

/** Narrow seam on AlienSkyMesh: see src/world/sky/AlienSkyMesh.ts. */
interface SkySeam { underwaterCamera: T.Camera | null; underwaterAmount: number; underwaterExtinction?: number; underwaterTint: { value: T.Vector3 }; underwaterShaftState?: { value: T.Vector2 }; sunDirection?: { value: T.Vector3 }; ensureLiquidMedia?: (needWater: boolean, needLava: boolean) => void }
interface LightState {
  light: T.Light
  before: number
  applied: number
  red: number
  appliedRed: number
  green: number
  appliedGreen: number
  blue: number
  appliedBlue: number
  groundRed: number
  appliedGroundRed: number
  groundGreen: number
  appliedGroundGreen: number
  groundBlue: number
  appliedGroundBlue: number
}

const srgbToLinear = (hex: number): [number, number, number] => {
  const c = new T.Color(hex)
  return [c.r, c.g, c.b]
}

/** Lava seen from inside: rich incandescent molten orange-red furnace light (#477), tuned so brightest convection veins bloom gently without washing out the screen. */
const LAVA_GLOW = new T.Vector3(1.12, 0.21, 0.022)
/** Metres of lava at which a tenth of an object's colour survives: dense fiery furnace yet crisp near hull & readable caldera slopes. */
const LAVA_VISIBILITY = 24

/** Wave troughs can sit below sea level. Only solid receivers catch focused sunlight. */
export const waterSurfaceMaterials = new WeakSet<T.Material>()
/** Lava surfaces (MeshBasicNodeMaterial) share the molten furnace far-colour fog when viewed from inside lava (#655). */
export const lavaSurfaceMaterials = new WeakSet<T.Material>()

/** The air fog each underwater fog node wraps (see the constructor). */
const airUnder = new WeakMap<object, unknown>()
/**
 * The air fog behind the scene fog node: the one an underwater fog node wraps, or the node
 * itself, so the shared atmosphere can use the weather beneath the underwater wrapper.
 */
export function airFogOf(fogNode: unknown): unknown {
  return fogNode && typeof fogNode === 'object' ? airUnder.get(fogNode) ?? fogNode : fogNode
}

/**
 * Single-scope water-surface fog composer registered per Underwater fogNode.
 * Evaluates air fog and fog banks only for the transition across the waterline.
 */
export type WaterFogComposer = (
  plain: T.Node<'vec4'>,
  composeAbove: (seenRgb: N, layers: FogLayerValues) => N,
  evalAirLayers: () => FogLayerValues,
) => T.Node<'vec4'>
const waterFogComposerByNode = new WeakMap<object, WaterFogComposer>()
export function waterFogComposerOf(fogNode: unknown): WaterFogComposer | null {
  return fogNode && typeof fogNode === 'object' ? waterFogComposerByNode.get(fogNode) ?? null : null
}

const MIRE_JADE_V = vec3(...MIRE_JADE)
const MIRE_OLIVE_V = vec3(...MIRE_OLIVE)
const MIRE_AMBER_V = vec3(...MIRE_AMBER)
const mireBlendArr = (t: number): [number, number, number] => [
  MIRE_JADE[0] + (MIRE_AMBER[0] - MIRE_JADE[0]) * t,
  MIRE_JADE[1] + (MIRE_AMBER[1] - MIRE_JADE[1]) * t,
  MIRE_JADE[2] + (MIRE_AMBER[2] - MIRE_JADE[2]) * t,
]
const mireBlendV = (t: number) => vec3(...mireBlendArr(t))
const MIRE_BOUNCE_ARR = mireBlendArr(0.5)
const MIRE_MIST_ARR = mireBlendArr(0.25)
const MIRE_SHEEN_ARR = mireBlendArr(0.35)
const MIRE_BOUNCE_V = vec3(...MIRE_BOUNCE_ARR)
const MIRE_MIST_V = vec3(...MIRE_MIST_ARR)
const MIRE_SHEEN_V = vec3(...MIRE_SHEEN_ARR)
const fh = (x: number) => `${Number(x).toFixed(5)}h`
const v3h = (c: readonly [number, number, number]) => `vec3<f16>(${fh(c[0])}, ${fh(c[1])}, ${fh(c[2])})`

/**
 * The light the waves focus on one point of the bed, worked out for that pixel alone (#1469,
 * causticOptics.ts): a multiple of the unfocused light, above 1 where rays converge and below it
 * where they spread. Seven waves, no texture and no pass, so it is what a phone, a desktop at
 * Medium and WebGL 2 draw; the traced map (causticMap.ts) stands in for it where a device carries it.
 *
 * `at` is where the point's sunlight entered the water, `depth` the metres of water along its ray,
 * `footprint` half the pixel's width on the bed. Depth and footprint blur the waves before they are
 * summed, so a far pixel reads the mean and never shimmers. Phases are kept in full precision: a
 * world position times a wave number runs to tens of thousands of radians.
 */
const causticPatternWaves = Fn(([at, depth, footprint, refine, clock]: [N, N, N, N, N]) => {
  // A slow bend of the lookup keeps long straight runs out of seven waves.
  const y = at.add(vec2(
    sin(at.y.mul(0.83).add(sin(at.x.mul(0.37)).mul(1.7))),
    sin(at.x.mul(0.71).add(sin(at.y.mul(0.43)).mul(1.3)).add(2)),
  ).mul(min(depth.div(3), 1.6).mul(0.42))).toVar()
  // The focusing depth levels off (CAUSTIC_FOCUS_REACH): one ray to a point cannot draw what lies past the first fold.
  const bend = float(WATER_BEND * CAUSTIC_FOCUS_REACH).mul(float(1).sub(exp(depth.div(-CAUSTIC_FOCUS_REACH)))).toVar()
  const blur = depth.mul(CAUSTIC_PIXEL_BLUR)
  // A quarter of the blur's width squared: causticFilter's own term.
  const spread = footprint.mul(footprint).mul(4).add(blur.mul(blur)).mul(0.25).toVar()
  const amps = CAUSTIC_PIXEL_WAVES.map(w => {
    const d = spread.mul(w.kx * w.kx + w.kz * w.kz).add(1)
    return float(w.amp).div(d.mul(d)).toVar()
  })
  const phases = CAUSTIC_PIXEL_WAVES.map(w => clock.mul(-w.turns * 2 * Math.PI / CAUSTIC_LOOP_SECONDS).add(w.phase).toVar())
  const x = vec2(y).toVar()
  If(refine.greaterThan(0.5), () => {
    const slope = vec2(0).toVar()
    CAUSTIC_PIXEL_WAVES.forEach((w, i) => {
      slope.addAssign(vec2(w.kx, w.kz).mul(cos(y.x.mul(w.kx).add(y.y.mul(w.kz)).add(phases[i])).mul(amps[i])))
    })
    x.addAssign(slope.mul(bend))
  })
  const sxx = float(0).toVar(), sxz = float(0).toVar(), szz = float(0).toVar()
  CAUSTIC_PIXEL_WAVES.forEach((w, i) => {
    const s = sin(x.x.mul(w.kx).add(x.y.mul(w.kz)).add(phases[i])).mul(amps[i]).toVar()
    sxx.addAssign(s.mul(w.kx * w.kx)); sxz.addAssign(s.mul(w.kx * w.kz)); szz.addAssign(s.mul(w.kz * w.kz))
  })
  const cross = bend.mul(sxz)
  const det = bend.mul(sxx).add(1).mul(bend.mul(szz).add(1)).sub(cross.mul(cross))
  return inverseSqrt(det.mul(det).add(CAUSTIC_PIXEL_SOFT)).min(CAUSTIC_PEAK)
}).setLayout({
  name: 'causticPatternWaves',
  type: 'float',
  inputs: [
    { name: 'atEntry', type: 'vec2' }, { name: 'rayDepth', type: 'float' }, { name: 'footprint', type: 'float' },
    { name: 'refine', type: 'float' }, { name: 'clock', type: 'float' },
  ],
})

/** One depth per receiver. A zero-length reach is a pool. Taper the water column inside
 * the rim before taking the union, so overlapping reaches cannot stamp rings on each other. */
const inlandDepth = Fn(([at, a, d]: [N, N, N]) => {
  const relative = at.xz.sub(a.xz).toVar()
  const t = relative.dot(d.xz).mul(d.w).clamp(0, 1).toVar()
  const offset = relative.sub(d.xz.mul(t)).toVar()
  const wet = wetShare(a.w, offset.dot(offset))
  return a.y.add(d.y.mul(t)).sub(at.y).mul(wet)
}).setLayout({
  name: 'inlandDepth',
  type: 'float',
  inputs: [{ name: 'atPoint', type: 'vec3' }, { name: 'segA', type: 'vec4' }, { name: 'segD', type: 'vec4' }],
})

/** Pure WGSL helper for Mire night biofilm mats and overhang bounce. */
const mireBiofilmFn = Fn(([p, up, below, tNow]: [N, N, N, N]) => {
  const glow = vec3(0).toVar()
  If(up.greaterThan(0.15), () => {
    const a = sin(p.x.mul(0.19).add(sin(p.z.mul(0.13)).mul(1.7))).mul(sin(p.z.mul(0.23).sub(sin(p.x.mul(0.11)).mul(1.3))))
    const fine = sin(p.x.mul(0.71).add(p.z.mul(0.37))).mul(sin(p.z.mul(0.83).sub(p.x.mul(0.29))))
    const matIn = a.mul(0.72).add(fine.mul(0.28)).add(0.22).toVar()
    If(matIn.greaterThan(0.08), () => {
      const mats = smoothstep(0.08, 0.62, matIn)
      const breath = sin(tNow.mul(0.17).add(p.x.mul(0.043)).add(p.z.mul(0.031))).mul(0.18).add(0.82)
      const warm = sin(p.x.mul(0.057).sub(p.z.mul(0.049))).mul(0.5).add(0.5).mul(0.45)
      const upH = smoothstep(0.15, 0.6, up)
      glow.assign(mix(MIRE_JADE_V, MIRE_AMBER_V, warm).mul(mats.mul(breath).mul(upH).mul(BIOFILM_LEVEL)))
    })
  }).ElseIf(up.lessThan(-0.15).and(below.greaterThan(4)), () => {
    glow.assign(MIRE_BOUNCE_V.mul(smoothstep(0.15, 0.6, up.negate()).mul(smoothstep(4, 22, below)).mul(BOUNCE_LEVEL)))
  })
  return glow
}, { p: 'vec3', up: 'float', below: 'float', tNow: 'float', return: 'vec3' })

/** Pure WGSL helper for Mire suspended algal bands (emitted once instead of duplicated twice inline). */
const algalBandFn = Fn(([depth]: [N]) => {
  const b = float(0).toVar()
  If(depth.greaterThan(ALGAL_FROM).and(depth.lessThan(ALGAL_TO)), () => {
    const sum = float(0).toVar()
    for (const [at, half] of ALGAL_BANDS) {
      const d = depth.sub(at).mul(1 / half).toVar()
      sum.addAssign(exp(d.mul(d).negate()))
    }
    const fLo = smoothstep(ALGAL_FROM, ALGAL_FROM + 4, depth)
    const fHi = float(1).sub(smoothstep(ALGAL_TO - 6, ALGAL_TO, depth))
    b.assign(sum.min(1).mul(fLo).mul(fHi))
  })
  return b
}, { depth: 'float', return: 'float' })

/**
 * Pure WGSL helper for a single Mire fissure vent wisp (emitted once and called per vent).
 * A typed function's parameter names go into the shader as written: none may be a GLSL reserved word.
 * This one was `flat`, which is one; every WebGL 2 fragment shader carrying it failed to compile (issue 445).
 */
const mireVentWispFn = Fn(([vent, camPos, view, waterDist, flatView, invFlatSq, thick, extinction, tNow]: [N, N, N, N, N, N, N, N, N]) => {
  const out = float(0).toVar()
  If(vent.w.greaterThan(0.5), () => {
    const along = vent.xz.sub(camPos.xz).dot(flatView).mul(invFlatSq).clamp(0, waterDist).toVar()
    const at = camPos.add(view.mul(along)).toVar()
    const height = at.y.sub(vent.y).toVar()
    If(height.greaterThan(0).and(height.lessThan(VENT_HEIGHT)), () => {
      const rawOff = at.xz.sub(vent.xz).toVar()
      const radius = height.mul(VENT_SPREAD).add(VENT_RADIUS).toVar()
      const swayAmp = height.mul(0.04).add(0.25).toVar()
      const maxR = radius.mul(3.1).add(swayAmp).toVar()
      If(rawOff.dot(rawOff).lessThan(maxR.mul(maxR)), () => {
        const sway = vec2(sin(height.mul(0.35).add(tNow.mul(0.6)).add(vent.x)), sin(height.mul(0.28).sub(tNow.mul(0.5)).add(vent.z))).mul(swayAmp)
        const off = rawOff.sub(sway).toVar()
        const offSq = off.dot(off).toVar()
        const rSq = radius.mul(radius).toVar()
        If(offSq.lessThan(rSq.mul(12)), () => {
          const hFade = smoothstep(0, 1.5, height).mul(float(1).sub(smoothstep(VENT_HEIGHT * 0.45, VENT_HEIGHT, height)))
          const wisp = exp(offSq.div(rSq).negate()).mul(hFade)
          out.assign(wisp.mul(thick).mul(exp(along.mul(extinction).negate())).mul(VENT_LEVEL))
        })
      })
    })
  })
  return out
}, { vent: 'vec4', camPos: 'vec3', view: 'vec3', waterDist: 'float', flatView: 'vec2', invFlatSq: 'float', thick: 'float', extinction: 'float', tNow: 'float', return: 'float' })

/** Pure WGSL helper for Mire water-column murk, algal bands, bed mist, and underside sheen. */
const mireWaterGlowFn = Fn(([camPos, view, waterDist, cLevel, kept, extinction, emergesF, isSurf, tNow]: [N, N, N, N, N, N, N, N, N]) => {
  const medium = float(1).sub(kept)
  const reach = waterDist.min(34).toVar()
  const mid = camPos.add(view.mul(reach.mul(0.5))).toVar()
  const patch = sin(mid.x.mul(0.07).add(tNow.mul(0.05))).mul(sin(mid.z.mul(0.09).sub(tNow.mul(0.04)))).mul(sin(mid.y.mul(0.11).add(tNow.mul(0.03)))).mul(0.3).add(0.7)
  const camDepth = cLevel.sub(camPos.y).toVar()
  const bands = algalBandFn(camDepth.sub(view.y.mul(reach.mul(0.3)))).add(algalBandFn(camDepth.sub(view.y.mul(reach.mul(0.8))))).mul(0.5)
  const glow = MIRE_OLIVE_V.mul(patch.mul(MURK_LEVEL)).add(MIRE_JADE_V.mul(bands.mul(BAND_LEVEL))).mul(medium).toVar()
  If(emergesF.lessThan(0.5), () => {
    const endDepth = camDepth.sub(view.y.mul(waterDist)).toVar()
    If(endDepth.greaterThan(8), () => {
      const inMist = waterDist.min(float(MIST_HEIGHT).div(view.y.abs().max(0.12))).toVar()
      const amount = float(1).sub(exp(inMist.mul(-1 / (MIST_FALLOFF * 3))))
      const far = exp(waterDist.sub(inMist.mul(0.5)).mul(extinction).negate())
      glow.addAssign(MIRE_MIST_V.mul(amount.mul(far).mul(smoothstep(8, 20, endDepth)).mul(MIST_LEVEL)))
    })
  })
  If(view.y.greaterThan(0.02), () => {
    const toSurface = camDepth.max(0).div(view.y).toVar()
    If(isSurf.greaterThan(0.5).or(waterDist.greaterThanEqual(toSurface.mul(0.97))), () => {
      const at = camPos.xz.add(view.xz.mul(toSurface)).toVar()
      const mottle = sin(at.x.mul(0.21).add(tNow.mul(0.08))).mul(sin(at.y.mul(0.17).sub(tNow.mul(0.06)))).mul(0.4)
        .add(sin(at.x.mul(0.57).sub(at.y.mul(0.43)).add(tNow.mul(0.05))).mul(0.15)).add(0.55)
      glow.addAssign(MIRE_SHEEN_V.mul(mottle.mul(exp(toSurface.min(waterDist).mul(extinction).negate())).mul(smoothstep(0.02, 0.3, view.y)).mul(UNDERSIDE_LEVEL)))
    })
  })
  return glow
}, { camPos: 'vec3', view: 'vec3', waterDist: 'float', cLevel: 'float', kept: 'float', extinction: 'float', emergesF: 'float', isSurf: 'float', tNow: 'float', return: 'vec3' })

const mireBiofilmF16 = wgslFn(`
fn mireBiofilmF16(p : vec3<f32>, up : f32, below : f32, tNow : f32) -> vec3<f32> {
  if (up > 0.15) {
    let a = f16(sin(p.x * 0.19 + sin(p.z * 0.13) * 1.7) * sin(p.z * 0.23 - sin(p.x * 0.11) * 1.3));
    let fine = f16(sin(p.x * 0.71 + p.z * 0.37) * sin(p.z * 0.83 - p.x * 0.29));
    let matIn = a * 0.72h + fine * 0.28h + 0.22h;
    if (matIn > 0.08h) {
      let mats = smoothstep(0.08h, 0.62h, matIn);
      let breath = f16(sin(tNow * 0.17 + p.x * 0.043 + p.z * 0.031)) * 0.18h + 0.82h;
      let warm = (f16(sin(p.x * 0.057 - p.z * 0.049)) * 0.5h + 0.5h) * 0.45h;
      let upH = smoothstep(0.15h, 0.6h, f16(up));
      return vec3<f32>(mix(${v3h(MIRE_JADE)}, ${v3h(MIRE_AMBER)}, warm) * (mats * breath * upH * ${fh(BIOFILM_LEVEL)}));
    }
    return vec3<f32>(0.0);
  }
  if (up < -0.15 && below > 4.0) {
    let f = smoothstep(0.15h, 0.6h, f16(-up)) * smoothstep(4.0h, 22.0h, f16(min(below, 22.0))) * ${fh(BOUNCE_LEVEL)};
    return vec3<f32>(${v3h(MIRE_BOUNCE_ARR)} * f);
  }
  return vec3<f32>(0.0);
}
`)

const mireVentWispF16 = wgslFn(`
fn mireVentWispF16(
  vent : vec4<f32>, camPos : vec3<f32>, view : vec3<f32>, waterDist : f32,
  flatView : vec2<f32>, invFlatSq : f32, thick : f32, extinction : f32, tNow : f32
) -> f32 {
  if (vent.w <= 0.5) { return 0.0; }
  let along = clamp(dot(vent.xz - camPos.xz, flatView) * invFlatSq, 0.0, waterDist);
  let at = camPos + view * along;
  let height = at.y - vent.y;
  if (height <= 0.0 || height >= ${VENT_HEIGHT.toFixed(1)}) { return 0.0; }
  let rawOff = at.xz - vent.xz;
  let radius = height * ${VENT_SPREAD} + ${VENT_RADIUS};
  let swayAmp = height * 0.04 + 0.25;
  let maxR = radius * 3.1 + swayAmp;
  if (dot(rawOff, rawOff) >= maxR * maxR) { return 0.0; }
  let sway = vec2<f32>(sin(height * 0.35 + tNow * 0.6 + vent.x), sin(height * 0.28 - tNow * 0.5 + vent.z)) * swayAmp;
  let off = rawOff - sway;
  let offSq = dot(off, off);
  let rSq = radius * radius;
  if (offSq >= rSq * 12.0) { return 0.0; }
  let hFade = f16(smoothstep(0.0, 1.5, height) * (1.0 - smoothstep(${(VENT_HEIGHT * 0.45).toFixed(2)}, ${VENT_HEIGHT.toFixed(1)}, height)));
  let wisp = f16(exp(-offSq / rSq)) * hFade;
  return f32(wisp * f16(thick) * f16(exp(-along * extinction)) * ${fh(VENT_LEVEL)});
}
`)

const ALGAL_BANDS_WGSL = ALGAL_BANDS.map(([at, half]) =>
  `{ let d = (depth - ${at.toFixed(2)}) * ${(1 / half).toFixed(6)}; sum += exp(-(d * d)); }`,
).join(' ')

const mireWaterGlowF16 = wgslFn(`
fn mireWaterGlowF16(
  camPos : vec3<f32>, view : vec3<f32>, waterDist : f32, cLevel : f32,
  kept : f32, extinction : f32, emergesF : f32, isSurf : f32, tNow : f32
) -> vec3<f32> {
  let medium = 1.0h - f16(clamp(kept, 0.0, 1.0));
  let reach = min(waterDist, 34.0);
  let mid = camPos + view * (reach * 0.5);
  let murkPatch = f16(sin(mid.x * 0.07 + tNow * 0.05) * sin(mid.z * 0.09 - tNow * 0.04) * sin(mid.y * 0.11 + tNow * 0.03)) * 0.3h + 0.7h;
  let camDepth = cLevel - camPos.y;
  var bands : f16 = 0.0h;
  for (var bi = 0; bi < 2; bi = bi + 1) {
    let depth = camDepth - view.y * reach * select(0.8, 0.3, bi == 0);
    if (depth > ${ALGAL_FROM.toFixed(1)} && depth < ${ALGAL_TO.toFixed(1)}) {
      var sum = 0.0;
      ${ALGAL_BANDS_WGSL}
      let fLo = f16(smoothstep(${ALGAL_FROM.toFixed(1)}, ${(ALGAL_FROM + 4).toFixed(1)}, depth));
      let fHi = 1.0h - f16(smoothstep(${(ALGAL_TO - 6).toFixed(1)}, ${ALGAL_TO.toFixed(1)}, depth));
      bands += min(f16(sum), 1.0h) * fLo * fHi;
    }
  }
  bands *= 0.5h;
  var glow = (${v3h(MIRE_OLIVE)} * (murkPatch * ${fh(MURK_LEVEL)}) + ${v3h(MIRE_JADE)} * (bands * ${fh(BAND_LEVEL)})) * medium;
  if (emergesF < 0.5) {
    let endDepth = camDepth - view.y * waterDist;
    if (endDepth > 8.0) {
      let inMist = min(waterDist, ${MIST_HEIGHT.toFixed(2)} / max(abs(view.y), 0.12));
      let amount = 1.0h - f16(exp(inMist * ${(-1 / (MIST_FALLOFF * 3)).toFixed(6)}));
      let far = f16(exp(-(waterDist - inMist * 0.5) * extinction));
      glow += ${v3h(MIRE_MIST_ARR)} * (amount * far * f16(smoothstep(8.0, 20.0, endDepth)) * ${fh(MIST_LEVEL)});
    }
  }
  if (view.y > 0.02) {
    let toSurface = max(camDepth, 0.0) / view.y;
    if (isSurf > 0.5 || waterDist >= toSurface * 0.97) {
      let at = camPos.xz + view.xz * toSurface;
      let mottle = f16(sin(at.x * 0.21 + tNow * 0.08) * sin(at.y * 0.17 - tNow * 0.06)) * 0.4h
        + f16(sin(at.x * 0.57 - at.y * 0.43 + tNow * 0.05)) * 0.15h + 0.55h;
      let sFade = f16(exp(-min(toSurface, waterDist) * extinction)) * f16(smoothstep(0.02, 0.3, view.y));
      glow += ${v3h(MIRE_SHEEN_ARR)} * (mottle * sFade * ${fh(UNDERSIDE_LEVEL)});
    }
  }
  return vec3<f32>(glow);
}
`)

const callMireBiofilm = (p: N, up: N, below: N, tNow: N): N => Fn((_: unknown[], builder: N) => {
  if (useShaderF16(builder)) {
    enableF16(builder)
    return mireBiofilmF16({ p, up, below, tNow })
  }
  return mireBiofilmFn(p, up, below, tNow)
})()

const callMireVentWisp = (vent: N, camPos: N, view: N, waterDist: N, flatView: N, invFlatSq: N, thick: N, extinction: N, tNow: N): N => Fn((_: unknown[], builder: N) => {
  if (useShaderF16(builder)) {
    enableF16(builder)
    return mireVentWispF16({ vent, camPos, view, waterDist, flatView, invFlatSq, thick, extinction, tNow })
  }
  return mireVentWispFn(vent, camPos, view, waterDist, flatView, invFlatSq, thick, extinction, tNow)
})()

const callMireWaterGlow = (camPos: N, view: N, waterDist: N, cLevel: N, kept: N, extinction: N, emergesF: N, isSurf: N, tNow: N): N => Fn((_: unknown[], builder: N) => {
  if (useShaderF16(builder)) {
    enableF16(builder)
    return mireWaterGlowF16({ camPos, view, waterDist, cLevel, kept, extinction, emergesF, isSurf, tNow })
  }
  return mireWaterGlowFn(camPos, view, waterDist, cLevel, kept, extinction, emergesF, isSurf, tNow)
})()

/** Installed after Environment, before the first frame. Crossings change uniforms only. */
export class Underwater {
  private tint = uniform(new T.Color())
  private farGlow = uniform(new T.Vector3())
  private tintHue = uniform(new T.Vector3(1, 1, 1))
  private extinction = uniform(0.06)
  private blend = uniform(0)
  /**
   * The seabed dome's air the camera is in (#542): centre on its floor and radius (xyz, w), and 1 in
   * `inPocket` while the camera is inside one under the sea. A sight line's water then starts where
   * it leaves the glass, so the dome's air is clear and the sea beyond it is deep. 0 otherwise: the
   * fog node takes one compare and does what it always did.
   */
  private pocket = uniform(new T.Vector4(0, 0, 0, 0))
  private inPocket = uniform(0)
  /** 0 water, 1 lava: which medium the blend shows. */
  private lava = uniform(0)
  /** Height of the water surface around the camera for Snell exit, shafts and underwater haze. */
  private causticLevel = uniform(CAUSTIC_NO_LEVEL)
  /** Global sea surface height for bed caustics and column absorption (-1e9 when dry, frozen, or landlocked). */
  private bedSeaLevel = uniform(CAUSTIC_NO_LEVEL)
  /** Active elevated lake/pool caustic footprint: (cx, cz, radiusSq, surface); radiusSq <= 0 when inactive (#1315). */
  private causticDisc = uniform(new T.Vector4(0, 0, 0, CAUSTIC_NO_LEVEL))
  /** Number of active elevated river capsule segments (0..CAUSTIC_RIVER_SLOTS); 0 skips all river checks (#1315). */
  private riverSegCount = uniform(0)
  /** Plain renderGroup uniforms (no uniformArray: zero extra UBO bindings) for local river capsules (#1315). */
  private riverSegA = Array.from({ length: CAUSTIC_RIVER_SLOTS }, () => uniform(new T.Vector4(0, CAUSTIC_NO_LEVEL, 0, 0)))
  private riverSegD = Array.from({ length: CAUSTIC_RIVER_SLOTS }, () => uniform(new T.Vector4(0, 0, 0, 0)))
  private causticGain = uniform(1)
  private sunDirection = uniform(new T.Vector3(0, 1, 0))
  /** Metres away from the sun, for each metre of depth, back to where a point's light entered the water (causticSunPath). */
  private causticSunShift = uniform(new T.Vector2(0, 0))
  /** Metres of water along the sun's ray for each metre of depth. */
  private causticPath = uniform(1)
  /** The sun's own share of the bed's light, the part the waves can focus (causticSunShare). */
  private causticShare = uniform(1)
  /** 1 where each pixel steps once back along its ray (water.causticRefine). */
  private causticRefine = uniform(1)
  /** Seconds into the waves' loop, wrapped at CAUSTIC_LOOP_SECONDS so phases keep their precision. */
  private causticClock = uniform(0)
  private readonly causticMap = new CausticMap()
  private wake?: WakeCaustics
  private readonly sunPath = { x: 0, z: 0, length: 1 }
  /** Strength and bounded phase offset for the current. Never scale world coordinates by flow. */
  private ripple = new T.Vector2()
  private currentLight = uniform(this.ripple).setGroup(renderGroup).onRenderUpdate(frame =>
    this.ripple.set(riverCaustics.value, Math.sin(frame.time * riverCausticScale.value) * 0.35))
  /** The planet's shallow water colour, normalised to its brightest channel: what water passes. */
  private seaHue = uniform(new T.Vector3(0.05, 1, 0.93))
  /** Per-metre loss along a sight line through water seen from above: 2.3 / water.clarity. */
  private columnLoss = uniform(0.23)
  /** CPU-precomputed -(1.25 - seaHue) * columnLoss for water-column absorption seen from above. */
  private columnAbsorbRate = uniform(new T.Vector3(-0.276, -0.0575, -0.0736))
  /** The water's light transmission, applied per pixel while the medium is decided per pixel; else 1. */
  private pixelTransmission = uniform(1)
  private fogNode!: T.Node
  private readonly savedFog: T.Scene['fogNode']
  private mireInGraph = false
  private marshMistInGraph = false
  private waterInGraph = true
  private lavaInGraph = true
  private readonly installFogNode: (includeWater: boolean, includeLava: boolean, includeMire: boolean) => void
  private savedEnvironment = 1
  private appliedEnvironment = 1
  private lights: LightState[] = []
  private readonly lightPool: LightState[] = []
  private readonly lightingOut = { ambient: 1, direct: 1 }
  private readonly lookOut = { transmission: 1, extinction: 0.06, red: 0, green: 0, blue: 0 }
  private active = false
  private readonly skyGlow: [number, number, number] = [0, 0, 0]
  private readonly settings: UnderwaterSettings = { ...UNDERWATER_DEFAULTS, shallow: [...UNDERWATER_DEFAULTS.shallow], deep: [...UNDERWATER_DEFAULTS.deep] }
  private look = -1

  constructor(private game: Game, private terrain: Terrain) {
    const surfaceLook = underwaterLook(0)
    this.tint.value.setRGB(surfaceLook.red, surfaceLook.green, surfaceLook.blue)
    this.syncTintHue()
    for (const u of [
      this.pocket, this.inPocket, this.tint, this.tintHue, this.extinction, this.blend, this.lava, this.causticLevel, this.bedSeaLevel,
      this.causticDisc, this.riverSegCount, ...this.riverSegA, ...this.riverSegD, this.causticGain,
      this.sunDirection, this.causticSunShift, this.causticPath, this.causticShare, this.causticRefine, this.causticClock, this.seaHue, this.columnLoss,
      this.columnAbsorbRate, this.pixelTransmission, this.farGlow,
    ]) {
      (u as unknown as { setGroup(g: unknown): { onRenderUpdate(f: () => unknown): void } }).setGroup(renderGroup).onRenderUpdate(() => u.value)
    }
    this.savedFog = game.scene.fogNode
    const air = (this.savedFog ?? output) as T.Node<'vec4'>
    const {
      pocket, inPocket, tint, tintHue, extinction, blend, lava, causticLevel, bedSeaLevel, causticDisc, riverSegCount,
      riverSegA, riverSegD, causticGain, sunDirection, causticSunShift, causticPath, causticShare, causticRefine, causticClock, currentLight,
      columnAbsorbRate, pixelTransmission,
    } = this
    // The Mire's night glow (mireGlow.ts): 0 everywhere else, so every branch below is skipped.
    const mire: N = mireGlowUniforms.strength
    const mireVentCol = mireBlendV(0.55)
    const depths = new T.Vector2()
    let lastCausticDepthVal = NaN
    const causticDepth = uniform(depths).setGroup(renderGroup).onRenderUpdate(() => {
      const v = waterCausticDepth.value
      if (v !== lastCausticDepthVal) {
        lastCausticDepthVal = v
        const range = causticDepthRange(v)
        depths.set(range.above, range.submerged)
      }
      return depths
    })
    this.installFogNode = (includeWater: boolean, includeLava: boolean, includeMire: boolean) => {
      const columnLight = (view: N, distance: N) => {
        const shafts = float(0).toVar()
        If(causticGain.greaterThan(0.001), () => {
          shafts.assign(underwaterShafts(view, distance, causticLevel, sunDirection, causticGain.mul(float(1).sub(lava))))
        })
        return openWaterLight(view.y, sunDirection.y, shafts)
      }
      const node = Fn((builder) => {
      const mat = builder.material as T.Material & { isSpriteNodeMaterial?: boolean; isMeshBasicNodeMaterial?: boolean; isMeshBasicMaterial?: boolean; isPointsNodeMaterial?: boolean }
      // Air is shared even when a material uses the simpler liquid model.
      const leanLiquid = mat.userData.leanFog === 'fx' || mat.isSpriteNodeMaterial
        || mat.isMeshBasicNodeMaterial || mat.isMeshBasicMaterial || mat.isPointsNodeMaterial
      if (!includeWater && !includeLava) return air
      if (leanLiquid) {
        const source = vec4(output).toVar()
        const weather = fogLayersOf(this.savedFog)
        if (includeWater && waterSurfaceMaterials.has(mat)) {
          // The phone sheet already masks both faces against the split lens.
          // Its background carries the water column, including shafts and Mire
          // glow. Leave that light in place as the wave loses contrast.
          If(source.a.greaterThan(0), () => {
            If(faceDirection.greaterThan(0), () => {
              source.assign(weather?.airAt ? fogSource(source, materialAir(weather, mat, false), mat) : air)
            }).Else(() => {
              const keep = exp(positionView.length().mul(extinction).negate()).toVar()
              source.rgb.mulAssign(mix(tintHue, vec3(1), keep))
              source.a.mulAssign(submergedContrast(keep))
            })
          })
          return source
        }
        return scaleSourceFog(source, mat, () => {
          const wet = mediumHere(blend).toVar()
          const result = vec4(source).toVar()
          If(wet.lessThan(1), () => {
            result.assign(weather?.airAt
              ? fogSource(source, materialAir(weather, mat, !waterSurfaceMaterials.has(mat) && !lavaSurfaceMaterials.has(mat)), mat)
              : air)
          })
          If(wet.greaterThan(0), () => {
            const distance = max(positionView.dot(positionView), 1e-10).sqrt().toVar()
            const keep = exp(distance.mul(extinction).negate()).toVar()
            const scatter = tint.rgb.mul(float(1).sub(keep))
            const medium = fogSource(source, { transmit: keep, inscatter: scatter }, mat).rgb.toVar()
            if (includeLava && lavaSurfaceMaterials.has(mat)) {
              If(lava.greaterThan(0.001), () => {
                const view = cameraWorldMatrix.mul(vec4(positionView, 0)).xyz.div(distance)
                const molten = callLavaMedium(cameraPosition, view, tint, source.rgb, keep, time).toVar()
                medium.assign(mix(medium, molten, lava))
              })
            }
            result.rgb.assign(mix(result.rgb, medium, wet))
          })
          return result
        })
      }
      const p = positionWorld
      // The medium this pixel is seen from: the lens-wide blend, or per pixel at the near plane
      // while the lens is at the sea's surface (drawnSurface.ts), so the underwater look ends
      // exactly where the drawn sea (water or lava) does. While the Ride camera sits inside a dry
      // cockpit (#424, #1328), keep cockpit interior fragments dry while every outside pixel below
      // the waterline receives full per-pixel underwater shading.
      // One rounded-box test serves the lens, caustics and column absorption.
      const outside = outsideCockpit(p, float(0)).toVar()
      const here = mediumHere(blend, undefined, includeWater || includeLava)
        .mul(mix(float(1), outside, lensCockpitDryNode)).toVar()
      const distSq = positionView.dot(positionView).toVar()
      const lit = vec3(output.rgb).toVar()
      // A material that says it never lies under the water (sea ice) carries no caustics and no water column
      // over it: both are nothing there, and a phone would still spend its loading time compiling them (#1019).
      const neverSubmerged = mat.userData.neverSubmerged === true
      const receivesBedLight = !neverSubmerged && !waterSurfaceMaterials.has(mat)
        && !mat.isSpriteNodeMaterial && !mat.isMeshBasicNodeMaterial && !mat.isPointsNodeMaterial
        && mat.blending !== T.AdditiveBlending
      // Caustics and above-water column absorption use the actual water surface directly above `p`
      // (#1315): global sea level, plus an elevated lake/pool disc or local river channel only inside
      // that body's true horizontal footprint so dry hillsides near waterfalls never receive caustics.
      const below = bedSeaLevel.sub(p.y).toVar()
      const running = float(0).toVar()
      if (includeWater && !neverSubmerged) {
        If(causticDisc.z.greaterThan(0), () => {
          below.assign(max(below, inlandDepth(p, causticDisc.xwyz, vec4(0))))
        })
        If(riverSegCount.greaterThan(0.5), () => {
          const channel = float(0).toVar()
          for (let i = 0; i < CAUSTIC_RIVER_SLOTS; i++) {
            channel.assign(max(channel, inlandDepth(p, riverSegA[i], riverSegD[i])))
          }
          running.assign(smoothstep(0, 0.35, channel.sub(below.max(0))))
          below.assign(max(below, channel))
        })
      }
      if (includeWater && receivesBedLight) {
        // How far the sun reaches into a cave (#1085): the sky access the lit shader already holds
        // (terminatorNodes.ts, one lookup a shader), 1 in open water and fading a few metres past a
        // mouth. Read here, outside the branches below, so its value is declared for all of them.
        const reach = smoothstep(CAUSTIC_SKY_FROM, CAUSTIC_SKY_TO, caveAccessAt(p)).toVar()
        // Uniform guard skips all caustic derivative and trig work on lava worlds and at night.
        If(causticGain.greaterThan(0.002), () => {
          // Keep derivatives in uniform control flow so shaders compile cleanly on WebGPU and WebGL 2.
          const dpx = p.dFdx()
          const dpy = p.dFdy()
          // Skip sqrt, cross, normalize, and exp on every dry-land pixel above sea level, inside a dry cockpit (#424), and past 160 m.
          // Below CAUSTIC_FADE_TO there is no caustic light at all: deep floors skip the pattern.
          If(below.greaterThan(0.05).and(below.lessThan(CAUSTIC_FADE_TO)).and(distSq.lessThan(25600)).and(outside.greaterThan(0.5)), () => {
            // The shade of anything solid between here and the sun (sunCover.ts): nothing registered, no work.
            reach.mulAssign(sunCoverLight(p))
            // Only the sun's own share of the bed's light can be focused (causticSunShare).
            const gain = causticGain.mul(causticShare).mul(mix(float(1), currentLight.x, running))
            // The focus is lost with depth (waterEffectsMath.ts causticDepthFade): exactly none by CAUSTIC_FADE_TO.
            const depthTop = mix(causticDepth.x, causticDepth.y, here)
            const near = exp(below.mul(-0.07))
              .mul(smoothstep(0.05, depthTop, below))
              .mul(float(1).sub(smoothstep(CAUSTIC_FADE_FROM, CAUSTIC_FADE_TO, below)))
              .toVar()
            If(distSq.greaterThan(1600), () => {
              near.mulAssign(float(1).sub(smoothstep(40, 160, distSq.sqrt())))
            })
            const nearGain = near.mul(gain).mul(reach).toVar()
            If(nearGain.greaterThan(0.002), () => {
              const flatN = dpx.cross(dpy).toVar()
              const nLen2 = max(flatN.dot(flatN), 1e-10).toVar()
              // The face that is drawn looks at the lens. Its normal's height, signed: a ceiling or the
              // underside of anything afloat points down, away from the light, and takes none (#1085).
              const ny = flatN.y.mul(select(flatN.dot(cameraPosition.sub(p)).lessThan(0), float(-1), float(1))).toVar()
              const ny2 = ny.mul(ny).toVar()
              // ny <= FROM: a wall or anything facing down skips inverseSqrt, smoothstep, and every wave.
              // ny >= TO (>75% of seabed floors): upFace == 1, skipping inverseSqrt.
              If(ny.greaterThan(0).and(ny2.greaterThan(nLen2.mul(CAUSTIC_FACE_FROM * CAUSTIC_FACE_FROM))), () => {
                const upFace = float(1).toVar()
                If(ny2.lessThan(nLen2.mul(CAUSTIC_FACE_TO * CAUSTIC_FACE_TO)), () => {
                  upFace.assign(smoothstep(CAUSTIC_FACE_FROM, CAUSTIC_FACE_TO, ny.mul(inverseSqrt(nLen2))))
                })
                // Where this point's sunlight came in through the surface: back along the refracted ray.
                const proj = shadeAt(p).xz.sub(causticSunShift.mul(below))
                // A river's current slides its pattern a bounded way. Never scale world coordinates by flow.
                const at = proj.add(vec2(0.6, 0.4).mul(running.mul(currentLight.y))).toVar()
                const along = below.mul(causticPath).toVar()
                // Half this pixel's width on the bed, metres. Finer detail than that is averaged away.
                const footprint = max(dpx.xz.dot(dpx.xz), dpy.xz.dot(dpy.xz)).sqrt().mul(0.5).toVar()
                const light = vec3(1, 1, 1).toVar()
                if (causticMapCompiled(builder)) {
                  // A device that carries the traced map (causticMap.ts) chooses by a uniform: a level change builds nothing.
                  If(causticMapOn.greaterThan(0.5), () => {
                    light.assign(causticMapLight(at, along, footprint, distSq.sqrt()))
                  }).Else(() => {
                    light.assign(vec3(causticPatternWaves(at, along, footprint, causticRefine, causticClock)))
                  })
                } else {
                  light.assign(vec3(causticPatternWaves(at, along, footprint, causticRefine, causticClock)))
                }
                this.wake?.apply(builder.renderer, p.xz.sub(causticSunShift.mul(below)), along, footprint, light)
                // Focused light brightens and spread light dims, so the bed keeps its own light on average.
                lit.mulAssign(light.sub(1).mul(nearGain.mul(upFace)).add(1).max(0.04))
              })
            })
          })
        })
      }
      // At a surface the lights are not dimmed for the whole frame: the pixels below the line
      // take the water's transmission here (1 elsewhere, where the lights carry it).
      if (includeWater) If(here.greaterThan(0.001).and(pixelTransmission.lessThan(0.999)), () => {
        lit.mulAssign(mix(float(1), pixelTransmission, here))
      })
      // The Mire by night: mats of biofilm glow on whatever faces up under the water, and their
      // light reaches the undersides of what hangs over them. Added as light of the surface's own,
      // so the water between it and the lens dims and tints it like anything else.
      // Omitted at compile time on non-Mire worlds (latched in once the Mire is entered).
      if (includeWater && includeMire && receivesBedLight) {
        If(mire.greaterThan(0.001), () => {
          // Derivatives stay in uniform control flow (WebGPU and WebGL 2 both require it).
          const dpx = p.dFdx()
          const dpy = p.dFdy()
          If(below.greaterThan(1).and(here.greaterThan(0.001)).and(distSq.lessThan(14400)), () => {
            const flat = dpx.cross(dpy).toVar()
            // Which way the surface faces: the derivative normal, turned toward the lens.
            const toward = flat.dot(cameraPosition.sub(p))
            const up: N = flat.y.mul(inverseSqrt(max(flat.dot(flat), 1e-12))).mul(select(toward.lessThan(0), float(-1), float(1))).toVar()
            const glow = callMireBiofilm(p, up, below, time)
            lit.addAssign(glow.mul(mire.mul(smoothstep(1, 6, below)).mul(here)))
          })
        })
      }
      // Seen from above the surface, anything under it is seen through the water column: each
      // channel loses light at its own rate (red fastest in a turquoise sea), so the bed of a
      // shallow lagoon reads clear and tinted, deeper water saturates to the planet's colour,
      // and a sunk vehicle darkens into it instead of floating pale on top. Under water the
      // medium below does this along the sight line instead. The copied scene stays unattenuated
      // here because the water interface measures and applies that path after choosing its sample.
      // Guard column absorption so dry-land pixels above sea level skip inverseSqrt() and vec3 exp().
      // Reuse positionView distSq (identical to world-space camera-to-pixel distance squared).
      const seen = vec3(lit).toVar()
      if (includeWater && !neverSubmerged) If(waterSceneCopy.lessThan(0.5).and(below.greaterThan(0.001)).and(here.lessThan(0.999)).and(outside.greaterThan(0.5)), () => {
        const absSightY = p.y.sub(cameraPosition.y).abs().mul(inverseSqrt(max(distSq, 1e-10)))
        const column = below.mul(float(1.9).sub(absSightY.mul(0.6)))
        const absorb = exp(column.mul(columnAbsorbRate))
        seen.assign(mix(lit.mul(absorb), lit, here))
      })
      output.assign(vec4(seen, output.a))
      const view = vec3(0, 1, 0).toVar()
      const waterDist = float(0).toVar()
      const emergesFlag = float(0).toVar()
      const airPath = float(0).toVar()
      // Only evaluate the full air fog graph (weatherFog + heightFog + fogBanks + sunGlow) when
      // above water, at the split waterline, or looking up through Snell's window into air.
      // Fully submerged seabed/rock/fauna/vehicle/lava pixels skip air fog completely.
      const needAir = here.lessThan(0.999).toVar()
      If(here.greaterThan(0.001), () => {
        // Share one inverseSqrt for both distance and orthonormal view direction.
        const invDist = inverseSqrt(max(distSq, 1e-10)).toVar()
        const distance = distSq.mul(invDist).toVar()
        // Use the drawn ray. Unbent terrain coordinates give the shafts a different
        // direction on each side of a distant ridge on a curved world.
        view.assign(cameraWorldMatrix.mul(vec4(positionView, 0)).xyz.mul(invDist))
        const exits = view.y.greaterThan(0).and(lava.lessThan(0.5))
        waterDist.assign(distance)
        emergesFlag.assign(float(0))
        airPath.assign(float(0))
        // Skip surface-exit division and Snell emergence math on downward-looking or lava pixels.
        if (includeWater) If(exits, () => {
          const toSurface = causticLevel.sub(cameraPosition.y).max(0).div(view.y.max(1e-5)).toVar()
          waterDist.assign(distance.min(toSurface))
          const emerges = distance.greaterThan(toSurface).toVar()
          emergesFlag.assign(select(emerges, float(1), float(0)))
          airPath.assign(distance.sub(toSurface).max(0))
          If(emerges, () => { needAir.assign(true) })
        })
        // Inside a seabed dome the first stretch of every sight line is the dome's air: the water
        // starts where the line leaves the glass's sphere (the camera is inside it, so it leaves once).
        if (includeWater) If(inPocket.greaterThan(0.5), () => {
          const oc = cameraPosition.sub(pocket.xyz).toVar()
          const b = oc.dot(view).toVar()
          const exitT = b.negate().add(b.mul(b).sub(oc.dot(oc).sub(pocket.w.mul(pocket.w))).max(0).sqrt())
          waterDist.assign(waterDist.sub(exitT).max(0))
        })
      })
      const airRes = vec4(seen, output.a).toVar()
      If(needAir, () => {
        airRes.assign(air)
      })
      const finalRes = vec4(airRes).toVar()
      If(here.greaterThan(0.001), () => {
        // Beyond the surface, the sky and the peaks share the same overhead window.
        let kept: N
        if (includeWater) {
          const window = float(1).toVar()
          If(airPath.greaterThan(0.001).and(view.y.lessThan(SNELL_EDGE_HI)), () => {
            window.assign(mix(float(1), smoothstep(SNELL_EDGE_LO, SNELL_EDGE_HI, view.y), smoothstep(0, 12, airPath)))
          })
          kept = exp(waterDist.mul(extinction).negate()).mul(window).toVar()
        } else {
          kept = exp(waterDist.mul(extinction).negate()).toVar()
        }
        const water = vec3(0).toVar()
        // Skip shafts and water scatter when fully submerged in lava (lava >= 0.999) or on lava-only worlds.
        if (includeWater) If(lava.lessThan(0.999), () => {
          // Water: the object's colour, absorbed toward the water's hue, then in-scattered light.
          const emerges = emergesFlag.greaterThan(0.5).toVar()
          const incident = select(emerges, airRes.rgb, lit)
          const absorbed = incident.mul(mix(tintHue, vec3(1), kept))
          const light = columnLight(view, waterDist).toVar()
          const open = tint.rgb.mul(light)
          water.assign(submergedColour(absorbed, open, kept, emerges))
          // The Mire by night: the water's own light along the sight line.
          if (includeMire) If(mire.greaterThan(0.001), () => {
            const isSurf = float(builder.material && waterSurfaceMaterials.has(builder.material) ? 1 : 0)
            const glow = callMireWaterGlow(cameraPosition, view, waterDist, causticLevel, kept, extinction, emergesFlag, isSurf, time).toVar()
            // Vents: wisps of glowing gas over the bed's fissures, the nearest few.
            // Uniform-guard inverseSqrt and the vent loop when no nearby Mire vent is active.
            let anyVent: N = mireGlowUniforms.vents[0].w
            for (let vi = 1; vi < mireGlowUniforms.vents.length; vi++) anyVent = anyVent.add(mireGlowUniforms.vents[vi].w)
            If(anyVent.greaterThan(0.5), () => {
              const flat = view.xz.toVar(), flatSq = flat.dot(flat).max(1e-4).toVar()
              const invFlat = inverseSqrt(flatSq).toVar()
              const invFlatSq = invFlat.mul(invFlat).toVar()
              const thick = invFlat.min(2.5).toVar()
              const ventSum: N = float(0).toVar()
              for (const vent of mireGlowUniforms.vents) {
                ventSum.addAssign(callMireVentWisp(vent, cameraPosition, view, waterDist, flat, invFlatSq, thick, extinction, time))
              }
              glow.addAssign(mireVentCol.mul(ventSum))
            })
            water.addAssign(mix(this.farGlow.mul(light), glow.mul(mire), smoothstep(0, 0.1, kept)))
          })
        })
        // Lava: incandescent all round, cells of brighter melt drifting through it and darker
        // crust tumbling past, brightest looking up toward the surface. Skip 3D noise on normal water pixels.
        const mediumColor = vec3(water).toVar()
        if (includeLava) If(lava.greaterThan(0.001), () => {
          const molten = callLavaMedium(cameraPosition, view, tint, lit, kept, time).toVar()
          mediumColor.assign(lava.greaterThanEqual(0.999).select(molten, mix(water, molten, lava)))
        })
        finalRes.assign(here.greaterThanEqual(0.999).select(vec4(mediumColor, output.a), mix(airRes, vec4(mediumColor, output.a), here)))
      })
      return finalRes
    })()
      this.fogNode = node
      // Retain Environment's live air graph. Swapping its identity at the surface rebuilds
      // every affected material and GPU pipeline, even on the tenth crossing.
      game.scene.fogNode = node
      airUnder.set(node, this.savedFog)
      waterFogComposerByNode.set(node, (plain, composeAbove, evalAirLayers) => Fn(() => {
      const p = positionWorld
      const here = mediumHere(blend).toVar()
      const inWater = mediumHere(cameraInWaterNode, 1).toVar()
      const distSq = positionView.dot(positionView).toVar()
      const below = bedSeaLevel.sub(p.y).toVar()
      const lit = vec3(plain.rgb).toVar()
      If(here.greaterThan(0.001).and(pixelTransmission.lessThan(0.999)), () => {
        lit.mulAssign(mix(float(1), pixelTransmission, here))
      })
      const seen = vec3(lit).toVar()
      If(below.greaterThan(0.001).and(here.lessThan(0.999)), () => {
        const absSightY = p.y.sub(cameraPosition.y).abs().mul(inverseSqrt(max(distSq, 1e-10)))
        const column = below.mul(float(1.9).sub(absSightY.mul(0.6)))
        const absorb = exp(column.mul(columnAbsorbRate))
        seen.assign(mix(lit.mul(absorb), lit, here))
      })
      const aboveRgb = vec3(seen).toVar()
      const airRgb = vec3(seen).toVar()
      If(inWater.lessThanEqual(0.001).or(here.lessThan(0.999)), () => {
        const L = evalAirLayers()
        aboveRgb.assign(composeAbove(seen, L))
        const hazed = mix(seen, L.hazeColor, L.hazeFactor)
        airRgb.assign(L.hasBanks ? mix(hazed, L.bankColor, L.bankFactor) : hazed)
      })
      const res = vec4(aboveRgb, plain.a).toVar()
      If(inWater.greaterThan(0.001), () => {
        const whole = vec4(airRgb, plain.a).toVar()
        If(here.greaterThan(0.001), () => {
          // This ray ends on the drawn underside. Testing for an earlier exit at
          // mean sea level switched whole wave crests to air fog (#1466).
          const invDist = inverseSqrt(max(distSq, 1e-10)).toVar()
          const waterDist = distSq.mul(invDist).toVar()
          const view = cameraWorldMatrix.mul(vec4(positionView, 0)).xyz.mul(invDist).toVar()
          // Inside a seabed dome the first stretch of every sight line is the dome's air: the water
          // starts where the line leaves the glass's sphere (the camera is inside it, so it leaves once).
          if (includeWater) If(inPocket.greaterThan(0.5), () => {
            const oc = cameraPosition.sub(pocket.xyz).toVar()
            const b = oc.dot(view).toVar()
            const exitT = b.negate().add(b.mul(b).sub(oc.dot(oc).sub(pocket.w.mul(pocket.w))).max(0).sqrt())
            waterDist.assign(waterDist.sub(exitT).max(0))
          })
          const kept = exp(waterDist.mul(extinction).negate()).toVar()
          const water = vec3(0).toVar()
          If(lava.lessThan(0.999), () => {
            const absorbed = lit.mul(mix(tintHue, vec3(1), kept))
            const light = columnLight(view, waterDist).toVar()
            water.assign(submergedColour(absorbed, tint.rgb.mul(light), kept))
            if (includeMire) If(mire.greaterThan(0.001), () => {
              const glow = callMireWaterGlow(cameraPosition, view, waterDist, causticLevel, kept, extinction, float(0), float(1), time).toVar()
              let anyVent: N = mireGlowUniforms.vents[0].w
              for (let vi = 1; vi < mireGlowUniforms.vents.length; vi++) anyVent = anyVent.add(mireGlowUniforms.vents[vi].w)
              If(anyVent.greaterThan(0.5), () => {
                const flat = view.xz.toVar(), flatSq = flat.dot(flat).max(1e-4).toVar()
                const invFlat = inverseSqrt(flatSq).toVar()
                const invFlatSq = invFlat.mul(invFlat).toVar()
                const thick = invFlat.min(2.5).toVar()
                const ventSum: N = float(0).toVar()
                for (const vent of mireGlowUniforms.vents) {
                  ventSum.addAssign(callMireVentWisp(vent, cameraPosition, view, waterDist, flat, invFlatSq, thick, extinction, time))
                }
                glow.addAssign(mireVentCol.mul(ventSum))
              })
              water.addAssign(mix(this.farGlow.mul(light), glow.mul(mire), smoothstep(0, 0.1, kept)))
            })
          })
          const mediumColor = vec3(water).toVar()
          if (includeLava) If(lava.greaterThan(0.001), () => {
            const molten = callLavaMedium(cameraPosition, view, tint, lit, kept, time).toVar()
            mediumColor.assign(lava.greaterThanEqual(0.999).select(molten, mix(water, molten, lava)))
          })
          whole.assign(here.greaterThanEqual(0.999).select(vec4(mediumColor, plain.a), mix(vec4(airRgb, plain.a), vec4(mediumColor, plain.a), here)))
        })
        res.assign(mix(res, whole, inWater.mul(undersideHaze())))
      })
      return res
    })())
    }
    const initDry = Number(params.get('terrain.dry')?.value ?? 0) > 0
    const initSeaKind = Number(params.get('world.seaKind')?.value ?? 1)
    const initKind = Number(params.get('terrain.kind')?.value ?? 1)
    const initFrozen = params.get('world.seaFrozen')?.value === true
    const initLook = Number(params.get('terrain.look')?.value ?? -1)
    const initCamKind = terrain.liquidKindAt?.(game.camera.position.x, game.camera.position.z) ?? null
    // A frozen sea with open leads has water to dive into (#1019): it is in the first graph, or the first
    // camera over a lead would rebuild every material in the scene in view.
    this.waterInGraph = (!initDry && initSeaKind === 1 && (!initFrozen || seaLeadsWanted())) || initCamKind === 'water' || liquidsAhead.water
    this.lavaInGraph = (!initDry && (initSeaKind === 0 || initKind === 0)) || initCamKind === 'lava' || liquidsAhead.lava
    this.mireInGraph = this.waterInGraph && (initLook === MIRE_LOOK || liquidsAhead.mire) && waterMireNightGlow.value > 0
    this.marshMistInGraph = initLook === MIRE_LOOK
    if (this.waterInGraph && wakeTier(game.renderer)) this.wake = new WakeCaustics()
    this.installFogNode(this.waterInGraph, this.lavaInGraph, this.mireInGraph)
    // The sky's reflection is drawn under an entry's cover before this system's own turn there.
    if (liquidsAhead.water || liquidsAhead.lava) this.findSky()?.ensureLiquidMedia?.(this.waterInGraph, this.lavaInGraph)
    this.unsubRegen = terrain.onRegenerate?.(() => {
      this.wetGrid.clear()
      this.inlandMetaVer = -1
    })
    setLensCamera(game.camera)
  }

  private ensureMediaInGraph(needWater: boolean, needLava: boolean, needMire: boolean) {
    const nextWater = this.waterInGraph || needWater || needMire
    const nextLava = this.lavaInGraph || needLava
    // The air graph changes on both legs of a Mire trip, even with night glow off.
    // Reinstall the scene fog and invalidate shared materials before covered draws.
    const marsh = this.look === MIRE_LOOK
    const nextMire = marsh && (this.mireInGraph || needMire)
    const wantsWake = nextWater && wakeTier(this.game.renderer)
    if (wantsWake === !!this.wake && marsh === this.marshMistInGraph && nextWater === this.waterInGraph && nextLava === this.lavaInGraph && nextMire === this.mireInGraph) return
    if (wantsWake && !this.wake) this.wake = new WakeCaustics()
    if (!wantsWake && this.wake) {
      this.wake.dispose()
      this.wake = undefined
    }
    this.marshMistInGraph = marsh
    this.waterInGraph = nextWater
    this.lavaInGraph = nextLava
    this.mireInGraph = nextMire
    this.installFogNode(nextWater, nextLava, nextMire)
    const seen = new Set<T.Material>()
    this.game.scene.traverse((obj) => {
      const m = (obj as { material?: T.Material | T.Material[] }).material
      if (!m) return
      if (Array.isArray(m)) {
        for (const item of m) if (item && !seen.has(item)) { seen.add(item); item.needsUpdate = true }
      } else if (!seen.has(m)) {
        seen.add(m); m.needsUpdate = true
      }
    })
  }

  private syncTintHue() {
    const c = this.tint.value
    const peak = Math.max(c.r, c.g, c.b, 1e-4)
    this.tintHue.value.set(c.r / peak, c.g / peak, c.b / peak)
  }

  /** Restore light overrides without disturbing newer Environment writes. */
  private restore() {
    if (!this.active) return
    const scene = this.game.scene
    if (scene.environmentIntensity === this.appliedEnvironment) scene.environmentIntensity = this.savedEnvironment
    for (let i = 0; i < this.lights.length; i++) {
      const s = this.lights[i]
      if (s.light.intensity === s.applied) s.light.intensity = s.before
      if (s.light.color.r === s.appliedRed) s.light.color.r = s.red
      if (s.light.color.g === s.appliedGreen) s.light.color.g = s.green
      if (s.light.color.b === s.appliedBlue) s.light.color.b = s.blue
      if (s.light instanceof T.HemisphereLight) {
        if (s.light.groundColor.r === s.appliedGroundRed) s.light.groundColor.r = s.groundRed
        if (s.light.groundColor.g === s.appliedGroundGreen) s.light.groundColor.g = s.groundGreen
        if (s.light.groundColor.b === s.appliedGroundBlue) s.light.groundColor.b = s.groundBlue
      }
    }
    this.lights.length = 0
    this.active = false
  }

  /** The sky dome is drawn unfogged; it carries its own camera-only underwater seam. */
  private sky: SkySeam | null = null
  private skySearch = 0
  private findSky() {
    if (this.sky || this.skySearch-- > 0) return this.sky
    this.skySearch = 30
    const sky = this.game.scene.children.find(o => 'sunDirection' in o && 'betaR' in o && 'underwaterTint' in o) as unknown as SkySeam | undefined
    if (sky) { this.sky = sky; sky.underwaterCamera = this.game.camera }
    return this.sky
  }

  /** The medium's colour as the camera sees it from inside, linear. */
  get tintColour(): T.Color { return this.tint.value }

  /** Current fog blend, for tests and evidence. */
  get amount() { return this.blend.value }

  /** Traced caustic map draws since creation, for tests and frame-cost checks (#1646). */
  get causticMapDraws(): number { return this.causticMap.draws }

  /** Whether shaders are reading the traced caustic map on the current frame (#1646). */
  get causticMapActive(): boolean { return this.causticMap.on }

  /** Remaining hysteresis hold time in seconds (for tests and diagnostics, #1646). */
  get causticHoldRemaining(): number { return this.causticHoldLeft }

  /** World-fixed coarse wet/dry visibility cache (for tests and diagnostics, #1646). */
  get causticWetGrid(): WetBedGrid { return this.wetGrid }

  /** Current bed-caustic mask state, for tests and diagnostics (#1315). */
  get causticMask() {
    const d = this.causticDisc.value
    const count = Math.max(0, Math.min(CAUSTIC_RIVER_SLOTS, Math.round(this.riverSegCount.value)))
    const riverSegs = []
    for (let i = 0; i < count; i++) {
      const a = this.riverSegA[i].value, dv = this.riverSegD[i].value
      riverSegs.push({ ax: a.x, ay: a.y, az: a.z, hwSq: a.w, dx: dv.x, dy: dv.y, dz: dv.z, invLenSq: dv.w })
    }
    return {
      mediumLevel: this.causticLevel.value,
      bedSeaLevel: this.bedSeaLevel.value,
      disc: d.z > 0 ? { cx: d.x, cz: d.y, radiusSq: d.z, surface: d.w } : null,
      riverSegs,
    }
  }

  private terrainLookParam = params.get('terrain.look')
  private lastCamRef: T.Camera | null = null
  private lastCamMedium: CameraMedium | null = null

  /**
   * The water's colours: the body the camera is in, or the world's main one (waterBody.ts, #762),
   * read when either it or the terrain look changes. A sea keeps the planet palette's colours; a
   * freshwater body (salinity under a half) brings its own cold colours and scatter.
   */
  private planetColours() {
    if (!this.terrainLookParam) this.terrainLookParam = params.get('terrain.look')
    const look = Number(this.terrainLookParam?.value ?? 0)
    const body = this.waterBodyHere()
    const fresh = body !== null && body.kind !== 'lava' && body.salinity < 0.5
    if (look === this.look && fresh === this.fresh && body === this.body) return
    this.look = look
    this.fresh = fresh
    this.body = body
    const dry = Number(this.terrainDryParam?.value ?? params.get('terrain.dry')?.value ?? 0) > 0
    const seaKind = Number(this.seaKindParam?.value ?? params.get('world.seaKind')?.value ?? 1)
    const seaHasWater = !dry && seaKind === 1 && ((this.seaFrozenParam?.value ?? params.get('world.seaFrozen')?.value) !== true || seaLeadsWanted())
    const kindIsVolcanic = Number(params.get('terrain.kind')?.value ?? 1) === 0
    this.ensureMediaInGraph(seaHasWater, !dry && (seaKind === 0 || kindIsVolcanic), !dry && look === MIRE_LOOK && waterMireNightGlow.value > 0)
    const palette = paletteFor(look)
    this.settings.shallow = fresh && body ? [...body.shallowColor] : srgbToLinear(palette.seaShallow)
    this.settings.deep = fresh && body ? [...body.deepColor] : srgbToLinear(palette.seaDeep)
    this.settings.scatter = fresh && body ? body.underwaterScatter : undefined
  }
  private fresh = false
  private body: WaterBody | null = null

  /** The water body around the camera, else the world's main one; null on a dry world or without terrain data. */
  private waterBodyHere(): WaterBody | null {
    const data = (this.terrain as unknown as { data?: TerrainData }).data
    if (!data?.settings) return null
    const sea = seaLevel()
    const seaKind = Number(this.seaKindParam?.value ?? params.get('world.seaKind')?.value ?? 1)
    const cam = this.game.camera.position
    const ground = this.terrain.heightAt(cam.x, cam.z)
    return waterBodyAt(data, cam.x, cam.z, ground, sea, seaKind) ?? primaryWaterBody(data, sea, seaKind)
  }

  private seaKindParam = params.get('world.seaKind')
  private seaFrozenParam = params.get('world.seaFrozen')
  private terrainDryParam = params.get('terrain.dry')
  private lastSunX = NaN
  private lastSunY = NaN
  private lastSunZ = NaN
  private lastShallowR = NaN
  private lastShallowG = NaN
  private lastShallowB = NaN
  private lastClarity = NaN
  private hasLastCam = false
  private lastCamX = 0
  private lastCamY = 0
  private lastCamZ = 0
  private hasLastCamDir = false
  private lastCamFx = 0
  private lastCamFy = 0
  private lastCamFz = -1
  private causticHoldLeft = 0
  private readonly wetGrid = new WetBedGrid()
  private unsubRegen?: () => void
  private inlandMetaVer = -1
  private inlandMetaSea = NaN
  private inlandMetaDry = false
  private inlandMetaFrozen = false
  private hasInlandWater = false
  private maxInlandSurface = CAUSTIC_NO_LEVEL
  private inlandIceLine = Infinity
  /** Flat wrapped AABBs [minX, maxX, minZ, maxZ, ...] of inland lakes, pools, rivers, and cave pools (#1646). */
  private readonly inlandBoxes: number[] = []
  private inlandWrapSize = 0
  private readonly sampleTerrainHeight = (x: number, z: number) => this.terrain.heightAt(x, z)
  private readonly sampleInlandWater = (x: number, z: number): number => {
    const boxes = this.inlandBoxes
    if (boxes.length > 0) {
      const size = this.inlandWrapSize
      let inside = false
      for (let i = 0; i < boxes.length; i += 4) {
        const minX = boxes[i], maxX = boxes[i + 1], minZ = boxes[i + 2], maxZ = boxes[i + 3]
        const cx = (minX + maxX) * 0.5, cz = (minZ + maxZ) * 0.5
        const wx = size > 0 ? nearestImage(cx, x, size) : cx
        const wz = size > 0 ? nearestImage(cz, z, size) : cz
        if (Math.abs(x - wx) <= (maxX - minX) * 0.5 && Math.abs(z - wz) <= (maxZ - minZ) * 0.5) {
          inside = true; break
        }
      }
      if (!inside) return CAUSTIC_NO_LEVEL
    }
    if (this.terrain.liquidKindAt?.(x, z) !== 'water') return CAUSTIC_NO_LEVEL
    const ly = this.terrain.liquidLevelAt?.(x, z) ?? this.terrain.liquidHeightAt?.(x, z)
    if (ly === undefined || !Number.isFinite(ly) || !(ly > this.bedSeaLevel.value + 0.05)) return CAUSTIC_NO_LEVEL
    if (ly >= this.inlandIceLine) return CAUSTIC_NO_LEVEL
    return this.terrain.heightAt(x, z) < ly + 0.5 ? ly : CAUSTIC_NO_LEVEL
  }
  private readonly visDisc = { cx: 0, cz: 0, radiusSq: 0, surface: CAUSTIC_NO_LEVEL }
  private readonly visRiverPool = Array.from({ length: CAUSTIC_RIVER_SLOTS }, () => ({
    ax: 0, ay: 0, az: 0, hwSq: 0, dx: 0, dy: 0, dz: 0, invLenSq: 0,
  }))
  private readonly visRiverSegs: typeof this.visRiverPool = []
  private readonly visInput: CausticBedVisibilityInput = {
    camX: 0, camY: 0, camZ: 0,
    rx: 1, ry: 0, rz: 0,
    ux: 0, uy: 1, uz: 0,
    fx: 0, fy: 0, fz: -1,
    fovDeg: 60, aspect: 16 / 9, turnPadRad: 0,
    underwater: false, bedSeaLevel: CAUSTIC_NO_LEVEL,
    disc: null, riverSegs: [],
  }
  /**
   * How deep under the sea the camera is while it stands in a seabed dome's air pocket, or in the
   * lens's waterline band just under its moonpool's water, else 0, and the fog node's pocket
   * uniforms to match (#542). Deeper in the moonpool the camera is simply under water.
   */
  private pocketCamera(p: { x: number; y: number; z: number }, kind: 'water' | 'lava' | null): number {
    let found = -1
    if (DRY_POCKETS.count && kind === 'water' && waterUnderwater.value && Number.isFinite(pocketSurface(p.x, p.y, p.z))) {
      const pockets = dryPockets()
      for (let i = 0; i < pockets.length; i++) {
        const q = pockets[i]
        if ((p.x - q.x) ** 2 + (p.z - q.z) ** 2 < q.radius * q.radius && p.y > q.waterY - LENS_BAND) { found = i; break }
      }
    }
    const sea = found >= 0 ? (this.terrain.liquidLevelAt?.(p.x, p.z) ?? seaLevel()) : -Infinity
    if (found < 0 || !(sea > p.y)) {
      if (this.inPocket.value !== 0) this.inPocket.value = 0
      return 0
    }
    const q = dryPockets()[found]
    // The pocket's sphere is centred on its floor: the glass above, the moonpool's water below.
    this.pocket.value.set(q.x, q.baseY, q.z, q.radius)
    this.inPocket.value = 1
    return sea - p.y
  }

  /**
   * `wash` (0..1) is the lens rule's waterline moment. It only readies the water's colours for
   * the pixels below the line while the lens centre is still above it. It no longer thickens
   * the fog: on 15 November 2026 it added up to 0.3 per metre to the extinction mid crossing,
   * six times the water's own, so for half a second after every dive the player's own vehicle
   * at chase distance kept 3% of its contrast and faded back in while its unfogged canopy
   * shone (issue 501). The per-pixel medium and the waterline film soften the surface now.
   */
  update(dt = 1 / 60, wash = 0, knownKind?: 'water' | 'lava' | null, knownSurface?: number) {
    this.restore()
    const p = this.game.camera.position
    const wrap = (this.terrain as { wrapSize?: number }).wrapSize ?? 0
    let jumped = false
    if (this.hasLastCam) {
      let dx = p.x - this.lastCamX
      const dy = p.y - this.lastCamY
      let dz = p.z - this.lastCamZ
      if (wrap > 0) {
        const half = wrap * 0.5
        if (dx > half || dx < -half) dx -= Math.round(dx / wrap) * wrap
        if (dz > half || dz < -half) dz -= Math.round(dz / wrap) * wrap
      }
      // Discontinuous camera jump (> 8 m in one frame, wrap-safe) clears underwater/under-lava
      // state immediately on the first dry frame instead of carrying stale tint/blur for ~15 frames.
      jumped = dx * dx + dy * dy + dz * dz > 64
    }
    this.hasLastCam = true
    this.lastCamX = p.x
    this.lastCamY = p.y
    this.lastCamZ = p.z
    syncCutout()
    const inCockpit = isInsideActiveCockpit(p.x, p.y, p.z)
    setLensCockpitDry(inCockpit)
    const kind = knownKind !== undefined ? knownKind : (this.terrain.liquidKindAt?.(p.x, p.z) ?? null)
    const surface = knownSurface !== undefined ? (waterUnderwater.value && kind ? knownSurface : -Infinity) : (waterUnderwater.value && kind ? this.terrain.liquidHeightAt?.(p.x, p.z, p.y) ?? -Infinity : -Infinity)
    // Inside a dry cockpit cutout (#424), keep cockpit interior dry and wait for the roof to
    // submerge before whole-lens audio/tint ramps, while keeping per-pixel waterline splitting
    // live for every outside-world pixel below the surface (#1328).
    const depth = inCockpit ? surface - activeCockpitTopY() : surface - p.y
    const wet = Number.isFinite(depth) && depth > 0
    // In a seabed dome's air under the sea (#542): dry for the lens, the droplets and the sound,
    // but everything beyond the glass is seen through the sea above the dome.
    const pocketDepth = this.pocketCamera(p, kind)
    // No waterline split in a dome: its per-pixel medium would show every pixel above the moonpool
    // as open air (sky beyond the glass). The pocket path clears the dome's air and fogs the sea.
    const split = pocketDepth > 0 ? (setLensPlane(false), false) : this.lensPlane(kind, surface)
    const nearSea = lensNearSeaNow()
    const effectiveWash = inCockpit ? 0 : wash
    // The look deepens over the first 0.45 m below the lens, eased, and follows at a bounded
    // rate, so it arrives with the camera during the one-second crossing. Only the lens's depth
    // drives it: no murk is added for the crossing itself (issue 501).
    const target = pocketDepth > 0 ? 1 : wet ? underwaterRamp(depth) : 0
    if (jumped && !wet && !split && (kind === null || !nearSea)) {
      this.blend.value = 0
    } else {
      const safeDt = Number.isFinite(dt) ? dt : 0
      const step = Math.max(0, Math.min(0.25, safeDt)) * 4
      this.blend.value += Math.max(-step, Math.min(step, target - this.blend.value))
    }
    cameraAmounts.set(this.game.camera, this.blend.value)
    lensBlend.value = pocketDepth > 0 && !wet ? 0 : this.blend.value
    const mKind = wet ? kind : null, mDepth = wet ? depth : 0
    medium.kind = mKind
    medium.depth = mDepth
    medium.amount = this.blend.value
    let camMedium = this.game.camera === this.lastCamRef ? this.lastCamMedium : cameraMedia.get(this.game.camera)
    if (!camMedium) { camMedium = { kind: null, depth: 0, amount: 0 }; cameraMedia.set(this.game.camera, camMedium) }
    this.lastCamRef = this.game.camera; this.lastCamMedium = camMedium
    camMedium.kind = mKind; camMedium.depth = mDepth; camMedium.amount = this.blend.value
    const inSurfaceBand = split || nearSea
    const cover = inSurfaceBand ? lensCoverNow(this.game.camera) : null
    const lavaCross = cover === 'split' || cover === 'under'
    cameraInWater.value = (wet && kind === 'water') || pocketDepth > 0 ? 1 : 0
    cameraInPocket.value = pocketDepth > 0 ? 1 : 0
    cameraInLava.value = (wet || lavaCross) && kind === 'lava' ? 1 : 0

    const sky = this.findSky()
    const sunY = sky?.sunDirection?.value?.y ?? 1
    const lighting = underwaterLighting(sunY, waterNightLight.value, this.lightingOut)
    if (sky?.sunDirection?.value) this.sunDirection.value.copy(sky.sunDirection.value)
    const sd = this.sunDirection.value
    if (sd.x !== this.lastSunX || sd.y !== this.lastSunY || sd.z !== this.lastSunZ) {
      this.lastSunX = sd.x; this.lastSunY = sd.y; this.lastSunZ = sd.z
      // The refracted ray, the same bend as the shade of decks and ice (sunCover.ts), so the two line up.
      causticSunPath(sd, this.sunPath)
      this.causticSunShift.value.set(-this.sunPath.x, -this.sunPath.z)
      this.causticPath.value = this.sunPath.length
    }
    this.planetColours()
    this.settings.brightness = waterUnderBrightness.value
    this.settings.visibility = waterUnderVisibility.value
    this.settings.daylight = lighting.ambient
    liquidDaylight.value = this.settings.daylight
    const lavaActive = kind === 'lava' && (wet || inSurfaceBand)
    const needsWaterLook = !lavaActive && (wet || effectiveWash > 0 || nearSea || this.blend.value > 0)
    const look = needsWaterLook ? underwaterLook(pocketDepth > 0 ? pocketDepth : mDepth, this.settings, this.lookOut, waterDepthZones.value) : this.lookOut
    // At a lava surface the pixels below the line see lava even while the lens centre is above it.
    if (lavaActive) {
      this.lava.value = 1
      this.tint.value.setRGB(LAVA_GLOW.x, LAVA_GLOW.y, LAVA_GLOW.z)
      this.syncTintHue()
      this.extinction.value = 2.3 / LAVA_VISIBILITY
    } else if (wet || effectiveWash > 0 || nearSea || pocketDepth > 0) {
      // At the sea's surface the look is decided per pixel: the water's colours must be ready
      // for the pixels below the line even while the lens centre is above it. Normalize for
      // low daytime scene exposure (e.g. Alpine noon ~0.14) so sunlit water stays luminous (#1328).
      const expScale = underwaterExposureScale(this.game.renderer?.toneMappingExposure)
      this.lava.value = 0
      this.tint.value.setRGB(look.red * expScale, look.green * expScale, look.blue * expScale)
      this.syncTintHue()
      this.extinction.value = look.extinction
    } else if (this.blend.value === 0) {
      this.lava.value = 0
    }
    // The Mire's night glow: out only in the Mire's water after dark (mireGlow.ts).
    if (!this.seaKindParam) this.seaKindParam = params.get('world.seaKind')
    if (!this.seaFrozenParam) this.seaFrozenParam = params.get('world.seaFrozen')
    if (!this.terrainDryParam) this.terrainDryParam = params.get('terrain.dry')
    const dry = Number(this.terrainDryParam?.value ?? 0) > 0
    const terrainData = (this.terrain as unknown as { data?: TerrainData }).data
    const landlocked = terrainData?.settings ? isLandlocked(terrainData.settings) : false
    const seaKind = this.seaKindParam !== undefined ? Number(this.seaKindParam.value) : 1
    const seaIsWater = !dry && !landlocked && seaKind === 1 && this.seaFrozenParam?.value !== true
    // Open water in a frozen sea (seaLeads.ts): the leads, at the sea's level and without its swell.
    const leadWater = !dry && !landlocked && seaKind === 1 && !seaIsWater && seaLeadsWanted()
    const wantWater = seaIsWater || leadWater || kind === 'water' || liquidsAhead.water
    const wantLava = (!dry && this.seaKindParam !== undefined && seaKind === 0) || kind === 'lava' || this.lava.value > 0 || liquidsAhead.lava
    const wantMire = ((!dry && this.look === MIRE_LOOK) || liquidsAhead.mire) && waterMireNightGlow.value > 0
    this.ensureMediaInGraph(wantWater, wantLava, wantMire)
    sky?.ensureLiquidMedia?.(wantWater, wantLava)
    const inWater = this.lava.value === 0 && (wet || split || nearSea) && kind === 'water'
    const glow = mireGlowStrength({ setting: waterMireNightGlow.value, look: this.look, sunY, kind: inWater ? 'water' : null })
    mireGlowUniforms.strength.value = glow
    if (glow > 0) setMireVents(this.terrain.thermalVentSites?.(), p.x, p.z, surface, (this.terrain as { wrapSize?: number }).wrapSize ?? 0)
    // Camera-medium level (Snell exit, shafts, underwater haze) vs per-pixel bed caustic mask (#1315).
    // Only promote to an elevated inland surface when the lens actually enters or intersects water
    // (`wet || waterCross`), and confine elevated bed caustics strictly to the water body's footprint
    // so dry hillsides near waterfalls, rivers, and elevated lakes never receive underwater caustics.
    const sl = seaLevel()
    const waterCross = cover === 'split' || cover === 'under'
    const lensInWater = (wet || waterCross) && kind === 'water'
    this.causticLevel.value = lensInWater ? surface : seaIsWater ? sl : CAUSTIC_NO_LEVEL
    this.bedSeaLevel.value = seaIsWater ? sl : leadWater && lensInWater ? surface : CAUSTIC_NO_LEVEL
    this.updateElevatedCausticMask(p.x, p.z, wrap, dry || seaKind !== 1 || this.seaFrozenParam?.value ? undefined : terrainData)
    if (waterField.live) {
      // The shared sea waves keep moving when the camera enters an inland lake.
      setWaterSplitSurface(true, seaIsWater || leadWater ? sl : waterField.maxLevel, seaIsWater, leadWater)
    } else if (wet && kind === 'water') {
      const inland = (this.terrain.liquidLevelAt?.(p.x, p.z) ?? sl) > sl + 0.05
      setWaterSplitSurface(true, inland ? surface : sl, !inland && seaIsWater)
    } else if (seaIsWater) {
      setWaterSplitSurface(true, sl, true)
    } else if (leadWater) {
      setWaterSplitSurface(true, sl, false)
    } else {
      setWaterSplitSurface(false, -1e9, false)
    }
    this.syncInlandWaterMeta(dry || seaKind !== 1, this.seaFrozenParam?.value === true, terrainData)
    // Zero causticGain when no water surface exists so Volcanic/Desert/Ice Moon/dry landlocked skip dFdx/dFdy.
    const hasWaterCaustics = this.bedSeaLevel.value > -1e8 || this.causticDisc.value.z > 0 || this.riverSegCount.value > 0.5 || this.causticLevel.value > -1e8 || this.hasInlandWater
    this.causticGain.value = hasWaterCaustics ? waterCaustics.value * lighting.direct : 0
    // A low sun gives the bed little light of its own to focus: the pattern quietens and never glares.
    this.causticShare.value = causticSunShare(sd.y, waterCausticSky.value)
    this.causticRefine.value = waterCausticRefine.value
    this.causticClock.value = (this.causticClock.value + Math.max(0, dt) * waterCausticSpeed.value) % CAUSTIC_LOOP_SECONDS
    // The traced map is drawn only while some sunlit water bed is in (or within 2 s of) the padded frustum (#1646).
    const sunLightsBed = this.causticGain.value * this.causticShare.value > 0.002 && this.lava.value < 0.5
    let bedLit = false
    if (!sunLightsBed) {
      this.causticHoldLeft = 0
    } else {
      if (jumped) this.causticHoldLeft = 0
      const visibleNow = this.isSunlitWaterBedVisible(p, jumped, lensInWater, pocketDepth, kind, surface, nearSea, terrainData, wrap)
      if (visibleNow) {
        this.causticHoldLeft = CAUSTIC_VISIBILITY_HOLD_S
        bedLit = true
      } else if (this.causticHoldLeft > 0) {
        const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(0.25, dt) : 0
        this.causticHoldLeft = Math.max(0, this.causticHoldLeft - safeDt)
        bedLit = this.causticHoldLeft > 0
      }
    }
    this.wake?.update(this.game.renderer, bedLit)
    this.causticMap.draw(this.game.renderer, this.causticClock.value, bedLit)
    syncSunCover(this.game.renderer, dt, p.x, p.z, this.causticGain.value > 0.002 ? this.causticLevel.value : -1e9, sd, wrap)
    sky?.underwaterShaftState?.value.set(this.causticLevel.value, this.lava.value ? 0 : this.causticGain.value)
    const [r, g, b] = this.settings.shallow
    const clarity = waterClarity.value
    if (r !== this.lastShallowR || g !== this.lastShallowG || b !== this.lastShallowB || clarity !== this.lastClarity) {
      this.lastShallowR = r; this.lastShallowG = g; this.lastShallowB = b; this.lastClarity = clarity
      const invPeak = 1 / Math.max(r, g, b, 1e-4)
      const hr = r * invPeak, hg = g * invPeak, hb = b * invPeak
      this.seaHue.value.set(hr, hg, hb)
      const loss = 2.3 / Math.max(1, clarity)
      this.columnLoss.value = loss
      this.columnAbsorbRate.value.set((hr - 1.25) * loss, (hg - 1.25) * loss, (hb - 1.25) * loss)
    }
    // Ground details that multiply the picture (tyre marks) fade with the same water (sight.ts).
    waterSight.extinction = this.extinction.value; waterSight.level = this.causticLevel.value
    waterSight.columnLoss = this.columnLoss.value; waterSight.lava = this.lava.value
    const lift = glow > 0 ? mireSkyGlow(glow, mDepth, this.extinction.value, this.skyGlow) : NO_GLOW
    this.farGlow.value.set(lift[0], lift[1], lift[2])
    if (sky) {
      sky.underwaterAmount = this.blend.value; sky.underwaterExtinction = this.extinction.value
      const c = this.tint.value
      sky.underwaterTint.value.set(c.r + lift[0], c.g + lift[1], c.b + lift[2])
    }
    // Per pixel at a surface: the fog node dims the pixels below the line, the lights stay whole.
    const perPixel = nearSea
    this.pixelTransmission.value = perPixel && this.lava.value === 0 ? look.transmission : 1
    if (perPixel || this.blend.value === 0) return
    const scene = this.game.scene
    const inLavaMedium = this.lava.value >= 0.5
    const blendVal = this.blend.value
    const transmission = inLavaMedium
      ? 1 + (0.48 - 1) * blendVal
      : 1 + (look.transmission * lighting.ambient - 1) * blendVal
    this.savedEnvironment = scene.environmentIntensity
    this.appliedEnvironment = this.savedEnvironment * transmission
    scene.environmentIntensity = this.appliedEnvironment
    const children = scene.children
    const zoned = !inLavaMedium && wet && waterDepthZones.value > 0
    // In water, downwelling light loses red with depth. In lava (#477), the glowing molten furnace
    // washes directional/hemisphere/ambient light in deep fiery orange-gold while keeping shadowed interiors crisp.
    const redScale = inLavaMedium ? 1 + 0.12 * blendVal : (zoned ? 1 - waterDepthZones.value * (1 - look.transmission) * .78 : 1)
    const greenScale = inLavaMedium ? 1 - 0.56 * blendVal : 1
    const blueScale = inLavaMedium ? 1 - 0.86 * blendVal : 1
    const gndRedScale = inLavaMedium ? 1 + 0.18 * blendVal : redScale
    const gndGreenScale = inLavaMedium ? 1 - 0.62 * blendVal : 1
    const gndBlueScale = inLavaMedium ? 1 - 0.90 * blendVal : 1
    for (let i = 0; i < children.length; i++) {
      const object = children[i] as T.Object3D & { isLight?: boolean; isDirectionalLight?: boolean; isHemisphereLight?: boolean; isAmbientLight?: boolean }
      if (!object.isLight || (!object.isDirectionalLight && !object.isHemisphereLight && !((zoned || inLavaMedium) && object.isAmbientLight))) continue
      const light = object as T.Light
      const before = light.intensity
      const lightScale = inLavaMedium ? (object.isDirectionalLight ? 1 + (0.62 - 1) * blendVal : 1 + (0.58 - 1) * blendVal) : transmission
      const applied = before * lightScale
      const slotIdx = this.lights.length
      let entry = this.lightPool[slotIdx]
      if (!entry) {
        entry = {
          light, before, applied,
          red: 0, appliedRed: 0, green: 0, appliedGreen: 0, blue: 0, appliedBlue: 0,
          groundRed: 0, appliedGroundRed: 0, groundGreen: 0, appliedGroundGreen: 0, groundBlue: 0, appliedGroundBlue: 0,
        }
        this.lightPool[slotIdx] = entry
      } else {
        entry.light = light; entry.before = before; entry.applied = applied
      }
      entry.red = light.color.r
      entry.green = light.color.g
      entry.blue = light.color.b
      entry.appliedRed = light.color.r *= redScale
      entry.appliedGreen = light.color.g *= greenScale
      entry.appliedBlue = light.color.b *= blueScale
      if (object.isHemisphereLight) {
        const hemi = light as T.HemisphereLight
        entry.groundRed = hemi.groundColor.r
        entry.groundGreen = hemi.groundColor.g
        entry.groundBlue = hemi.groundColor.b
        entry.appliedGroundRed = hemi.groundColor.r *= gndRedScale
        entry.appliedGroundGreen = hemi.groundColor.g *= gndGreenScale
        entry.appliedGroundBlue = hemi.groundColor.b *= gndBlueScale
      }
      this.lights.push(entry)
      light.intensity = applied
    }
    this.active = true
  }

  /**
   * A lake, river, pool or lava surface within LENS_BAND of the lens: hand it to the per-pixel
   * medium as a plane fitted where the lens is (the sea's own drawn surface keeps the lens unless
   * this liquid is not the sea). True while it does.
   */
  private lastLensFov = NaN
  private lastLensAspect = NaN
  private lastLensNear = NaN
  private cachedLensReach = 0

  private lensPlane(kind: 'water' | 'lava' | null, surface: number): boolean {
    if (!waterSplitView.value || !kind || !Number.isFinite(surface)) { setLensPlane(false); return false }
    const camera = this.game.camera, p = camera.position
    const fov = camera.fov ?? 60
    const aspect = camera.aspect || 1
    const near = camera.near ?? 0.1
    if (fov !== this.lastLensFov || aspect !== this.lastLensAspect || near !== this.lastLensNear) {
      this.lastLensFov = fov; this.lastLensAspect = aspect; this.lastLensNear = near
      const tanHalf = Math.tan((fov * Math.PI) / 360)
      this.cachedLensReach = near * Math.sqrt(1 + tanHalf * tanHalf * (1 + aspect * aspect))
    }
    const reach = this.cachedLensReach
    let on = Math.abs(p.y - surface) < LENS_BAND + reach
    if (on && drawnSeaNearNow()) {
      // The drawn sea (water or lava) decides the lens over the sea itself; an inland pool/lake above sea level is its own.
      on = (this.terrain.liquidLevelAt?.(p.x, p.z) ?? seaLevel()) > seaLevel() + 0.05
    }
    if (!on) { setLensPlane(false); return false }
    liquidSurfaceSlope(this.terrain, p.x, p.z, surface, kind, SLOPE_SCRATCH)
    setLensPlane(true, kind, p.x, p.z, surface, SLOPE_SCRATCH.sx, SLOPE_SCRATCH.sz, reach)
    return lensNearSeaNow()
  }

  /**
   * Populate elevated inland water containment uniforms (`causticDisc` + local non-waterfall river
   * capsule segments) independently of the lens. The lens still controls haze and shafts.
   */
  private updateElevatedCausticMask(
    camX: number,
    camZ: number,
    wrap: number,
    data: TerrainData | undefined,
  ): void {
    const sea = this.bedSeaLevel.value
    if (!data?.lava || data.settings.kind === KIND_VOLCANIC) {
      this.causticDisc.value.set(0, 0, 0, CAUSTIC_NO_LEVEL)
      this.riverSegCount.value = 0
      return
    }
    const size = wrap > 0 ? wrap : data.size
    // 1. Circular still body (lake, tarn, pond, pool, spring pool, or cave pool).
    // Prefer the body containing the camera, otherwise the nearest wet rim.
    const iceLine = data.layout ? alpineIceLine(data) : Infinity
    let bestInSurface = -Infinity, bestInX = 0, bestInZ = 0, bestInR = 0
    let bestNearDist = Infinity, bestNearX = 0, bestNearZ = 0, bestNearR = 0, bestNearSurface = CAUSTIC_NO_LEVEL
    const testDisc = (bx: number, bz: number, br: number, bsurf: number) => {
      if (!(br > 0.4) || !(bsurf > sea + 0.05) || bsurf >= iceLine) return
      const wx = nearestImage(bx, camX, size)
      const wz = nearestImage(bz, camZ, size)
      const dx = camX - wx, dz = camZ - wz
      const d2 = dx * dx + dz * dz
      if (d2 < br * br) {
        if (bsurf > bestInSurface) { bestInSurface = bsurf; bestInX = wx; bestInZ = wz; bestInR = br }
      } else {
        const edgeDist = Math.sqrt(d2) - br
        if (edgeDist < 45 && edgeDist < bestNearDist) {
          bestNearDist = edgeDist; bestNearX = wx; bestNearZ = wz; bestNearR = br; bestNearSurface = bsurf
        }
      }
    }
    const lava = data.lava
    if (lava.lake) testDisc(lava.lake.x, lava.lake.z, lava.lake.radius, lava.lake.surface)
    for (let i = 0; i < lava.pools.length; i++) {
      const pool = lava.pools[i]
      testDisc(pool.x, pool.z, pool.radius, pool.surface)
    }
    for (let i = 0; i < lava.rivers.length; i++) {
      const src = lava.rivers[i].source
      if (src) testDisc(src.x, src.z, src.radius, src.surface)
    }
    const caves = data.caves
    if (caves) {
      for (let i = 0; i < caves.length; i++) {
        const c = caves[i]
        if (c.poolRadius > 0) testDisc(c.poolX, c.poolZ, c.poolRadius, c.surfaceY)
      }
    }
    if (bestInR > 0) {
      const effR = Math.max(0, bestInR - 0.35)
      this.causticDisc.value.set(bestInX, bestInZ, effR * effR, bestInSurface)
    } else if (bestNearR > 0) {
      const effR = Math.max(0, bestNearR - 0.35)
      this.causticDisc.value.set(bestNearX, bestNearZ, effR * effR, bestNearSurface)
    } else {
      this.causticDisc.value.set(0, 0, 0, CAUSTIC_NO_LEVEL)
    }

    // 2. Local elevated river channel segments (when camera is on/near a river).
    const rivers = lava.rivers
    let bestRiverIdx = -1, bestPtIdx = -1, bestDistSq = Infinity
    const wCamX = wrapCoord(camX, size), wCamZ = wrapCoord(camZ, size)
    for (let ri = 0; ri < rivers.length; ri++) {
      const r = rivers[ri]
      const pad = r.width * 0.5 + 32
      const b = r.bounds
      if (wCamX < b.minX - pad || wCamX > b.maxX + pad || wCamZ < b.minZ - pad || wCamZ > b.maxZ + pad) continue
      const pts = r.points
      for (let pi = 0; pi < pts.length; pi++) {
        const pt = pts[pi]
        const wx = nearestImage(pt.x, camX, size)
        const wz = nearestImage(pt.z, camZ, size)
        const dx = wx - camX, dz = wz - camZ
        const d2 = dx * dx + dz * dz
        if (d2 < bestDistSq) { bestDistSq = d2; bestRiverIdx = ri; bestPtIdx = pi }
      }
    }
    if (bestRiverIdx < 0 || bestDistSq > (rivers[bestRiverIdx].width * 0.5 + 32) ** 2) {
      this.riverSegCount.value = 0
      return
    }
    const river = rivers[bestRiverIdx]
    const pts = river.points
    const maxHalf = river.width * 0.5
    // Gather up to CAUSTIC_RIVER_SLOTS + 1 vertices spaced ~5 m around bestPtIdx so capsules cover ~25-35 m.
    const indices: number[] = [bestPtIdx]
    let cur = bestPtIdx
    for (let step = 0; step < 2 && cur > 0; step++) {
      let prev = cur - 1
      let acc = Math.hypot(pts[cur].x - pts[prev].x, pts[cur].z - pts[prev].z)
      while (prev > 0 && acc < 5) {
        acc += Math.hypot(pts[prev].x - pts[prev - 1].x, pts[prev].z - pts[prev - 1].z)
        prev--
      }
      indices.unshift(prev)
      cur = prev
    }
    cur = bestPtIdx
    for (let step = 0; step < 2 && cur < pts.length - 1; step++) {
      let next = cur + 1
      let acc = Math.hypot(pts[next].x - pts[cur].x, pts[next].z - pts[cur].z)
      while (next < pts.length - 1 && acc < 5) {
        acc += Math.hypot(pts[next + 1].x - pts[next].x, pts[next + 1].z - pts[next].z)
        next++
      }
      indices.push(next)
      cur = next
    }
    const terrain = this.terrain
    const isWetWater = (qx: number, qz: number, refY: number): boolean => {
      if (terrain.liquidKindAt?.(qx, qz) !== 'water') return false
      const ly = terrain.liquidHeightAt?.(qx, qz)
      if (ly === undefined || !Number.isFinite(ly) || !(ly > sea + 0.05) || Math.abs(ly - refY) > 1.2) return false
      return terrain.heightAt(qx, qz) < ly - 0.04
    }
    let segCount = 0
    for (let k = 0; k < indices.length - 1 && segCount < CAUSTIC_RIVER_SLOTS; k++) {
      const pa = pts[indices[k]], pb = pts[indices[k + 1]]
      const ax0 = nearestImage(pa.x, camX, size), az0 = nearestImage(pa.z, camZ, size)
      const bx0 = nearestImage(pb.x, camX, size), bz0 = nearestImage(pb.z, camZ, size)
      const dx = bx0 - ax0, dz = bz0 - az0
      const lenSq = dx * dx + dz * dz
      if (lenSq < 0.0625) continue
      const len = Math.sqrt(lenSq)
      const mx = (ax0 + bx0) * 0.5, mz = (az0 + bz0) * 0.5
      if (terrain.liquidKindAt?.(mx, mz) !== 'water') continue
      const my = terrain.liquidHeightAt?.(mx, mz)
      if (my === undefined || !Number.isFinite(my) || !(my > sea + 0.05)) continue
      const ayRaw = terrain.liquidKindAt?.(ax0, az0) === 'water' ? terrain.liquidHeightAt?.(ax0, az0) : undefined
      const byRaw = terrain.liquidKindAt?.(bx0, bz0) === 'water' ? terrain.liquidHeightAt?.(bx0, bz0) : undefined
      const ay = ayRaw !== undefined && Number.isFinite(ayRaw) && ayRaw > sea + 0.05 ? ayRaw : my
      const by = byRaw !== undefined && Number.isFinite(byRaw) && byRaw > sea + 0.05 ? byRaw : my
      // Plunging waterfall segment: churned white water foam casts no caustics onto cliffs or hillsides.
      if (Math.max(ay, by) >= iceLine || Math.abs(by - ay) / len > CAUSTIC_WATERFALL_MAX_SLOPE) continue
      // Probe actual wet cross-section width along the perpendicular so asymmetric banks never leak.
      const nx = -dz / len, nz = dx / len
      const probes = 4
      let wL = 0, wR = 0
      for (let s = 1; s <= probes; s++) {
        const d = (maxHalf * s) / probes
        if (isWetWater(mx - nx * d, mz - nz * d, my)) wL = d
        else break
      }
      for (let s = 1; s <= probes; s++) {
        const d = (maxHalf * s) / probes
        if (isWetWater(mx + nx * d, mz + nz * d, my)) wR = d
        else break
      }
      const hw = (wL + wR) * 0.5 - 0.15
      if (!(hw > 0.15)) continue
      const shift = (wR - wL) * 0.5
      const sx = nx * shift, sz = nz * shift
      this.riverSegA[segCount].value.set(ax0 + sx, ay, az0 + sz, hw * hw)
      this.riverSegD[segCount].value.set(dx, by - ay, dz, 1 / lenSq)
      segCount++
    }
    // Clear stale widths when the active reach shrinks. With no river the
    // uniform guard skips the whole group, including after an early return.
    for (let i = segCount; i < CAUSTIC_RIVER_SLOTS; i++) this.riverSegA[i].value.w = 0
    this.riverSegCount.value = segCount
  }

  /** Cache whether the current terrain carries unfrozen elevated inland water bodies and their max height. */
  private syncInlandWaterMeta(noWater: boolean, frozen: boolean, data: TerrainData | undefined): void {
    const ver = this.terrain.version ?? 0
    const sea = this.bedSeaLevel.value
    if (ver === this.inlandMetaVer && sea === this.inlandMetaSea && noWater === this.inlandMetaDry && frozen === this.inlandMetaFrozen) return
    this.inlandMetaVer = ver
    this.inlandMetaSea = sea
    this.inlandMetaDry = noWater
    this.inlandMetaFrozen = frozen
    this.hasInlandWater = false
    this.maxInlandSurface = CAUSTIC_NO_LEVEL
    this.inlandIceLine = Infinity
    this.inlandBoxes.length = 0
    this.inlandWrapSize = (this.terrain as { wrapSize?: number }).wrapSize ?? data?.size ?? 0
    if (noWater || frozen || !data?.lava || data.settings.kind === KIND_VOLCANIC) return
    const iceLine = data.layout ? alpineIceLine(data) : Infinity
    this.inlandIceLine = iceLine
    let maxS = CAUSTIC_NO_LEVEL
    const pushBox = (minX: number, maxX: number, minZ: number, maxZ: number) => {
      this.inlandBoxes.push(minX, maxX, minZ, maxZ)
    }
    const note = (s: number) => {
      if (Number.isFinite(s) && s > sea + 0.05 && s < iceLine && s > maxS) maxS = s
    }
    const lava = data.lava
    if (lava.lake && lava.lake.surface > sea + 0.05 && lava.lake.surface < iceLine) {
      note(lava.lake.surface)
      const r = lava.lake.radius + 4
      pushBox(lava.lake.x - r, lava.lake.x + r, lava.lake.z - r, lava.lake.z + r)
    }
    for (let i = 0; i < lava.pools.length; i++) {
      const pl = lava.pools[i]
      if (!(pl.surface > sea + 0.05) || pl.surface >= iceLine) continue
      note(pl.surface)
      const r = pl.radius + 4
      pushBox(pl.x - r, pl.x + r, pl.z - r, pl.z + r)
    }
    for (let i = 0; i < lava.rivers.length; i++) {
      const r = lava.rivers[i]
      let anyWet = false
      if (r.source && r.source.surface > sea + 0.05 && r.source.surface < iceLine) {
        note(r.source.surface)
        const sr = r.source.radius + 4
        pushBox(r.source.x - sr, r.source.x + sr, r.source.z - sr, r.source.z + sr)
      }
      for (let j = 0; j < r.points.length; j++) {
        const y = r.points[j].y
        if (y > sea + 0.05 && y < iceLine) { note(y); anyWet = true }
      }
      if (anyWet && r.bounds) {
        const pad = r.width * 0.5 + 4
        pushBox(r.bounds.minX - pad, r.bounds.maxX + pad, r.bounds.minZ - pad, r.bounds.maxZ + pad)
      }
    }
    const caves = data.caves
    if (caves) {
      for (let i = 0; i < caves.length; i++) {
        const c = caves[i]
        if (c.poolRadius > 0 && c.surfaceY > sea + 0.05 && c.surfaceY < iceLine) {
          note(c.surfaceY)
          const r = c.poolRadius + 4
          pushBox(c.poolX - r, c.poolX + r, c.poolZ - r, c.poolZ + r)
        }
      }
    }
    if (maxS > CAUSTIC_NO_LEVEL * 0.5) {
      this.hasInlandWater = true
      this.maxInlandSurface = maxS
    }
  }

  /**
   * Generous camera-frustum visibility test backed by the world-fixed coarse wet/dry grid (#1646).
   * Zero per-frame allocations or closures.
   */
  private isSunlitWaterBedVisible(
    p: T.Vector3,
    jumped: boolean,
    lensInWater: boolean,
    pocketDepth: number,
    kind: 'water' | 'lava' | null,
    surface: number,
    nearSea: boolean,
    terrainData: TerrainData | undefined,
    wrap: number,
  ): boolean {
    const camera = this.game.camera
    camera.updateMatrixWorld?.()
    const e = camera.matrixWorld.elements
    const rLen = Math.hypot(e[0], e[1], e[2]) || 1
    const uLen = Math.hypot(e[4], e[5], e[6]) || 1
    const fLen = Math.hypot(e[8], e[9], e[10]) || 1
    const rx = e[0] / rLen, ry = e[1] / rLen, rz = e[2] / rLen
    const ux = e[4] / uLen, uy = e[5] / uLen, uz = e[6] / uLen
    const fx = -e[8] / fLen, fy = -e[9] / fLen, fz = -e[10] / fLen

    let turnPadRad = 0
    if (this.hasLastCamDir && !jumped) {
      const dot = Math.max(-1, Math.min(1, fx * this.lastCamFx + fy * this.lastCamFy + fz * this.lastCamFz))
      turnPadRad = Math.min(CAUSTIC_FRUSTUM_TURN_PAD_MAX_RAD, Math.acos(dot) * 1.5)
    }
    this.hasLastCamDir = true
    this.lastCamFx = fx; this.lastCamFy = fy; this.lastCamFz = fz

    const underwater = lensInWater
      || pocketDepth > 0
      || (kind === 'water' && Number.isFinite(surface) && p.y < surface + LENS_BAND)
      || (nearSea && this.lava.value === 0)
    if (underwater) return true

    const d = this.causticDisc.value
    const hasDisc = d.z > 0
    if (hasDisc) {
      this.visDisc.cx = d.x; this.visDisc.cz = d.y; this.visDisc.radiusSq = d.z; this.visDisc.surface = d.w
    }
    const segCount = Math.max(0, Math.min(CAUSTIC_RIVER_SLOTS, Math.round(this.riverSegCount.value)))
    this.visRiverSegs.length = 0
    for (let i = 0; i < segCount; i++) {
      const a = this.riverSegA[i].value, dv = this.riverSegD[i].value
      const slot = this.visRiverPool[i]
      slot.ax = a.x; slot.ay = a.y; slot.az = a.z; slot.hwSq = a.w
      slot.dx = dv.x; slot.dy = dv.y; slot.dz = dv.z; slot.invLenSq = dv.w
      this.visRiverSegs.push(slot)
    }

    const wrapSize = wrap > 0 ? wrap : (terrainData?.size ?? 0)
    const hasHeight = typeof this.terrain.heightAt === 'function'
    const useInlandGrid = this.hasInlandWater && hasHeight && typeof this.terrain.liquidKindAt === 'function'
    if (hasHeight) {
      this.wetGrid.sync(wrapSize, this.bedSeaLevel.value, this.terrain.version ?? 0, useInlandGrid)
    }

    const v = this.visInput
    v.camX = p.x; v.camY = p.y; v.camZ = p.z
    v.rx = rx; v.ry = ry; v.rz = rz
    v.ux = ux; v.uy = uy; v.uz = uz
    v.fx = fx; v.fy = fy; v.fz = fz
    v.fovDeg = camera.fov ?? 60
    v.aspect = camera.aspect || 16 / 9
    v.turnPadRad = turnPadRad
    v.underwater = false
    v.bedSeaLevel = this.bedSeaLevel.value
    v.disc = hasDisc ? this.visDisc : null
    v.riverSegs = this.visRiverSegs
    v.heightAt = hasHeight ? this.sampleTerrainHeight : undefined
    v.inlandWaterAt = useInlandGrid ? this.sampleInlandWater : undefined
    v.maxInlandSurface = useInlandGrid ? this.maxInlandSurface : CAUSTIC_NO_LEVEL
    v.wetGrid = hasHeight ? this.wetGrid : undefined
    v.caverns = terrainData?.caverns as readonly CausticVisibilityCavern[] | undefined
    v.wrapSize = wrapSize
    return causticBedVisible(v)
  }

  /** Clear per-world liquid state on terrain regeneration while keeping the fog graph and lens camera bound. */
  reset() {
    this.wake?.reset()
    setLensCockpitDry(false)
    setLensPlane(false)
    resetDrawnSea()
    resetWaterSight()
    mireGlowUniforms.strength.value = 0
    this.restore()
    cameraInWater.value = 0
    cameraInPocket.value = 0
    cameraInLava.value = 0
    this.blend.value = 0
    this.lava.value = 0
    this.causticLevel.value = CAUSTIC_NO_LEVEL
    this.bedSeaLevel.value = CAUSTIC_NO_LEVEL
    this.causticDisc.value.set(0, 0, 0, CAUSTIC_NO_LEVEL)
    this.riverSegCount.value = 0
    for (let i = 0; i < CAUSTIC_RIVER_SLOTS; i++) {
      this.riverSegA[i].value.set(0, CAUSTIC_NO_LEVEL, 0, 0)
      this.riverSegD[i].value.set(0, 0, 0, 0)
    }
    this.hasLastCam = false
    this.hasLastCamDir = false
    this.causticHoldLeft = 0
    this.wetGrid.clear()
    this.inlandMetaVer = -1
    this.look = -1
    this.fresh = false
    this.body = null
    cameraAmounts.set(this.game.camera, 0)
    const camMedium = cameraMedia.get(this.game.camera)
    if (camMedium) { camMedium.kind = null; camMedium.depth = 0; camMedium.amount = 0 }
    medium.kind = null; medium.depth = 0; medium.amount = 0
    if (this.sky) this.sky.underwaterAmount = 0
  }

  /** Draw the traced caustic map once under cover, so its pipeline is never built in view. */
  prepareCovered(): void {
    this.wake?.prepare(this.game.renderer)
    this.causticMap.draw(this.game.renderer, this.causticClock.value, true)
  }

  dispose() {
    this.unsubRegen?.()
    this.unsubRegen = undefined
    this.reset()
    this.wake?.dispose()
    this.causticMap.dispose()
    setLensCamera(null)
    resetWaterSplitSurface()
    cameraAmounts.delete(this.game.camera)
    cameraMedia.delete(this.game.camera)
    if (this.sky) this.sky.underwaterCamera = null
    if (this.game.scene.fogNode === this.fogNode) this.game.scene.fogNode = this.savedFog
  }
}

const SLOPE_SCRATCH = { sx: 0, sz: 0 }
const NO_GLOW: readonly [number, number, number] = [0, 0, 0]

/** Sample local liquid slope without crossing shoreline edges onto lower bodies or terrain. */
export function liquidSurfaceSlope(
  terrain: Pick<Terrain, 'liquidHeightAt' | 'liquidKindAt'>,
  x: number,
  z: number,
  surface: number,
  kind: 'water' | 'lava' | null,
  out: { sx: number; sz: number } = SLOPE_SCRATCH,
): { sx: number; sz: number } {
  if (!kind || !Number.isFinite(surface)) { out.sx = 0; out.sz = 0; return out }
  const e = 0.25
  const sample = (px: number, pz: number): number | null => {
    if (terrain.liquidKindAt && terrain.liquidKindAt(px, pz) !== kind) return null
    const h = terrain.liquidHeightAt?.(px, pz)
    return h !== undefined && Number.isFinite(h) && Math.abs(h - surface) < 1.0 ? h : null
  }
  const slope = (dx: number, dz: number): number => {
    const hi = sample(x + dx, z + dz), lo = sample(x - dx, z - dz)
    const s = hi !== null && lo !== null ? (hi - lo) / (2 * e) : hi !== null ? (hi - surface) / e : lo !== null ? (surface - lo) / e : 0
    return Number.isFinite(s) ? Math.max(-2, Math.min(2, s)) : 0
  }
  out.sx = slope(e, 0)
  out.sz = slope(0, e)
  return out
}
