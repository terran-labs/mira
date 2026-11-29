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
 * Only while the lens is within LENS_BAND of a water sea (lakes and rivers keep the lens-wide
 * switch); elsewhere a uniform branch skips the work.
 */
import * as THREE from 'three/webgpu'
import { abs, cameraNear, cameraProjectionMatrix, cameraWorldMatrix, float, floor, Fn, If, max, mix, mod, positionView, renderGroup, select, smoothstep, uniform, uniformArray, vec2, vec4 } from 'three/tsl'
import { SEA_COMPONENTS, waterTime } from './seaWaves'
import { waterDetail, waterWaveVisual } from './params'
import { cpuDetailHeight, seaDetailSnapshot } from './seaDetail'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Metres from the sea's surface within which the lens's medium is decided per pixel. */
export const LENS_BAND = 1.2
/**
 * Least underwater look on the water side of the line while the lens is at the surface: about what
 * the lens-wide blend and the old waterline tint gave just under the surface, a light clear teal.
 * The binary users (the sea's underside and haze) pass 1.
 */
const BELOW_LINE = 0.2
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
  const path = positionView.length().sub(cameraNear).max(0)
  const byPath = float(1).sub(path.div(UNDERSIDE_REACH).negate().exp())
  return mix(byPath, float(1), lensBlend)
}
/**
 * The waterline in pixels at an 800 px tall view, scaled with the view's height. The meniscus is a
 * thin crisp line on the computed curve; the medium is feathered across FEATHER_PX either side of
 * it. The computed curve and the edge the mesh draws agree to a few millimetres at the lens, which
 * is several pixels there (a pixel is a fraction of a millimetre of the near plane): feathered, that
 * reads as the soft wet film a real lens has at the waterline, never as a hard sliver of the wrong
 * medium. tools/waterline-agreement.mjs takes its bound from FEATHER_PX.
 */
export const MENISCUS_PX = 1.2
export const FEATHER_PX = 12
/** Pixels of the view's height the widths above are given for. */
export const REFERENCE_HEIGHT = 800

/** Size of the CPU-baked clipmap vertex patch centred on the lens cell (9x9 covers every near plane). */
const PATCH_N = 9
const PATCH_HALF = 4
const PATCH_SLOTS = Math.ceil((PATCH_N * PATCH_N) / 4)

const baseCell = uniform(1).setGroup(renderGroup)
/** The game's own camera: only its frames decide the medium per pixel (not reflection captures). */
let lensCamera: THREE.Camera | null = null
let near = 0

const seaState = {
  level: 0,
  shoal: 0,
  cell: 1,
  near: false,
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
let bakedDetailKey = ''

/**
 * Bake the 9x9 clipmap vertex heights around the game camera once per render frame using exact
 * `waterTime()`, current wind detail state, and `frame.camera.position`, and compute the exact
 * near-plane Y interval `[bandMinVal, bandMaxVal]` so sky and deep-water fragments skip height eval.
 */
function syncPatch(frame: { frameId?: number; time?: number; camera?: THREE.Camera | null }): void {
  if (frame.camera !== lensCamera || !seaState.near) return
  const t = waterTime()
  const snap = seaDetailSnapshot(t)
  const detailKey = `${waterDetail.value ? 1 : 0}|${waterWaveVisual.value}|${snap.windCos}|${snap.windSin}|${snap.chopStrength}|${snap.patchDepth}|${snap.seedOx}|${snap.driftDelta}|${snap.phases[0]}|${snap.gustPhaseA}|${snap.noiseT}`
  const fid = frame.frameId ?? -1
  const cam = frame.camera as THREE.PerspectiveCamera
  const camX = cam.position.x
  const camZ = cam.position.z
  const nearDist = Math.max(1e-4, cam.near ?? 0.5)
  if (fid === bakedFrame && t === bakedTime && detailKey === bakedDetailKey && cam === bakedCam && seaState.rev === bakedRev
    && camX === bakedCamX && camZ === bakedCamZ && nearDist === bakedNear) return
  bakedFrame = fid
  bakedTime = t
  bakedDetailKey = detailKey
  bakedCam = cam
  bakedRev = seaState.rev
  bakedCamX = camX
  bakedCamZ = camZ
  bakedNear = nearDist

  const cell = Math.max(1e-4, seaState.cell)
  const ox = Math.floor(camX / cell) - PATCH_HALF
  const oz = Math.floor(camZ / cell) - PATCH_HALF
  gridOriginVal.set(ox, oz)

  const tanHalf = Math.tan(((cam.fov ?? 60) * Math.PI) / 360)
  const aspect = cam.aspect || 1
  const r = nearDist * Math.hypot(1, tanHalf, tanHalf * aspect)
  const bMinX = Math.max(0, Math.floor((camX - r) / cell) - ox)
  const bMaxX = Math.min(PATCH_N - 1, Math.ceil((camX + r) / cell) - ox)
  const bMinZ = Math.max(0, Math.floor((camZ - r) / cell) - oz)
  const bMaxZ = Math.min(PATCH_N - 1, Math.ceil((camZ + r) / cell) - oz)

  let minH = Infinity
  let maxH = -Infinity
  const { level: seaLvl, shoal: shoalVal, compKx, compKz, compPhase, compAmp } = seaState
  for (let gz = 0; gz < PATCH_N; gz++) {
    const vz = (oz + gz) * cell
    const inZ = gz >= bMinZ && gz <= bMaxZ
    for (let gx = 0; gx < PATCH_N; gx++) {
      const vx = (ox + gx) * cell
      let sum = 0
      if (shoalVal !== 0) {
        for (let i = 0; i < SEA_COMPONENTS; i++) {
          const a = compAmp[i]
          if (a !== 0) sum += a * Math.sin(compKx[i] * vx + compKz[i] * vz + compPhase[i])
        }
      }
      const h = seaLvl + sum * shoalVal + cpuDetailHeight(vx, vz, camX, camZ, cell, t)
      const idx = gz * PATCH_N + gx
      const slot = packedVecs[idx >> 2]
      const lane = idx & 3
      if (lane === 0) slot.x = h
      else if (lane === 1) slot.y = h
      else if (lane === 2) slot.z = h
      else slot.w = h
      if (inZ && gx >= bMinX && gx <= bMaxX) {
        if (h < minH) minH = h
        if (h > maxH) maxH = h
      }
    }
  }
  if (!Number.isFinite(minH)) {
    minH = seaLvl - 2
    maxH = seaLvl + 2
  }
  const pad = 2 * nearDist * tanHalf * (FEATHER_PX / REFERENCE_HEIGHT) + 0.02
  bandMinVal = minH - pad
  bandMaxVal = maxH + pad
}

const gridPacked = uniformArray(packedVecs, 'vec4').setGroup(renderGroup).onRenderUpdate((frame) => { syncPatch(frame) })
const gridOrigin = uniform(gridOriginVal).setGroup(renderGroup).onRenderUpdate((frame) => { syncPatch(frame); return gridOriginVal })
/** Conservative world-Y interval of the drawn surface across the near plane, for fast fragment early-out. */
const bandMin = uniform(-1e9).setGroup(renderGroup).onRenderUpdate((frame) => { syncPatch(frame); return bandMinVal })
const bandMax = uniform(1e9).setGroup(renderGroup).onRenderUpdate((frame) => { syncPatch(frame); return bandMaxVal })
/** 1 while the lens is near a water sea and the per-pixel medium applies, for the game camera only. */
export const lensNearSea = uniform(0).setGroup(renderGroup).onRenderUpdate((frame) => {
  syncPatch(frame)
  return frame.camera === lensCamera ? near : 0
})
/** The camera whose frames the per-pixel medium applies to. */
export function setLensCamera(camera: THREE.Camera | null): void { lensCamera = camera }
/** True while the per-pixel medium is on for the game camera (for the CPU side). */
export const lensNearSeaNow = (): boolean => near > 0

export interface DrawnSeaFrame {
  /** Sea level, metres. */
  level: number
  /** The sea's waves now (liquidWaves for the sea body), as the sea material receives them. */
  components: readonly { kx: number; kz: number; amplitude: number; phase: number }[]
  /** Share of the waves at the lens (surface.ts shoal, for the water depth under the camera). */
  shoal: number
  /** The clipmap's finest cell, metres (CLIPMAP_LAYOUTS[level].base). */
  cell: number
  /** The lens is within LENS_BAND of a water sea's surface. */
  near: boolean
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

/** Per frame, after the sea material's update: the same numbers it drew with. */
export function updateDrawnSea(f: DrawnSeaFrame): void {
  seaState.level = f.level
  seaState.shoal = f.shoal
  seaState.cell = f.cell
  seaState.near = f.near
  if (f.camX != null) seaState.camX = f.camX
  if (f.camZ != null) seaState.camZ = f.camZ
  baseCell.value = f.cell
  near = f.near ? 1 : 0
  for (let i = 0; i < SEA_COMPONENTS; i++) {
    const c = f.components[i]
    if (!c) { seaState.compAmp[i] = 0; continue }
    // The vertex stage keeps a component with smoothstep(3 cells, 5 cells, its length).
    const length = (Math.PI * 2) / Math.max(1e-4, Math.hypot(c.kx, c.kz))
    const u = Math.min(1, Math.max(0, (length - 3 * f.cell) / (2 * f.cell)))
    seaState.compKx[i] = c.kx
    seaState.compKz[i] = c.kz
    seaState.compPhase[i] = c.phase
    seaState.compAmp[i] = c.amplitude * u * u * (3 - 2 * u)
  }
  seaState.rev++
}

/** Read a clipmap vertex height from the CPU-baked 9x9 patch at relative integer coords `(gx, gz)`. */
function sampleGrid(gx: N, gz: N): N {
  const cx = gx.clamp(0, PATCH_N - 1)
  const cz = gz.clamp(0, PATCH_N - 1)
  const idx = cz.mul(PATCH_N).add(cx)
  const slotF = floor(idx.add(0.5).mul(0.25))
  const slot = slotF.toInt()
  const lane = idx.sub(slotF.mul(4))
  const v = gridPacked.element(slot) as N
  return select(lane.lessThan(1.5), select(lane.lessThan(0.5), v.x, v.y), select(lane.lessThan(2.5), v.z, v.w))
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
  const g = xz.div(baseCell)
  const i: N = floor(g)
  const f: N = g.sub(i)
  const u = f.x, v = f.y
  const rel = i.sub(gridOrigin)
  // Odd cells: diagonal (1, 0) to (0, 1). Even cells: diagonal (0, 0) to (1, 1).
  const odd = mod(i.x.add(i.y), 2).abs().greaterThan(0.5)
  const oddLower = u.add(v).lessThan(1)
  const evenUpper = v.greaterThan(u)
  const off0 = select(odd, select(oddLower, vec2(0, 0), vec2(1, 1)), select(evenUpper, vec2(0, 1), vec2(1, 0)))
  const off1 = select(odd, vec2(1, 0), vec2(0, 0))
  const off2 = select(odd, vec2(0, 1), vec2(1, 1))
  const h0 = sampleGrid(rel.x.add(off0.x), rel.y.add(off0.y))
  const h1 = sampleGrid(rel.x.add(off1.x), rel.y.add(off1.y))
  const h2 = sampleGrid(rel.x.add(off2.x), rel.y.add(off2.y))
  const w0 = select(odd, abs(float(1).sub(u).sub(v)), abs(u.sub(v)))
  const w1 = select(odd, select(oddLower, u, float(1).sub(v)), select(evenUpper, float(1).sub(v), float(1).sub(u)))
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
 * Height of this pixel's near-plane point above the drawn sea, metres: negative where the lens
 * looks out from under the water. Only meaningful while lensNearSea is 1.
 */
export function heightAtLens(): N {
  const p = nearPlanePoint()
  return p.y.sub(drawnSeaHeight(p.xz))
}

/**
 * Shared per-pixel sea mask (0 air, 1 water, feathered across FEATHER_PX). Evaluated once per
 * fragment via Fn and guarded by both `lensNearSea` and `[bandMin, bandMax]` so sky and deep
 * water fragments skip `drawnSeaHeight`. Strictly ascending smoothstep avoids WGSL/GLSL UB.
 */
const seaUnderAtLens = Fn(() => {
  const under = float(0).toVar()
  If(lensNearSea.greaterThan(0.5), () => {
    const p = nearPlanePoint()
    If(p.y.lessThan(bandMin), () => {
      under.assign(1)
    }).Else(() => {
      If(p.y.lessThan(bandMax), () => {
        const h = p.y.sub(drawnSeaHeight(p.xz))
        const feather = nearPixelHeight(FEATHER_PX).max(1e-6)
        under.assign(float(1).sub(smoothstep(feather.negate(), feather, h)))
      })
    })
  })
  return under
})()

/**
 * Crisp meniscus weight on the waterline curve (width `px` at REFERENCE_HEIGHT), skipping
 * `drawnSeaHeight` outside `[bandMin, bandMax]`.
 */
export function seaMeniscus(px: number = MENISCUS_PX): N {
  return Fn(() => {
    const line = float(0).toVar()
    If(lensNearSea.greaterThan(0.5), () => {
      const p = nearPlanePoint()
      If(p.y.greaterThanEqual(bandMin).and(p.y.lessThanEqual(bandMax)), () => {
        const h = p.y.sub(drawnSeaHeight(p.xz))
        const width = nearPixelHeight(px).max(1e-6)
        line.assign(float(1).sub(smoothstep(float(0), width, abs(h))))
      })
    })
    return line
  })()
}

/**
 * The medium this pixel is seen from: `wholeLens` (the lens-wide 0..1 blend, as before) away from
 * the sea's surface, and per pixel while the lens is near it: 1 below the drawn surface at the near
 * plane, 0 above, feathered across FEATHER_PX.
 */
export function mediumHere(wholeLens: N, floor: number = BELOW_LINE): N {
  return select(lensNearSea.greaterThan(0.5), seaUnderAtLens.mul(max(float(wholeLens), float(floor))), float(wholeLens))
}
