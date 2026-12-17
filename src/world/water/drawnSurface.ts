/**
 * The sea's surface exactly as it is drawn, at the lens: one function shared by the sea mesh's
 * vertices, the waterline on the lens and the underwater look, so the three meet at every pixel.
 *
 * The owner, on v26.11.2405: the line drawn where the water meets the lens sat elsewhere than where
 * the water stopped being drawn. The causes (tools/waterline-frames.mjs on the live build): the
 * line was a plane fitted to the physical surface on a sheet 1.5 near-plane distances out, while
 * the mesh is cut by the near plane itself and carries visual-only detail the physics does not
 * know; and the underwater look switched for the whole screen when the lens centre crossed.
 *
 * Here, for each pixel, the point where its sight line crosses the near plane is found, and its
 * height above the drawn surface there decides its medium. The near plane cuts the drawn mesh
 * exactly where that height is zero, so the medium's edge is the mesh's edge by construction, at
 * any pitch and roll and with waves. The drawn surface at the lens is the swell (each component
 * faded by the finest clipmap cell exactly as the vertex stage fades it), shoaled as at the lens,
 * plus the same visual detail nodes the mesh uses (seaDetail.ts).
 *
 * Lakes, rivers, pools and lava (issue 79): the same per-pixel rule against a plane fitted to the
 * liquid's own surface at the lens (setLensPlane), the surface physics floats on. Over the near
 * plane's few decimetres a wave is a plane, so the split is clean at any pitch and roll.
 *
 * Only while the lens is within LENS_BAND of a liquid's surface; elsewhere a uniform branch skips
 * the work and the lens-wide blend applies, as before. The post chain reads the same medium per
 * pixel from the scene camera's matrices (screenMedium), so clouds, sun rays and flare stop at the
 * waterline instead of switching for the whole frame.
 */
import * as THREE from 'three/webgpu'
import { abs, cameraNear, cameraProjectionMatrix, cameraWorldMatrix, float, floor, Fn, fract, getViewPosition, If, max, mix, positionView, renderGroup, select, smoothstep, step, texture, uniform, uniformArray, vec2, vec4 } from 'three/tsl'
import { defineParam, worldGravity } from '../../../shared/params'
import { resolvedQualityProfile } from '../../core/quality'
import { waterSurfBreaks, waterSurfHeight } from '../../../shared/water/surfParams'
import { SURF_SHOAL_MIN, evalSurfVertexHeight, getActiveSurfBreaks, surfBreaksActive, surfMaxAmplitude } from '../../../shared/water/surfBreaks'
import { SEA_COMPONENTS, waterTime, waveScale } from './seaWaves'
import { waterDetail, waterWaveVisual } from './params'
import { VISUAL_DETAIL_MAX, cpuDetailHeight, currentSeaDetailSnapshot } from './seaDetail'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const hermite = (x: N, e0: number, invSpan: number): THREE.Node<'float'> =>
  smoothstep(e0, e0 + 1 / invSpan, x)
const invHermite = (x: N, e1: number, invSpan: number): THREE.Node<'float'> =>
  float(1).sub(smoothstep(e1 - 1 / invSpan, e1, x))

/** Metres from the sea's surface within which the lens's medium is decided per pixel. */
export const LENS_BAND = 1.2
/**
 * The split view (issue 79): lakes, rivers, pools and lava decide the lens's medium per pixel too.
 * Off returns them to the lens-wide switch at the lens centre (the sea stays per pixel).
 */
export const waterSplitView = defineParam<boolean>({
  id: 'water.splitView', label: 'Split view at the waterline (lakes, rivers, lava)', group: 'Water', scope: 'client', default: true,
})
/**
 * Least underwater look on the water side of the line while the lens is at the surface. 1: pixels
 * below the line are fully under water (fogged by their own distance through it), as the owner
 * asked on v26.11.3006; 0.2 was the light clear teal of the first per-pixel sea. The binary users
 * (the water surface's underside and haze) pass 1.
 */
export const waterSplitBelowLine = defineParam<number>({
  id: 'water.splitBelowLine', label: 'Underwater look below the waterline', group: 'Water', scope: 'client',
  default: 1, min: 0.2, max: 1, step: 0.05,
})
const belowLine = uniform(1).setGroup(renderGroup).onRenderUpdate(() => waterSplitBelowLine.value)
/**
 * The lens-wide underwater blend (underwater.ts), 0 at the surface to 1 from about 0.45 m down:
 * how much of the water's own look the sea's underside takes regardless of how far it is seen.
 */
export const lensBlend = uniform(0).setGroup(renderGroup)
/** Metres of water a sight line crosses for the underside's haze to reach about two thirds. */
export const UNDERSIDE_REACH = 25
/**
 * How much of the underwater haze the sea's underside takes at this pixel: by the water the sight
 * line crosses between the near plane and the surface (short near the line, so the underside's own
 * ripples and reflections show; long toward the far surface), and wholly once the lens is deep.
 * The Foreman, on the first feathered frames: a flat dark stripe below the line reads as paint.
 */
export function undersideHaze(): N {
  return Fn(() => {
    const out = float(1).toVar()
    // Deep underwater (lensBlend >= 0.999) skips view-distance sqrt and exp() on every underside sea pixel.
    If(lensBlend.lessThan(0.999), () => {
      const path = positionView.length().sub(cameraNear).max(0)
      const byPath = float(1).sub(path.mul(-1 / UNDERSIDE_REACH).exp())
      out.assign(mix(byPath, float(1), lensBlend))
    })
    return out
  })()
}
/**
 * The waterline in pixels at an 800 px tall view, scaled with the view's height. The medium is
 * feathered across FEATHER_PX either side of the computed curve. The computed curve and the edge the
 * mesh draws agree to a few millimetres at the lens, which is several pixels there (a pixel is a
 * fraction of a millimetre of the near plane): feathered, that reads as the soft wet film a real
 * lens has at the waterline, never as a hard sliver of the wrong medium.
 * tools/waterline-agreement.mjs takes its bound from FEATHER_PX.
 */
export const FEATHER_PX = 12
/**
 * The meniscus (issue 278): the film of liquid that clings to the lens where the surface crosses
 * it. The owner, on v26.12.414 at night: the cut line was "a giant glowing white line"; make it
 * much more subtle, perhaps a several-pixel blur. It was a 1.2 px line of unlit HDR white, which
 * the glow pass spread into a bar. The bright dashes along it were the sea's own underside: in the
 * feather round the line, wherever the lens was a hair under the drawn sea, the underside showed in
 * Snell's window, sky colour, in slabs with hard ends (tools/waterline-meniscus-frames.mjs).
 *
 * Now a band with no bright colour of its own. The sheet on the lens (waterline.ts) draws it in
 * the liquid's own colour, which follows daylight, over the whole feather and easing out above it,
 * so the water seems to climb the glass a little; and the post chain softens and bends the picture
 * under it as a film of water on glass does (PostChain.ts).
 * Widths are pixels at REFERENCE_HEIGHT.
 */
export const waterMeniscusWidth = defineParam<number>({
  id: 'water.meniscusWidth', label: 'Waterline film soft edge (px)', group: 'Water', scope: 'client',
  default: 10, min: 2, max: 16, step: 0.5,
})
export const waterMeniscusBlur = defineParam<number>({
  id: 'water.meniscusBlur', label: 'Waterline film blur (px)', group: 'Water', scope: 'client',
  default: 5, min: 0, max: 12, step: 0.5,
})
export const waterMeniscusOpacity = defineParam<number>({
  id: 'water.meniscusOpacity', label: 'Waterline film shade', group: 'Water', scope: 'client',
  default: 1, min: 0, max: 1, step: 0.05,
})
/**
 * The fragment early-out's band is padded by this much: the widest the film may be set, times how
 * far it reaches under the line (FILM_UNDER).
 */
const BAND_PAD_PX = 48
/** How far the film's edge eases out up the glass, pixels at REFERENCE_HEIGHT. */
export const meniscusWidthNode = uniform(10).setGroup(renderGroup).onRenderUpdate(() => Math.max(0.5, waterMeniscusWidth.value))
/** How strongly the sheet shades the film, 0..1. */
export const meniscusOpacityNode = uniform(1).setGroup(renderGroup).onRenderUpdate(() => waterMeniscusOpacity.value)
/** A signed distance from the line that is clear of any film, for pixels outside the band. */
const FAR_PX = 1e4
/** Pixels of the view's height the widths above are given for. */
export const REFERENCE_HEIGHT = 800

/** Size of the CPU-baked clipmap vertex patch centred on the lens cell (9x9 covers every near plane). */
const PATCH_N = 9
const PATCH_HALF = 4
const PATCH_SLOTS = Math.ceil((PATCH_N * PATCH_N) / 4)

const invBaseCell = uniform(1).setGroup(renderGroup)
/** The game's own camera: only its frames decide the medium per pixel (not reflection captures). */
let lensCamera: THREE.Camera | null = null
let near = 0
/** The drawn sea asks for the per-pixel medium (updateDrawnSea). */
let seaNear = 0

/**
 * A liquid surface fitted as a plane at the lens (lakes, rivers, pools, lava): its height under the
 * lens and its rise per metre along x and z there. Takes precedence over the drawn sea while on.
 */
const planeState = { on: 0, water: 1, x: 0, z: 0, height: 0, slopeX: 0, slopeZ: 0 }
const planeAtVal = new THREE.Vector3()
const planeSlopeVal = new THREE.Vector2()
const planeOn = uniform(0).setGroup(renderGroup).onRenderUpdate(() => planeState.on)
/** (lens x, lens z, surface height there). */
const planeAt = uniform(planeAtVal).setGroup(renderGroup).onRenderUpdate(() => planeAtVal.set(planeState.x, planeState.z, planeState.height))
/** The surface's rise per metre along x and z at the lens. */
const planeSlope = uniform(planeSlopeVal).setGroup(renderGroup).onRenderUpdate(() => planeSlopeVal.set(planeState.slopeX, planeState.slopeZ))
/** 0 while the lens's liquid is lava: the water surface's underside must not follow it. */
const lensWater = uniform(1).setGroup(renderGroup).onRenderUpdate(() => (planeState.on ? planeState.water : (seaState.lava ? 0 : 1)))
const refreshNear = () => { near = captureState.on || planeState.on ? 1 : seaNear }

/**
 * Trial (#563, approved as an isolated feasibility trial on 17 December 2026): the drawn water itself at
 * the lens. Each frame the lens is near water, every water surface mesh round the lens is drawn from
 * above into a small target with a twin of its own material: the same vertex stage (so the same swell,
 * detail, ripples, shoaling and mesh interpolation), writing its height relative to the lens and keeping
 * the sheet nearest the lens in height. A pixel's medium is then its near-plane point against that
 * captured sheet: one rule for the sea, a lake, a river and a dry bank (nothing captured: air). Lava
 * keeps the plane. Off by default; the existing paths stay as they were for comparison.
 */
export const waterLensCapture = defineParam<number>({
  id: 'water.lensCapture', label: 'Trial: waterline from the drawn water (0 off, 1 on)', group: 'Water', scope: 'client',
  default: 0, min: 0, max: 1, step: 1,
})
/** Texels per side of the capture. */
export const LENS_CAPTURE_TEXELS = 128
/** Metres past the near plane's reach the captured square extends on each side. */
export const LENS_CAPTURE_MARGIN = 0.5
/** Vertical metres either side of the lens the capture keeps (a sheet farther away is not at the lens). */
export const LENS_CAPTURE_RANGE = 8
const captureState = { on: 0, x: 0, y: 0, z: 0, half: 1, flipV: -1 }
/**
 * Texture v against world z for the capture: underwater.ts draws it from above with screen-up toward -z,
 * so with v rising up the image, v falls as z grows (-1). Verified by readback in the trial; settable for it.
 */
export function setLensCaptureFlipV(sign: 1 | -1): void { captureState.flipV = sign }
const captureFlipV = uniform(-1).setGroup(renderGroup).onRenderUpdate(() => captureState.flipV)
const captureFrameVal = new THREE.Vector4()
/** (centre x, centre z, 1 / side length, on 0|1), set by setLensCapture. */
const captureFrame = uniform(captureFrameVal).setGroup(renderGroup).onRenderUpdate(() =>
  captureFrameVal.set(captureState.x, captureState.z, 1 / (2 * captureState.half), captureState.on))
/** The lens height the capture's values are relative to. Read by the material twins while they draw. */
export const lensCaptureY = uniform(0).setGroup(renderGroup).onRenderUpdate(() => captureState.y)
const captureTexture = texture(new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType))
/**
 * Hand the per-pixel medium the captured drawn water (`on`) or give it back. `texture` is the target
 * underwater.ts drew into, centred at (x, z), `half` metres to a side, heights relative to `y`.
 */
export function setLensCapture(on: boolean, x = 0, y = 0, z = 0, half = 1, target: THREE.Texture | null = null): void {
  captureState.on = on && target ? 1 : 0
  if (captureState.on) {
    captureState.x = x; captureState.y = y; captureState.z = z; captureState.half = half
    captureTexture.value = target!
    // Everything the capture can hold is within RANGE of the lens; outside it a pixel is air or water by the sample.
    bandMinVal = -1e9
    bandMaxVal = 1e9
  }
  refreshNear()
}
export const lensCaptureNow = (): boolean => captureState.on > 0
/**
 * Whether shaders built now carry the capture branch: the desktop profile. It costs one sampled texture
 * and a uniform-gated branch wherever the lens medium is read; the mobile tier stays byte for byte as before.
 */
export const lensCaptureCompiled = (): boolean => resolvedQualityProfile() !== 'mobile'
/**
 * Height of world point `p` above the captured drawn water at its (x, z), metres; a large positive value
 * where nothing was captured (a dry bank, or no sheet within range). Bilinear over (height * wet, wet),
 * so a shore texel never blends a height with the cleared background.
 */
const capturedHeightAbove = Fn(([p]: [N]) => {
  const d = vec2(p.x, p.z).sub(captureFrame.xy).mul(captureFrame.z)
  const uv = vec2(d.x, d.y.mul(captureFlipV)).add(0.5)
  const s = captureTexture.sample(uv).level(float(0)).toVar()
  const out = float(1e3).toVar()
  If(s.y.greaterThan(0.5), () => {
    // Heights are stored relative to the lens plus LENS_CAPTURE_RANGE (surface.ts: the output clamps at zero).
    out.assign(p.y.sub(lensCaptureY).sub(s.x.div(s.y).sub(LENS_CAPTURE_RANGE)))
  })
  return out
})

const seaState = {
  level: 0,
  shoal: 0,
  lensDepth: 0,
  cell: 1,
  near: false,
  lava: false,
  camX: 0,
  camZ: 0,
  compKx: new Float64Array(SEA_COMPONENTS),
  compKz: new Float64Array(SEA_COMPONENTS),
  compPhase: new Float64Array(SEA_COMPONENTS),
  compAmp: new Float64Array(SEA_COMPONENTS),
  rev: 0,
}

const packedVecs = Array.from({ length: PATCH_SLOTS }, () => new THREE.Vector4())
const gridOriginVal = new THREE.Vector2()
let bandMinVal = -1e9
let bandMaxVal = 1e9
let bakedFrame = -1
let bakedTime = NaN
let bakedCam: THREE.Camera | null = null
let bakedRev = -1
let bakedCamX = NaN
let bakedCamZ = NaN
let bakedNear = NaN
let bakedAspect = NaN
let bakedFov = NaN
let bakedLava = false
let bakedDetail = false
let bakedWaveVisual = NaN
let bakedSurfBreaks = NaN
let bakedSurfHeight = NaN
let bakedSurfScale = NaN
let bakedLensDepth = NaN
let bakedWindCos = NaN
let bakedWindSin = NaN
let bakedChopStrength = NaN
let bakedPatchDepth = NaN
let bakedSeedOx = NaN
let bakedDriftDelta = NaN
let bakedPhase0 = NaN
let bakedGustPhaseA = NaN
let bakedNoiseT = NaN
let lastPatchFov = NaN
let lastPatchTanHalf = 0

/**
 * Bake the 9x9 clipmap vertex heights around the game camera once per render frame using exact
 * `waterTime()`, current wind detail state, and `frame.camera.position`, and compute the exact
 * near-plane Y interval `[bandMinVal, bandMaxVal]` so sky and deep-water fragments skip height eval.
 */
function syncPatch(frame: { frameId?: number; time?: number; camera?: THREE.Camera | null }): void {
  if (frame.camera !== lensCamera || !seaState.near || planeState.on) return
  const t = waterTime()
  const fid = frame.frameId ?? -1
  const cam = frame.camera as THREE.PerspectiveCamera
  const camX = cam.position.x
  const camZ = cam.position.z
  const nearDist = Math.max(1e-4, cam.near ?? 0.5)
  const aspect = cam.aspect || 1
  const fov = cam.fov ?? 60
  const detail = waterDetail.value
  const waveVisual = waterWaveVisual.value
  const surfOn = waterSurfBreaks.value
  const surfH = waterSurfHeight.value
  const surfScale = waveScale()
  const lensDepth = seaState.lensDepth
  const isLava = seaState.lava
  if (fid === bakedFrame && t === bakedTime && cam === bakedCam && seaState.rev === bakedRev
    && camX === bakedCamX && camZ === bakedCamZ && nearDist === bakedNear && aspect === bakedAspect && fov === bakedFov
    && isLava === bakedLava && detail === bakedDetail && waveVisual === bakedWaveVisual
    && surfOn === bakedSurfBreaks && surfH === bakedSurfHeight && surfScale === bakedSurfScale && lensDepth === bakedLensDepth) return
  const snap = isLava ? null : currentSeaDetailSnapshot(t)
  const phase0 = snap ? (snap.phases[0] ?? 0) : 0
  if (t === bakedTime && cam === bakedCam && seaState.rev === bakedRev
    && camX === bakedCamX && camZ === bakedCamZ && nearDist === bakedNear && aspect === bakedAspect && fov === bakedFov
    && isLava === bakedLava && detail === bakedDetail && waveVisual === bakedWaveVisual
    && surfOn === bakedSurfBreaks && surfH === bakedSurfHeight && surfScale === bakedSurfScale && lensDepth === bakedLensDepth
    && (snap === null || (
      snap.windCos === bakedWindCos && snap.windSin === bakedWindSin
      && snap.chopStrength === bakedChopStrength && snap.patchDepth === bakedPatchDepth
      && snap.seedOx === bakedSeedOx && snap.driftDelta === bakedDriftDelta
      && phase0 === bakedPhase0 && snap.gustPhaseA === bakedGustPhaseA && snap.noiseT === bakedNoiseT
    ))) {
    bakedFrame = fid
    return
  }
  bakedFrame = fid
  bakedTime = t
  bakedLava = isLava
  bakedDetail = detail
  bakedWaveVisual = waveVisual
  bakedSurfBreaks = surfOn
  bakedSurfHeight = surfH
  bakedSurfScale = surfScale
  bakedLensDepth = lensDepth
  if (snap) {
    bakedWindCos = snap.windCos
    bakedWindSin = snap.windSin
    bakedChopStrength = snap.chopStrength
    bakedPatchDepth = snap.patchDepth
    bakedSeedOx = snap.seedOx
    bakedDriftDelta = snap.driftDelta
    bakedPhase0 = phase0
    bakedGustPhaseA = snap.gustPhaseA
    bakedNoiseT = snap.noiseT
  }
  bakedCam = cam
  bakedRev = seaState.rev
  bakedCamX = camX
  bakedCamZ = camZ
  bakedNear = nearDist
  bakedAspect = aspect
  bakedFov = fov

  const cell = Math.max(1e-4, seaState.cell)
  const invCell = 1 / cell
  const ox = Math.floor(camX * invCell) - PATCH_HALF
  const oz = Math.floor(camZ * invCell) - PATCH_HALF
  gridOriginVal.set(ox, oz)

  if (fov !== lastPatchFov) {
    lastPatchFov = fov
    lastPatchTanHalf = Math.tan((fov * Math.PI) / 360)
  }
  const tanHalf = lastPatchTanHalf
  const r = nearDist * Math.sqrt(1 + tanHalf * tanHalf * (1 + aspect * aspect))
  const bMinX = Math.max(0, Math.floor((camX - r) * invCell) - ox)
  const bMaxX = Math.min(PATCH_N - 1, Math.ceil((camX + r) * invCell) - ox)
  const bMinZ = Math.max(0, Math.floor((camZ - r) * invCell) - oz)
  const bMaxZ = Math.min(PATCH_N - 1, Math.ceil((camZ + r) * invCell) - oz)
  // Include +1 corner beyond ceil so every clipmap triangle covering the near plane is populated,
  // while skipping unused outer border vertices of the 9x9 patch (typically 3x3..4x4 active).
  const endX = Math.min(PATCH_N - 1, bMaxX + 1)
  const endZ = Math.min(PATCH_N - 1, bMaxZ + 1)
  gridBoundsVal.set(bMinX, bMinZ, endX, endZ)

  let minH = Infinity
  let maxH = -Infinity
  const { level: seaLvl, shoal: shoalVal, compKx, compKz, compPhase, compAmp } = seaState
  const surfActiveNow = !isLava && surfBreaksActive(false, false) && lensDepth > SURF_SHOAL_MIN && surfScale > 1e-4
  const surfInfo = surfActiveNow ? getActiveSurfBreaks() : null
  const surfGrav = worldGravity.value
  for (let gz = bMinZ; gz <= endZ; gz++) {
    const vz = (oz + gz) * cell
    for (let gx = bMinX; gx <= endX; gx++) {
      const vx = (ox + gx) * cell
      let sum = 0
      if (shoalVal !== 0) {
        for (let i = 0; i < SEA_COMPONENTS; i++) {
          const a = compAmp[i]
          if (a !== 0) sum += a * Math.sin(compKx[i] * vx + compKz[i] * vz + compPhase[i])
        }
      }
      const surfLift = surfInfo
        ? evalSurfVertexHeight(surfInfo.breaks, surfInfo.tileSize, vx, vz, lensDepth, t, surfGrav, surfH * surfScale, cell)
        : 0
      const detailLift = snap ? cpuDetailHeight(vx, vz, camX, camZ, cell, t, snap) : 0
      // Match surface.ts and mobileSea.ts: both swell and wind detail shoal by shoalVal; surfLift already shoals via evalSurfVertexHeight.
      const h = seaLvl + (sum + detailLift) * shoalVal + surfLift
      const idx = gz * PATCH_N + gx
      const slot = packedVecs[idx >> 2]
      const lane = idx & 3
      if (lane === 0) slot.x = h
      else if (lane === 1) slot.y = h
      else if (lane === 2) slot.z = h
      else slot.w = h
      if (h < minH) minH = h
      if (h > maxH) maxH = h
    }
  }
  if (!Number.isFinite(minH)) {
    minH = seaLvl - 2
    maxH = seaLvl + 2
  }
  const pad = 2 * nearDist * tanHalf * (BAND_PAD_PX / REFERENCE_HEIGHT) + 0.02
  // The capture trial decides the band itself (setLensCapture); the patch still bakes for the sea's vertices.
  if (captureState.on) return
  bandMinVal = minH - pad
  bandMaxVal = maxH + pad
}

const gridPacked = uniformArray(packedVecs, 'vec4').setGroup(renderGroup).onRenderUpdate((frame) => { syncPatch(frame) })
const gridOrigin = uniform(gridOriginVal).setGroup(renderGroup).onRenderUpdate((frame) => { syncPatch(frame); return gridOriginVal })
const gridBoundsVal = new THREE.Vector4()
const gridBounds = uniform(gridBoundsVal).setGroup(renderGroup).onRenderUpdate((frame) => { syncPatch(frame); return gridBoundsVal })
/** Conservative world-Y interval of the drawn surface across the near plane, for fast fragment early-out. */
const bandMin = uniform(-1e9).setGroup(renderGroup).onRenderUpdate((frame) => { syncPatch(frame); return bandMinVal })
const bandMax = uniform(1e9).setGroup(renderGroup).onRenderUpdate((frame) => { syncPatch(frame); return bandMaxVal })
/** 1 while the lens is near a water sea and the per-pixel medium applies, for the game camera only. */
export const lensNearSea = uniform(0).setGroup(renderGroup).onRenderUpdate((frame) => {
  syncPatch(frame)
  return frame.camera === lensCamera ? near : 0
})
/**
 * The same switch for the post chain, whose passes draw with their own quad camera: on whenever the
 * game camera's medium is decided per pixel. With the game camera's near distance.
 */
const postNear = uniform(0).setGroup(renderGroup).onRenderUpdate(() => near)
const postNearDistance = uniform(0.1).setGroup(renderGroup).onRenderUpdate(() => (lensCamera as THREE.PerspectiveCamera | null)?.near ?? 0.1)
const readLensInvPixel = (): number => {
  const cam = lensCamera as THREE.PerspectiveCamera | null
  const nearDist = Math.max(1e-4, cam?.near ?? 0.1)
  const p11Raw = Math.abs(cam?.projectionMatrix?.elements?.[5] ?? 0)
  const p11 = p11Raw > 1e-4 ? p11Raw : 1 / Math.max(1e-4, Math.tan(((cam?.fov ?? 60) * Math.PI) / 360))
  return (Math.max(1e-4, p11) * (REFERENCE_HEIGHT * 0.5)) / nearDist
}
const lensInvPixel = uniform(1).setGroup(renderGroup).onRenderUpdate(readLensInvPixel)
const lensInvFeather2 = uniform(1).setGroup(renderGroup).onRenderUpdate(() => Math.min(5e5, readLensInvPixel() / (2 * FEATHER_PX)))
/** The camera whose frames the per-pixel medium applies to. */
export function setLensCamera(camera: THREE.Camera | null): void { lensCamera = camera }
/** True while the per-pixel medium is on for the game camera (for the CPU side). */
export const lensNearSeaNow = (): boolean => near > 0
/** True while the drawn sea itself asks for the per-pixel medium (whatever a lake plane says). */
export const drawnSeaNearNow = (): boolean => seaNear > 0

/**
 * Per frame, after the lens is placed: a liquid surface at the lens that is not the drawn sea (a
 * lake, river or pool, or lava), as a plane. `height` is its height under the lens at (x, z), the
 * slopes its rise per metre there, `reach` the near plane's half diagonal in metres. `on` false
 * hands the lens back to the drawn sea or to the lens-wide switch.
 */
export function setLensPlane(on: boolean, liquid: 'water' | 'lava' | null = null, x = 0, z = 0, height = 0, slopeX = 0, slopeZ = 0, reach = 0.5): void {
  const ok = on && Number.isFinite(height) && Number.isFinite(slopeX) && Number.isFinite(slopeZ)
  const was = planeState.on
  planeState.on = ok ? 1 : 0
  planeState.water = liquid === 'lava' ? 0 : 1
  if (ok) {
    planeState.x = x; planeState.z = z; planeState.height = height; planeState.slopeX = slopeX; planeState.slopeZ = slopeZ
    // The plane's span across the near plane, padded by the feather, for the fragment early-out.
    const span = (Math.abs(slopeX) + Math.abs(slopeZ)) * reach + 0.02
    const pad = reach * 2 * (BAND_PAD_PX / REFERENCE_HEIGHT)
    bandMinVal = height - span - pad
    bandMaxVal = height + span + pad
  } else if (was) {
    // The drawn sea re-bakes its band when it takes the lens back.
    bakedFrame = -1; bakedCam = null
    bandMinVal = seaState.near ? seaState.level - 4 : -1e9
    bandMaxVal = seaState.near ? seaState.level + 4 : 1e9
    bandMin.value = bandMinVal
    bandMax.value = bandMaxVal
  }
  refreshNear()
}

/**
 * Where the game camera's near plane lies against the surface now, from the CPU's conservative
 * band: 'above' (wholly clear of the liquid), 'under' (wholly in it), 'split', or null while the
 * medium is not decided per pixel. For skipping work the picture would hide anyway.
 */
let lastCoverFov = NaN
let lastCoverTanHalf = 0

export function lensCoverNow(camera: THREE.PerspectiveCamera): 'above' | 'under' | 'split' | null {
  if (!near) return null
  if (camera.fov !== lastCoverFov) {
    lastCoverFov = camera.fov
    lastCoverTanHalf = Math.tan((camera.fov * Math.PI) / 360)
  }
  const n = camera.near, halfH = n * lastCoverTanHalf, halfW = halfH * (camera.aspect || 1)
  const e = camera.matrixWorld.elements
  // Height of the near plane's centre (the camera looks down its -z), and its corners' reach.
  const cy = e[13] - e[9] * n
  const spread = Math.abs(e[1]) * halfW + Math.abs(e[5]) * halfH
  if (cy - spread > bandMaxVal) return 'above'
  if (cy + spread < bandMinVal) return 'under'
  return 'split'
}

export interface DrawnSeaFrame {
  /** Sea level, metres. */
  level: number
  /** The sea's waves now (liquidWaves for the sea body), as the sea material receives them. */
  components: readonly { kx: number; kz: number; amplitude: number; phase: number }[]
  /** Share of the waves at the lens (surface.ts shoal, for the water depth under the camera). */
  shoal: number
  /** Rest water depth (m) at the camera XZ for surf shoaling. */
  lensDepth?: number
  /** The clipmap's finest cell, metres (CLIPMAP_LAYOUTS[level].base). */
  cell: number
  /** The lens is within LENS_BAND of a sea's surface (water or lava). */
  near: boolean
  /** Liquid kind of the drawn sea clipmap (default 'water'). */
  liquid?: 'water' | 'lava'
  /** Camera world XZ and near-plane reach for bounding the sea band on CPU. */
  camX?: number
  camZ?: number
  nearReach?: number
}

/**
 * The waterline check (tools/waterline-agreement.mjs): 0 normal; 1 the waterline sheet paints
 * pixels whose near-plane point is under the drawn sea solid red (the computed line is its edge);
 * 2 the sheet is hidden and the sea paints its fragments at the near plane green (where the near
 * plane cuts the mesh: the drawn edge). Set from the page through window.__miraWaterlineProbe.
 */
let probeMode = 0
export const waterlineProbeNow = (): boolean => probeMode !== 0
export const waterlineProbe = uniform(0).setGroup(renderGroup).onRenderUpdate(() => probeMode)
if (typeof window !== 'undefined') Object.assign(window, { __miraWaterlineProbe: Object.assign((m: number) => { probeMode = m }, { featherPx: FEATHER_PX, referenceHeight: 800 }) })

/**
 * Metres of the near plane that `px` pixels of an 800 px tall view span, scaled with the view: the
 * near plane is 2 near tan(fov / 2) tall, and projection[1][1] is 1 / tan(fov / 2). The same at
 * every pixel, so the feather and the meniscus are bands of constant width on screen. (Taken from
 * the camera, not from fwidth of the height: that derivative read far too wide in frames.)
 */
export function nearPixelHeight(px: number): N {
  return cameraNear.max(1e-4).mul(2).div((cameraProjectionMatrix as N).element(1).element(1).abs().max(1e-4)).mul(px / REFERENCE_HEIGHT)
}

const cachedSeaKx = new Float64Array(SEA_COMPONENTS).fill(NaN)
const cachedSeaKz = new Float64Array(SEA_COMPONENTS).fill(NaN)
const cachedSeaLen = new Float64Array(SEA_COMPONENTS)

/** Per frame, after the sea material's update: the same numbers it drew with. */
export function updateDrawnSea(f: DrawnSeaFrame): void {
  seaState.level = f.level
  seaState.shoal = f.shoal
  seaState.lensDepth = f.lensDepth ?? 0
  seaState.cell = f.cell
  seaState.near = f.near
  seaState.lava = f.liquid === 'lava'
  if (f.camX != null) seaState.camX = f.camX
  if (f.camZ != null) seaState.camZ = f.camZ
  const safeCell = Math.max(1e-4, f.cell)
  invBaseCell.value = 1 / safeCell
  seaNear = f.near ? 1 : 0
  refreshNear()
  // Away from the sea surface (~98% of frames), syncPatch() returns immediately without reading
  // seaState wave arrays, so skip the per-component hypot/smoothstep packing loop completely.
  if (!f.near) return
  if (!planeState.on) {
    let reach = (f.liquid === 'lava' ? 0 : VISUAL_DETAIL_MAX + surfMaxAmplitude(false, false)) + 0.05
    for (let i = 0; i < f.components.length; i++) reach += Math.abs(f.components[i].amplitude)
    bandMinVal = f.level - reach
    bandMaxVal = f.level + reach
    bandMin.value = bandMinVal
    bandMax.value = bandMaxVal
  }
  const minLen = 3 * safeCell
  const invSpan = 0.5 / safeCell
  for (let i = 0; i < SEA_COMPONENTS; i++) {
    const c = f.components[i]
    if (!c || c.amplitude === 0) { seaState.compAmp[i] = 0; continue }
    // The vertex stage keeps a component with smoothstep(3 cells, 5 cells, its length).
    const kx = c.kx, kz = c.kz
    let length: number
    if (kx === cachedSeaKx[i] && kz === cachedSeaKz[i]) {
      length = cachedSeaLen[i]
    } else {
      const kLen = Math.sqrt(kx * kx + kz * kz)
      length = (Math.PI * 2) / Math.max(1e-4, kLen)
      cachedSeaKx[i] = kx; cachedSeaKz[i] = kz; cachedSeaLen[i] = length
    }
    const u = Math.min(1, Math.max(0, (length - minLen) * invSpan))
    seaState.compKx[i] = kx
    seaState.compKz[i] = kz
    seaState.compPhase[i] = c.phase
    seaState.compAmp[i] = c.amplitude * u * u * (3 - 2 * u)
  }
  seaState.rev++
}

/** Read a clipmap vertex height from the CPU-baked 9x9 patch at relative integer coords `(gx, gz)`. */
function sampleGrid(gx: N, gz: N): N {
  const cx = gx.clamp(0, PATCH_N - 1)
  const cz = gz.clamp(0, PATCH_N - 1)
  const idx = cz.mul(PATCH_N).add(cx).toVar()
  const slotF = floor(idx.add(0.5).mul(0.25)).toVar()
  const slot = slotF.toInt()
  const lane = idx.sub(slotF.mul(4)).toInt()
  return (gridPacked.element(slot) as N).element(lane)
}

/**
 * Use the CPU-baked 9x9 near-plane patch height for finest-ring water-sea vertices covering the
 * camera near plane, so the drawn sea mesh and the per-pixel lens waterline agree bit-for-bit
 * (#563). Leaves lava (#655), lakes, rivers, and outer clipmap rings untouched.
 */
export function useLensSeaVertex(xz: N, cell: N, useHeight: (height: N) => void): void {
  If(lensNearSea.greaterThan(0.5).and(lensWater.greaterThan(0.5)).and(planeOn.lessThan(0.5)).and(cell.mul(invBaseCell).sub(1).abs().lessThan(0.001)), () => {
    const g = floor(xz.mul(invBaseCell).add(0.5)).sub(gridOrigin).toVar()
    If(g.x.greaterThanEqual(gridBounds.x).and(g.y.greaterThanEqual(gridBounds.y))
      .and(g.x.lessThanEqual(gridBounds.z)).and(g.y.lessThanEqual(gridBounds.w)), () => {
      useHeight(sampleGrid(g.x, g.y))
    })
  })
}

/** Test-only inspector that triggers `syncPatch` and reads back the baked 9x9 patch metadata and heights. */
export function syncLensPatchForTest(frame: { frameId?: number; time?: number; camera?: THREE.Camera | null }): {
  origin: [number, number]
  bounds: [number, number, number, number]
  band: [number, number]
  heightAt(gx: number, gz: number): number
} {
  syncPatch(frame)
  return {
    origin: [gridOriginVal.x, gridOriginVal.y],
    bounds: [gridBoundsVal.x, gridBoundsVal.y, gridBoundsVal.z, gridBoundsVal.w],
    band: [bandMinVal, bandMaxVal],
    heightAt(gx: number, gz: number): number {
      const cx = Math.max(0, Math.min(PATCH_N - 1, gx))
      const cz = Math.max(0, Math.min(PATCH_N - 1, gz))
      const idx = cz * PATCH_N + cx
      const slot = packedVecs[idx >> 2]
      const lane = idx & 3
      return lane === 0 ? slot.x : lane === 1 ? slot.y : lane === 2 ? slot.z : slot.w
    },
  }
}

/**
 * The triangle of a clipmap cell that holds local point (u, v) in [0, 1)^2, as its three corners
 * (cell-relative), for cell (ix, iz): the rule drawnSeaHeight follows below, written out for the test
 * that holds it to clipmap.ts's index buffer (tests/water/drawn-surface.test.ts).
 */
export function cellTriangle(ix: number, iz: number, u: number, v: number): [number, number][] {
  const odd = (((ix + iz) % 2) + 2) % 2 === 1
  if (odd) return u + v < 1 ? [[0, 0], [1, 0], [0, 1]] : [[1, 0], [0, 1], [1, 1]]
  return v > u ? [[0, 0], [0, 1], [1, 1]] : [[0, 0], [1, 1], [1, 0]]
}

/**
 * Pure TypeScript twin of the 3-corner barycentric triangle selection used inside `drawnSeaHeight`,
 * exported so unit tests verify bit-for-bit agreement with `cellTriangle`.
 */
export function cellTriangleWeights(ix: number, iz: number, u: number, v: number): { corners: [number, number][]; weights: [number, number, number] } {
  const odd = (((ix + iz) % 2) + 2) % 2 === 1
  if (odd) {
    const lower = u + v < 1
    const c0: [number, number] = lower ? [0, 0] : [1, 1]
    const w0 = Math.abs(1 - u - v)
    const w1 = lower ? u : 1 - v
    return { corners: [c0, [1, 0], [0, 1]], weights: [w0, w1, 1 - w0 - w1] }
  }
  const upper = v > u
  const c0: [number, number] = upper ? [0, 1] : [1, 0]
  const w0 = Math.abs(u - v)
  const w1 = upper ? 1 - v : 1 - u
  return { corners: [c0, [0, 0], [1, 1]], weights: [w0, w1, 1 - w0 - w1] }
}

/**
 * Height of the drawn sea at world (x, z) near the lens, metres: the mesh itself, not the smooth
 * surface it samples. Evaluates only the three active corners of the enclosing clipmap triangle
 * from the CPU-baked 9x9 vertex patch (zero trig/noise per fragment).
 */
export function drawnSeaHeight(xz: N): N {
  const g = xz.mul(invBaseCell).toVar()
  const i: N = floor(g).toVar()
  const f: N = g.sub(i).toVar()
  const u = f.x, v = f.y
  const rel = i.sub(gridOrigin).toVar()
  // Odd cells: diagonal (1, 0) to (0, 1). Even cells: diagonal (0, 0) to (1, 1).
  // Branchless 0/1 flags replace 10 nested select() blocks (~90 fewer WGSL lines and ~22 fewer
  // private vars in every scene-fogged fragment shader) with exact parity to cellTriangleWeights.
  const oddF = step(0.25, fract(i.x.add(i.y).mul(0.5))).toVar()
  const oddLowerF = float(1).sub(step(float(1), u.add(v))).toVar()
  const evenUpperF = float(1).sub(step(v, u)).toVar()
  const oddFlip = float(1).sub(oddLowerF).toVar()
  const off0x = mix(float(1).sub(evenUpperF), oddFlip, oddF).toVar()
  const off0y = mix(evenUpperF, oddFlip, oddF).toVar()
  const off2x = float(1).sub(oddF).toVar()
  const h0 = sampleGrid(rel.x.add(off0x), rel.y.add(off0y))
  const h1 = sampleGrid(rel.x.add(oddF), rel.y)
  const h2 = sampleGrid(rel.x.add(off2x), rel.y.add(1))
  const w0 = mix(abs(u.sub(v)), abs(float(1).sub(u).sub(v)), oddF).toVar()
  const w1 = mix(mix(float(1).sub(u), float(1).sub(v), evenUpperF), mix(float(1).sub(v), u, oddLowerF), oddF).toVar()
  const w2 = float(1).sub(w0).sub(w1)
  return h0.mul(w0).add(h1.mul(w1)).add(h2.mul(w2))
}

/**
 * Where this pixel's sight line crosses the near plane, in world space. From the fragment's own
 * view-space position (bent by the planet's curve as drawn), so it is the ray the pixel shows.
 */
export function nearPlanePoint(): N {
  const v = positionView
  const atNear = v.xyz.mul(cameraNear.div(v.z.negate().max(1e-5)))
  return cameraWorldMatrix.mul(vec4(atNear, 1)).xyz
}

/**
 * Height of world point `p` above the surface the lens is at, metres: the fitted plane of a lake,
 * river or lava while one is on (a few multiply-adds), else the drawn sea.
 */
const makeHeightAbove = (withCapture: boolean) => Fn(([p]: [N]) => {
  const h = float(0).toVar()
  const plane = () => { h.assign(p.y.sub(planeAt.z.add(planeSlope.x.mul(p.x.sub(planeAt.x))).add(planeSlope.y.mul(p.z.sub(planeAt.y))))) }
  const sea = () => { h.assign(p.y.sub(drawnSeaHeight(vec2(p.x, p.z)))) }
  // The #563 capture trial compiles in on the desktop profile only (lensCaptureCompiled).
  if (withCapture && lensCaptureCompiled()) {
    If(captureFrame.w.greaterThan(0.5), () => {
      h.assign(capturedHeightAbove(p))
    }).ElseIf(planeOn.greaterThan(0.5), plane).Else(sea)
  } else {
    If(planeOn.greaterThan(0.5), plane).Else(sea)
  }
  return h
})
const heightAbove = makeHeightAbove(true)
/** The same without the capture branch: lava's own surface materials (they never read water at the lens). */
const heightAboveNoCapture = makeHeightAbove(false)

/**
 * Height of this pixel's near-plane point above the surface at the lens, metres: negative where
 * the lens looks out from under it. Only meaningful while lensNearSea is 1.
 */
export function heightAtLens(): N {
  return heightAbove(nearPlanePoint().toVar())
}

/**
 * Per-pixel medium at near-plane point `p`: 0 air, 1 liquid, feathered across `1 / (2 * invFeather2)`
 * metres either side, guarded by `[bandMin, bandMax]` so sky and deep fragments skip the height.
 */
const makeUnderAt = (above: typeof heightAbove) => Fn(([p, invFeather2]: [N, N]) => {
  const under = float(0).toVar()
  If(p.y.lessThan(bandMin), () => {
    under.assign(1)
  }).Else(() => {
    If(p.y.lessThan(bandMax), () => {
      under.assign(float(1).sub(smoothstep(0, 1, above(p).mul(invFeather2).add(0.5))))
    })
  })
  return under
})
const underAt = makeUnderAt(heightAbove)
const underAtNoCapture = makeUnderAt(heightAboveNoCapture)

/**
 * Single-evaluation cached near-plane medium mask (0 air, 1 liquid, feathered across FEATHER_PX),
 * guarded by `lensNearSea > 0.5`. Anchoring this var once at top-level lets water opacity, fog,
 * water fog, and refraction share one 9x9 clipmap lookup instead of re-emitting it in each branch.
 */
export const seaUnderAtLensVar = Fn(() => {
  const out = float(0).toVar()
  If(lensNearSea.greaterThan(0.5), () => {
    out.assign(underAt(nearPlanePoint().toVar(), lensInvFeather2))
  })
  return out
})().toVar()
/** seaUnderAtLensVar without the capture trial's branch, for lava's own surface materials. */
const seaUnderAtLensNoCaptureVar = Fn(() => {
  const out = float(0).toVar()
  If(lensNearSea.greaterThan(0.5), () => {
    out.assign(underAtNoCapture(nearPlanePoint().toVar(), lensInvFeather2))
  })
  return out
})().toVar()

/**
 * Plane-only near-plane medium mask for waterless worlds (such as Volcanic lava lakes/pools/rivers):
 * omits the 9x9 drawn-sea clipmap gridPacked uniform array and barycentric lookup from all ~48 lit
 * shaders while keeping exact per-pixel waterline splitting on fitted liquid planes.
 */
export const planeUnderAtLensVar = Fn(() => {
  const out = float(0).toVar()
  If(lensNearSea.greaterThan(0.5), () => {
    const p = nearPlanePoint().toVar()
    If(p.y.lessThan(bandMin), () => {
      out.assign(1)
    }).Else(() => {
      If(p.y.lessThan(bandMax), () => {
        const h = p.y.sub(planeAt.z.add(planeSlope.x.mul(p.x.sub(planeAt.x))).add(planeSlope.y.mul(p.z.sub(planeAt.y))))
        out.assign(float(1).sub(smoothstep(0, 1, h.mul(lensInvFeather2).add(0.5))))
      })
    })
  })
  return out
})().toVar()

/**
 * Signed distance of this pixel from the waterline on the lens, in pixels at REFERENCE_HEIGHT:
 * positive on the air side. FAR_PX away from a surface and outside `[bandMin, bandMax]`, where
 * `drawnSeaHeight` is skipped. For the sheet on the lens (a scene fragment).
 */
export function lensSurfacePx(): N {
  return Fn(() => {
    const px = float(FAR_PX).toVar()
    If(lensNearSea.greaterThan(0.5), () => {
      const p = nearPlanePoint().toVar()
      If(p.y.greaterThanEqual(bandMin).and(p.y.lessThanEqual(bandMax)), () => {
        px.assign(heightAbove(p).mul(lensInvPixel))
      })
    })
    return px
  })()
}

/**
 * The same signed distance in a post pass at screen position `at` (the post quad's uv), from the
 * scene camera's inverse projection and world matrix, as screenMedium reads them.
 */
export function screenSurfacePx(at: N, projInv: N, camWorld: N): N {
  return Fn(() => {
    const px = float(FAR_PX).toVar()
    If(postNear.greaterThan(0.5), () => {
      const v = getViewPosition(at, float(0.5), projInv).toVar()
      const atNear = v.mul(postNearDistance.div(v.z.negate().max(1e-6)))
      const p = camWorld.mul(vec4(atNear, 1)).xyz.toVar()
      If(p.y.greaterThanEqual(bandMin).and(p.y.lessThanEqual(bandMax)), () => {
        px.assign(heightAbove(p).mul(lensInvPixel))
      })
    })
    return px
  })()
}

/**
 * The film's profile across the line, for signed distance `px` (positive in air) and width
 * `width`, both in pixels, with no step anywhere. `shade` is the film itself. It is whole across
 * the feather (FEATHER_PX above the line), then eases to nothing over one width up the glass: the
 * feather is where the computed line and the drawn sea may disagree, and there the sea's underside
 * was drawn a hair from the lens in Snell's window, sky colour in slabs along the line. The film
 * is what a lens has there instead. On the water side it thins from the line to nothing over
 * FILM_UNDER widths: the liquid's colour over the liquid, a soft shade under the line and not a
 * flat stripe (held whole there, it read as a painted band by day). `sheen` is the faint lit lip
 * where the film's edge curls up the glass, 0 below it and beyond it.
 */
export const FILM_UNDER = 2.5
export function meniscusProfile(px: N, width: N): { shade: N; sheen: N } {
  // Guard divide and 4 smoothsteps to the narrow meniscus band [-FILM_UNDER*w, FEATHER_PX+w]
  // so ~90% of the full-screen waterline pass (FAR_PX / far-from-line pixels) skips them.
  const res = Fn(([p, w]: [N, N]) => {
    const out = vec2(0, 0).toVar()
    const safeW = w.max(1e-3).toVar()
    If(p.greaterThan(safeW.mul(-FILM_UNDER)).and(p.lessThan(safeW.add(FEATHER_PX))), () => {
      const invW = float(1).div(safeW).toVar()
      If(p.greaterThan(0), () => {
        const over = p.sub(FEATHER_PX).mul(invW).toVar()
        If(over.greaterThan(0), () => {
          out.x.assign(invHermite(over, 1, 1))
        }).Else(() => {
          out.x.assign(1)
        })
        // Sheen rises [0.05, 0.3] and falls [0.3, 0.95] without overlapping; skip inside feather (over <= 0.05).
        If(over.greaterThan(0.05).and(over.lessThan(0.95)), () => {
          If(over.lessThan(0.3), () => { out.y.assign(hermite(over, 0.05, 4)) })
            .Else(() => { out.y.assign(invHermite(over, 0.95, 1 / 0.65)) })
        })
      }).Else(() => {
        out.x.assign(invHermite(p.negate().mul(invW), FILM_UNDER, 1 / FILM_UNDER))
      })
    })
    return out
  })(px, width).toVar()
  return { shade: res.x, sheen: res.y }
}

/**
 * The medium this pixel is seen from: `wholeLens` (the lens-wide 0..1 blend, as before) away from
 * a liquid's surface, and per pixel while the lens is near it: 1 below the surface at the near
 * plane (water.splitBelowLine), 0 above, feathered across FEATHER_PX. A `floor` given (the binary
 * users: the water surface's underside and haze) means water only: over lava they keep `wholeLens`.
 */
export function mediumHere(wholeLens: N, floor?: number, includeWater = true, allowCapture = true): N {
  const least = floor === undefined ? belowLine : float(floor)
  const w = float(wholeLens)
  const nearF = floor === undefined ? lensNearSea : lensNearSea.mul(lensWater)
  const under = includeWater ? (allowCapture ? seaUnderAtLensVar : seaUnderAtLensNoCaptureVar) : planeUnderAtLensVar
  return mix(w, under.mul(max(w, least)), nearF)
}

/**
 * The same medium in a post pass at screen position `at` (the post quad's uv, top-left origin),
 * from the scene camera's inverse projection and world matrix (three's camera nodes describe the
 * quad's camera there): `wholeLens` (the lens-wide blend), or per pixel while the lens is at a
 * surface. Any liquid: clouds, sun rays and flare stop at lava's surface too.
 */
export function screenMedium(at: N, projInv: N, camWorld: N, wholeLens: N = lensBlend): N {
  return Fn(() => {
    const out = float(wholeLens).toVar()
    If(postNear.greaterThan(0.5), () => {
      // Any finite depth gives a point on the pixel's ray; scale it back to the near plane.
      const v = getViewPosition(at, float(0.5), projInv).toVar()
      const atNear = v.mul(postNearDistance.div(v.z.negate().max(1e-6)))
      const p = camWorld.mul(vec4(atNear, 1)).xyz.toVar()
      out.assign(underAt(p, lensInvFeather2).mul(max(float(wholeLens), belowLine)))
    })
    return out
  })()
}

/**
 * Shared post-pass evaluator for both `screenMedium` and `screenSurfacePx` at screen UV `at`.
 * Returns `vec2(under, surfacePx)` guarded by `postNear > 0.5`; call once at top-level of a
 * post-pass `Fn` and pass the `.toVar()` result into `postWaterMedium(state, wholeLens)` and
 * `state.y` so all stages share one near-plane ray and `heightAbove` lookup.
 */
export function evalPostWaterSurface(at: N, projInv: N, camWorld: N): N {
  return Fn(() => {
    const out = vec2(0, FAR_PX).toVar()
    If(postNear.greaterThan(0.5), () => {
      const v = getViewPosition(at, float(0.5), projInv).toVar()
      const atNear = v.mul(postNearDistance.div(v.z.negate().max(1e-6)))
      const p = camWorld.mul(vec4(atNear, 1)).xyz.toVar()
      If(p.y.lessThan(bandMin), () => {
        out.x.assign(1)
      }).Else(() => {
        If(p.y.lessThan(bandMax), () => {
          const h = heightAbove(p).toVar()
          out.x.assign(float(1).sub(smoothstep(0, 1, h.mul(lensInvFeather2).add(0.5))))
          out.y.assign(h.mul(lensInvPixel))
        })
      })
    })
    return out
  })()
}

export function postWaterMedium(state: N, wholeLens: N = lensBlend): N {
  return select(postNear.greaterThan(0.5), state.x.mul(max(float(wholeLens), belowLine)), float(wholeLens))
}
