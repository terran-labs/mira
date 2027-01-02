/**
 * Showroom shading for vehicles, generated in the shader with no textures.
 *
 * The 2011 build used Unity's bumped, reflective paint ("Vehicle Main": bump map, cube map
 * and a sparkle texture), the `GlassGlowing` canopy shader and chrome trim. This file rebuilds
 * those looks from a few numbers: hexagonal scales as a height field, a clear coat, metal
 * flakes, a colour flip toward grazing angles, fresnel glass, knurled chrome and tyre tread.
 *
 * Cost is tiered through `gfx.vehicleShading` (see `core/quality.ts`):
 *   0  plain materials without surface relief
 *   1  scales, knurl, tread and track lugs as lit bump detail on a standard material, and the
 *      cockpit canopy as a plain force field
 *   2  adds the clear coat and the lattice on the force field canopy
 *   3  adds metal flakes and the colour flip
 * Materials for a tier are built the first time that tier is used, so a phone that never
 * leaves tier 0 pays nothing. Remote vehicles drop to tier 0 beyond 30 m, where the detail is
 * smaller than a pixel, and never get flakes.
 *
 * Once tier 3 has been asked for, tier 2 is drawn with tier 3's materials (`programTier`), the
 * flakes and the flip switched off for the vehicle by a per-object uniform (`VehicleLook.flakes`): with
 * them off the shader computes exactly what tier 2's computes. So at a level that gives the
 * player tier 3, the remote vehicles' tier 2 and the step down to a tier 2 level do not build a
 * second set of every vehicle shader. A remote vehicle's tier 2 set built before that is made again (`use`).
 * A session that never reaches tier 3 (a phone below Ultra) keeps tier 2's own materials, without the flake code.
 */
import * as T from 'three/webgpu'
import {
  Fn, If, abs, atan, attribute, cameraPosition, clamp, cross, dFdx, dFdy, dot, faceDirection, float, floor, fract, fwidth, inverseSqrt,
  max, min, mix, mod, normalGeometry, normalLocal, normalView, normalWorld, normalize, positionGeometry, positionLocal, positionView, positionViewDirection, positionWorld, pow,
  renderGroup, select, sign, sin, smoothstep, time, uniform, uv, varying, vec2, vec3, vec4, wgslFn,
} from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { retire } from '../../core/retire'
import { defineParam, params } from '../../../shared/params'
import { lightTwilightReadability } from '../../../shared/previewParams'
import { effectiveQuality, graphicsLevel, vehicleShading } from '../../core/quality'
import { hotExposureNode } from './hotExposure'
import { luminousEnergyNode } from '../effects/energyTint'
import { mergedSurfaces, paintFar, registerVehicleDetail, standardEmission } from './mergeStatic'
import { forgetShowroomDraws, hasShowroomDraw, recordShowroomDraw } from './showroomCoverage'
import { heatOwner } from './lavaGlow'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { addWetSurface, wetDarkening } from './wetSurface'
import { fadeGlowWithWater } from '../../world/water/glowSight'
import { skyAccessHere } from '../../world/terrain/caves/skyAccessNodes'
import { caveSunShare } from '../../world/terrain/caves/skyAccessParams'
import { applyInlineRideFade } from '../effects/rideVisibility'
import { lampsAsPainted } from '../effects/lampDarkGround'
import { attachFollowingWaterHalf, inheritWaterHalf, weighWaterHalf } from '../../world/water/sideOfSurface'
import { eitherSideNormal, eitherSideOpaque, oneProgramBothSides, oneProgramEitherSide } from './bothSides'
import { PALETTE_SLOTS, paletteSum, paletteWeights } from './palette'
import { showroomLights } from './showroomLights'
import { wearShadowFade } from '../shadowFade'
import { DynamicMeshBatch } from './dynamicBatch'
import {
  applyBrushedSteel30X, effectiveVehicleEnvironment,
  vehicleProbe, vehicleProbeActiveU, vehicleReflectionModeU, vehicleReflections,
} from './vehicleReflections'
import { sampleDdgiNode } from '../../fx/gi/ddgiNodes'
import { ddgiCompiledEnabled } from '../../fx/gi/ddgiParams'

/**
 * Player-facing paint controls. Each drives a shader uniform, so a change shows on the next
 * frame with no recompile. Defaults are the tuned look; 0 on depth, seams and flakes gives
 * smooth lacquer with no pattern at all.
 *
 * The look (owner, 9 December 2026 #503; dialed back up 13 December 2026 #678): etched hexagonal
 * cells under smooth lacquer, flat-topped (zero cell lean so no tilted space-slug glare), crisp
 * close up and subtly readable at chase distance with live Inspector sliders.
 */
export const paintScaleSize = defineParam({ id: 'paint.scaleSize', label: 'Scale size', group: 'Vehicle paint', scope: 'client', default: 1, min: .4, max: 4, step: .05 })
export const paintScaleDepth = defineParam({ id: 'paint.scaleDepth', label: 'Scale depth', group: 'Vehicle paint', scope: 'client', default: .42, min: 0, max: 2, step: .02 })
export const paintSeams = defineParam({ id: 'paint.seams', label: 'Seam darkness', group: 'Vehicle paint', scope: 'client', default: .34, min: 0, max: 1, step: .02 })
export const paintFlakes = defineParam({ id: 'paint.flakes', label: 'Metal flakes', group: 'Vehicle paint', scope: 'client', default: .58, min: 0, max: 2, step: .05 })
/** Seam width as a share of the cell spacing (the seam's bevel; the rest of a cell is flat). */
export const paintSeamWidth = defineParam({ id: 'paint.seamWidth', label: 'Seam width', group: 'Vehicle paint', scope: 'client', default: .105, min: .02, max: .2, step: .005 })
/** How much of the etch's tilt shows through the clear coat: 0 is a perfectly level lacquer. */
export const paintCoatTexture = defineParam({ id: 'paint.coatTexture', label: 'Pattern through lacquer', group: 'Vehicle paint', scope: 'client', default: .07, min: 0, max: .3, step: .01 })
/**
 * Draw canopies still tagged `glass` as the shared force field by default. Players may
 * restore reflective glass; shading tier 0 uses a simple transparent tint.
 */
export const paintCanopy = defineParam({ id: 'paint.forceFieldCanopy', label: 'Force field canopy', group: 'Vehicle paint', scope: 'client', default: true })

/**
 * Multi-layer metallic paint on the vehicles that ask for it (Omega, issue 532): a mirror-sharp
 * clear coat over a broader metallic base, the colour deepening toward grazing angles (the flop
 * of a real metallic), and at the top tier finer, stronger flakes under the coat. Procedural, in
 * the same draw. In preview: on in beta, off in production until the owner signs it off.
 */
export const paintMetallic = defineParam({
  id: 'paint.metallicClearcoat', label: 'Metallic clear coat paint (Omega)', group: 'Vehicle paint', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})
export const paintOmegaSatin = defineParam({
  id: 'paint.omegaSatin', label: 'Omega satin paint (overrides metallic finish)', group: 'Vehicle paint',
  scope: 'client', default: true,
})
/** The metallic base's own roughness and metalness, under the coat (#549/#551 Option B, dialed up #678). */
const METALLIC_BASE = { roughness: .26, metalness: .68 }
/** The coat over it: near a mirror. */
const METALLIC_COAT_ROUGHNESS = .022
/** How far the colour deepens at grazing angles (0 none; calibrated for vivid metallic flop + dusk readability, #678). */
const METALLIC_FLOP = .44
/** Sky-reflection envMap multiplier for metallic-clearcoat paint (#549/#551 Option B, restored per-slot on merged16|p #678). */
const METALLIC_ENV_GAIN = 1.65
/** Procedural metallic flake sparkle, subtle iridescent pearl shift, and twilight sky-rim defaults (#551 Option B, #678). */
const METALLIC_SPARKLE_GAIN = 2.0
const METALLIC_PEARL_SHIFT = 0.28
const TWILIGHT_RIM_GAIN = 0.16
const twilightRimWeight = uniform(0).setGroup(renderGroup).onRenderUpdate(() => lightTwilightReadability.value)
/** A paint source drawn as multi-layer metallic: tagged by its vehicle (applySharedPlainShowroom's `metallicPaint`) and switched on. */
function isMetallicPaint(s: Standard, role: SurfaceRole): boolean {
  return role === 'paint' && s.userData.metallicPaint === true && paintMetallic.value >= 1
}
export const paintGloss = defineParam({ id: 'paint.gloss', label: 'Sky reflection', group: 'Vehicle paint', scope: 'client', default: .42, min: 0, max: 1.5, step: .02 })
const live = (param: { value: number; def: { id: string } }): N => {
  const node = uniform(param.value)
  params.onChange(id => { if (id === param.def.id) node.value = param.value })
  return node
}
// One uniform per control, shared by every vehicle material.
let controls: { size: N; invSize: N; depth: N; seams: N; flakes: N; seamWidth: N; coatTexture: N } | null = null
const paintControls = () => controls ??= (() => {
  const size = uniform(paintScaleSize.value)
  const invSize = uniform(1 / Math.max(1e-4, paintScaleSize.value))
  params.onChange(id => {
    if (id === paintScaleSize.def.id) {
      size.value = paintScaleSize.value
      invSize.value = 1 / Math.max(1e-4, paintScaleSize.value)
    }
  })
  return { size, invSize, depth: live(paintScaleDepth), seams: live(paintSeams), flakes: live(paintFlakes), seamWidth: live(paintSeamWidth), coatTexture: live(paintCoatTexture) }
})()

/** `canopy` is the shared force field. `glass` is the first version's reflective canopy, kept until each vehicle moves over. */
export type SurfaceRole = 'paint' | 'accent' | 'chrome' | 'frame' | 'canopy' | 'glass' | 'glow' | 'tyre' | 'track' | 'lamp' | 'trim'
export type ShadingTier = 0 | 1 | 2 | 3

/** Tag a source material with what it represents. Untagged materials are inferred or left as trim. */
export function setRole<M extends T.Material>(material: M, role: SurfaceRole): M {
  material.userData.showroom = role
  return material
}

// ---------------------------------------------------------------------------------------
// Warming a far vehicle's close-up materials
// ---------------------------------------------------------------------------------------
//
// A remote vehicle (another player, or a bot) wears plain materials beyond its paint distance
// (mergeStatic.ts `paintFar`, a little before its shape steps down) and the procedural ones inside it. The renderer builds a material's shader and pipeline the
// first time something wearing it is drawn, so the frame a bot first came within 25 m, or was
// reeled in by a Yoink, used to stall while a dozen pipelines compiled.
//
// A far vehicle builds any close-up variants still missing and draws them for a few frames on
// proxies: copies of its own meshes, a thousandth of their size, at its own position. The
// pipelines are built while the vehicle is a speck, and the crossing only swaps references.
// The proxies hang from the scene, not from the model: a far vehicle hides its close-up model
// (it shows a distance model instead), and anything under a hidden parent is never drawn.
// A proxy only casts if its source was authored to cast at close range.
//
// The proxies are kept after warming, out of the scene and never drawn again. The renderer
// counts the objects using each pipeline and frees a pipeline when the last one goes, so
// disposing the proxies would hand back exactly what they were made to build. They are
// released when the vehicle is, or when a later warm-up replaces them.
// It happens again after a graphics level change, which replaces the render targets and with
// them every pipeline, and when the shading tier changes.
//
// Vehicles take turns, so a fleet arriving at once spreads its compiling over many frames.
// The same pattern as the gear's warm-up (src/gear/warm.ts).

/** Drawn frames a vehicle's proxies stay in the scene. The first draw compiles; the rest are slack for passes that join late. */
const WARM_FRAMES = 3
/** Updates a vehicle may hold the turn without being drawn (hidden, or the world is behind the lobby) before it yields. */
const WARM_PATIENCE = 180
const WARM_SCALE = 1e-3
interface Warm { key: string; group: T.Group | null; drawn: boolean; frames: number; waited: number }
/** Vehicles waiting to warm, in order. Only the first one acts. */
const warmQueue: Warm[] = []
/** Counts for automated checks: sets warmed, turns given up or cancelled, and proxies now in a scene. */
/**
 * A distant part's single-sided copy (applyShowroom faceForward) to the plain part it copies: a
 * decoration that reads a part's live values (its paint, sharedPlain.ts) reads them there.
 */
export const twinSources = new WeakMap<T.Material, T.MeshStandardMaterial>()

export const showroomWarm = { warmed: 0, abandoned: 0, cancelled: 0, proxies: 0 }

const coveredShading = new WeakMap<T.Object3D, (tier: 0 | 1 | 2) => (() => void) | undefined>()

/** Draw plain, standard or clearcoat on the real visible models for one synchronous covered draw. */
export function drawCoveredShowroomVariant(root: T.Object3D, tier: 0 | 1 | 2, draw: () => void): void {
  const restore: (() => void)[] = []
  try {
    root.traverseVisible(object => {
      const reset = coveredShading.get(object)?.(tier)
      if (reset) restore.push(reset)
    })
    draw()
  } finally {
    for (let i = restore.length - 1; i >= 0; i--) restore[i]()
  }
}

const reducedDetail = new WeakSet<T.Object3D>()

/** Reduced models already drop to plain shading at their detail boundary. */
export function markReducedShowroomDetail(root: T.Object3D): void {
  root.traverse(object => reducedDetail.add(object))
}

let coveredRevision = 0
params.onChange(id => { if (id.startsWith('gfx.') || id.startsWith('post.')) coveredRevision++ })

/** Record the real close-up draws while preserving the renderer objects that performed them. */
export function drawCoveredShowroom(root: T.Object3D, scene: T.Scene, camera: T.Camera, draw: () => void): void {
  const quality = effectiveQuality(), revision = coveredRevision, level = graphicsLevel.value, environment = scene.environment
  const fogNode = (scene as T.Scene & { fogNode?: unknown }).fogNode ?? null
  const context = { quality, revision, level, environment, fogNode }
  // The walk gives new parts their shadow calls (Vehicle.meetPart). It has to come before the calls
  // are wrapped here, or putting them back would take the new ones off again.
  root.updateMatrixWorld(true)
  const restore: (() => void)[] = [], submitted = new Map<T.Mesh, { geometry: T.BufferGeometry; material: T.Material; shadowDrawn: boolean }>()
  root.traverseVisible(object => {
    if (!(object instanceof T.Mesh) || Array.isArray(object.material) || !paintOf.has(object)) return
    const afterRender = object.onAfterRender, afterShadow = object.onAfterShadow
    let shadowDrawn = false
    object.onAfterShadow = function (...args) {
      afterShadow.apply(object, args)
      shadowDrawn = true
      const state = submitted.get(object)
      if (state) state.shadowDrawn = true
    }
    object.onAfterRender = function (...args) {
      afterRender.apply(object, args)
      const [, drawnScene, drawnCamera, geometry, material] = args
      if (drawnScene === scene && drawnCamera === camera && material === object.material) {
        submitted.set(object, { geometry, material, shadowDrawn })
      }
    }
    restore.push(() => { object.onAfterRender = afterRender; object.onAfterShadow = afterShadow })
  })
  try {
    draw()
    for (const [mesh, state] of submitted) {
      recordShowroomDraw(mesh, state.geometry, state.material, scene, context, state.shadowDrawn)
    }
  } finally {
    for (const reset of restore) reset()
  }
}

// TSL node types do not compose through arithmetic chains, so shader values stay loosely typed.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const hermite = (x: N, e0: number, invSpan: number): T.Node<'float'> => {
  const t = clamp(e0 === 0 ? x.mul(invSpan) : x.sub(e0).mul(invSpan), 0, 1).toVar()
  return t.mul(t).mul(float(3).sub(t.mul(2)))
}
const invHermite = (x: N, e1: number, invSpan: number): T.Node<'float'> =>
  float(1).sub(hermite(x, e1, invSpan))

type StatorEmission = { tip: number; glow: N; authored: N }
const statorEmissions = new WeakMap<T.Material, StatorEmission>()

/** Opt the packed buggy stator into sharing. Each mesh supplies its own four RGB values. */
export function addStatorGlow(material: T.MeshStandardNodeMaterial, tip: number): void {
  const base = material.emissiveNode
  const glow = attribute<'vec3'>('statorGlow', 'vec3').mul(hermite(abs(positionGeometry.z), tip - .1, 10)).mul(2.5)
  const authored = base ? (base as N).add(glow) : glow
  material.emissiveNode = authored
  if (base && standardEmission.has(base) && mergedSurfaces.has(material)) {
    statorEmissions.set(material, { tip, glow, authored })
  }
}

// ---------------------------------------------------------------------------------------
// Materials shared between vehicles (perf/shared-showroom). Read this first.
// ---------------------------------------------------------------------------------------
//
// Why. The renderer builds every material object it meets (node graph to shader, then a
// pipeline per pass), and a node's cache key is its own id (Node.customCacheKey), so two
// materials built alike are still two builds. Every bot arriving with its own copies of its
// kind's showroom materials paid all of them again: 29 to 73 ms per arrival at High on a fast
// Mac, about half a second on a slow machine.
//
// Scheme.
//   1. `build` takes nothing per vehicle into the graph. Colours, emissive colours and the
//      accent are `perObject` uniforms: as each mesh draws, they read that mesh's own source
//      materials and its vehicle's accent from `paintOf`, which applyShowroom fills.
//   2. `signature` names everything `build` and the decoration do put into the graph (roles,
//      authored roughness and metalness, emissive intensity, flags, tier, canopy choice, the
//      decoration's source text, whether the vehicle can be heated). Equal signatures get the
//      same material object from `pool`.
//   3. Decoration (night readability, lava glow) runs once per shared material, by the first
//      vehicle that wears it (userData.sharedShowroom marks a pooled material; nightReadable and
//      lavaGlow mark it done). On a shared material the lava glow reads heat per object, from the
//      mesh's own vehicle. A vehicle's own materials (tier 0, and anything built unshared) are
//      decorated exactly as before: per-object uniforms there would give every mesh its own
//      binding, and a many-meshed vehicle's first frame stalled for half a second at Low.
//   4. Each vehicle's tier set counts once per shared material (`taken`); `drop` and the
//      disposer give each back once. The last release disposes it.
//
// Invariants (tests/vehicles2/showroom.test.ts):
//   - Two vehicles with equal signatures draw the same material, each in its own colours, and
//     setColors on a source shows on the next draw.
//   - Private authored emission stays private. Stators opt in with a named geometry attribute
//     instead of a node that captures one vehicle's buffer.
//   - A shared material is never disposed while a vehicle holds it. The disposer puts the
//     vehicle's own plain set back on its meshes before returning, because every vehicle class
//     then disposes whatever is still attached.
//   - Heat is per vehicle: a shared material glows only on the vehicle in the lava.
//   - Per-object data lives in WeakMaps keyed by mesh, never in userData: Object3D.clone (used
//     for the warm-up proxies) copies userData through JSON. Proxies are given their mesh's paint.
//   - Tier 0 retains the original materials except the stator, whose packed inputs can be
//     read per mesh without changing the plain look.

/** What a drawn mesh paints with: its own source materials (packed order) and its vehicle's accent. */
interface Paint { sources: readonly Standard[]; accent: T.Color | null; look?: VehicleLook }
/** One vehicle's live choices, read as each mesh draws. */
interface VehicleLook { flakes: number; skyVisibility: number }

/** Set once tier 3 has been asked for in this session: from then on tier 2 is built as tier 3 (see the file note). */
let flakeTierSeen = false
/** The tier whose materials draw `tier`: tier 3's for tier 2 once tier 3 has been asked for. */
function programTier(tier: 1 | 2 | 3): 1 | 2 | 3 {
  if (Math.round(vehicleShading.value) >= 3) flakeTierSeen = true
  return tier === 2 && flakeTierSeen ? 3 : tier
}
/** For tests: whether `mesh` draws its flakes and colour flip (1) or not (0), as its vehicle wears its tier now. */
export function showroomFlakesOn(mesh: T.Object3D): number { return paintFor(mesh)?.look?.flakes ?? 1 }
/** Read-only lookup of source standard materials bound to `mesh` by applyShowroom (used by RideVehicleLook lightweight fade). */
export function showroomSourcesOf(object: T.Object3D): readonly Standard[] | undefined {
  let paint = paintOf.get(object)
  if (!paint) {
    const geometry = (object as Partial<T.Mesh>).geometry
    paint = geometry ? paintOfGeometry.get(geometry) : undefined
  }
  return paint?.sources
}
/** By mesh, not userData: Object3D.clone copies userData through JSON. */
const paintOf = new WeakMap<T.Object3D, Paint>()
/**
 * By geometry, for a mesh cloned from a registered one after the fact (the vehicle lab's stress
 * copies): a clone shares its original's geometry. Without this it would draw in the colours of
 * whichever vehicle first built the shared material. Found once, then kept by mesh.
 */
const paintOfGeometry = new WeakMap<object, Paint>()
let warnedUnpainted = false
let lastPaintObject: T.Object3D | null = null
let lastPaintValue: Paint | undefined = undefined
function setPaintOf(object: T.Object3D, paint: Paint): void {
  paintOf.set(object, paint)
  if (lastPaintObject === object) lastPaintValue = paint
}
function copyPhysicalNodeMaterial(source: T.MeshPhysicalMaterial): T.MeshPhysicalNodeMaterial {
  // Mirrors Three r187 NodeMaterial.prototype.copy while skipping the deprecated
  // iridescenceThicknessRange accessor so physical glass keeps exact NodeMaterial properties with zero warnings.
  const copy = new T.MeshPhysicalNodeMaterial()
  const target = copy as unknown as Record<string, unknown>
  const src = source as unknown as Record<string, unknown>
  for (let proto = Object.getPrototypeOf(copy); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    const descriptors = Object.getOwnPropertyDescriptors(proto)
    for (const property in descriptors) {
      if (property === 'iridescenceThicknessRange') continue
      if (descriptors[property].set !== undefined && src[property] !== undefined) {
        const value = src[property]
        const current = target[property] as { copy?: (v: unknown) => void } | undefined
        if (current && typeof current.copy === 'function') current.copy(value)
        else target[property] = value
      }
    }
  }
  for (const property in copy) {
    if (/^(?:is[A-Z]|_)|^(?:id|uuid|version|type|userData|clippingPlanes)$/.test(property)) continue
    if (target[property] !== undefined && src[property] !== undefined) {
      const value = src[property]
      const current = target[property] as { copy?: (v: unknown) => void } | undefined
      if (current && typeof current.copy === 'function') current.copy(value)
      else target[property] = value
    }
  }
  copy.clippingPlanes = source.clippingPlanes ? source.clippingPlanes.map(plane => plane.clone()) : null
  copy.userData = JSON.parse(JSON.stringify(source.userData))
  return copy
}

function showroomProxy(mesh: T.Mesh, material: T.Material, castShadow: boolean): T.Mesh {
  // A dynamic batch's vertices already live in its geometry. Clone calls the
  // subclass constructor, which needs a source template and a slot count.
  const proxy = mesh instanceof DynamicMeshBatch
    ? new T.Mesh(mesh.geometry, mesh.material).copy(mesh, false)
    : mesh.clone(false)
  const paint = paintOf.get(mesh)
  if (paint) setPaintOf(proxy, paint)
  proxy.material = material
  proxy.visible = true
  proxy.frustumCulled = false
  proxy.castShadow = castShadow
  wearShadowFade(proxy)
  return proxy
}
function paintFor(object: T.Object3D): Paint | undefined {
  if (object === lastPaintObject) return lastPaintValue
  let paint = paintOf.get(object)
  if (!paint) { const geometry = (object as Partial<T.Mesh>).geometry; paint = geometry ? paintOfGeometry.get(geometry) : undefined; if (paint) paintOf.set(object, paint) }
  // No game path reaches this: a mesh that applyShowroom never saw, drawing a shared material,
  // shows a frozen copy of the colours of whichever vehicle built it. Loud once in development.
  if (!paint && !warnedUnpainted && (import.meta as { env?: { DEV?: boolean } }).env?.DEV) {
    warnedUnpainted = true
    console.warn(`Showroom: mesh "${object.name}" draws a shared vehicle material but was never registered by applyShowroom; it shows the colours of the vehicle that built the material.`)
  }
  lastPaintObject = object
  lastPaintValue = paint
  return paint
}
/** A colour read from the mesh being drawn, or `fallback` (a copy) for a mesh with no paint of its own. */
function perObject(fallback: T.Color, read: (paint: Paint) => T.Color | null | undefined): N {
  const own = fallback.clone()
  return uniform(own).onObjectUpdate(({ object }) => { const paint = object ? paintFor(object) : undefined; return (paint && read(paint)) ?? own })
}
/** A scalar or vec4 read from the mesh being drawn so single-surface showroom parts share one pipeline. */
function perObjectFloat(fallback: number, read: (paint: Paint) => number | undefined): N {
  return uniform(fallback).onObjectUpdate(({ object }) => { const paint = object ? paintFor(object) : undefined; return (paint ? read(paint) : undefined) ?? fallback })
}
function perObjectVec4(fallback: T.Vector4, read: (paint: Paint, out: T.Vector4, object?: T.Object3D | null) => T.Vector4 | undefined): N {
  const own = fallback.clone(), scratch = fallback.clone()
  return uniform(own).onObjectUpdate(({ object }) => { const paint = object ? paintFor(object) : undefined; return (paint ? read(paint, scratch, object) : undefined) ?? own })
}
/** Showroom materials already lean in the normals pre-pass (each is made so once, before it is first drawn). */
const prePassLean = new WeakSet<T.Material>()
/**
 * PostChain's half-resolution normals pre-pass (no SSGI: `normalsOnly`) writes the normal and
 * depth alone, but a material still built its colour (paint, colour flip, seams, wet film), its
 * response (roughness, metalness, clear coat) and its glow into that pass's shader, all of it
 * then thrown away. Each of those gives way to a constant there; the beauty pass and every other
 * pass build exactly the nodes they did, and the normal (relief, flakes) is left as it is. Only an
 * opaque material without a cut-out is changed: its colour's alpha decides nothing in that pass.
 */
function leanInNormalsPrePass(material: T.Material): void {
  if (prePassLean.has(material) || !(material instanceof T.MeshStandardNodeMaterial) || material.transparent || material.alphaTest > 0 || material.opacityNode) return
  prePassLean.add(material)
  if (material.colorNode) material.colorNode = skipInNormalsPrePass(material.colorNode, vec3(.5))
  if (material.roughnessNode) material.roughnessNode = skipInNormalsPrePass(material.roughnessNode, float(1))
  if (material.metalnessNode) material.metalnessNode = skipInNormalsPrePass(material.metalnessNode, float(0))
  if (material.emissiveNode) material.emissiveNode = skipInNormalsPrePass(material.emissiveNode, vec3(0))
  if (material.aoNode) material.aoNode = skipInNormalsPrePass(material.aoNode, float(1))
  if (material instanceof T.MeshPhysicalNodeMaterial) {
    if (material.clearcoatNode) material.clearcoatNode = skipInNormalsPrePass(material.clearcoatNode, float(0))
    if (material.clearcoatRoughnessNode) material.clearcoatRoughnessNode = skipInNormalsPrePass(material.clearcoatRoughnessNode, float(1))
  }
}

/** Active showroom refresh callbacks so covered entry can bind scene.environment before the first draw (#151). */
const activeShowroomRefreshes = new Set<() => void>()

/** Sync every attached showroom's sky envMap after scene.environment is bound under cover (#151). */
export function syncShowroomEnvironment(): void {
  for (const refresh of activeShowroomRefreshes) refresh()
}

/** Shared materials by signature, with how many vehicle tier sets hold each. */
const pool = new Map<string, { material: T.Material; users: number }>()
const pooled = new Map<T.Material, string>()
/** Counts for automated checks: shared materials alive, vehicle tier sets holding them, times one was reused, and materials built unshared. */
export const showroomShare = { alive: 0, users: 0, reused: 0, unshared: 0 }
function releaseShared(material: T.Material): boolean {
  const key = pooled.get(material)
  if (key === undefined) return false
  const entry = pool.get(key)!
  showroomShare.users--
  if (--entry.users <= 0) { pool.delete(key); pooled.delete(material); material.dispose(); showroomShare.alive-- }
  return true
}

interface Look {
  roughness: number; metalness: number; coat: number
  /** Scale size in metres, 0 for none. */
  cell: number
  /** Scale relief as a fraction of its size. */
  relief: number
}
/**
 * Looks by role. Paint and accent follow the 2011 screenshots: small scales on the body colour
 * and scales about twice the size on the darker panels. Chrome carries a fine knurl, as on the
 * canopy band. A source material that is already physically authored by a vehicle lead (the
 * jet, hovercraft and tank prefab values) keeps its own roughness, metalness and coat.
 */
const LOOK: Record<SurfaceRole, Look> = {
  // Etched hexagonal cells under smooth lacquer (#503 flat cells, dialed back up #678 so chase + close-up read cleanly).
  paint: { roughness: .34, metalness: .72, coat: .85, cell: .038, relief: .046 },
  accent: { roughness: .3, metalness: .78, coat: .85, cell: .052, relief: .038 },
  chrome: { roughness: .14, metalness: 1, coat: 0, cell: .012, relief: .028 },
  // Dark structural metal: suspension arms, struts, sockets. The vehicle gives the colour only.
  frame: { roughness: .38, metalness: .85, coat: 0, cell: 0, relief: 0 },
  glow: { roughness: 1, metalness: 0, coat: 0, cell: 0, relief: 0 },
  glass: { roughness: .05, metalness: .2, coat: 1, cell: 0, relief: 0 },
  canopy: { roughness: .05, metalness: .2, coat: 1, cell: 0, relief: 0 },
  tyre: { roughness: .86, metalness: 0, coat: 0, cell: 0, relief: 0 },
  // A rubber belt; its lugs are TRACK_LUGS below.
  track: { roughness: .84, metalness: 0, coat: 0, cell: 0, relief: 0 },
  lamp: { roughness: .3, metalness: 0, coat: 0, cell: 0, relief: 0 },
  trim: { roughness: .5, metalness: .3, coat: 0, cell: 0, relief: 0 },
}

interface ScaleField { height: N; lit: N; fade: N; rough: N }
type Standard = T.MeshStandardMaterial
const isStandard = (m: T.Material): m is Standard => m instanceof T.MeshStandardMaterial || m instanceof T.MeshStandardNodeMaterial

/** Role from an explicit tag, else from the mesh and material names and the material itself. */
export function roleOf(material: T.Material, meshName = ''): SurfaceRole {
  const tagged = material.userData.showroom as SurfaceRole | undefined
  if (tagged) return tagged
  const name = `${meshName} ${material.name}`
  if (/cockpit|canopy|glass/i.test(name)) return 'glass'
  if (/chrome|silver|spoiler/i.test(name)) return 'chrome'
  // Before tyre: a "rubber belt" is a track.
  if (/tread|track|belt/i.test(name)) return 'track'
  if (/tire|tyre|rubber/i.test(name)) return 'tyre'
  if (/headlight|tail ?light|lamp/i.test(name)) return 'lamp'
  if (/accent/i.test(name)) return 'trim'
  if (material instanceof T.MeshPhysicalMaterial && material.clearcoat > 0) return 'paint'
  return 'trim'
}

/**
 * Distance to the nearest edge of a hexagonal tiling with unit spacing, with the offset from
 * the cell centre: (edge distance 0 to 0.5, offset y). Pointy-top cells on a (1, sqrt 3) lattice.
 */
export const hexCell = Fn(([p]: [N]) => {
  const r = vec2(1, 1.7320508), invR = vec2(1, 1 / 1.7320508)
  const scaled: N = p.mul(invR).toVar()
  const a: N = fract(scaled).sub(.5).mul(r).toVar()
  const b: N = fract(scaled.add(.5)).sub(.5).mul(r).toVar()
  const g: N = select(dot(a, a).lessThan(dot(b, b)), a, b).toVar()
  const q: N = abs(g).toVar()
  return vec2(float(.5).sub(max(q.x, q.x.mul(.5).add(q.y.mul(.8660254)))), g.y)
}, { p: 'vec2', return: 'vec2' })

/** Clear coat roughness wherever the shared system supplies the look: a smooth lacquer (#503). */
const LACQUER_ROUGHNESS = .09
/** Roughness left where the etch is too small to resolve: seams too fine to see still scatter a little. */
const UNRESOLVED_ROUGHNESS = .06

/**
 * Height of one etched cell: 0 in the seam, rising across a bevel `1 / invW` wide (a share of the
 * cell spacing) to 1, and flat beyond it. Every cell's top is level, so no cell is a tilted
 * mirror of its own (the cells leaned like overlapping scales until #503).
 */
const scaleFn = Fn(([p, invW]: [N, N]) => {
  const c = hexCell(p).toVar()
  const t = c.x.mul(invW).toVar()
  const lip = float(1).toVar()
  If(t.lessThan(1), () => { lip.assign(t.mul(t).mul(float(3).sub(t.mul(2)))) })
  return lip
}, { p: 'vec2', invW: 'float', return: 'float' })

const scaleFadeFn = Fn(([fpSq]: [N]) => {
  const f = float(0).toVar()
  If(fpSq.lessThan(.64), () => {
    If(fpSq.greaterThan(.1156), () => { f.assign(invHermite(fpSq.sqrt(), .34, 1 / .46)) }).Else(() => { f.assign(1) })
  })
  return f
}, { fpSq: 'float', return: 'float' })

const triplanarScaleFn = Fn(([posLocal, nLocal, invSpan, invW]: [N, N, N, N]) => {
  const out = float(0).toVar()
  const n: N = abs(nLocal).toVar(), n2: N = n.mul(n).toVar(), w4: N = n2.mul(n2).toVar()
  const w: N = w4.mul(float(1).div(w4.x.add(w4.y).add(w4.z))).toVar()
  const p: N = posLocal.mul(invSpan).toVar()
  If(w.x.greaterThan(0.001), () => { out.addAssign(scaleFn(p.zy, invW).mul(w.x)) })
  If(w.y.greaterThan(0.001), () => { out.addAssign(scaleFn(p.xz, invW).mul(w.y)) })
  If(w.z.greaterThan(0.001), () => { out.addAssign(scaleFn(p.xy, invW).mul(w.z)) })
  return out
}, { posLocal: 'vec3', nLocal: 'vec3', invSpan: 'float', invW: 'float', return: 'float' })

/**
 * The etch where it is drawn: (lip times amp, seam term times amp). The bevel is at least two
 * pixels wide and at most the cell's half width; `amp` scales relief and seam down by as much
 * as the bevel was widened. Every slider comes in as a parameter, so a node traversal sees it.
 * The body position and normal come in as parameters too: with a layout this is a real WGSL
 * function, and a varying read inside one is out of scope on the device (#503 round 2).
 */
const scaleEtchFn = Fn(([posLocal, nLocal, on, fade, fpSq, invSpan, seamWidth]: [N, N, N, N, N, N, N]) => {
  const a = float(0).toVar(), seam = float(0).toVar()
  If(on.greaterThan(.5).and(fade.greaterThan(.001)), () => {
    const w = max(seamWidth, fpSq.sqrt().mul(2)).min(.5).toVar()
    const amp = seamWidth.div(w).toVar()
    const lip = triplanarScaleFn(posLocal, nLocal, invSpan, float(1).div(w)).toVar()
    const lh = float(1).toVar()
    If(lip.lessThan(.45), () => { lh.assign(hermite(lip, 0, 1 / .45)) })
    a.assign(lip.mul(amp))
    seam.assign(float(1).sub(lh).mul(amp))
  })
  return vec2(a, seam)
}, { posLocal: 'vec3', nLocal: 'vec3', on: 'float', fade: 'float', fpSq: 'float', invSpan: 'float', seamWidth: 'float', return: 'vec2' })

/**
 * The etched cells, projected along the three body axes and blended by the surface normal, so
 * the pattern needs no UV unwrap and stays fixed to the body. Height is metres of relief. The
 * merged palette and single surfaces both call this, so the two cannot drift apart.
 *
 * Filtered by the pixel footprint, because a cell is a few pixels wide at play distance and its
 * seam is less than one: the seam's bevel is widened to at least two pixels and its relief and
 * darkness are scaled down by the same factor. The slope a pixel sees never steepens as the seam
 * shrinks, and the panel's mean tone holds, so seams thin into the lacquer instead of sparkling
 * and crawling under temporal antialiasing. Below about three pixels a cell, the whole pattern
 * fades to its mean (about 1 minus the seam width) and leaves `UNRESOLVED_ROUGHNESS` behind.
 */
const scaleEtchF16 = wgslFn(`
fn scaleEtchF16(
  posLocal : vec3<f32>, nLocal : vec3<f32>, on : f32, fade : f32,
  fpSq : f32, invSpan : f32, seamWidth : f32
) -> vec2<f32> {
  if (on <= 0.5 || fade <= 0.001) { return vec2<f32>(0.0); }
  let sw = f16(seamWidth);
  let w = min(max(sw, f16(sqrt(fpSq) * 2.0)), 0.5h);
  let amp = sw / w;
  let invW = 1.0h / w;
  let n = abs(vec3<f16>(nLocal));
  let n2 = n * n;
  let w4 = n2 * n2;
  let nw = w4 / max(w4.x + w4.y + w4.z, 1e-4h);
  let p = posLocal * invSpan;
  let r = vec2<f16>(1.0h, 1.7320508h);
  let invR = vec2<f32>(1.0, 0.57735027);
  var lip : f16 = 0.0h;
  if (nw.x > 0.001h) {
    let sc = p.zy * invR;
    let a = (vec2<f16>(fract(sc)) - vec2<f16>(0.5h)) * r;
    let b = (vec2<f16>(fract(sc + vec2<f32>(0.5))) - vec2<f16>(0.5h)) * r;
    let g = select(b, a, dot(a, a) < dot(b, b));
    let q = abs(g);
    let edge = 0.5h - max(q.x, q.x * 0.5h + q.y * 0.8660254h);
    let t = edge * invW;
    var s : f16 = 1.0h;
    if (t < 1.0h) { let tc = max(t, 0.0h); s = tc * tc * (3.0h - tc * 2.0h); }
    lip += s * nw.x;
  }
  if (nw.y > 0.001h) {
    let sc = p.xz * invR;
    let a = (vec2<f16>(fract(sc)) - vec2<f16>(0.5h)) * r;
    let b = (vec2<f16>(fract(sc + vec2<f32>(0.5))) - vec2<f16>(0.5h)) * r;
    let g = select(b, a, dot(a, a) < dot(b, b));
    let q = abs(g);
    let edge = 0.5h - max(q.x, q.x * 0.5h + q.y * 0.8660254h);
    let t = edge * invW;
    var s : f16 = 1.0h;
    if (t < 1.0h) { let tc = max(t, 0.0h); s = tc * tc * (3.0h - tc * 2.0h); }
    lip += s * nw.y;
  }
  if (nw.z > 0.001h) {
    let sc = p.xy * invR;
    let a = (vec2<f16>(fract(sc)) - vec2<f16>(0.5h)) * r;
    let b = (vec2<f16>(fract(sc + vec2<f32>(0.5))) - vec2<f16>(0.5h)) * r;
    let g = select(b, a, dot(a, a) < dot(b, b));
    let q = abs(g);
    let edge = 0.5h - max(q.x, q.x * 0.5h + q.y * 0.8660254h);
    let t = edge * invW;
    var s : f16 = 1.0h;
    if (t < 1.0h) { let tc = max(t, 0.0h); s = tc * tc * (3.0h - tc * 2.0h); }
    lip += s * nw.z;
  }
  var lh : f16 = 1.0h;
  if (lip < 0.45h) {
    let u = clamp(lip * 2.2222222h, 0.0h, 1.0h);
    lh = u * u * (3.0h - u * 2.0h);
  }
  return vec2<f32>(f32(lip * amp), f32((1.0h - lh) * amp));
}
`)

const scaleField = (cell: N, invCell: N, relief: N, posFwSq: N, activeMask: N | null): ScaleField => {
  const { size, invSize, depth, seamWidth } = paintControls(), span: N = size.mul(cell), invSpan: N = invSize.mul(invCell)
  // Squared footprint over the cell spacing: sqrt() runs only where the pattern is drawn.
  const fpSq = posFwSq.mul(invSpan.mul(invSpan)).toVar()
  const fade = scaleFadeFn(fpSq).toVar()
  const on: N = (activeMask ? invCell.greaterThan(.001).and(activeMask.greaterThan(.5)) : invCell.greaterThan(.001)).select(1, 0).toVar()
  const etch: N = (Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return scaleEtchF16({ posLocal: positionLocal, nLocal: normalLocal, on, fade, fpSq, invSpan, seamWidth })
    }
    return scaleEtchFn(positionLocal, normalLocal, on, fade, fpSq, invSpan, seamWidth)
  })() as N).toVar()
  // Off a cell surface lit is 1; on one it settles on the pattern's mean as the etch fades.
  const lit: N = mix(1, mix(float(1).sub(seamWidth), float(1).sub(etch.y), fade), on)
  return { height: etch.x.mul(span).mul(relief).mul(depth).mul(fade), lit, fade, rough: on.mul(float(1).sub(fade)).mul(UNRESOLVED_ROUGHNESS) }
}

/**
 * Procedural all-terrain tyre tread & sidewall relief strength (0 disables bump tread for pure
 * sculpted 3D lug geometry so 3D lugs and shader bump never double-stack; 1 enables unified
 * procedural tread + sidewall relief across the fleet).
 */
export const tyreBumpScale = uniform(1.0).setGroup(renderGroup)
export function setTyreBumpScale(scale: number): void {
  tyreBumpScale.value = Math.max(0, Math.min(2, Number.isFinite(scale) ? scale : 1))
}

const tyreHeightFn = Fn(([p, nGeomX, fpSq, bumpScale]: [N, N, N, N]) => {
  const out = float(0).toVar()
  const fade = float(0).toVar()
  If(bumpScale.greaterThan(0.001).and(fpSq.lessThan(.36)), () => {
    If(fpSq.greaterThan(.0225), () => { fade.assign(invHermite(fpSq.sqrt(), .15, 1 / .45)) }).Else(() => { fade.assign(1) })
  })
  If(fade.greaterThan(0.001), () => {
    const r2 = p.y.mul(p.y).add(p.z.mul(p.z)).toVar()
    const invRSafe = inverseSqrt(r2.max(0.0025)).toVar()
    const radius = r2.mul(invRSafe)
    const angle = atan(p.y, p.z).toVar()
    const anx = abs(nGeomX).toVar()
    const sidewall = float(0).toVar()
    If(anx.greaterThan(.48), () => {
      If(anx.lessThan(.84), () => { sidewall.assign(hermite(anx, .48, 1 / .36)) }).Else(() => { sidewall.assign(1) })
    })
    const tread = float(0).toVar()
    const ribs = float(0).toVar()
    // Unified all-terrain tread blocks: dual circumferential channels, staggered interlocking
    // crown & aggressive shoulder blocks, plus subtle traction sipes (skipped on pure sidewalls).
    If(sidewall.lessThan(0.999), () => {
      const ax = abs(p.x).mul(invRSafe).toVar()
      const sideSign = select(p.x.greaterThanEqual(0), float(1), float(-1))
      // Stagger left/right halves by half a pitch and separate outer shoulder blocks from center ribs.
      const isShoulder = ax.greaterThan(0.22)
      const pitchMul = select(isShoulder, float(20 / (Math.PI * 2)), float(26 / (Math.PI * 2)))
      const phase = angle.mul(pitchMul).add(ax.mul(select(isShoulder, float(0.85), float(1.45)))).add(sideSign.mul(0.25))
      const lug = abs(fract(phase).sub(.5)).toVar()
      // Two crisp circumferential water-evacuation grooves (center & mid-shoulder).
      const gCenter = hermite(ax, 0.018, 28)
      const gMid = float(1).sub(hermite(abs(ax.sub(0.205)), 0.016, 45).oneMinus())
      const grooveMask = gCenter.mul(gMid).toVar()
      If(lug.greaterThan(.09).and(grooveMask.greaterThan(0.01)), () => {
        const lugH = float(1).toVar()
        If(lug.lessThan(.19), () => { lugH.assign(hermite(lug, .09, 10)) })
        // Micro transverse siping across each lug crown for crisp close-up rubber texture.
        const sipe = float(1).sub(float(0.14).mul(hermite(abs(fract(phase.mul(2)).sub(0.5)), 0.05, 16).oneMinus()))
        tread.assign(lugH.mul(grooveMask).mul(sipe).mul(select(isShoulder, float(1.18), float(0.95))))
      })
    })
    // Sidewall: clean smooth rubber with subtle molded bead ring and curved upper-shoulder buttress lugs (no sunburst stripes).
    If(sidewall.greaterThan(0.001), () => {
      const shoulderBand = invHermite(anx, 0.64, 1 / 0.28)
      const buttress = hermite(abs(fract(angle.mul(20 / (Math.PI * 2))).sub(0.5)), 0.14, 6).mul(shoulderBand).mul(0.62)
      const beadRing = sin(radius.mul(52)).mul(.5).add(.5).mul(.055)
      ribs.assign(max(buttress, beadRing))
    })
    out.assign(mix(tread, ribs, sidewall).mul(radius.mul(.042)).mul(fade).mul(bumpScale))
  })
  return out
}, { p: 'vec3', nGeomX: 'float', fpSq: 'float', bumpScale: 'float', return: 'float' })

const tyreHeightF16 = wgslFn(`
fn tyreHeightF16(p : vec3<f32>, nGeomX : f32, fpSq : f32, bumpScale : f32) -> f32 {
  if (bumpScale <= 0.001 || fpSq >= 0.36) { return 0.0; }
  var fade : f16 = 1.0h;
  if (fpSq > 0.0225) {
    let t = clamp(f16((sqrt(fpSq) - 0.15) * (1.0 / 0.45)), 0.0h, 1.0h);
    fade = 1.0h - t * t * (3.0h - t * 2.0h);
  }
  if (fade <= 0.001h) { return 0.0; }
  let r2 = p.y * p.y + p.z * p.z;
  let invRSafe = inverseSqrt(max(r2, 0.0025));
  let radius = f16(r2 * invRSafe);
  let angle = atan2(p.y, p.z);
  let anx = abs(f16(nGeomX));
  var sidewall : f16 = 0.0h;
  if (anx > 0.48h) {
    if (anx < 0.84h) {
      let s = clamp((anx - 0.48h) * 2.7777778h, 0.0h, 1.0h);
      sidewall = s * s * (3.0h - s * 2.0h);
    } else {
      sidewall = 1.0h;
    }
  }
  var tread : f16 = 0.0h;
  var ribs : f16 = 0.0h;
  if (sidewall < 0.999h) {
    let axF = abs(p.x) * invRSafe;
    let isSh = axF > 0.22;
    let pitchMul = select(4.1380285, 3.1830989, isSh);
    let skew = select(1.45, 0.85, isSh);
    let sideSign = select(-0.25, 0.25, p.x >= 0.0);
    let phase = angle * pitchMul + axF * skew + sideSign;
    let lug = abs(f16(fract(phase)) - 0.5h);
    let gCu = clamp(f16((axF - 0.018) * 28.0), 0.0h, 1.0h);
    let gC = gCu * gCu * (3.0h - gCu * 2.0h);
    let gMu = clamp(f16((abs(axF - 0.205) - 0.016) * 45.0), 0.0h, 1.0h);
    let gM = gMu * gMu * (3.0h - gMu * 2.0h);
    let grooveMask = gC * gM;
    if (lug > 0.09h && grooveMask > 0.01h) {
      var lugH : f16 = 1.0h;
      if (lug < 0.19h) {
        let u = clamp((lug - 0.09h) * 10.0h, 0.0h, 1.0h);
        lugH = u * u * (3.0h - u * 2.0h);
      }
      let spU = clamp((abs(f16(fract(phase * 2.0)) - 0.5h) - 0.05h) * 16.0h, 0.0h, 1.0h);
      let sipe = 1.0h - 0.14h * (1.0h - spU * spU * (3.0h - spU * 2.0h));
      let gain = select(0.95h, 1.18h, isSh);
      tread = lugH * grooveMask * sipe * gain;
    }
  }
  if (sidewall > 0.001h) {
    let shU = clamp((anx - 0.64h) * 3.5714286h, 0.0h, 1.0h);
    let shBand = 1.0h - shU * shU * (3.0h - shU * 2.0h);
    let bL = clamp((abs(f16(fract(angle * 3.1830989)) - 0.5h) - 0.14h) * 6.0h, 0.0h, 1.0h);
    let buttress = bL * bL * (3.0h - bL * 2.0h) * shBand * 0.62h;
    let beadRing = (f16(sin(f32(radius) * 52.0)) * 0.5h + 0.5h) * 0.055h;
    ribs = max(buttress, beadRing);
  }
  return f32(mix(tread, ribs, sidewall) * radius * 0.042h * fade) * bumpScale;
}
`)

const evalTyreHeight = (p: N, nGeomX: N, fpSq: N): N => Fn((_: unknown[], builder: N) => {
  if (useShaderF16(builder)) {
    enableF16(builder)
    return tyreHeightF16({ p, nGeomX, fpSq, bumpScale: tyreBumpScale })
  }
  return tyreHeightFn(p, nGeomX, fpSq, tyreBumpScale)
})()

/**
 * Unified Option A Hybrid tyre relief in the wheel's own frame (axle along x): dual
 * circumferential channels, staggered all-terrain blocks with sipes on the crown, and a smooth
 * vulcanized sidewall with subtle bead ring and upper-shoulder buttresses. Returns metres.
 */
function tyreHeight(activeMask: N | null): N {
  // Geometry attributes stay in the wheel frame; local nodes include instance transforms.
  // Use the same frame for the footprint so filtering follows each rotating tyre too.
  const p = positionGeometry, r2 = p.y.mul(p.y).add(p.z.mul(p.z)), invRSafe = inverseSqrt(r2.max(0.0025))
  const fw = fwidth(positionGeometry)
  const fpSq = dot(fw, fw).mul(invRSafe.mul(invRSafe)).mul(1 / .0144).toVar()
  if (!activeMask) return evalTyreHeight(p, normalGeometry.x, fpSq).toVar()
  return Fn(() => {
    const out = float(0).toVar()
    If(activeMask.greaterThan(0.5), () => {
      out.assign(evalTyreHeight(p, normalGeometry.x, fpSq))
    })
    return out
  })().toVar()
}

/**
 * The lug pattern of the `track` role: beveled 3D directional V-chevron Kevlar rubber tread blocks
 * moulded across a belt, with split mud-clearing channels, staggered shoulder bite cleats, and
 * woven Kevlar sidewall reinforcement. The role owns these, not the vehicle, so every tracked
 * vehicle reads as the same industrial make of track.
 *   pitch    metres from one lug to the next, along the belt
 *   depth    metres of relief
 *   chevron  degrees the lug arms sweep back from straight across, toward +v
 *   fill     fraction of the pitch the lug's base covers
 *   width    belt width in metres, used only to turn the chevron angle into a sweep across a
 *            0 to 1 u. A vehicle may give its own with `material.userData.trackWidth`.
 */
export const TRACK_LUGS = { pitch: .16, depth: .042, chevron: 32, fill: .50, width: .6 } as const

/**
 * Evaluates beveled 3D V-chevron lugs on the tread face and woven Kevlar cord reinforcement on
 * belt sidewalls (`|nGeomX| > 0.48`). Returns vec4(heightNorm, crownMask, sidewallMask, kevlarMix)
 * plus fade (computed outside from pitch footprint).
 */
const trackLugFn = Fn(([across, phase, along, nGeomX, fwPhase]: [N, N, N, N, N]) => {
  const half = TRACK_LUGS.fill * .5
  const fade = float(0).toVar()
  If(fwPhase.lessThan(.38), () => {
    If(fwPhase.greaterThan(.14), () => { fade.assign(invHermite(fwPhase, .14, 1 / .24)) }).Else(() => { fade.assign(1) })
  })
  const anx = abs(nGeomX).toVar()
  const sidewall = float(0).toVar()
  If(anx.greaterThan(.48), () => {
    If(anx.lessThan(.80), () => { sidewall.assign(hermite(anx, .48, 1 / .32)) }).Else(() => { sidewall.assign(1) })
  })
  const relief = float(0).toVar()
  const crown = float(0).toVar()
  const kevlar = float(0).toVar()
  If(fade.greaterThan(0.001), () => {
    // Tread face: split directional V-chevron blocks with beveled slopes, crown sipe, and shoulder bite cleats.
    If(sidewall.lessThan(0.999), () => {
      const cx = abs(across.sub(.5)).mul(2).toVar()
      // Deep central mud-clearing spine channel + secondary mid-rib traction channel.
      const centerCut = float(1).toVar()
      If(cx.lessThan(.13), () => {
        If(cx.greaterThan(.045), () => { centerCut.assign(hermite(cx, .045, 1 / .085)) }).Else(() => { centerCut.assign(0) })
      })
      const midDist = abs(cx.sub(.56)).toVar()
      const midCut = float(1).toVar()
      If(midDist.lessThan(.065), () => {
        If(midDist.greaterThan(.022), () => { midCut.assign(hermite(midDist, .022, 1 / .043)) }).Else(() => { midCut.assign(0) })
      })
      const edgeA = across.min(float(1).sub(across)).toVar()
      const edgeW = float(1).toVar()
      If(edgeA.lessThan(.05), () => { edgeW.assign(hermite(edgeA, 0, 20)) })
      const blockMask = centerCut.mul(midCut).mul(edgeW).toVar()

      // Two-stage beveled trapezoid cross-section along the chevron phase.
      const phOff = abs(fract(phase).sub(.5)).toVar()
      const mainH = float(0).toVar()
      If(phOff.lessThan(half + .06), () => {
        const baseW = float(1).toVar()
        If(phOff.greaterThan(half - .05), () => { baseW.assign(invHermite(phOff, half - .05, 1 / .11)) })
        const crownW = float(1).toVar()
        If(phOff.greaterThan(half - .11), () => {
          If(phOff.lessThan(half - .03), () => { crownW.assign(invHermite(phOff, half - .11, 1 / .08)) }).Else(() => { crownW.assign(0) })
        })
        // Fine molded traction sipe cut across the middle of each lug crown.
        const sipe = float(1).toVar()
        If(phOff.lessThan(.045), () => {
          const s = float(0).toVar()
          If(phOff.greaterThan(.015), () => { s.assign(hermite(phOff, .015, 1 / .03)) })
          sipe.assign(float(.84).add(s.mul(.16)))
        })
        mainH.assign(baseW.mul(.44).add(crownW.mul(.56)).mul(sipe).mul(blockMask))
      })

      // Alternating staggered shoulder bite blocks along the outer belt edges (half-pitch offset).
      const shH = float(0).toVar()
      If(cx.greaterThan(.74), () => {
        const shBand = float(1).toVar()
        If(cx.lessThan(.84), () => { shBand.assign(hermite(cx, .74, 10)) })
        const shOff = abs(fract(phase.add(.5)).sub(.5)).toVar()
        If(shOff.lessThan(.22), () => {
          const shW = float(1).toVar()
          If(shOff.greaterThan(.11), () => { shW.assign(invHermite(shOff, .11, 1 / .11)) })
          shH.assign(shW.mul(shBand).mul(edgeW).mul(.78))
        })
      })

      const lugH = mainH.max(shH).toVar()
      // Subtle molded Kevlar carcass weave visible in the deep inter-lug valleys.
      const valleyWeave = sin(along.mul(92)).mul(sin(across.mul(44))).mul(.5).add(.5).mul(.07)
      relief.assign(lugH.add(float(1).sub(lugH).mul(valleyWeave)))
      crown.assign(lugH)
    })

    // Belt sidewall: woven Kevlar cord cross-weave + vulcanized stabilizer ribs aligned with pitch.
    If(sidewall.greaterThan(0.001), () => {
      const weaveA = sin(along.mul(84).add(across.mul(42)))
      const weaveB = sin(along.mul(84).sub(across.mul(42)))
      const weave = weaveA.mul(weaveB).mul(.5).add(.5).toVar()
      const ribOff = abs(fract(along.mul(1 / TRACK_LUGS.pitch)).sub(.5)).toVar()
      const rib = float(0).toVar()
      If(ribOff.lessThan(.18), () => {
        If(ribOff.greaterThan(.07), () => { rib.assign(invHermite(ribOff, .07, 1 / .11)) }).Else(() => { rib.assign(1) })
      })
      const sideRelief = weave.mul(.18).add(rib.mul(.34))
      relief.assign(mix(relief, sideRelief, sidewall))
      kevlar.assign(weave.mul(.65).add(rib.mul(.35)))
    })
  })
  return vec4(relief, crown, sidewall, kevlar)
}, { across: 'float', phase: 'float', along: 'float', nGeomX: 'float', fwPhase: 'float', return: 'vec4' })

const trackLugF16 = wgslFn(`
fn trackLugF16(across : f32, phase : f32, along : f32, nGeomX : f32, fwPhase : f32) -> vec4<f32> {
  let half : f16 = ${(TRACK_LUGS.fill * 0.5).toFixed(4)}h;
  var fade : f16 = 0.0h;
  if (fwPhase < 0.38) {
    if (fwPhase > 0.14) {
      let t = clamp(f16((fwPhase - 0.14) * (1.0 / 0.24)), 0.0h, 1.0h);
      fade = 1.0h - t * t * (3.0h - t * 2.0h);
    } else {
      fade = 1.0h;
    }
  }
  let anx = abs(f16(nGeomX));
  var sidewall : f16 = 0.0h;
  if (anx > 0.48h) {
    if (anx < 0.80h) {
      let t = clamp((anx - 0.48h) * 3.125h, 0.0h, 1.0h);
      sidewall = t * t * (3.0h - t * 2.0h);
    } else {
      sidewall = 1.0h;
    }
  }
  var relief : f16 = 0.0h;
  var crown : f16 = 0.0h;
  var kevlar : f16 = 0.0h;
  if (fade > 0.001h) {
    let ac = f16(across);
    if (sidewall < 0.999h) {
      let cx = abs(ac - 0.5h) * 2.0h;
      var centerCut : f16 = 1.0h;
      if (cx < 0.13h) {
        if (cx > 0.045h) {
          let t = clamp((cx - 0.045h) * 11.764706h, 0.0h, 1.0h);
          centerCut = t * t * (3.0h - t * 2.0h);
        } else { centerCut = 0.0h; }
      }
      let midDist = abs(cx - 0.56h);
      var midCut : f16 = 1.0h;
      if (midDist < 0.065h) {
        if (midDist > 0.022h) {
          let t = clamp((midDist - 0.022h) * 23.255814h, 0.0h, 1.0h);
          midCut = t * t * (3.0h - t * 2.0h);
        } else { midCut = 0.0h; }
      }
      let edgeA = min(ac, 1.0h - ac);
      var edgeW : f16 = 1.0h;
      if (edgeA < 0.05h) {
        let t = clamp(edgeA * 20.0h, 0.0h, 1.0h);
        edgeW = t * t * (3.0h - t * 2.0h);
      }
      let blockMask = centerCut * midCut * edgeW;
      let phOff = abs(f16(fract(phase)) - 0.5h);
      var mainH : f16 = 0.0h;
      if (phOff < half + 0.06h) {
        var baseW : f16 = 1.0h;
        if (phOff > half - 0.05h) {
          let t = clamp((phOff - (half - 0.05h)) * 9.090909h, 0.0h, 1.0h);
          baseW = 1.0h - t * t * (3.0h - t * 2.0h);
        }
        var crownW : f16 = 1.0h;
        if (phOff > half - 0.11h) {
          if (phOff < half - 0.03h) {
            let t = clamp((phOff - (half - 0.11h)) * 12.5h, 0.0h, 1.0h);
            crownW = 1.0h - t * t * (3.0h - t * 2.0h);
          } else { crownW = 0.0h; }
        }
        var sipe : f16 = 1.0h;
        if (phOff < 0.045h) {
          var s : f16 = 0.0h;
          if (phOff > 0.015h) {
            let t = clamp((phOff - 0.015h) * 33.333332h, 0.0h, 1.0h);
            s = t * t * (3.0h - t * 2.0h);
          }
          sipe = 0.84h + s * 0.16h;
        }
        mainH = (baseW * 0.44h + crownW * 0.56h) * sipe * blockMask;
      }
      var shH : f16 = 0.0h;
      if (cx > 0.74h) {
        var shBand : f16 = 1.0h;
        if (cx < 0.84h) {
          let t = clamp((cx - 0.74h) * 10.0h, 0.0h, 1.0h);
          shBand = t * t * (3.0h - t * 2.0h);
        }
        let shOff = abs(f16(fract(phase + 0.5)) - 0.5h);
        if (shOff < 0.22h) {
          var shW : f16 = 1.0h;
          if (shOff > 0.11h) {
            let t = clamp((shOff - 0.11h) * 9.090909h, 0.0h, 1.0h);
            shW = 1.0h - t * t * (3.0h - t * 2.0h);
          }
          shH = shW * shBand * edgeW * 0.78h;
        }
      }
      let lugH = max(mainH, shH);
      let valleyWeave = (f16(sin(along * 92.0) * sin(across * 44.0)) * 0.5h + 0.5h) * 0.07h;
      relief = lugH + (1.0h - lugH) * valleyWeave;
      crown = lugH;
    }
    if (sidewall > 0.001h) {
      let weave = f16(sin(along * 84.0 + across * 42.0) * sin(along * 84.0 - across * 42.0)) * 0.5h + 0.5h;
      let ribOff = abs(f16(fract(along * ${(1 / TRACK_LUGS.pitch).toFixed(6)})) - 0.5h);
      var rib : f16 = 0.0h;
      if (ribOff < 0.18h) {
        if (ribOff > 0.07h) {
          let t = clamp((ribOff - 0.07h) * 9.090909h, 0.0h, 1.0h);
          rib = 1.0h - t * t * (3.0h - t * 2.0h);
        } else { rib = 1.0h; }
      }
      let sideRelief = weave * 0.18h + rib * 0.34h;
      relief = mix(relief, sideRelief, sidewall);
      kevlar = weave * 0.65h + rib * 0.35h;
    }
  }
  return vec4<f32>(f32(relief), f32(crown), f32(sidewall), f32(kevlar));
}
`)

const trackFadeFn = Fn(([fwPhase]: [N]) => {
  const fade = float(0).toVar()
  If(fwPhase.lessThan(.38), () => {
    If(fwPhase.greaterThan(.14), () => { fade.assign(invHermite(fwPhase, .14, 1 / .24)) }).Else(() => { fade.assign(1) })
  })
  return fade
}, { fwPhase: 'float', return: 'float' })

/**
 * Track lug relief from the belt's own coordinates: `uv` u runs across the belt 0 to 1, v along
 * it in metres. `scroll` is how far the belt has moved, in metres: the lugs sit at v - scroll, so
 * a positive scroll carries them toward +v. Returns the height in metres, `raised` (1 on a lug
 * crown, 0 in the deep valley), `sidewall` (1 on Kevlar belt sidewalls, 0 on tread face),
 * `kevlar` (sidewall woven contrast), and `fade` (1 close up, 0 at distance).
 */
function trackHeight(scroll: N, sweep: N): { height: N; raised: N; sidewall: N; kevlar: N; fade: N } {
  const { pitch, depth } = TRACK_LUGS
  const across = clamp(uv().x, 0, 1).toVar(), along = uv().y.sub(scroll).toVar()
  // Lug phase: the arms sweep back from the centre line by the chevron angle.
  const phase = along.add(abs(across.sub(.5)).mul(sweep)).mul(1 / pitch).toVar()
  // The relief lives in the beveled lug walls, so it fades smoothly before aliasing.
  const fwPhase = fwidth(phase).toVar()
  const fade = trackFadeFn(fwPhase).toVar()
  const res = (Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return trackLugF16({ across, phase, along, nGeomX: normalGeometry.x, fwPhase })
    }
    return trackLugFn(across, phase, along, normalGeometry.x, fwPhase)
  })() as N).toVar()
  const relief = res.x, raised = res.y, sidewall = res.z, kevlar = res.w
  return { height: relief.mul(depth).mul(fade), raised, sidewall, kevlar, fade }
}
/** A scroll value wrapped to one lug pitch, which is exact for the pattern and keeps float precision. */
export function wrapTrackScroll(metres: number): number {
  const p = TRACK_LUGS.pitch, r = metres % p
  return r < 0 ? r + p : r
}

const bumpNormalStepFn = Fn(([dhx, dhy, sx, sy, base, faceDir]: [N, N, N, N, N, N]) => {
  const out = vec3(base).toVar()
  If(abs(dhx).add(abs(dhy)).greaterThan(1e-7), () => {
    const r1 = cross(sy, base).toVar(), r2 = cross(base, sx)
    const det = dot(sx, r1).mul(faceDir).toVar()
    const gradient = sign(det).mul(dhx.mul(r1).add(dhy.mul(r2)))
    out.assign(normalize(abs(det).mul(base).sub(gradient)))
  })
  return out
}, { dhx: 'float', dhy: 'float', sx: 'vec3', sy: 'vec3', base: 'vec3', faceDir: 'float', return: 'vec3' })

/**
 * Bump a view space normal from a height in metres. Mikkelsen's surface gradient method, as in
 * three's BumpMapNode, but with true screen derivatives of a procedural height so the relief
 * keeps its physical depth at any zoom.
 */
const bumpNormal = Fn(([height, base]: [N, N]) => {
  // Derivatives stay in uniform control flow; skip Mikkelsen cross/dot/normalize on flat/distant pixels.
  const dhx = dFdx(height), dhy = dFdy(height)
  const sx = dFdx(positionView), sy = dFdy(positionView)
  return bumpNormalStepFn(dhx, dhy, sx, sy, base, faceDirection)
})

/** Three decorrelated values in 0 to 1 for a lattice cell. */
const hash3 = Fn(([c]: [N]) => fract(sin(vec3(dot(c, vec3(127.1, 311.7, 74.7)), dot(c, vec3(269.5, 183.3, 246.1)), dot(c, vec3(113.5, 271.9, 124.6)))).mul(43758.5453)), { c: 'vec3', return: 'vec3' })

/**
 * Sixteen, as the plain palette (palette.ts): Omega's body has fourteen surfaces, and with twelve
 * it built a showroom graph of its own (per-surface uniforms and varyings, about 59 KB of WGSL).
 */
const MERGED_PALETTE_SLOTS = PALETTE_SLOTS

/** Pure safe 3D normalizer shared across metallicSparkle vector normalizations (#151, #445). */
const safeNorm3 = Fn(([v]: [N]) => v.mul(inverseSqrt(max(dot(v, v), float(1e-8))))).setLayout({
  name: 'showroomSafeNorm3',
  type: 'vec3',
  inputs: [{ name: 'v', type: 'vec3' }],
})
/** Materials with `userData.noScales === true` (e.g. Cyber & Omega) skip the hexagonal scale pattern while sharing the flat showroom shader pool. */
function scaleCellOf(s: Standard, role: SurfaceRole): number {
  return s.userData.noScales === true ? 0 : LOOK[role].cell
}
interface SurfaceMeta { role: SurfaceRole; own: boolean; isPhys: boolean; look: Look; cell: number; invCell: number; flake: number; satin: boolean; brushed: boolean }
const surfaceMetaCache = new WeakMap<readonly Standard[], SurfaceMeta[]>()
function surfaceMetaFor(list: readonly Standard[], meshName: string): SurfaceMeta[] {
  let meta = surfaceMetaCache.get(list)
  if (meta) return meta
  meta = list.map(s => {
    const role = roleOf(s, meshName)
    const look = LOOK[role]
    const cell = scaleCellOf(s, role)
    const isPhys = s instanceof T.MeshPhysicalMaterial
    const own = isPhys || role === 'trim' || role === 'lamp'
    return {
      role, own, isPhys, look, cell, invCell: cell > 0 ? 1 / cell : 0,
      flake: role === 'paint' || role === 'accent' ? 1 : 0,
      satin: role === 'paint' && s.userData.satinPaint === true,
      brushed: s.userData.brushedSteel === true,
    }
  })
  surfaceMetaCache.set(list, meta)
  return meta
}
let sharedZeroSurfaceIds = new Float32Array(4096)
/** Attach a shared zero `surfaceId` attribute so single-surface showroom meshes draw with slot 0 of the merged palette. */
function ensureZeroSurfaceId(geometry: T.BufferGeometry): void {
  if (geometry.hasAttribute('surfaceId')) return
  const pos = geometry.getAttribute('position')
  if (!pos || pos.count <= 0) return
  if (pos.count > sharedZeroSurfaceIds.length) sharedZeroSurfaceIds = new Float32Array(pos.count)
  geometry.setAttribute('surfaceId', new T.BufferAttribute(sharedZeroSurfaceIds.subarray(0, pos.count), 1))
}

function canUseSinglePalette(
  source: Standard, role: SurfaceRole, mesh: T.Mesh, own: N | null, accent: T.Color | null, instanced: boolean,
): boolean {
  if (instanced) return false
  if ((mesh as Partial<T.InstancedMesh>).instanceColor) return false
  if (own && !standardEmission.has(own)) return false
  if (source.transparent || source.flatShading) return false
  if (role === 'canopy' || role === 'glass' || role === 'glow' || role === 'tyre' || role === 'track') return false
  if (role === 'paint' && source.userData.accentMask === true && accent) return false
  return Boolean(mesh.geometry?.getAttribute('position'))
}

function canUseMergedPalette(sources: readonly Standard[], roles: readonly SurfaceRole[], accent: T.Color | null): boolean {
  if (sources.length > MERGED_PALETTE_SLOTS) return false
  for (let i = 0; i < sources.length; i++) {
    const r = roles[i]
    if (r === 'tyre' || r === 'track') return false
    if (r === 'paint' && sources[i].userData.accentMask === true && accent) return false
  }
  return true
}

const TYRE_PALETTE_SLOTS = 4
/**
 * Compact 4-slot tyre+rim palette: slot 0 is always 'tyre' (full procedural tyre bump shader),
 * slots 1..3 hold optional non-tyre rim/chrome/frame surfaces. Unifies Buggy's merged [tyre, chrome]
 * wheel and Omega's single-material 'tyre' wheel into ONE shared material and GPU pipeline (#151).
 */
function canUseTyrePalette(sources: readonly Standard[], roles: readonly SurfaceRole[], accent: T.Color | null): boolean {
  if (sources.length === 0 || sources.length > TYRE_PALETTE_SLOTS) return false
  if (roles[0] !== 'tyre') return false
  for (let i = 0; i < sources.length; i++) {
    const r = roles[i]
    if (r === 'track' || r === 'canopy' || r === 'glass' || r === 'glow') return false
    if (i > 0 && r === 'tyre') return false
    if (r === 'paint' && sources[i].userData.accentMask === true && accent) return false
    const m = sources[i]
    if (m.transparent || m.flatShading) return false
    const own = m instanceof T.MeshPhysicalMaterial || r === 'trim' || r === 'lamp'
    const effCoat = own ? (m instanceof T.MeshPhysicalMaterial ? m.clearcoat : 0) : LOOK[r].coat
    if (effCoat > 0 || isMetallicPaint(m, r)) return false
  }
  return true
}

/** Scale only Three's environment contribution. A car under rock can share this material
 * with one in daylight, so its sky share must follow the draw, not the pooled material. */
export const showroomSkyVisibility = perObjectFloat(1, paint => paint.look?.skyVisibility)

function shadeEnvironment(material: T.MeshStandardNodeMaterial, slotMetalMask?: N, slotBrushedMask?: N): void {
  const baseSetupEnv = material.setupEnvironment.bind(material)
  material.setupEnvironment = (builder: N) => {
    const envLighting = baseSetupEnv(builder)
    if (!envLighting) return null
    const baseSetup = envLighting.setup.bind(envLighting)
    envLighting.setup = (b: N) => {
      // r188 shares irradiance with ambient lights. Keep their contribution separate.
      const ambient = b.context.irradiance
      const sky = vec3(0).toVar()
      b.context.irradiance = sky
      try { baseSetup(b) } finally { b.context.irradiance = ambient }
      const reflOn = smoothstep(float(0.5), float(1.0), vehicleReflectionModeU)
      // When local reflection probe is active (Modes 2/3), real terrain shadows darken the lower
      // hemisphere compared to SkyEnvironmentMap's bright floor; lift showroom specular gently (+22%)
      // so dark automotive glass, clearcoat, and chrome show rich crisp world reflections (#2105).
      const probeLift = float(1).add(vehicleProbeActiveU.mul(0.22))
      // Cyber 30X raw stainless steel gets realistic high Fresnel mirror gain when reflection modes are on.
      const brushedLift = slotBrushedMask
        ? float(1).add(slotBrushedMask.mul(reflOn).mul(0.95))
        : float(1)
      const metalLift = slotMetalMask
        ? float(1).add(slotMetalMask.mul(+(METALLIC_ENV_GAIN - 1).toFixed(4)))
        : float(1)
      const envGain = metalLift.mul(brushedLift).mul(probeLift).mul(showroomSkyVisibility)
      b.context.radiance.mulAssign(envGain)
      ambient.addAssign(sky.mul(envGain))
      const cc = b.context.lightingModel?.clearcoatRadiance
      if (cc) cc.mulAssign(envGain)
    }
    return envLighting
  }
}

// A preset can change vehicle shading before DDGI. Glass drawn under cover must
// keep the same pool key when a bot arrives after both settings have settled (#1846).
function usesDdgi(source: Standard, roles: readonly SurfaceRole[]): boolean {
  return !source.transparent && !roles.every(r => r === 'glow' || r === 'canopy' || r === 'glass') && ddgiCompiledEnabled()
}

/**
 * Build the material a mesh uses at a tier above 0. `sources` are the materials the mesh was
 * authored with: one, or several packed into a single draw by `mergeStatic`, selected per
 * vertex by `surfaceId`. Colours stay live because the uniforms hold the sources' own Color
 * objects, which is what the vehicle classes and `setColors` write to. `authoredEmission` is the
 * emission node the mesh's material already had, if any: a skin may add its own glow to it after
 * merging (the Mira stator tips do), and every tier must keep that.
 */
function build(sources: readonly Standard[], merged: boolean, tier: 1 | 2 | 3, meshName: string, authoredEmission: N | null, accent: T.Color | null, instancedScroll = false, stator?: StatorEmission, interpolatePackedColor = false): T.Material {
  const roles = sources.map(s => roleOf(s, meshName))
  // The cockpit canopy is its own draw (see `separate` in mergeStatic), so it can blend.
  if (!merged && (roles[0] === 'canopy' || (roles[0] === 'glass' && paintCanopy.value))) return buildCanopy(sources[0], tier, accent)
  // Canopies still tagged `glass` keep the reflective glass of the first version from the clear coat tier up.
  if (!merged && roles[0] === 'glass' && tier >= 2) return buildGlass(sources[0])
  if (!merged && roles[0] === 'glow') return buildGlow(sources[0], accent)
  const hasCoat = sources.some((source, i) => {
    const role = roles[i]
    if (tier >= 2 && isMetallicPaint(source, role)) return true
    const own = source instanceof T.MeshPhysicalMaterial || role === 'trim' || role === 'lamp'
    const coatVal = own ? (source instanceof T.MeshPhysicalMaterial ? source.clearcoat : 0) : LOOK[role].coat
    return coatVal > 0
  })
  const physical = tier >= 2 && hasCoat
  const material = physical ? new T.MeshPhysicalNodeMaterial() : new T.MeshStandardNodeMaterial()
  const first = sources[0]
  material.name = `${first.name || meshName} showroom ${tier}`
  material.side = first.side; material.transparent = first.transparent; material.opacity = first.opacity
  material.depthWrite = first.depthWrite
  if (material.transparent) material.userData.cloudedTransparency = true
  material.forceSinglePass = first.forceSinglePass
  material.userData.leanFog = material.transparent ? 'fx' : 'vehicle'
  // Faceted panels are a property of the surface, not a look: carried into every tier.
  material.flatShading = first.flatShading
  // A single continuous surface can carry several colors, such as Rey's linen and tail.
  material.vertexColors = !merged && first.vertexColors
  const id = merged ? attribute<'float'>('surfaceId', 'float').round().toVar() : null
  const masks: N[] = sources.map((_, i) => (id ? id.equal(i).select(1, 0).toVar() : float(1)))
  const cellMasks = new Map<string, N>()
  let tyreMask: N | null = null
  if (id) {
    sources.forEach((source, i) => {
      const role = roles[i], cell = scaleCellOf(source, role)
      if (cell > 0) {
        const key = `${cell}`
        const prev = cellMasks.get(key)
        cellMasks.set(key, prev ? prev.add(masks[i]) : masks[i])
      } else if (role === 'tyre') {
        tyreMask = tyreMask ? tyreMask.add(masks[i]) : masks[i]
      }
    })
  }
  const useMergedPalette = merged && canUseMergedPalette(sources, roles, accent)
  const useTyrePalette = !useMergedPalette && merged && canUseTyrePalette(sources, roles, accent)
  const hasScale = useMergedPalette || useTyrePalette || sources.some((s, i) => scaleCellOf(s, roles[i]) > 0)
  // Flakes and the colour flip are drawn on paint and accent only. A surface with neither (glass,
  // tyres, chrome) builds at tier 3 exactly the shader it builds at tier 2, without the flake code
  // it could never run: the same shader, so the same pixels to the bit, where code that is never
  // run still moved a near-mirror's highlights by the last bits the GPU's compiler chose.
  const flaky = tier === 3 && roles.some(role => role === 'paint' || role === 'accent')
  const hasMetallic = tier >= 2 && sources.some((s, i) => isMetallicPaint(s, roles[i]))
  const hasBrushed = useMergedPalette || sources.some(s => s.userData.brushedSteel === true)
  const posFw: N | null = (hasScale || flaky || hasMetallic || hasBrushed) ? fwidth(positionLocal) : null
  const posFwSq: N | null = posFw ? dot(posFw, posFw).toVar() : null
  let color: N = vec3(0), emission: N = vec3(0), hasEmission = false, baseRoughness: N = float(0), roughnessAdd: N | null = null, metalness: N = float(0)
  let coat: N = float(0), coatRoughness: N = float(0), height: N = float(0), flake: N = float(0), flip: N = float(0)
  // 1 everywhere except in the seams between scales.
  let lit: N = float(1)
  // Shading and valley occlusion for track lug gaps, 1 elsewhere. Built once however many sources are tracks.
  let groove: N = float(1), trackAo: N = float(1), track: { height: N; raised: N; sidewall: N; kevlar: N; fade: N } | null = null
  const heights = new Map<string, N>(), scales = new Map<string, ScaleField>()
  let roughness: N
  let paletteMetalMask: N | null = null
  let brushedMask: N | null = null
  if (useMergedPalette) {
    // Fixed 16-slot mat4 palette: every merged vehicle body/strut/shock mesh (and eligible single-surface
    // opaque parts via zero surfaceId) shares one shader and WebGPU pipeline per (tier, physical, flaky).
    // Hex scales (sc.x == 0) and metallic flop (ct.w == 0) are zero-cost runtime-guarded per slot, so flat
    // noScales parts, metallic paint (Omega), and non-metallic bodies share one pipeline.
    material.userData.mergedPalette = true
    const MATS = MERGED_PALETTE_SLOTS / 4
    const needsCt = physical || flaky || hasMetallic
    const crMats = Array.from({ length: MATS }, () => new T.Matrix4())
    const emMats = Array.from({ length: MATS }, () => new T.Matrix4())
    const ctMats = needsCt ? Array.from({ length: MATS }, () => new T.Matrix4()) : null
    const scMats = Array.from({ length: MATS }, () => new T.Matrix4())
    let lastFillObject: T.Object3D | null | undefined = undefined
    let lastFillRenderId = -1
    const fill = (object: T.Object3D | null | undefined, renderId?: number) => {
      if (object !== undefined && object === lastFillObject && renderId !== undefined && renderId === lastFillRenderId) return
      lastFillObject = object
      lastFillRenderId = renderId ?? -1
      const list = (object ? paintFor(object)?.sources : undefined) ?? sources
      const meta = surfaceMetaFor(list, object?.name || meshName)
      const count = Math.min(list.length, MERGED_PALETTE_SLOTS)
      const satinEnabled = paintOmegaSatin.value
      for (let i = 0; i < count; i++) {
        const s = list[i], md = meta[i], lk = md.look
        // Satin uses the source's plain response. Keep the original graph and change only
        // the drawn slot, so a cached material can serve both finishes in the same frame.
        const satin = satinEnabled && md.satin
        const metal = !satin && tier >= 2 && isMetallicPaint(s, md.role)
        const m = i >> 2, o = (i & 3) << 2
        const cre = crMats[m].elements, eme = emMats[m].elements, sce = scMats[m].elements
        cre[o] = s.color.r; cre[o + 1] = s.color.g; cre[o + 2] = s.color.b
        cre[o + 3] = metal ? METALLIC_BASE.roughness : (satin || md.own ? s.roughness : lk.roughness)
        const ei = s.emissiveIntensity
        eme[o] = s.emissive.r * ei; eme[o + 1] = s.emissive.g * ei; eme[o + 2] = s.emissive.b * ei
        eme[o + 3] = metal ? METALLIC_BASE.metalness : (satin || md.own ? s.metalness : lk.metalness)
        if (ctMats) {
          const cte = ctMats[m].elements
          cte[o] = satin ? 0 : metal ? 1 : (md.own ? (md.isPhys ? (s as T.MeshPhysicalMaterial).clearcoat : 0) : lk.coat)
          cte[o + 1] = metal ? METALLIC_COAT_ROUGHNESS : (md.isPhys ? (s as T.MeshPhysicalMaterial).clearcoatRoughness : LACQUER_ROUGHNESS)
          cte[o + 2] = satin ? 0 : md.flake; cte[o + 3] = metal ? 1 : 0
        }
        sce[o] = md.cell; sce[o + 1] = md.invCell; sce[o + 2] = md.cell > 0 ? lk.relief : 0; sce[o + 3] = md.brushed ? 1 : 0
      }
      for (let i = count; i < MERGED_PALETTE_SLOTS; i++) {
        const m = i >> 2, o = (i & 3) << 2
        const cre = crMats[m].elements, eme = emMats[m].elements, sce = scMats[m].elements
        cre[o] = 0; cre[o + 1] = 0; cre[o + 2] = 0; cre[o + 3] = .5
        eme[o] = 0; eme[o + 1] = 0; eme[o + 2] = 0; eme[o + 3] = 0
        if (ctMats) {
          const cte = ctMats[m].elements
          cte[o] = 0; cte[o + 1] = LACQUER_ROUGHNESS; cte[o + 2] = 0; cte[o + 3] = 0
        }
        sce[o] = 0; sce[o + 1] = 0; sce[o + 2] = 0; sce[o + 3] = 0
      }
    }
    // The first colour, emission, coat, and scale matrices fill every set once per (object, renderId).
    // Binding fill to scU[0] keeps scMats current during leanInNormalsPrePass (where crU/emU/ctU are pruned, #678).
    const crU = crMats.map((mat, m) => uniform(mat).onObjectUpdate(m === 0 ? ({ object, renderId }) => { fill(object, renderId); return mat } : () => mat))
    const emU = emMats.map((mat, m) => uniform(mat).onObjectUpdate(m === 0 ? ({ object, renderId }) => { fill(object, renderId); return mat } : () => mat))
    const w = paletteWeights(id!)
    const cr = paletteSum(crU, w), em = paletteSum(emU, w)
    // Resolve colors at each vertex for meshes with mixed slots on a triangle.
    // Other palette channels still use the fragment selector.
    color = interpolatePackedColor
      ? paletteSum(crU, paletteWeights(attribute<'float'>('surfaceId', 'float').round().toVar())).xyz
        .toVarying('vShowPackedBaseColor')
      : cr.xyz
    hasEmission = true
    emission = em.xyz
    metalness = em.w
    if (ctMats) {
      const ctU = ctMats.map((mat, m) => uniform(mat).onObjectUpdate(m === 0 ? ({ object, renderId }) => { fill(object, renderId); return mat } : () => mat))
      const ct = paletteSum(ctU, w)
      flake = ct.z
      flip = flake
      coat = ct.x
      coatRoughness = ct.y
      if (physical) paletteMetalMask = ct.w
    }
    const scU = scMats.map((mat, m) => uniform(mat).onObjectUpdate(m === 0 ? ({ object, renderId }) => { fill(object, renderId); return mat } : () => mat))
    const sc: N = paletteSum(scU, w)
    // Slot layout: cell, 1 / cell, relief, brushedSteel flag (#2105).
    const field = scaleField(sc.x, sc.y, sc.z, posFwSq!, null)
    brushedMask = sc.w
    height = field.height
    lit = field.lit
    roughness = cr.w.add(field.rough)
    heights.set('palette', height)
    scales.set('palette', { height, lit, fade: float(1), rough: field.rough })
  } else if (useTyrePalette) {
    // Fixed 4-slot mat4 tyre+rim palette: slot 0 runs the unified procedural tyre tread bump shader
    // (tyreBumpScale = 1.0, Option A Hybrid #451), while slots 1..3 hold optional rim/chrome/frame
    // materials with zero-cost scaleField gating so Buggy [tyre, chrome] and Omega [tyre] share ONE pipeline (#151).
    // Black rubber tyres are not dark terrain: skip dark-ground headlight lift so nearby beams never blow them white (#1613).
    material.userData.tyrePalette = true
    lampsAsPainted(material)
    const crMat = new T.Matrix4()
    const emMat = new T.Matrix4()
    const scMat = new T.Matrix4()
    let lastFillObject: T.Object3D | null | undefined = undefined
    let lastFillRenderId = -1
    const fill = (object: T.Object3D | null | undefined, renderId?: number) => {
      if (object !== undefined && object === lastFillObject && renderId !== undefined && renderId === lastFillRenderId) return
      lastFillObject = object
      lastFillRenderId = renderId ?? -1
      const list = (object ? paintFor(object)?.sources : undefined) ?? sources
      const meta = surfaceMetaFor(list, object?.name || meshName)
      const count = Math.min(list.length, TYRE_PALETTE_SLOTS)
      const cre = crMat.elements, eme = emMat.elements, sce = scMat.elements
      for (let i = 0; i < count; i++) {
        const s = list[i], md = meta[i], lk = md.look
        const o = i << 2
        cre[o] = s.color.r; cre[o + 1] = s.color.g; cre[o + 2] = s.color.b
        cre[o + 3] = md.own ? s.roughness : lk.roughness
        const ei = s.emissiveIntensity
        eme[o] = s.emissive.r * ei; eme[o + 1] = s.emissive.g * ei; eme[o + 2] = s.emissive.b * ei
        eme[o + 3] = md.own ? s.metalness : lk.metalness
        sce[o] = md.cell; sce[o + 1] = md.invCell; sce[o + 2] = md.cell > 0 ? lk.relief : 0; sce[o + 3] = md.brushed ? 1 : 0
      }
      for (let i = count; i < TYRE_PALETTE_SLOTS; i++) {
        const o = i << 2
        cre[o] = 0; cre[o + 1] = 0; cre[o + 2] = 0; cre[o + 3] = .5
        eme[o] = 0; eme[o + 1] = 0; eme[o + 2] = 0; eme[o + 3] = 0
        sce[o] = 0; sce[o + 1] = 0; sce[o + 2] = 0; sce[o + 3] = 0
      }
    }
    const crU = uniform(crMat).onObjectUpdate(({ object, renderId }) => { fill(object, renderId); return crMat })
    const emU = uniform(emMat).onObjectUpdate(({ object, renderId }) => { fill(object, renderId); return emMat })
    const scU = uniform(scMat).onObjectUpdate(({ object, renderId }) => { fill(object, renderId); return scMat })
    const w = vec4(
      id!.equal(0).select(1, 0),
      id!.equal(1).select(1, 0),
      id!.equal(2).select(1, 0),
      id!.equal(3).select(1, 0),
    ).toVar()
    const cr = crU.mul(w).toVar(), em = emU.mul(w).toVar(), sc = scU.mul(w).toVar()
    color = cr.xyz
    hasEmission = true
    emission = em.xyz
    metalness = em.w
    const tyreH = tyreHeight(w.x)
    const field = scaleField(sc.x, sc.y, sc.z, posFwSq!, null)
    height = tyreH.mul(w.x).add(field.height)
    lit = field.lit
    roughness = cr.w.add(field.rough)
    heights.set('tyre', tyreH)
    heights.set('palette', field.height)
    scales.set('palette', { height: field.height, lit, fade: float(1), rough: field.rough })
  } else {
  sources.forEach((source, i) => {
    const role = roles[i], look = LOOK[role]
    const mask: N = masks[i]
    // Authored physical materials and unclassified trim keep their own response.
    // `trim` is the one role where the vehicle supplies its own roughness and metalness.
    const own = source instanceof T.MeshPhysicalMaterial || role === 'trim' || role === 'lamp'
    const authoredCoat = source instanceof T.MeshPhysicalMaterial ? source.clearcoat : 0
    // Livery without an authored look: a paint surface whose geometry carries a per-vertex
    // `accentMask` (0 to 1) blends from its own colour to the vehicle's accent by it. Scales,
    // coat and flakes carry on across the boundary. Opt in with `userData.accentMask = true`.
    const own_colour: N = perObject(source.color, paint => paint.sources[i]?.color)
    color = color.add((role === 'paint' && source.userData.accentMask === true && accent
      ? mix(own_colour, perObject(accent, paint => paint.accent), clamp(attribute<'float'>('accentMask', 'float'), 0, 1)) : own_colour).mul(mask))
    if (source.emissiveIntensity !== 0) {
      hasEmission = true
      const emitScale = !merged
        ? perObjectFloat(source.emissiveIntensity, paint => paint.sources[0]?.emissiveIntensity)
        : source.emissiveIntensity
      emission = emission.add(perObject(source.emissive, paint => paint.sources[i]?.emissive).mul(emitScale).mul(mask))
    }
    if (!merged) {
      const initR = own ? source.roughness : look.roughness
      const initM = own ? source.metalness : look.metalness
      const initC = own ? authoredCoat : look.coat
      const initCR = source instanceof T.MeshPhysicalMaterial ? source.clearcoatRoughness : LACQUER_ROUGHNESS
      const props = perObjectVec4(new T.Vector4(initR, initM, initC, initCR), (paint, out, object) => {
        const s = paint.sources[0]
        if (!s) return undefined
        const sRole = roleOf(s, object?.name ?? '')
        const sLook = LOOK[sRole]
        const sOwn = s instanceof T.MeshPhysicalMaterial || sRole === 'trim' || sRole === 'lamp'
        const sCoat = sOwn ? (s instanceof T.MeshPhysicalMaterial ? s.clearcoat : 0) : sLook.coat
        const sCR = s instanceof T.MeshPhysicalMaterial ? s.clearcoatRoughness : LACQUER_ROUGHNESS
        return out.set(sOwn ? s.roughness : sLook.roughness, sOwn ? s.metalness : sLook.metalness, sCoat, sCR)
      })
      baseRoughness = props.x
      metalness = props.y
      coat = props.z
      coatRoughness = props.w
    } else {
      baseRoughness = baseRoughness.add(mask.mul(own ? source.roughness : look.roughness))
      metalness = metalness.add(mask.mul(own ? source.metalness : look.metalness))
      coat = coat.add(mask.mul(own ? authoredCoat : look.coat))
      coatRoughness = coatRoughness.add(mask.mul(source instanceof T.MeshPhysicalMaterial ? source.clearcoatRoughness : LACQUER_ROUGHNESS))
    }
    if (role === 'tyre') {
      lampsAsPainted(material)
      const key = 'tyre'
      if (!heights.has(key)) heights.set(key, tyreHeight(tyreMask))
      height = height.add(heights.get(key).mul(mask))
    } else if (role === 'track') {
      if (!track) {
        // Per object by default: a uniform refreshed from `userData.trackScroll` as each mesh
        // draws, so treads at different speeds share this material. With `instancedScroll`, a
        // per-instance `trackScroll` attribute instead, so many treads can be one instanced draw.
        const scroll: N = instancedScroll
          ? mod(attribute<'float'>('trackScroll', 'float'), TRACK_LUGS.pitch)
          : uniform(0).onObjectUpdate(({ object }) => wrapTrackScroll(Number(object?.userData.trackScroll ?? 0)))
        const tanChevron = Math.tan(TRACK_LUGS.chevron * Math.PI / 180)
        const trackSweepFor = (s: Standard | undefined) => Number(s?.userData.trackWidth ?? TRACK_LUGS.width) * tanChevron
        const sweep: N = perObjectFloat(trackSweepFor(source), paint => trackSweepFor(paint.sources[i]))
        material.userData.trackScrollNode = scroll
        material.userData.trackSweepNode = sweep
        material.userData.instancedScroll = instancedScroll
        track = trackHeight(scroll, sweep)
        heights.set('track', track.height)
      }
      height = height.add(track.height.mul(mask))
      // Deep shadowed tread valleys vs crisp lit lug crowns, plus subtle woven-Kevlar sidewall contrast.
      const treadShade = mix(.42, 1.46, track.raised)
      const sideShade = float(1.06).add(track.kevlar.mul(.34))
      const surfaceShade = mix(treadShade, sideShade, track.sidewall)
      groove = groove.sub(float(1).sub(mix(.94, surfaceShade, track.fade)).mul(mask))
      // Cavity AO inside inter-lug valleys so sky specular never washes out the chevron relief.
      const treadAo = mix(.42, 1, track.raised)
      trackAo = trackAo.sub(float(1).sub(mix(1, treadAo, track.fade.mul(float(1).sub(track.sidewall)))).mul(mask))
      // Scuffed lug crowns & woven Kevlar sidewalls catch a crisp satin highlight; unresolved distant lugs scatter matte.
      const crownPolish = track.raised.mul(-.09).mul(float(1).sub(track.sidewall)).add(track.sidewall.mul(-.07)).mul(track.fade)
      const tr = float(1).sub(track.fade).mul(.08).add(crownPolish).mul(mask)
      roughnessAdd = roughnessAdd ? roughnessAdd.add(tr) : tr
    } else if (scaleCellOf(source, role) > 0) {
      const cell = scaleCellOf(source, role)
      if (!merged) {
        const initInvCell = 1 / cell
        const scaleProps = perObjectVec4(new T.Vector4(cell, initInvCell, look.relief, 0), (paint, out, object) => {
          const s = paint.sources[0]
          if (!s) return undefined
          const sRole = roleOf(s, object?.name ?? '')
          const sLook = LOOK[sRole]
          const sc = scaleCellOf(s, sRole)
          return out.set(sc, sc > 0 ? 1 / sc : 0, sLook.relief, 0)
        })
        const field = scaleField(scaleProps.x, scaleProps.y, scaleProps.z, posFwSq!, null)
        height = field.height
        lit = field.lit
        const sr: N = field.rough
        roughnessAdd = roughnessAdd ? roughnessAdd.add(sr) : sr
        heights.set('single-scale', height)
        scales.set('single-scale', field)
      } else {
        const key = `${cell}`
        if (!scales.has(key)) { const field = scaleField(float(cell), float(1 / cell), float(look.relief), posFwSq!, cellMasks.get(key) ?? null); scales.set(key, field); heights.set(key, field.height) }
        const field = scales.get(key)!
        height = height.add(field.height.mul(mask))
        lit = lit.sub(float(1).sub(field.lit).mul(mask))
        // Relief that has faded out still scatters light: unresolved bumps act as roughness.
        const sr = field.rough.mul(mask)
        roughnessAdd = roughnessAdd ? roughnessAdd.add(sr) : sr
      }
    }
    if (role === 'paint' || role === 'accent') { flake = flake.add(mask); flip = flip.add(mask) }
  })
  // Each triangle in a merged mesh carries one constant surfaceId: demux base material channels
  // once per vertex into 3 varyings instead of repeating 6-9 equal/select/uniform ops per fragment.
  if (merged) {
    const vCF: N = vec4(color, flake).toVarying('vShowCF')
    color = vCF.xyz
    flake = vCF.w
    flip = flake
    if (hasEmission) emission = emission.toVarying('vShowEmit')
    const vMat: N = vec4(baseRoughness, metalness, coat, coatRoughness).toVarying('vShowMat')
    roughness = roughnessAdd ? vMat.x.add(roughnessAdd) : vMat.x
    metalness = vMat.y
    coat = vMat.z
    coatRoughness = vMat.w
  } else {
    roughness = roughnessAdd ? baseRoughness.add(roughnessAdd) : baseRoughness
  }
  if (!useMergedPalette && sources.some(s => s.userData.brushedSteel === true)) {
    brushedMask = sources.reduce<N | null>((acc, s, i) => s.userData.brushedSteel === true ? (acc ? acc.add(masks[i]) : masks[i]) : acc, null)
  }
  }
  shadeEnvironment(material, paletteMetalMask, brushedMask ?? undefined)
  // Multi-layer metallic (paint.metallicClearcoat): from the clear coat tier up, the masked paint
  // surfaces trade the etched lacquer's single response for a broad metallic base lobe under a
  // mirror-sharp coat, and deepen toward grazing angles. Any player colour: the flop squares it,
  // which darkens and saturates whatever hue it is.
  const metalMask: N | null = paletteMetalMask ?? (!useMergedPalette && tier >= 2 ? sources.reduce<N | null>((acc, src, i) => isMetallicPaint(src, roles[i]) ? (acc ? acc.add(masks[i]) : masks[i]) : acc, null) : null)
  if (metalMask) {
    // Only boost material-wide envMapIntensity when the entire material is metallic paint;
    // merged multi-surface palettes apply the METALLIC_ENV_GAIN sky-reflection boost per slot via
    // paletteMetalMask inside setupEnvironment so matte trim, dark alloy, and rubber stay at 1.0x (#549/#551/#678).
    if (!paletteMetalMask && sources.every((s, i) => isMetallicPaint(s, roles[i]))) {
      material.userData.hasMetallicPaint = true
    }
    const m = metalMask.toVar()
    if (!paletteMetalMask) {
      roughness = mix(roughness, METALLIC_BASE.roughness, m)
      metalness = mix(metalness, METALLIC_BASE.metalness, m)
      coat = mix(coat, 1, m)
      coatRoughness = mix(coatRoughness, METALLIC_COAT_ROUGHNESS, m)
    }
    color = Fn(([base, k]: [N, N], builder: N) => {
      if (useShaderF16(builder)) {
        enableF16(builder)
        return metallicFlopF16({ baseIn: base, kIn: k, ndotvIn: dot(normalView, positionViewDirection) })
      }
      const out = vec3(base).toVar()
      If(k.greaterThan(0.001), () => {
        const g = float(1).sub(abs(dot(normalView, positionViewDirection))).max(0).toVar()
        const flop = g.mul(g.sqrt()).mul(METALLIC_FLOP).mul(k)
        // Face: slightly brighter head on; flop: the colour squared (deeper, more saturated).
        const face = base.mul(float(1.08))
        out.assign(mix(face, base.mul(base).mul(1.35).min(base), flop))
      })
      return out
    })(color, m)
  }
  if (heights.size) height = height.toVar()
  if (scales.size) lit = lit.toVar()
  // The relief's base normal. For an opaque part it is the geometry's normal times faceDirection,
  // written out: three's own for a double-sided part, and the normal as it is on every pixel a
  // front-sided part draws, so the two sides build one shader (bothSides.ts oneProgramEitherSide).
  const baseNormal: N = eitherSideOpaque(material) ? eitherSideNormal : normalView
  const bumped: N = heights.size ? bumpNormal(height, baseNormal).toVar() : normalView
  let normal: N = bumped
  let brushedSheen: N | null = null
  if (brushedMask && posFwSq) {
    // Procedural 30X cold-rolled brushed stainless steel TSL for Cyber (#2105), gated cleanly by
    // brushedMask (0 on all non-Cyber slots) and vehicleReflectionModeU >= 1 (0 in baseline mode 0).
    const brushed = applyBrushedSteel30X(
      color, roughness, metalness, normal, posFwSq, brushedMask,
      showroomLights.sunDir, showroomLights.sunColor, showroomLights.skyRimColor, showroomSkyVisibility,
    )
    color = brushed.color
    roughness = brushed.roughness
    metalness = brushed.metalness
    normal = brushed.normalView
    brushedSheen = brushed.anisoSheen
  }
  if (flaky) {
    // Metal flakes: each 2.5 mm lattice cell tilts the base layer a little (up to about 4
    // degrees at the slider's default), so single cells catch the sun and the sky as the vehicle
    // turns. Fades before a flake reaches a pixel.
    // Guard footprint Hermite and hash3 behind paint/accent flake mask and active flakes uniform.
    // Off (0) for a vehicle wearing these materials as tier 2: a remote vehicle, or any vehicle at
    // a tier 2 level once tier 3 has been asked for (programTier). Times 1 for tier 3 itself.
    const flakesOn: N = perObjectFloat(1, paint => paint.look?.flakes)
    // Metallic paint's flakes stand a little stronger, as the basecoat's aluminium does.
    const flakeAmt = paintControls().flakes.mul(flake).mul(flakesOn).mul(metalMask ? float(1).add(metalMask.mul(.6)) : 1)
    normal = Fn(([base, amt]: [N, N]) => {
      const out = vec3(base).toVar()
      If(amt.greaterThan(0.001), () => {
        const fpSq = posFwSq!.mul(160000).toVar()
        If(fpSq.lessThan(.81), () => {
          const w = amt.toVar()
          If(fpSq.greaterThan(.0625), () => { w.mulAssign(invHermite(fpSq.sqrt(), .25, 1 / .65)) })
          const cell = floor(positionLocal.mul(400))
          out.assign(normalize(base.add(hash3(cell).sub(.5).mul(.22).mul(w))))
        })
      })
      return out
    })(normal, flakeAmt)
    // Colour flip: toward grazing angles the paint shifts to its neighbouring hue, the
    // deeper indigo that the 2011 body shows where it turns away from the camera.
    // Skip dot/sqrt/blend on chrome, frame, tyre, lamp, and trim sub-meshes where flip is 0.
    // Skip redundant tier-3 colour-flip darkening on metallic-clearcoat paint (#549/#551 Option B).
    const flipAmt = metalMask
      ? flip.mul(flakesOn).mul(float(1).sub(metalMask))
      : flip.mul(flakesOn)
    color = Fn(([baseColor, f]: [N, N], builder: N) => {
      if (useShaderF16(builder)) {
        enableF16(builder)
        return paintFlipF16({ baseIn: baseColor, fIn: f, ndotvIn: dot(normalView, positionViewDirection) })
      }
      const out = vec3(baseColor).toVar()
      If(f.greaterThan(0.001), () => {
        const gBase = float(1).sub(abs(dot(normalView, positionViewDirection))).max(0).toVar()
        const grazing = gBase.mul(gBase).mul(gBase.sqrt())
        out.assign(mix(baseColor, baseColor.zxy.mul(.35).add(baseColor.mul(.45)), grazing.mul(.6).mul(f)))
      })
      return out
    })(color, flipAmt)
  }
  // Procedural aluminum and mica micro-flake specular glints plus subtle twilight sky-rim catch
  // on metallic-clearcoat paint from tier >= 2 (High+). Zero extra textures or draw calls (#549/#551 Option B).
  let metallicSparkle: N | null = null
  if (metalMask) {
    // These glints emulate the outdoor sun and sky outside Three's environment pass.
    const mMask = metalMask.mul(showroomSkyVisibility).toVar()
    const safeNorm = (v: N): N => safeNorm3(v)
    metallicSparkle = Fn(([baseCol, m]: [N, N]) => {
      const res = vec3(0).toVar()
      If(m.greaterThan(0.001), () => {
        const nW = safeNorm(normalWorld).toVar()
        const vW = safeNorm(cameraPosition.sub(positionWorld)).toVar()
        const ndotv = abs(dot(nW, vW)).toVar()
        const sunD = safeNorm(showroomLights.sunDir).toVar()
        const ndotl = dot(nW, sunD).toVar()
        const sunlit = smoothstep(float(-0.04), float(0.24), ndotl).toVar()
        const hSun = safeNorm(sunD.add(vW)).toVar()
        const hSky = safeNorm(vec3(0, 1, 0).add(vW)).toVar()
        // Primary aluminum platelets (~2.2 mm lattice in vehicle local space), MIP-safe across close-up to near-chase range (#678).
        const fp1 = posFwSq!.mul(460 * 460).toVar()
        const f1Fade = float(1).toVar()
        If(fp1.greaterThan(1.0), () => {
          If(fp1.lessThan(11.56), () => {
            f1Fade.assign(invHermite(fp1.sqrt(), 1.0, 1 / 2.4))
          }).Else(() => {
            f1Fade.assign(0)
          })
        })
        // Fine micro-mica layer (~1.1 mm lattice) for jewel-like close-up metallic sparkle depth.
        const fp2 = posFwSq!.mul(920 * 920).toVar()
        const f2Fade = float(1).toVar()
        If(fp2.greaterThan(0.7225), () => {
          If(fp2.lessThan(7.84), () => {
            f2Fade.assign(invHermite(fp2.sqrt(), 0.85, 1 / 1.95))
          }).Else(() => {
            f2Fade.assign(0)
          })
        })
        const glintSun = float(0).toVar()
        const glintSky = float(0).toVar()
        const pearlMix = float(0.5).toVar()
        If(f1Fade.greaterThan(0.001), () => {
          const c1 = floor(positionLocal.mul(460))
          const r1 = hash3(c1).toVar()
          const tilt1 = r1.sub(0.5).mul(0.62)
          const n1 = safeNorm(nW.add(tilt1)).toVar()
          const var1 = float(0.24).add(fract(r1.x.mul(17.3).add(r1.y.mul(31.7)).add(r1.z.mul(13.1))).mul(0.76))
          const d1Sun = max(dot(n1, hSun), float(1e-5))
          const d1Sky = max(dot(n1, hSky), float(1e-5))
          glintSun.addAssign(pow(d1Sun, float(110)).mul(var1).mul(f1Fade).mul(1.85))
          glintSky.addAssign(pow(d1Sky, float(34)).mul(var1).mul(f1Fade).mul(0.36))
          pearlMix.assign(r1.z)
        })
        If(f2Fade.greaterThan(0.001), () => {
          const c2 = floor(positionLocal.mul(920).add(vec3(19.7, 43.1, 7.3)))
          const r2 = hash3(c2).toVar()
          const tilt2 = r2.sub(0.5).mul(0.50)
          const n2 = safeNorm(nW.add(tilt2)).toVar()
          const var2 = float(0.20).add(fract(r2.x.mul(23.1).add(r2.y.mul(11.9)).add(r2.z.mul(29.3))).mul(0.80))
          const d2Sun = max(dot(n2, hSun), float(1e-5))
          const d2Sky = max(dot(n2, hSky), float(1e-5))
          glintSun.addAssign(pow(d2Sun, float(72)).mul(var2).mul(f2Fade).mul(1.15))
          glintSky.addAssign(pow(d2Sky, float(26)).mul(var2).mul(f2Fade).mul(0.24))
          pearlMix.assign(mix(pearlMix, r2.y, 0.45))
        })
        // Coherent dual-lobe metallic basecoat + clearcoat highlight sheen across chase distance (flicker-free under TAA, #678).
        const ndhSun = max(dot(nW, hSun), float(1e-5)).toVar()
        const ndhSky = max(dot(nW, hSky), float(1e-5)).toVar()
        const sheenMix = mix(float(0.28), float(1.0), float(1).sub(f1Fade)).toVar()
        const broadSun = pow(ndhSun, float(22)).mul(0.28).add(pow(ndhSun, float(96)).mul(0.42)).mul(sheenMix)
        const broadSky = pow(ndhSky, float(14)).mul(0.14).mul(sheenMix)
        const lumBase = max(max(baseCol.x, baseCol.y), max(baseCol.z, float(0.05)))
        const brightHue = baseCol.div(lumBase).mul(0.38).add(0.62)
        const pearlHue = mix(vec3(0.64, 0.98, 1.22), vec3(1.18, 0.80, 1.24), pearlMix)
        const flakeTint = mix(brightHue, pearlHue, float(METALLIC_PEARL_SHIFT))
        // Cap peak glint energy so midday sunlight sparkles crisply without over-blooming.
        const directSparkle = glintSun.add(broadSun).mul(sunlit).mul(showroomLights.sunColor)
        const skySparkle = glintSky.add(broadSky).mul(showroomLights.skyRimColor.mul(1.6))
        const sparkle = min(flakeTint.mul(directSparkle.add(skySparkle)).mul(METALLIC_SPARKLE_GAIN), vec3(2.1))
        res.addAssign(sparkle.mul(m))
        // Twilight sky-rim catch gated independently on light.twilightReadability (#549).
        const fres = pow(max(clamp(float(1).sub(ndotv), 0, 1), float(1e-5)), float(2.8))
        const upper = smoothstep(float(-0.22), float(0.45), nW.y)
        const rimTint = baseCol.mul(0.62).add(0.38)
        res.addAssign(rimTint.mul(showroomLights.skyRimColor).mul(fres).mul(upper).mul(TWILIGHT_RIM_GAIN * 1.6).mul(twilightRimWeight).mul(m))
      })
      return res
    })(color, mMask)
  }
  // A little colour sinks into the grooves so the scales read in flat light as well.
  let seamDark: N | null = null
  if (scales.size) {
    // `seams` 1 is the hard, dark seam of the first version; 0 leaves the relief to speak alone.
    // Share (1 - lit) * seams across color, roughness, ao, and clearcoat (exact identity for mix(1 - seams*k, 1, lit)).
    seamDark = float(1).sub(lit).mul(paintControls().seams).toVar()
    color = color.mul(float(1).sub(seamDark.mul(.7)))
    roughness = roughness.add(seamDark.mul(.25))
    // Seams are cavities: without occlusion their steep walls mirror the sky and the
    // pattern reads as bright wire instead of dark seams between scales.
    material.aoNode = float(1).sub(seamDark.mul(.9))
  }
  if (track) {
    color = color.mul(groove)
    material.aoNode = material.aoNode ? (material.aoNode as N).mul(trackAo) : trackAo
  }
  material.colorNode = color
  const baseEmissive = stator ? emission.add(stator.glow) : authoredEmission ?? emission
  let finalEmissive = metallicSparkle ? baseEmissive.add(metallicSparkle) : baseEmissive
  if (brushedSheen) finalEmissive = finalEmissive.add(brushedSheen)
  // 2-cascade toroidal DDGI diffuse bounce & undercarriage occlusion (#1339).
  // Compile-time no-op when gfx.ddgi is off (Mobile Medium/Low/Minimal, ?ddgi=0) or on WebGL 2.
  if (usesDdgi(first, roles)) {
    const ddgi = sampleDdgiNode(positionWorld, normalWorld, true).toVar()
    material.aoNode = material.aoNode ? (material.aoNode as N).mul(ddgi.w) : ddgi.w
    finalEmissive = finalEmissive.add((color as N).mul(float(1).sub(metalness)).mul(ddgi.xyz))
  }
  material.emissiveNode = finalEmissive
  material.roughnessNode = clamp(roughness, .04, 1)
  material.metalnessNode = metalness
  if (heights.size || flaky || brushedMask) material.normalNode = normal
  if (material instanceof T.MeshPhysicalNodeMaterial) {
    // The lacquer levels the etch: its surface follows the relief by only `paint.coatTexture`,
    // so the sun and sky make one long, smooth reflection over the whole panel. At 0.2 (the
    // look until #503) every cell's bevel threw its own mirror-sharp glint of the sun. It thins
    // out in the seams, which keeps them dark.
    material.clearcoatNode = seamDark ? coat.mul(float(1).sub(seamDark.mul(.85))) : coat
    material.clearcoatRoughnessNode = coatRoughness
    if (heights.size) {
      material.clearcoatNormalNode = Fn(([base, bump, c, k]: [N, N, N, N]) => {
        const out = vec3(base).toVar()
        If(c.greaterThan(0.001), () => { out.assign(normalize(mix(base, bump, k) as N)) })
        return out
      })(baseNormal, bumped, coat, paintControls().coatTexture)
    }
  }
  // A see-through double-sided tier (a cabin's glass) builds one shader for both of its passes,
  // and an opaque one the same shader as a front-sided part with the same look (bothSides.ts).
  oneProgramBothSides(material)
  oneProgramEitherSide(material)
  // Transparent showroom PBR parts (e.g. Jet ribbon windows, Cyber armored glass) fade inline in
  // Ride view instead of cloning a fallback shader per vehicle (#749, #782).
  if (material.transparent) applyInlineRideFade(material, 'alpha')
  return material
}

/**
 * A colour for things that emit light. An accent can be very dark (a deep navy is nearly
 * black in linear light) and a force field or a nozzle has to glow whatever the player
 * picked: keep the hue, lift it to full brightness, and add a little white.
 */
function glowTint(color: N, white: number): N {
  const hue: N = vec3(color).toVar()
  const brightest: N = max(max(hue.x, hue.y), max(hue.z, float(.02)))
  return mix(hue.mul(float(1).div(brightest)), vec3(1), white)
}

/**
 * Light with no surface: nozzle throats, hover ports, lift fans. Unlit, additive, in the
 * accent hue, dimmed with the night exposure like every other hot colour. The vehicle sets
 * `mesh.userData.glow` each frame (0 off, 1 nominal, more for an afterburner); the shader
 * reads it per object, so parts at different strengths share this one material.
 */
function buildGlow(source: Standard, accent: T.Color | null): T.Material {
  const material = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: T.DoubleSide, blending: T.AdditiveBlending })
  material.name = `${source.name || 'glow'} glow`
  material.userData.cloudedTransparency = true
  material.fog = false
  material.forceSinglePass = true
  const level = uniform(1).onObjectUpdate(({ object }) => Number(object?.userData.glow ?? 1))
  // Accent hue, glow gain, level, and night exposure are uniform per draw: hoist out of fragment.
  const vGlowTint: N = varying(glowTint(accentOf(source, accent), .3).mul(level).mul(GLOW_GAIN).mul(hotExposureNode()), 'vGlowTint')
  // Hottest where the view looks straight into it, thinner toward the lip; skip dot + pow(0.6) when port glow is off.
  const core = Fn(() => {
    const out = float(0).toVar()
    If(level.greaterThan(0.001), () => {
      out.assign(clamp(abs(dot(normalView, positionViewDirection)), 1e-5, 1).pow(.6).mul(.75).add(.25))
    })
    return out
  })()
  material.colorNode = vGlowTint.mul(core)
  // Unfogged (additive): it dims with the water as the hull beside it does (issue 501),
  // and fades inline in Ride view so Jet/Hovercraft/Tank never clone a separate Ride glow shader (#782).
  return applyInlineRideFade(fadeGlowWithWater(material, 'additive'), 'additive')
}
const GLOW_GAIN = 3
/** The vehicle's accent, per object; a model shown alone falls back to the colour it was authored with. */
const accentOf = (source: Standard, accent: T.Color | null): N => perObject(accent ?? source.color, paint => paint.accent ?? paint.sources[0]?.color)

/** Strength of the canopy's own light, for our tone mapped frame. */
const CANOPY_GAIN = 5

/**
 * From the driver's seat the canopy is clear (#213), so the cockpit can feel open air. A faint
 * band of the field's light along its lower rim, where it meets the body, keeps the shield there
 * without crossing the view (issue 526): this much of the outside's grazing rim light, 0 for none.
 */
export const canopyInsideRim = defineParam({
  id: 'paint.canopyInsideRim', label: 'Cockpit canopy lower rim glow (from inside)', group: 'Vehicle paint', scope: 'client',
  default: .35, min: 0, max: 1.5, step: .05,
})
/** Share of the canopy's height, from its lowest point, the inside rim glow fades over. */
const INSIDE_RIM_BAND = .2
const insideRimU = uniform(canopyInsideRim.def.default as number).setGroup(renderGroup).onRenderUpdate(() => canopyInsideRim.value)
/** The canopy mesh's lowest point and 1 / its height, in its own frame, from its bounding box. */
const canopyHeightRange = uniform(new T.Vector2(0, 1)).onObjectUpdate(({ object }) => {
  const g = (object as T.Mesh | undefined)?.geometry
  const v = canopyRangeScratch
  if (!g) return v.set(0, 1)
  if (!g.boundingBox) g.computeBoundingBox()
  const b = g.boundingBox!
  return v.set(b.min.y, 1 / Math.max(1e-3, b.max.y - b.min.y))
})
const canopyRangeScratch = new T.Vector2()
/** How much of the scene behind it the brightest parts of the canopy hold back. */
const CANOPY_COVER = .55

const metallicFlopF16 = wgslFn(`
fn metallicFlopF16(baseIn: vec3<f32>, kIn: f32, ndotvIn: f32) -> vec3<f32> {
  if (kIn <= 0.001) { return baseIn; }
  let base = vec3<f16>(baseIn);
  let g = max(1.0h - abs(f16(ndotvIn)), 0.0h);
  let flop = g * sqrt(g) * ${METALLIC_FLOP.toFixed(5)}h * f16(kIn);
  let face = base * 1.08h;
  let deep = min(base * base * 1.35h, base);
  return vec3<f32>(mix(face, deep, flop));
}
`)

const paintFlipF16 = wgslFn(`
fn paintFlipF16(baseIn: vec3<f32>, fIn: f32, ndotvIn: f32) -> vec3<f32> {
  if (fIn <= 0.001) { return baseIn; }
  let base = vec3<f16>(baseIn);
  let g = max(1.0h - abs(f16(ndotvIn)), 0.0h);
  let grazing = g * g * sqrt(g);
  let shifted = base.zxy * 0.35h + base * 0.45h;
  return vec3<f32>(mix(base, shifted, grazing * 0.6h * f16(fIn)));
}
`)

const canopyStrengthF16 = wgslFn(`
fn canopyStrengthF16(
  posLocal : vec3<f32>, nLocal : vec3<f32>, nView : vec3<f32>, viewDir : vec3<f32>,
  fpSq : f32, t : f32
) -> f32 {
  let facing = clamp(abs(dot(vec3<f16>(nView), vec3<f16>(viewDir))), 0.0h, 1.0h);
  let rBase = 1.0h - facing;
  let rim = rBase * rBase * sqrt(rBase);
  var latticeBand : f16 = 0.0h;
  if (fpSq < 0.49) {
    var latticeFade : f16 = 1.0h;
    if (fpSq > 0.09) {
      let u = clamp(f16((sqrt(fpSq) - 0.3) * 2.5), 0.0h, 1.0h);
      latticeFade = 1.0h - u * u * (3.0h - u * 2.0h);
    }
    let n = abs(vec3<f16>(nLocal));
    let n2 = n * n;
    let w4 = n2 * n2;
    let w = w4 / max(w4.x + w4.y + w4.z, 1e-4h);
    let p = posLocal * ${(1 / 0.11).toFixed(6)};
    let r = vec2<f16>(1.0h, 1.7320508h);
    let invR = vec2<f32>(1.0, 0.57735027);
    var edge : f16 = 0.0h;
    if (w.x > 0.001h) {
      let sc = p.zy * invR;
      let a = (vec2<f16>(fract(sc)) - vec2<f16>(0.5h)) * r;
      let b = (vec2<f16>(fract(sc + vec2<f32>(0.5))) - vec2<f16>(0.5h)) * r;
      let g = select(b, a, dot(a, a) < dot(b, b));
      let q = abs(g);
      edge += (0.5h - max(q.x, q.x * 0.5h + q.y * 0.8660254h)) * w.x;
    }
    if (w.y > 0.001h) {
      let sc = p.xz * invR;
      let a = (vec2<f16>(fract(sc)) - vec2<f16>(0.5h)) * r;
      let b = (vec2<f16>(fract(sc + vec2<f32>(0.5))) - vec2<f16>(0.5h)) * r;
      let g = select(b, a, dot(a, a) < dot(b, b));
      let q = abs(g);
      edge += (0.5h - max(q.x, q.x * 0.5h + q.y * 0.8660254h)) * w.y;
    }
    if (w.z > 0.001h) {
      let sc = p.xy * invR;
      let a = (vec2<f16>(fract(sc)) - vec2<f16>(0.5h)) * r;
      let b = (vec2<f16>(fract(sc + vec2<f32>(0.5))) - vec2<f16>(0.5h)) * r;
      let g = select(b, a, dot(a, a) < dot(b, b));
      let q = abs(g);
      edge += (0.5h - max(q.x, q.x * 0.5h + q.y * 0.8660254h)) * w.z;
    }
    if (edge < 0.07h) {
      let u = clamp(edge * 14.285714h, 0.0h, 1.0h);
      let lattice = (1.0h - u * u * (3.0h - u * 2.0h)) * latticeFade;
      let b1 = f16(sin(posLocal.z * 2.4 + t * 2.1)) * 0.5h + 0.5h;
      let b2 = b1 * b1;
      let band = b2 * b2 * b2;
      latticeBand = lattice * (band * 0.9h + 0.22h);
    }
  }
  return f32(rim * 1.1h + latticeBand + 0.06h);
}
`)

/**
 * The cockpit canopy every vehicle shares: a force field, in the vehicle's accent colour.
 *
 * From outside it is brightest at the rim, where the view grazes it, with a fine hexagonal
 * lattice and a band of light that sweeps along the vehicle. From inside (the back faces,
 * which is what a camera at the driver's eye sees) it is clear: the driver looks out through
 * it at their own vehicle and the world, with no lattice across the view or the tub (the
 * owner, 4 December 2026, #213). One draw, both faces in a single pass, no depth write. Like the zorb
 * shield it adds light and holds back a little of what is behind it, so the tint survives
 * in daylight. Tier 1 leaves out the lattice and the band.
 *
 * The original used a reflective glass shader (`GlassGlowing`). The owner chose a force field
 * for every cockpit on 14 November 2026, matching the wings.
 */
function buildCanopy(source: Standard, tier: 1 | 2 | 3, accent: T.Color | null): T.Material {
  const material = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: T.DoubleSide })
  material.name = `${source.name || 'canopy'} force field`
  material.userData.cloudedTransparency = true
  material.fog = false
  // Additive light does not depend on draw order, so both faces go in one pass.
  material.forceSinglePass = true
  // The tint is the owner vehicle's accent Color object where there is one, so it follows
  // setColors; a model shown alone falls back to the colour it was authored with.
  // Uniform per draw: evaluate directly instead of spending a vec3 varying slot.
  const canopyTint: N = glowTint(accentOf(source, accent), .34).mul(CANOPY_GAIN)
  // faceDirection is 1 on the outside and -1 seen from within.
  const isOutside = faceDirection.greaterThan(0)
  // From inside: only the lowest INSIDE_RIM_BAND of the canopy glows, brightest where it meets
  // the body and where the view grazes it, so the band reads as the field's edge and nothing
  // lies across the windscreen's middle (issue 526). No lattice, no sweep.
  const insideRim = () => {
    const up = positionLocal.y.sub(canopyHeightRange.x).mul(canopyHeightRange.y).toVar()
    const band = invHermite(up, 0, 1 / INSIDE_RIM_BAND)
    const graze = float(1).sub(clamp(abs(dot(normalView, positionViewDirection)), 0, 1))
    return band.mul(graze.mul(.75).add(.25)).mul(insideRimU).mul(.6)
  }
  let strength: N
  if (tier === 1) {
    strength = Fn(() => {
      const out = float(0).toVar()
      If(isOutside, () => {
        const facing = clamp(abs(dot(normalView, positionViewDirection)), 0, 1)
        const rBase = float(1).sub(facing).toVar()
        const rim = rBase.mul(rBase).mul(rBase.sqrt())
        out.assign(rim.mul(1.1).add(.07))
      }).Else(() => { out.assign(insideRim()) })
      return out
    })().toVar()
  } else {
    // Keep fwidth outside non-uniform control flow for WGSL derivative rules.
    const invCanopyCell = 1 / CANOPY_CELL
    const invCanopyCellSq = invCanopyCell * invCanopyCell
    const canopyFw = fwidth(positionLocal)
    // From inside it is clear: no lattice and no band, so nothing is drawn across the tub or
    // the view (the owner, 4 December 2026, #213: no hexagon shapes inside a cockpit).
    strength = (Fn((_: unknown[], builder: N) => {
      const out = float(0).toVar()
      If(isOutside, () => {
        const fpSq = dot(canopyFw, canopyFw).mul(invCanopyCellSq).toVar()
        if (useShaderF16(builder)) {
          enableF16(builder)
          out.assign(canopyStrengthF16({
            posLocal: positionLocal, nLocal: normalLocal, nView: normalView, viewDir: positionViewDirection,
            fpSq, t: time,
          }))
        } else {
          const facing = clamp(abs(dot(normalView, positionViewDirection)), 0, 1)
          const rBase = float(1).sub(facing).toVar()
          const rim = rBase.mul(rBase).mul(rBase.sqrt())
          const latticeBand = float(0).toVar()
          If(fpSq.lessThan(.49), () => {
            const latticeFade = float(1).toVar()
            If(fpSq.greaterThan(.09), () => { latticeFade.assign(invHermite(fpSq.sqrt(), .3, 2.5)) })
            const n = abs(normalLocal).toVar(), n2 = n.mul(n).toVar(), w4 = n2.mul(n2).toVar(), w = w4.mul(float(1).div(max(w4.x.add(w4.y).add(w4.z), float(1e-5)))).toVar()
            const p = positionLocal.mul(invCanopyCell).toVar()
            const edge = float(0).toVar()
            If(w.x.greaterThan(0.001), () => { edge.addAssign(hexCell(p.zy).x.mul(w.x)) })
            If(w.y.greaterThan(0.001), () => { edge.addAssign(hexCell(p.xz).x.mul(w.y)) })
            If(w.z.greaterThan(0.001), () => { edge.addAssign(hexCell(p.xy).x.mul(w.z)) })
            // Only evaluate Hermite and the travelling sine band on hex lattice edges (~14% of canopy pixels).
            If(edge.lessThan(.07), () => {
              const lattice = invHermite(edge, 0, 1 / .07).mul(latticeFade).toVar()
              const b1 = sin(positionLocal.z.mul(2.4).add(time.mul(2.1))).mul(.5).add(.5).toVar()
              const b2 = b1.mul(b1).toVar()
              const band = b2.mul(b2).mul(b2)
              latticeBand.assign(lattice.mul(band.mul(.9).add(.22)))
            })
          })
          out.assign(rim.mul(1.1).add(latticeBand).add(.06))
        }
      }).Else(() => { out.assign(insideRim()) })
      return out
    })() as N).toVar()
  }
  material.blending = T.CustomBlending
  material.blendSrc = T.OneFactor; material.blendDst = T.OneMinusSrcAlphaFactor
  material.blendSrcAlpha = T.OneFactor; material.blendDstAlpha = T.OneMinusSrcAlphaFactor
  // Not dimmed with the night exposure as the wings and thrusters are: the canopy is faint to
  // begin with, and that dimming (measured at 0.15 at 23:00) removed it altogether.
  // Exterior rim gets a subtle HDR bloom boost when fx.luminousEnergy is enabled (#558); cockpit inside stays unchanged.
  const exteriorBloom = select(isOutside, float(1).add(luminousEnergyNode().mul(0.3)), float(1))
  material.colorNode = canopyTint.mul(strength).mul(exteriorBloom)
  material.opacityNode = clamp(strength.mul(CANOPY_COVER), 0, .6).mul(select(isOutside, float(1), float(.2)))
  // Unfogged (premultiplied): light and cover dim with the water as the hull does (issue 501).
  return applyInlineRideFade(fadeGlowWithWater(material, 'premultiplied'), 'premultiplied')
}
/** Size of one cell of the canopy lattice, in metres. */
const CANOPY_CELL = .11

/**
 * Canopy glass after the original `GlassGlowing` shader: alpha = 0.9 - 0.5 * (N.V), colour
 * leaning from the tint toward the reflection as the view grazes. Here the reflection comes
 * from the lit, clear coated surface and the live sky map instead of a baked cube map.
 */
function buildGlass(source: Standard): T.Material {
  const material = new T.MeshPhysicalNodeMaterial()
  material.name = `${source.name || 'canopy'} glass`
  material.transparent = true
  material.depthWrite = false
  // Glass mirrors the sky a little more strongly than paint (see `refresh`).
  material.userData.glass = true
  shadeEnvironment(material)
  material.userData.cloudedTransparency = true
  material.userData.leanFog = 'fx'
  const facing = clamp(abs(dot(normalView, positionViewDirection)), 0, 1)
  const fresnel = float(.9).sub(facing.mul(.5))
  // The 2011 canopy reads as pale lavender over the tint, so lift the tint toward white.
  material.colorNode = varying(mix(perObject(source.color, paint => paint.sources[0]?.color), vec3(.85, .7, 1), .35), 'vGlassColor')
  material.emissiveNode = varying(perObject(source.emissive, paint => paint.sources[0]?.emissive).mul(source.emissiveIntensity), 'vGlassEmit')
  material.opacityNode = fresnel
  material.roughnessNode = float(.04)
  material.metalnessNode = float(.6)
  material.clearcoatNode = float(1)
  material.clearcoatRoughnessNode = float(.03)
  return applyInlineRideFade(material, 'alpha')
}

/**
 * Whether a mesh's `track` surfaces read their scroll per instance: when its material sets
 * `userData.instancedScroll = true`, or its geometry carries a `trackScroll` attribute. Either
 * way the attribute must be an InstancedBufferAttribute of one float per instance. Without it
 * the scroll is `mesh.userData.trackScroll`.
 */
function scrolls(mesh: T.Mesh, source: Standard): boolean {
  return source.userData.instancedScroll === true || mesh.geometry.hasAttribute('trackScroll')
}

/** The plain packed paint's slots: palette.ts, shared with sharedPlain.ts. */
const PLAIN_PALETTE_SLOTS = PALETTE_SLOTS

/** Same packed inputs as mergeStatic, with colour and emission read from the drawn mesh. */
function plainPacked(source: T.Material, surfaces: readonly Standard[], stator?: StatorEmission): T.Material {
  // The plain batch reads the owning mesh’s surfaces even when another actor warmed it.
  if (!(source instanceof T.MeshStandardNodeMaterial)) throw new TypeError('Expected packed surface material')
  const material = source.clone()
  material.userData.leanFog = material.transparent ? 'fx' : 'vehicle'
  const id = attribute<'float'>('surfaceId', 'float').round()
  if (surfaces.length <= PLAIN_PALETTE_SLOTS) {
    const crMats = Array.from({ length: PLAIN_PALETTE_SLOTS / 4 }, () => new T.Matrix4())
    const emMats = Array.from({ length: PLAIN_PALETTE_SLOTS / 4 }, () => new T.Matrix4())
    const fill = (object: T.Object3D | null | undefined) => {
      const list = (object ? paintFor(object)?.sources : undefined) ?? surfaces
      const count = Math.min(list.length, PLAIN_PALETTE_SLOTS)
      for (let i = 0; i < count; i++) {
        const s = list[i]
        const m = i >> 2, o = (i & 3) << 2
        const cre = crMats[m].elements, eme = emMats[m].elements
        cre[o] = s.color.r; cre[o + 1] = s.color.g; cre[o + 2] = s.color.b; cre[o + 3] = s.roughness
        const ei = s.emissiveIntensity
        eme[o] = s.emissive.r * ei; eme[o + 1] = s.emissive.g * ei; eme[o + 2] = s.emissive.b * ei; eme[o + 3] = s.metalness
      }
      for (let i = count; i < PLAIN_PALETTE_SLOTS; i++) {
        const m = i >> 2, o = (i & 3) << 2
        const cre = crMats[m].elements, eme = emMats[m].elements
        cre[o] = 0; cre[o + 1] = 0; cre[o + 2] = 0; cre[o + 3] = 0.5
        eme[o] = 0; eme[o + 1] = 0; eme[o + 2] = 0; eme[o + 3] = 0
      }
    }
    // As sharedPlain.ts packedPaletteGraph, node for node (palette.ts), so the two build one shader.
    const crU = crMats.map((mat, m) => uniform(mat).onObjectUpdate(m === 0 ? ({ object }) => { fill(object); return mat } : () => mat))
    const emU = emMats.map((mat, m) => uniform(mat).onObjectUpdate(m === 0 ? ({ object }) => { fill(object); return mat } : () => mat))
    const w = paletteWeights(id.toVar())
    const cr = paletteSum(crU, w), em = paletteSum(emU, w)
    const vRM: N = vec2(cr.w, em.w).toVarying('vPackRM')
    material.colorNode = cr.xyz.toVarying('vPackColor')
    const vEmit: N = em.xyz.toVarying('vPackEmit')
    material.emissiveNode = stator ? vEmit.add(stator.glow) : vEmit
    material.roughnessNode = vRM.x
    material.metalnessNode = vRM.y
    return material
  }
  let color: N = vec3(0), emission: N = vec3(0), hasEmission = false, roughness: N = float(0), metalness: N = float(0)
  surfaces.forEach((surface, i) => {
    const mask = id.equal(i).select(1, 0)
    color = color.add(perObject(surface.color, paint => paint.sources[i]?.color).mul(mask))
    if (surface.emissiveIntensity !== 0) {
      hasEmission = true
      emission = emission.add(perObject(surface.emissive, paint => paint.sources[i]?.emissive).mul(surface.emissiveIntensity).mul(mask))
    }
    roughness = roughness.add(mask.mul(surface.roughness))
    metalness = metalness.add(mask.mul(surface.metalness))
  })
  const vColor: N = color.toVarying('vPlainColor')
  const vEmit: N = hasEmission ? emission.toVarying('vPlainEmit') : emission
  const vRM: N = vec2(roughness, metalness).toVarying('vPlainRM')
  material.colorNode = vColor
  material.emissiveNode = stator ? vEmit.add(stator.glow) : vEmit
  material.roughnessNode = vRM.x
  material.metalnessNode = vRM.y
  return material
}

/**
 * What makes two vehicles' materials for a surface interchangeable: everything `build` and the
 * decoration bake into the graph (roles, authored responses, intensities, tier, flags), and
 * nothing that is read per object (colours, accent). Null when the surface carries emission of
 * its vehicle's own (see standardEmission): that one is built for its vehicle alone.
 */
function signature(sources: readonly Standard[], merged: boolean, tier: number, meshName: string, authored: N | null, accent: T.Color | null, instanced: boolean, decorate: Decorate, heated: boolean, stator?: StatorEmission, interpolatePackedColor = false): string | null {
  if (authored && !stator && !standardEmission.has(authored)) return null
  if (tier === 0 && merged && sources.length <= PLAIN_PALETTE_SLOTS) {
    const m = sources[0]
    return [0, `packed${PLAIN_PALETTE_SLOTS}`, instanced ? 'instanced' : '', heated ? 'heat' : '', decorationIdOf(decorate), stator ? `stator:${stator.tip}` : '', m?.side ?? 0, m?.transparent ? 't' : '', m?.opacity ?? 1, m?.flatShading ? 'flat' : ''].join('|')
  }
  const roles = sources.map(m => roleOf(m, meshName))
  const ddgi = usesDdgi(sources[0], roles) ? 'ddgi' : ''
  if (merged && tier > 0 && canUseMergedPalette(sources, roles, accent)) {
    let hasCoat = false
    for (let i = 0; i < sources.length; i++) {
      const m = sources[i], role = roles[i]
      const own = m instanceof T.MeshPhysicalMaterial || role === 'trim' || role === 'lamp'
      // Touch roughness/metalness so broken getters fail before sharing, matching unmerged path.
      void m.roughness; void m.metalness
      const effCoat = own ? (m instanceof T.MeshPhysicalMaterial ? m.clearcoat : 0) : LOOK[role].coat
      if (effCoat > 0 || (tier >= 2 && isMetallicPaint(m, role))) hasCoat = true
    }
    const m = sources[0]
    return [
      tier, `merged${MERGED_PALETTE_SLOTS}`, tier >= 2 && hasCoat ? 'p' : 's',
      tier === 3 && roles.some(role => role === 'paint' || role === 'accent') ? 'fl' : '',
      instanced ? 'instanced' : '', paintCanopy.value ? 'field' : 'glass', heated ? 'heat' : '',
      decorationIdOf(decorate), stator ? `stator:${stator.tip}` : '',
      m?.side ?? 0, m?.transparent ? 't' : '', m?.opacity ?? 1, m?.flatShading ? 'flat' : '',
      ddgi,
    ].join('|') + (interpolatePackedColor ? '|interpolatedBase' : '')
  }
  if (merged && tier > 0 && canUseTyrePalette(sources, roles, accent)) {
    for (let i = 0; i < sources.length; i++) { void sources[i].roughness; void sources[i].metalness }
    const m = sources[0]
    return [
      tier, `tyre${TYRE_PALETTE_SLOTS}`, 's',
      instanced ? 'instanced' : '', paintCanopy.value ? 'field' : 'glass', heated ? 'heat' : '',
      decorationIdOf(decorate), stator ? `stator:${stator.tip}` : '',
      m?.side ?? 0, m?.transparent ? 't' : '', m?.opacity ?? 1, m?.flatShading ? 'flat' : '',
      ddgi,
    ].join('|')
  }
  const surfaces = sources.map((m, i) => {
    // A single glow or canopy surface (the hovercraft sets its glow's intensity from the throttle
    // every frame) is built without its emissive intensity: leave it out, or craft share only at
    // equal throttle.
    const role = roles[i], intensity = !merged && (role === 'glow' || role === 'canopy' || (role === 'glass' && paintCanopy.value)) ? '' : m.emissiveIntensity
    const own = tier === 0 || m instanceof T.MeshPhysicalMaterial || role === 'trim' || role === 'lamp'
    const rawRough = m.roughness, rawMetal = m.metalness
    const effRough = own ? rawRough : LOOK[role].roughness
    const effMetal = own ? rawMetal : LOOK[role].metalness
    const effCoat = own ? (m instanceof T.MeshPhysicalMaterial ? m.clearcoat : 0) : LOOK[role].coat
    const effCoatRough = m instanceof T.MeshPhysicalMaterial ? m.clearcoatRoughness : LACQUER_ROUGHNESS
    if (!merged && tier > 0) {
      const cell = scaleCellOf(m, role)
      const lookKey = cell > 0 ? 'sc' : (role === 'tyre' || role === 'track' ? role : 'flat')
      const flakeKey = tier === 3 && (role === 'paint' || role === 'accent') ? 'fl' : ''
      return [
        lookKey, flakeKey, m.vertexColors ? 'vertex' : '', effCoat > 0 ? 'p' : 's', Number(intensity) > 0 ? 'e' : '', tier >= 2 && isMetallicPaint(m, role) ? 'mp' : '',
        role === 'paint' && m.userData.accentMask === true ? 'mask' : '', m.side, m.transparent ? 't' : '', m.opacity, m.flatShading ? 'flat' : '', m.forceSinglePass ? '1p' : '',
      ].join(':')
    }
    return [
      role, m.userData.noScales === true ? 'nosc' : '', tier >= 2 && isMetallicPaint(m, role) ? 'mp' : '', effCoat > 0 ? `p${effCoat}/${effCoatRough}` : 's', effRough, effMetal, intensity,
      m.userData.accentMask === true ? 'mask' : '', m.side, m.transparent ? 't' : '', m.opacity, m.flatShading ? 'flat' : '', m.forceSinglePass ? '1p' : '',
    ].join(':')
  })
  return [tier, merged ? 'merged' : '', instanced ? 'instanced' : '', accent ? 'accent' : '', paintCanopy.value ? 'field' : 'glass', heated ? 'heat' : '', decorationIdOf(decorate), stator ? `stator:${stator.tip}` : '', ddgi, ...surfaces].join('|')
}

/** Runs the shared night and lava passes over whatever materials the meshes currently hold. */
export type Decorate = ((root: T.Object3D) => void) & {
  /**
   * Names the decoration in the sharing key (skins/decoration.ts). Without one, each decorator
   * function counts as its own decoration: never shared with another, so never confused with one.
   */
  decorationId?: string
}
const anonymous = new WeakMap<Decorate, string>()
let anonymousCount = 0
const decorationIdOf = (decorate: Decorate): string => decorate.decorationId ?? anonymous.get(decorate) ?? (anonymous.set(decorate, `anonymous-${++anonymousCount}`), `anonymous-${anonymousCount}`)

/**
 * Take over the standard materials under `root` and swap them by shading tier. Call once the
 * model is merged and attached. `decorate` is applied exactly once to each tier's materials.
 * Returns a disposer for everything built here.
 */
export function applyShowroom(root: T.Object3D, decorate: Decorate, sharePlainPacked = false): () => void {
  const entries: { mesh: T.Mesh; source: Standard; castShadow: boolean }[] = []
  root.traverse(o => { if (o instanceof T.Mesh && !Array.isArray(o.material) && isStandard(o.material)) entries.push({ mesh: o, source: o.material, castShadow: o.castShadow }) })
  // The owner vehicle publishes its live colours (see Vehicle.setColors); a viewer has none.
  let accent: T.Color | null = null
  for (let o: T.Object3D | null = root; o; o = o.parent) { const c = o.userData.vehicleColors as { accent?: T.Color } | undefined; if (c?.accent) { accent = c.accent; break } }
  // Lava glow coats a vehicle that can be heated; a model with no vehicle (a viewer) is left plain.
  const owner = heatOwner(root)
  const heated = Boolean(owner)
  const look: VehicleLook = { flakes: 1, skyVisibility: 1 }
  for (const e of entries) {
    const sources = mergedSurfaces.get(e.source) ?? [e.source]
    const paint = { sources, accent, look }
    setPaintOf(e.mesh, paint); paintOfGeometry.set(e.mesh.geometry, paint)
    // Procedural showroom vehicle shaders (all except track belts and textured parts) never read uv.
    // Dropping stray uv attributes unifies RenderObject geometry cache keys across vehicles, wheels,
    // gear batches, and materialize relief overlays so shared materials build once instead of 2x-6x.
    if (heated && e.mesh.geometry.getAttribute('uv') && sources.every(s =>
      s.userData?.showroom !== 'track' && s.name !== 'omega-tracks'
      && !s.map && !s.normalMap && !s.bumpMap && !s.roughnessMap && !s.metalnessMap
      && !s.emissiveMap && !s.aoMap && !s.lightMap && !s.alphaMap && !s.envMap && !s.displacementMap,
    )) {
      e.mesh.geometry.deleteAttribute('uv')
    }
  }
  // The plain set draws the sources themselves: see-through double-sided ones get one shader for both passes too.
  for (const e of entries) oneProgramBothSides(e.source)
  // Canopies, glass, glows and other see-through parts drawn on their own are split at the sea's
  // surface per pixel (issue 507): a clone that wears the part's material draws the half beyond the
  // water before it, the part itself the camera's half after it, so a canopy half under water no
  // longer flips whole between its crisp and its refracted look. Clear of the water the clone is
  // culled. Each tier's material for such a part gets the half weight as it is built (weighWaterHalf).
  const splitParts = new Set<T.Mesh>()
  const detachHalves: (() => void)[] = []
  for (const e of entries) {
    if (mergedSurfaces.has(e.source)) continue
    const role = roleOf(e.source, e.mesh.name)
    if (!e.source.transparent && role !== 'canopy' && role !== 'glass' && role !== 'glow') continue
    const g = e.mesh.geometry
    if (!g.boundingSphere) g.computeBoundingSphere()
    const bs = g.boundingSphere
    e.mesh.updateWorldMatrix(true, false)
    const reach = bs ? (bs.center.length() + bs.radius) * e.mesh.matrixWorld.getMaxScaleOnAxis() : 6
    splitParts.add(e.mesh)
    detachHalves.push(attachFollowingWaterHalf(e.mesh, reach))
  }
  // Read before anything is decorated: tier 0 decoration wraps these nodes in place.
  const authored = new Map<T.Material, N | null>()
  for (const e of entries) authored.set(e.source, (e.source as unknown as T.MeshStandardNodeMaterial).emissiveNode ?? null)
  const tiers: (Map<T.Mesh, T.Material> | undefined)[] = []
  const built = new Set<T.Material>()
  const plainCanopies = new Map<T.Mesh, T.Material>()
  const plainCanopyTaken = new Set<T.Material>()
  let current = -1, far = false, remote = false, distance = 0
  /** Whether a detail callback has given this model its distance yet, and whether it has a vehicle to give one. */
  let placed = false
  let vehicle: T.Object3D | null = root
  while (vehicle && typeof vehicle.userData.registerVehicleDetail !== 'function') vehicle = vehicle.parent
  // Warming state (see the note beside WARM_FRAMES); declared here because `use` must know of the proxies.
  let warm: Warm | null = null, warmedTier = -1, warmedLevel = -1, lastWarmTier = -1, lastWarmLevel = -1, level = -1
  let warmQuality = effectiveQuality(), warmRevision = coveredRevision
  let lastBoundTier = -1, lastBoundEnv: T.Texture | null | undefined = undefined, lastBoundGloss = Number.NaN, lastBoundCanopy: boolean | null = null
  /** The scene this model is in, or null for a model that is not in one (a viewer mid-build). */
  const sceneOf = (): T.Scene | null => {
    const p = root.parent
    if (!p) return null
    if ((p as Partial<T.Scene>).isScene) return p as T.Scene
    const gp = p.parent
    if (!gp) return null
    if ((gp as Partial<T.Scene>).isScene) return gp as T.Scene
    let top: T.Object3D = gp
    while (top.parent) top = top.parent
    return (top as Partial<T.Scene>).isScene ? top as T.Scene : null
  }
  /** Wear `tier`'s set from now: its flakes are drawn only when it is tier 3 itself (programTier). */
  const wearing = (tier: number): void => { current = tier; look.flakes = tier === 3 ? 1 : 0 }
  /** The program tier 2's set was built with (programTier). */
  let secondProgram = 0
  const use = (tier: ShadingTier): void => {
    // A remote vehicle's set from before tier 3 was asked for is made again with tier 3's materials,
    // as every bot made since has. The entry prepares each kind on a parked model, and one still in
    // the old set would leave the new set's shaders to the first bot that arrives in play (#1217).
    // It wears tier 2 as the level rises, so this runs under that cover. The player's own set stays:
    // it is worn again only at a level drop, which may come in play.
    const outdated = remote && tier === 2 && tiers[2] && secondProgram !== programTier(2) ? tiers[2] : undefined
    if (tier === current && !outdated) return
    let set = outdated ? undefined : tiers[tier]
    if (set) for (const e of entries) e.mesh.material = set.get(e.mesh)!
    else {
      // Keyed by source, and apart for meshes that scroll a track per instance (see `scrolls`)
      // or single-surface opaque meshes pooled into the merged 16-slot showroom palette.
      const cache = new Map<T.Material, T.Material>(), instancedCache = new Map<T.Material, T.Material>(), paletteCache = new Map<T.Material, T.Material>()
      // A set holds each shared material once, however many of its meshes wear it (see drop).
      const taken = new Set<T.Material>()
      const sky = tier > 0 ? effectiveVehicleEnvironment(sceneOf()) : null
      try {
      for (const e of entries) {
        const instanced = scrolls(e.mesh, e.source)
        const own = authored.get(e.source) ?? null
        const tagged = statorEmissions.get(e.source)
        const stator = tagged?.authored === own ? tagged : undefined
        // Three caches a caster override per source material. Sharing just colorNode
        // still creates a new shadow graph when a fresh human replica first casts.
        // For sharePlainPacked vehicles, decorate() assigns the persistent sharedPaletteMaterial
        // across both merged bodies (<= PALETTE_SLOTS) and unmerged plain parts so they share one
        // NodeBuilder build across the entire fleet.
        const packedSource = mergedSurfaces.get(e.source)
        const singleRole = !packedSource ? roleOf(e.source, e.mesh.name) : null
        const singleTyre = Boolean(
          !packedSource && tier > 0 && !stator && singleRole === 'tyre' && !instanced
          && !(e.mesh as Partial<T.InstancedMesh>).instanceColor
          && (!own || standardEmission.has(own))
          && canUseTyrePalette([e.source], ['tyre'], accent)
          && e.mesh.geometry?.getAttribute('position'),
        )
        const singlePalette = !packedSource && !e.source.vertexColors && tier > 0 && !stator && (
          canUseSinglePalette(e.source, singleRole!, e.mesh, own, accent, instanced) || singleTyre
        )
        if (singlePalette) ensureZeroSurfaceId(e.mesh.geometry)
        const shared = instanced ? instancedCache : singlePalette ? paletteCache : cache
        const delegatedToSharedPalette = sharePlainPacked && !e.source.vertexColors && !stator && Boolean(packedSource) && packedSource!.length <= PLAIN_PALETTE_SLOTS && !e.source.transparent && !e.source.flatShading
        const poolPlain = stator || (sharePlainPacked && !delegatedToSharedPalette && Boolean(packedSource) && standardEmission.has(own))
        const plainSplit = tier === 0 && e.source.transparent && splitParts.has(e.mesh)
        let variant = tier === 0 && !poolPlain && !plainSplit ? e.source : shared.get(e.source)
        if (!variant && plainSplit) {
          const source = e.source
          const node = (source as Standard & { isNodeMaterial?: boolean }).isNodeMaterial
            ? source.clone()
            : source instanceof T.MeshPhysicalMaterial
              ? copyPhysicalNodeMaterial(source)
              : new T.MeshStandardNodeMaterial().copy(source)
          // Vehicle paint setters hold the authored colors. Keep those references on the new material.
          node.color = source.color
          node.emissive = source.emissive
          node.userData = { ...source.userData, cloudedTransparency: true }
          variant = weighWaterHalf(node)
          shared.set(source, variant)
          built.add(variant)
        }
        if (!variant) {
          const packed = mergedSurfaces.get(e.source), sources = packed ?? [e.source]
          const useMerged = Boolean(packed) || singlePalette
          const program = tier === 0 ? 0 : programTier(tier as 1 | 2 | 3)
          const interpolatePackedColor = Boolean(packed) && e.source.userData.interpolatePackedColor === true
          const graph = signature(sources, useMerged, program, e.mesh.name, own, accent, instanced, decorate, heated, stator, interpolatePackedColor)
          // The packed palette key usually omits the vertex layout. A mesh with
          // baked micro-AO needs Three's COLOR_0 multiply at every quality tier.
          const key = graph !== null && e.source.vertexColors ? graph + '|vertexColors' : graph
          const found = key === null ? undefined : pool.get(key)
          if (found) { variant = found.material; if (!taken.has(variant)) { taken.add(variant); found.users++; showroomShare.users++; showroomShare.reused++ } }
          else {
            variant = tier === 0
              ? plainPacked(e.source, sources, stator)
              : build(sources, useMerged, program as 1 | 2 | 3, e.mesh.name, own && standardEmission.has(own) ? null : own, accent, instanced, stator, interpolatePackedColor)
            if (e.source.vertexColors) (variant as Standard).vertexColors = true
            // Split at the waterline per pixel (issue 507): before it is first drawn or warmed.
            if (splitParts.has(e.mesh)) weighWaterHalf(variant)
            // Only initialize new showroom materials. Parked users must preserve a live sky binding.
            if (tier > 0) (variant as Standard).envMap = sky
            if (key === null) showroomShare.unshared++
            else { variant.userData.sharedShowroom = true; pool.set(key, { material: variant, users: 1 }); pooled.set(variant, key); taken.add(variant); showroomShare.alive++; showroomShare.users++ }
          }
          shared.set(e.source, variant); built.add(variant)
        }
        e.mesh.material = variant
      }
      decorate(root)
      if (owner) for (const { mesh, source } of entries) {
        const surfaces = mergedSurfaces.get(source) ?? [source]
        const drawn = mesh.material as T.Material
        addWetSurface(drawn, owner, surfaces.map(s => wetDarkening(roleOf(s, mesh.name), s.roughness)), mergedSurfaces.has(source) || drawn.userData.paletteDrawn === true || drawn.userData.mergedPalette === true || drawn.userData.tyrePalette === true, mesh)
      }
      // Last, over the decorated and wet graphs: each new showroom material, once (leanInNormalsPrePass).
      if (tier > 0) for (const { mesh } of entries) leanInNormalsPrePass(mesh.material as T.Material)
      } catch (error) {
        // Part way through: give back what this set took (no tier set holds it, so nothing else
        // would) and put the meshes back as they were, then let the caller see the error.
        for (const m of taken) { built.delete(m); releaseShared(m) }
        for (const e of entries) e.mesh.material = tiers[current]?.get(e.mesh) ?? e.source
        throw error
      }
      set = new Map(entries.map(e => [e.mesh, e.mesh.material as T.Material]))
      if (outdated) { drop(outdated); lastBoundTier = -1 }
      for (const m of set.values()) built.add(m)
      tiers[tier] = set
      if (tier === 2) secondProgram = programTier(2)
    }
    wearing(tier)
  }

  // --- Warming (see the note beside WARM_FRAMES) -------------------------------------------
  /** The tier this vehicle will wear when it comes close, or 0 when there is nothing to warm. */
  const nearTier = (): ShadingTier => (remote && far ? Math.min(2, Math.max(0, Math.round(vehicleShading.value))) : 0) as ShadingTier
  /** Proxies from the last finished warm-up, out of the scene, holding their pipelines in the renderer's cache. */
  let kept: T.Group | null = null
  const releaseKept = (): void => {
    if (!kept) return
    for (const proxy of kept.children) (proxy as Partial<T.InstancedMesh>).dispose?.()
    kept = null
  }
  const endWarm = (outcome: 'warmed' | 'abandoned' | 'cancelled'): void => {
    if (!warm) return
    if (warm.group) {
      warm.group.removeFromParent()
      showroomWarm.proxies -= warm.group.children.length
      // A finished warm-up keeps its proxies alive (see the note above); any other outcome frees them.
      if (outcome === 'warmed') { releaseKept(); kept = warm.group }
      else for (const proxy of warm.group.children) (proxy as Partial<T.InstancedMesh>).dispose?.()
    }
    const at = warmQueue.indexOf(warm); if (at >= 0) warmQueue.splice(at, 1)
    // Abandoned counts as done for this tier and level: a vehicle nobody can see must not hold the queue for ever.
    if (outcome !== 'cancelled') { warmedTier = lastWarmTier; warmedLevel = lastWarmLevel }
    showroomWarm[outcome]++
    warm = null
  }
  const stepWarm = (): void => {
    if ((!remote || !far) && !warm && lastWarmTier === 0) return
    if (reducedDetail.has(root)) return
    const quality = effectiveQuality(), tier = nearTier()
    // A new quality state may replace attachments or pass variants, even within one legacy tier.
    if (tier !== lastWarmTier || level !== lastWarmLevel || quality !== warmQuality || coveredRevision !== warmRevision) {
      endWarm('cancelled')
      lastWarmTier = tier
      lastWarmLevel = level
      warmQuality = quality
      warmRevision = coveredRevision
      warmedTier = -1
      warmedLevel = -1
    }
    if (tier === 0 || (warmedTier === tier && warmedLevel === level)) return
    // Not in a scene (a viewer mid-build): nothing would draw the proxies, so do not take a turn.
    const scene = sceneOf()
    if (!scene) { endWarm('cancelled'); return }
    if (!warm) { warm = { key: `${tier}:${level}`, group: null, drawn: false, frames: 0, waited: 0 }; warmQueue.push(warm) }
    if (warmQueue[0] !== warm) return
    const job = warm
    if (!job.group) {
      try {
        if (!tiers[tier]) {
          // Building a set dresses the meshes in it (decoration reads them there); put the
          // plain materials straight back, in the same update, before anything is drawn.
          use(tier); wearing(-1); refresh()
        }
        const set = tiers[tier]!, group = new T.Group(), seen = new Set<string>()
        group.name = 'Showroom warm'; group.scale.setScalar(WARM_SCALE)
        const fogNode = (scene as T.Scene & { fogNode?: unknown }).fogNode ?? null
        const context = { quality, revision: coveredRevision, level, environment: scene.environment, fogNode }
        const shadowsOn = params.get('gfx.shadowQuality')?.value !== 0
        for (const e of entries) {
          if (reducedDetail.has(e.mesh)) continue
          const material = set.get(e.mesh)
          if (!material) continue
          if (hasShowroomDraw(e.mesh, material, scene, context, e.castShadow, shadowsOn)) continue
          // Keep real caster and receiver variants distinct where they share geometry and paint.
          const pair = `${e.mesh.geometry.uuid}:${material.uuid}:${(e.mesh as Partial<T.InstancedMesh>).isInstancedMesh ? 'i' : 'm'}:${e.castShadow}:${e.mesh.receiveShadow}`
          if (seen.has(pair)) continue
          seen.add(pair)
          const proxy = showroomProxy(e.mesh, material, e.castShadow)
          // Only frames that really draw count: the world is not rendered behind the lobby.
          proxy.onBeforeRender = () => { job.drawn = true }
          group.add(proxy); showroomWarm.proxies++
        }
        if (!group.children.length) { endWarm('warmed'); return }
        job.group = group; root.getWorldPosition(group.position); scene.add(group)
      } catch (error) {
        // Warming is an optimisation. If a skin's meshes cannot be copied, the vehicle
        // simply compiles on arrival, as it did before.
        console.warn('Vehicle materials not warmed', error)
        job.group ??= new T.Group(); endWarm('abandoned')
      }
      return
    }
    // Stay with the vehicle, so the proxies are lit and shadowed as it will be.
    root.getWorldPosition(job.group.position)
    if (job.drawn) { job.drawn = false; if (++job.frames >= WARM_FRAMES) endWarm('warmed') }
    else if (++job.waited > WARM_PATIENCE) endWarm('abandoned')
  }
  /** Let go of a tier set: shared materials back to the pool (once each), the rest disposed. */
  const drop = (set: Map<T.Mesh, T.Material> | undefined): void => {
    for (const m of new Set(set?.values() ?? [])) { built.delete(m); if (!releaseShared(m)) m.dispose() }
  }
  const bindSky = (tier: 1 | 2 | 3, scene: T.Scene | null): void => {
    // Reflect the local vehicle probe (Modes 2/3) or the scene's sky map at paint strength.
    // A set is given the map when it is built (`use`), so this recompiles only when the map itself
    // is a different texture.
    const targetEnv = effectiveVehicleEnvironment(scene)
    for (const m of tiers[tier]!.values()) {
      const std = m as Standard
      // A parked model can still borrow a material used in the scene. Keep its sky binding
      // until an attached model refreshes it.
      if (scene && std.envMap !== targetEnv) {
        std.envMap = targetEnv
        std.needsUpdate = true
      }
      // The live sky map is captured for a subdued scene fill (0.15); paint reflects it at its own strength.
      std.envMapIntensity = paintGloss.value * (std.userData.glass ? 1.3 : std.userData.hasMetallicPaint ? METALLIC_ENV_GAIN : 1)
    }
  }
  const bindLook = (tier: ShadingTier, scene: T.Scene | null): void => {
    if (tier === 0) {
      // Plain paint must not turn the cockpit into an opaque box. Keep the safe canopy
      // transparent without compiling the procedural rim, lattice or paint shaders.
      for (const e of entries) {
        if (mergedSurfaces.has(e.source)) continue
        const role = roleOf(e.source, e.mesh.name)
        if (role !== 'canopy' && role !== 'glass') continue
        if (role === 'glass' && !paintCanopy.value) { e.mesh.material = tiers[0]!.get(e.mesh)!; continue }
        let canopy = plainCanopies.get(e.mesh)
        if (!canopy) {
          // Pool plain force-field canopies across vehicles and read accent/source color per object
          // so tier 0 never compiles a fresh canopy material per vehicle (#408).
          const split = splitParts.has(e.mesh)
          const key = `plain-canopy|${split ? 'split' : 'plain'}`
          const found = pool.get(key)
          if (found) {
            canopy = found.material
            if (!plainCanopyTaken.has(canopy)) {
              plainCanopyTaken.add(canopy)
              found.users++
              showroomShare.users++
              showroomShare.reused++
            }
          } else {
            const tint = fadeGlowWithWater(new T.MeshBasicNodeMaterial({ transparent: true, opacity: .08, depthWrite: false, side: T.DoubleSide, fog: false }), 'alpha')
            tint.name = 'plain force field'
            tint.userData.cloudedTransparency = true
            tint.colorNode = accentOf(e.source, accent)
            tint.forceSinglePass = true
            // Split at the waterline per pixel (issue 507), as the other tiers' canopies are.
            if (split) weighWaterHalf(tint)
            applyInlineRideFade(tint, 'alpha')
            tint.userData.sharedShowroom = true
            pool.set(key, { material: tint, users: 1 })
            pooled.set(tint, key)
            plainCanopyTaken.add(tint)
            showroomShare.alive++
            showroomShare.users++
            canopy = tint
          }
          plainCanopies.set(e.mesh, canopy); built.add(canopy)
        }
        e.mesh.material = canopy
      }
      return
    }
    bindSky(tier, scene)
  }
  const useCoveredVariant = (tier: 0 | 1 | 2): (() => void) | undefined => {
    const scene = sceneOf()
    if (!scene || far || reducedDetail.has(root) || current === tier) return
    const displayed = entries.map(({ mesh }) => mesh.material), displayedTier = current
    const restore = () => {
      entries.forEach(({ mesh }, i) => { mesh.material = displayed[i] })
      wearing(displayedTier)
    }
    try {
      use(tier)
      bindLook(tier, scene)
    } catch (error) {
      restore()
      throw error
    }
    return restore
  }
  // A remote vehicle past the plain-paint distance wears its plain set with every double-sided
  // opaque part faced forward: a front-faced copy of the part's authored material, dressed as the
  // plain set is. Seen from 35 m or more a nozzle's inner faces do not show (measured: the same
  // pixels front and back at 35 and 85 m), and faced forward the part builds the same shader as
  // the other plain parts instead of one of its own. The plain set itself stays double-sided for
  // the player's own vehicle at shading 0 and for anything near.
  // Vehicles sharing the plain palette (`sharePlainPacked`, skins/sharedPlain.ts) give two more
  // kinds of part a far copy, so that far away they too build no shader of their own:
  //   instanced plain parts (Omega's wheels, the Cyber's spinning wheel parts), a copy as it is,
  //     which the palette draws (sharedPlain.ts paletteDrawable) as it draws the plain parts;
  //   see-through physical parts (the Cyber's clear-coated glass), a standard copy without the
  //     coat, which draws with the standard glass shader Omega's glass far away has.
  const farInstanced = (e: (typeof entries)[number]): boolean => sharePlainPacked && Boolean((e.mesh as Partial<T.InstancedMesh>).isInstancedMesh)
    && !(e.mesh as Partial<T.InstancedMesh>).instanceColor && !e.source.transparent
  const farUncoated = (e: (typeof entries)[number]): boolean => sharePlainPacked && e.source instanceof T.MeshPhysicalMaterial && e.source.transparent
  const faceable = entries.filter(e => !mergedSurfaces.has(e.source) && !['canopy', 'glass', 'glow', 'lamp'].includes(roleOf(e.source, e.mesh.name))
    && ((e.source.side === T.DoubleSide && !e.source.transparent) || farInstanced(e) || farUncoated(e)))
  const facedTwins = new Map<T.Mesh, T.Material>()
  const faceForward = (on: boolean): void => {
    if (!faceable.length || current !== 0) return
    let fresh: typeof faceable | null = null
    for (const e of faceable) {
      if (!on) { const plain = tiers[0]?.get(e.mesh); if (plain) e.mesh.material = plain; continue }
      const twin = facedTwins.get(e.mesh)
      if (twin) { e.mesh.material = twin; continue }
      const near = tiers[0]?.get(e.mesh)
      if (farUncoated(e) && near instanceof T.MeshStandardNodeMaterial) {
        // Drop the coat without losing the pane's weighted output or water-half registration.
        const standard = new T.MeshStandardNodeMaterial().copy(near)
        standard.color = near.color
        standard.emissive = near.emissive
        inheritWaterHalf(near, standard)
        e.mesh.material = standard
        facedTwins.set(e.mesh, standard)
        built.add(standard)
        continue
      }
      // A standard copy keeps every standard property of the physical part and leaves its coat.
      const copy = farUncoated(e) ? new T.MeshStandardMaterial().copy(e.source) : e.source.clone()
      if (copy.side === T.DoubleSide && !copy.transparent) copy.side = T.FrontSide
      // Its sources had the one normal for both passes (oneProgramBothSides): a copy is given it too.
      else oneProgramBothSides(copy)
      twinSources.set(copy, e.source)
      // A copy is a new material: the decorations' marks that the source carries are not its own.
      delete copy.userData.nightReadable; delete copy.userData.lavaGlow
      e.mesh.material = copy
      ;(fresh ??= []).push(e)
    }
    if (!fresh) return
    decorate(root)
    for (const e of fresh) {
      const drawn = e.mesh.material as T.Material
      if (owner) addWetSurface(drawn, owner, [wetDarkening(roleOf(e.source, e.mesh.name), e.source.roughness)], drawn.userData.paletteDrawn === true, e.mesh)
      facedTwins.set(e.mesh, e.mesh.material as T.Material); built.add(e.mesh.material as T.Material)
    }
  }
  const refresh = (): void => {
    // The frame governor caps this by graphics level (safe 0, mobile 0, desktop 3) and sheds it
    // under load. A value the player set by hand is honoured as it is.
    let tier = Math.max(0, Math.min(3, Math.round(vehicleShading.value))) as ShadingTier
    far = paintFar(distance, remote, far)
    // Keep distant remote and reduced-detail models on the already-compiled showroom tier (<= 2,
    // flakes off) when vehicleShading >= 1: scaleFadeFn already fades micro-patterns past ~15 m,
    // avoiding compiling separate tier-0 plain palette/canopy/glass tail pipelines (#151).
    if (remote) tier = Math.min(tier, 2) as ShadingTier
    if (!placed && vehicle && reducedDetail.has(root)) tier = Math.min(tier, 2) as ShadingTier
    use(tier)
    if (tier === 0) faceForward(remote && far)
    const scene = sceneOf()
    const env = effectiveVehicleEnvironment(scene)
    const gloss = paintGloss.value
    const canopyOn = paintCanopy.value
    // Skip per-frame bindLook/bindSky loops & RegExp roleOf scans when tier, envMap, gloss & canopy are unchanged.
    if (tier === lastBoundTier && env === lastBoundEnv && gloss === lastBoundGloss && canopyOn === lastBoundCanopy) return
    lastBoundTier = tier
    lastBoundEnv = env
    lastBoundGloss = gloss
    lastBoundCanopy = canopyOn
    bindLook(tier, scene)
  }
  const detach = registerVehicleDetail(root, (d, isRemote, graphics) => {
    // Sample once at the vehicle root (a direct child of the scene), including frames
    // where the material tier and sky map are unchanged. Standalone viewers keep full sky.
    if (vehicle) {
      const { x, y, z } = vehicle.position
      look.skyVisibility = caveSunShare(skyAccessHere(x, y, z))
    }
    distance = d; remote = isRemote; level = graphics; placed = true; refresh(); stepWarm()
  })
  const unsubscribe = params.onChange(id => {
    if (id === paintCanopy.def.id || id === paintMetallic.def.id) {
      // The switch changes which material a canopy or metallic paint gets, so the built tiers are stale.
      use(0)
      lastBoundTier = -1
      endWarm('cancelled'); releaseKept(); warmedTier = -1; warmedLevel = -1
      for (let tier = 1; tier < tiers.length; tier++) { drop(tiers[tier]); tiers[tier] = undefined }
      refresh()
    } else if (id === vehicleShading.def.id || id === paintGloss.def.id || id === vehicleReflections.def.id || id === vehicleProbe.def.id) refresh()
  })
  const releaseWaterHalves = (): void => {
    const halves: T.Object3D[] = []
    for (const part of splitParts) {
      for (const child of part.children) {
        if (child.userData.waterFarHalf === true) halves.push(child)
      }
    }
    for (const detachHalf of detachHalves) detachHalf()
    if (halves.length) retire(...halves)
  }
  // A first build that fails leaves nothing behind: no detail callback or settings listener for a
  // vehicle whose caller never got the disposer (use() has already given back what it took).
  try { refresh() } catch (error) { releaseWaterHalves(); detach(); unsubscribe(); throw error }
  activeShowroomRefreshes.add(refresh)
  coveredShading.set(root, useCoveredVariant)
  return () => {
    activeShowroomRefreshes.delete(refresh)
    releaseWaterHalves()
    for (const { mesh } of entries) forgetShowroomDraws(mesh)
    coveredShading.delete(root)
    detach(); unsubscribe(); endWarm('cancelled'); releaseKept()
    // Shared materials go back to the pool, and the vehicle's own plain set goes back on its
    // meshes: the owner disposes whatever is attached, and must never dispose a material other
    // vehicles are drawing.
    for (const e of entries) if (pooled.has(e.mesh.material as T.Material) || (e.mesh.material as T.Material)?.userData?.persistentPalette) {
      const plain = tiers[0]?.get(e.mesh)
      e.mesh.material = plain && !pooled.has(plain) && !plain.userData?.persistentPalette ? plain : e.source
    }
    for (let tier = 1; tier < tiers.length; tier++) { drop(tiers[tier]); tiers[tier] = undefined }
    // Release this tier’s pooled packed materials before the owner releases its meshes.
    for (const m of new Set(tiers[0]?.values() ?? [])) if (releaseShared(m) || m.userData?.persistentPalette) built.delete(m)
    for (const m of plainCanopyTaken) { built.delete(m); releaseShared(m) }
    plainCanopyTaken.clear(); plainCanopies.clear()
    const live = new Set<T.Material>()
    root.traverse(o => { if (o instanceof T.Mesh) for (const m of Array.isArray(o.material) ? o.material : [o.material]) live.add(m) })
    // The owner releases whatever is still attached; drop the tiers that are not.
    for (const m of built) if (!live.has(m) && !m.userData?.persistentPalette) m.dispose()
    for (const e of entries) if (!live.has(e.source)) e.source.dispose()
  }
}
