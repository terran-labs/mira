/**
 * Plants blended into the ground (issue #330, beta preview `terrain.vegBlend`).
 *
 * What made ground cover look stuck on, and what this file gives the cover and seabed
 * materials to put it right. Everything here is switched by uniforms, so turning the preview
 * on or off, or moving one of its sliders, never builds a shader.
 *
 *  - A root is the ground. At its foot a plant is exactly the terrain's colour and roughness
 *    there, read at each root vertex's own place, so a wide tuft follows a change in the
 *    ground across its width. The plant's own colour comes in up the stem along an eased
 *    curve worked out per pixel (`rootMix`), not along the straight line between two vertices.
 *  - Shade sits just above the root, not on it (`clumpShade`), and only in growth dense
 *    enough to shade itself: a lone blade on bright sand has none.
 *  - Every vertex is seated on the slope under it and sunk a little (`seatDrop`), so the
 *    outer blades of a wide plant never hover on a steep hillside.
 *  - A plant standing alone leaves a soft round shade on the ground at its foot (`PuddleField`):
 *    a small map of the ground round the camera that the terrain's own material darkens itself
 *    with. No shadow map is involved, and nothing is drawn over the ground.
 *  - A trunk is rooted the same way (`rootInGround`, #1067): bark, root flares and the bases of large
 *    plants are the ground at the foot and climb into their own colour by the ramp the seabed's roots
 *    use (`bedShare`). A blade's `rootMix` is a thin band on purpose; on a trunk that band is a line.
 *  - Tips let light through (`PlantLighting`): a blade is lit with the ground's normal so it
 *    is as dark as its slope, which left grass black under a low sun or a headlight that a
 *    standing blade would catch. Tips take a wrapped share of each light, and glow warm when
 *    the light is behind them.
 *
 * The numbers a shader uses are mirrored by plain functions so tests can hold them.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, cameraViewMatrix, cameraWorldMatrix, diffuseColor, float, isolate, materialEnvIntensity, materialRoughness, metalness, mix, modelWorldMatrix, normalView, normalWorld, pmremTexture, positionGeometry, positionLocal, positionView, positionViewDirection, positionWorld, property, renderGroup, roughness, select, smoothstep, specularColor, specularColorBlended, specularF90, texture, uniform, varyingProperty, vec2, vec3, vec4, wgslFn,
} from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { vegBacklight, vegBlend, vegContactShade, vegFootHeight, vegFootPhoto, vegRootBlend, vegSeat } from '../../../shared/previewParams'
import { dimGainHere, dimMinimumLight, dimReflectance } from '../sky/dimLightNodes'
import { outdoorMinimum } from './alpineCliffs/surface'
import { nightIblLevelU, skyAccessLight } from './caves/skyAccessNodes'
import { FootColour, type FootGround } from './footColour'
import { flatPhotograph } from './pbrLayeredGround'
import { PACK_ROLE_COVER, type TerrainPbrPackId } from './pbrTerrainPackRegistry'
import { terrainPbrPackReady } from './pbrTerrainPacks'
import { shadeAt } from './seamShift'
import type { FootLayers } from './material'
import { withPoolHeadlight } from '../../vehicles/effects/poolLight'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const hermite = (x: N, e0: number, invSpan: number): THREE.Node<'float'> => {
  const scaled = e0 === 0 ? x.mul(invSpan) : x.sub(e0).mul(invSpan)
  const t = scaled.clamp(0, 1).toVar()
  return t.mul(t).mul(float(3).sub(t.mul(2)))
}
const invHermite = (x: N, e1: N, invSpan: N): THREE.Node<'float'> => {
  const t: N = float(e1).sub(x).mul(invSpan).clamp(0, 1).toVar()
  return t.mul(t).mul(float(3).sub(t.mul(2)))
}

/**
 * How quickly a plant's own colour comes in above the root, with `terrain.vegRootBlend` at 1:
 * the power in `rootMix`. At 3 a blade has half its colour an eighth of the way up its root
 * fade. Lower (a longer reach) and thin blades on plain sand seem to fade out, not to root.
 */
export const ROOT_SHARPNESS = 3
/** Shade above the root in the densest growth, as a share of the light, at `terrain.vegContactShade` 1. */
export const CLUMP_SHADE = 0.42
/** The shade is nothing at the root, deepest this high (metres), and gone by `CLUMP_SHADE_TOP`. */
export const CLUMP_SHADE_AT = 0.05
export const CLUMP_SHADE_TOP = 0.3
/** The ground at the foot of a lone plant loses this share of its light at the centre, at contact shade 1. */
export const PUDDLE_DEPTH = 0.32
/** How far a tip's light wraps past the ground's horizon (1 would light a blade facing straight away). */
export const TIP_WRAP = 0.6

const clamp01 = (x: number) => (Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0)
const ease = (a: number, b: number, x: number) => {
  const span = b - a
  if (!(span > 0) || !Number.isFinite(span)) return x < a ? 0 : 1
  const t = clamp01((x - a) / span)
  return t * t * (3 - 2 * t)
}

/** The power in `rootMix` for a `terrain.vegRootBlend` value: a longer reach is a gentler curve. */
export function rootPower(reach: number): number { return ROOT_SHARPNESS / Math.max(0.1, Number.isFinite(reach) ? reach : 1) }

/**
 * How much of the plant's own colour a pixel shows: 0 is the ground's. `own` is the shape's
 * fade (0 at the root, see Builder in flora.ts) as interpolated to the pixel. Exactly the
 * ground at the root and the shape's own value where that is 1; in between the plant's colour
 * arrives early, so the ground's is a thin band at the foot and not half the stem.
 */
export function rootMix(own: number, reach = 1): number { return 1 - Math.pow(1 - clamp01(own), rootPower(reach)) }

/**
 * The light kept `height` metres up a plant in growth of `density` 0..1. Exactly 1 at the
 * root, whatever the density: the seam the shipped cover had came from shading the root itself.
 */
export function clumpShade(height: number, density: number, strength = 1): number {
  const bump = ease(0, CLUMP_SHADE_AT, height) * (1 - ease(CLUMP_SHADE_AT, CLUMP_SHADE_TOP, height))
  return 1 - Math.min(0.9, CLUMP_SHADE * strength * clamp01(density)) * bump
}

/**
 * How far a vertex is moved up (negative: down) to sit on the ground under it: the ground is
 * the plane through the plant's foot with normal (nx, ny, nz), the vertex is (offX, offZ) from
 * the foot, and everything is sunk `sink` metres. Moving every vertex by its own place shears
 * the whole plant onto the slope, so stems stay upright and nothing comes apart.
 */
export function seatDrop(offX: number, offZ: number, nx: number, ny: number, nz: number, sink: number): number {
  if (!Number.isFinite(offX + offZ + nx + ny + nz + sink)) return 0
  return -(offX * nx + offZ * nz) / Math.max(0.5, ny) - sink
}

/** The radius in metres of the shade a plant of `scale` leaves on the ground. */
export function puddleRadius(scale: number): number { return 0.14 + 0.3 * Math.min(1.5, Math.max(0, scale)) }

/** The shade's shape: 1 at the foot, 0 at `radius`, soft at both ends. */
export function puddleFalloff(r: number, radius: number): number {
  const k = 1 - ease(0, radius, r)
  return k * k
}

// ---------------------------------------------------------------------------------------
// Uniforms: one set for the cover, the seabed and the terrain
// ---------------------------------------------------------------------------------------

/** x: 1 while the preview is on, y: root power (`rootPower`), z: contact shade, w: light through tips (0 while off). */
export const blendU = uniform(new THREE.Vector4(0, ROOT_SHARPNESS, 1, 0))
/** x: 1 while the preview is on (seat on the slope), y: metres sunk (0 while off). */
export const seatU = uniform(new THREE.Vector2(0, 0))

let lastVegOn = -1
let lastVegRoot = NaN
let lastVegContact = NaN
let lastVegBack = NaN
let lastVegSeat = NaN

/** Take up the settings. Called every frame by whatever draws plants; cheap enough to call twice. */
export function syncVegBlend(): boolean {
  const on = vegBlend.value > 0
  const onNum = on ? 1 : 0
  const rootVal = vegRootBlend.value
  const contactVal = on ? vegContactShade.value : 0
  const backVal = on ? vegBacklight.value : 0
  const seatVal = on ? vegSeat.value : 0
  if (onNum !== lastVegOn || rootVal !== lastVegRoot || contactVal !== lastVegContact || backVal !== lastVegBack || seatVal !== lastVegSeat) {
    lastVegOn = onNum
    lastVegRoot = rootVal
    lastVegContact = contactVal
    lastVegBack = backVal
    lastVegSeat = seatVal
    blendU.value.set(onNum, rootPower(rootVal), contactVal, backVal)
    seatU.value.set(onNum, seatVal * 0.01)
  }
  return on
}

const rootMixF16 = wgslFn(`
fn rootMixF16(own : f32, power : f32) -> f32 {
  let u = 1.0h - clamp(f16(own), 0.0h, 1.0h);
  if (u <= 0.001h) { return 1.0; }
  if (abs(power - ${ROOT_SHARPNESS.toFixed(1)}) < 0.001) {
    return f32(1.0h - u * u * u);
  }
  return 1.0 - pow(f32(u), power);
}
`)

const rootMixFn = Fn(([own]: [N]) => {
  const out = float(1).toVar()
  const u = float(1).sub(own.clamp()).toVar()
  // Upper blade pixels have own === 1 (u === 0); skip pow() (exp2/log2) there.
  If(u.greaterThan(0.001), () => {
    // Uniform-specialize default ROOT_SHARPNESS (3) to avoid pow() (exp2/log2) on every root pixel.
    If(blendU.y.sub(ROOT_SHARPNESS).abs().lessThan(0.001), () => {
      out.assign(float(1).sub(u.mul(u).mul(u)))
    }).Else(() => {
      out.assign(float(1).sub(u.pow(blendU.y)))
    })
  })
  return out
})

/** `rootMix` in a shader. */
export const rootMixNode = (own: N): N => Fn((_: unknown[], builder: N) => {
  if (useShaderF16(builder)) {
    enableF16(builder)
    return rootMixF16({ own, power: blendU.y })
  }
  return rootMixFn(own)
})()

const clumpShadeF16 = wgslFn(`
fn clumpShadeF16(height : f32, density : f32, contactStrength : f32) -> f32 {
  if (height <= 0.0001 || height >= ${CLUMP_SHADE_TOP.toFixed(4)} || density <= 0.001 || contactStrength <= 0.001) {
    return 1.0;
  }
  let h = f16(height);
  var bump : f16 = 0.0h;
  if (h < ${CLUMP_SHADE_AT.toFixed(4)}h) {
    let t = clamp(h * ${(1 / CLUMP_SHADE_AT).toFixed(4)}h, 0.0h, 1.0h);
    bump = t * t * (3.0h - t * 2.0h);
  } else {
    let t = clamp((${CLUMP_SHADE_TOP.toFixed(4)}h - h) * ${(1 / (CLUMP_SHADE_TOP - CLUMP_SHADE_AT)).toFixed(4)}h, 0.0h, 1.0h);
    bump = t * t * (3.0h - t * 2.0h);
  }
  return f32(1.0h - min(f16(density) * f16(contactStrength) * ${CLUMP_SHADE.toFixed(4)}h, 0.9h) * bump);
}
`)

const clumpShadeFn = Fn(([height, density]: [N, N]) => {
  const out = float(1).toVar()
  // Shade sits only above the root (height > 0) and below CLUMP_SHADE_TOP (0.3 m) in dense growth.
  If(height.greaterThan(0.0001).and(height.lessThan(CLUMP_SHADE_TOP)).and(density.greaterThan(0.001)).and(blendU.z.greaterThan(0.001)), () => {
    // Rise [0, CLUMP_SHADE_AT] and fall [CLUMP_SHADE_AT, CLUMP_SHADE_TOP] never overlap: evaluate only the active Hermite.
    const bump = float(0).toVar()
    If(height.lessThan(CLUMP_SHADE_AT), () => {
      bump.assign(hermite(height, 0, 1 / CLUMP_SHADE_AT))
    }).Else(() => {
      bump.assign(invHermite(height, CLUMP_SHADE_TOP, 1 / (CLUMP_SHADE_TOP - CLUMP_SHADE_AT)))
    })
    out.assign(float(1).sub(density.mul(blendU.z).mul(CLUMP_SHADE).min(0.9).mul(bump)))
  })
  return out
})

/** `clumpShade` in a shader: `density` already carries how near the camera the growth is. */
export const clumpShadeNode = (height: N, density: N): N => Fn((_: unknown[], builder: N) => {
  if (useShaderF16(builder)) {
    enableF16(builder)
    return clumpShadeF16({ height, density, contactStrength: blendU.z })
  }
  return clumpShadeFn(height, density)
})()

const seatDropFn = Fn(([offX, offZ, n]: [N, N, N]) => {
  const out = float(0).toVar()
  // Uniform guard skips slope dot product and division on 100% of grass/seabed vertices when vegBlend is off.
  If(seatU.x.greaterThan(0.5), () => {
    out.assign(offX.mul(n.x).add(offZ.mul(n.z)).div(n.y.max(0.5)).negate().sub(seatU.y))
  })
  return out
})

/** `seatDrop` in a shader, for a vertex `off` (x, z) from a foot whose ground normal is `n`. */
export const seatDropNode = (offX: N, offZ: N, n: N): N => seatDropFn(offX, offZ, n)

// ---------------------------------------------------------------------------------------
// The shade on the ground at the foot of a plant
// ---------------------------------------------------------------------------------------

/** Texels a side, and metres a texel: a 32 m square that repeats, of which the middle is in use. */
export const PUDDLE_N = 256
export const PUDDLE_CELL = 0.125
const INV_PUDDLE_CELL = 1 / PUDDLE_CELL
const PUDDLE_SPAN = PUDDLE_N * PUDDLE_CELL
const INV_PUDDLE_SPAN = 1 / PUDDLE_SPAN
const PUDDLE_MASK = PUDDLE_N - 1
/** Texels a side of the squares the map is sent to the GPU in, once it is on a WebGPU device (`upload`). */
const PUDDLE_TILE = 32
const PUDDLE_TILES = PUDDLE_N / PUDDLE_TILE
/** Plants within this many metres of the map's centre are drawn into it. */
export const PUDDLE_REACH = 14
const PUDDLE_REACH_SQ = PUDDLE_REACH * PUDDLE_REACH
/** The shade fades out between this distance from the centre and PUDDLE_REACH. */
const PUDDLE_FADE = 9.5
const PUDDLE_FADE_SQ = PUDDLE_FADE * PUDDLE_FADE
const PUDDLE_LUT_STEPS = 1024
const PUDDLE_FALLOFF_LUT = new Float32Array(PUDDLE_LUT_STEPS + 1)
for (let i = 0; i <= PUDDLE_LUT_STEPS; i++) {
  const t2 = i / PUDDLE_LUT_STEPS
  const k = 1 - t2 * (3 - 2 * Math.sqrt(t2))
  PUDDLE_FALLOFF_LUT[i] = k * k
}

/** x: how deep the shade is (0 while off, or while nothing has been drawn), yz: the map's centre in the world. */
// Shared render group, not the per-object default: the puddle map's centre moves with the camera
// and is read by every groundcover and terrain mesh, each of which re-uploaded its own copy per pass.
const puddleU = uniform(new THREE.Vector3(0, 1e9, 1e9)).setGroup(renderGroup)

/** What `PuddleField.upload` needs of a renderer's backend: three's WebGPU backend (others are skipped). */
interface PuddleBackend {
  isWebGPUBackend?: boolean
  device?: { queue: { writeTexture(dest: GPUTexelCopyTextureInfo, data: BufferSource, layout: GPUTexelCopyBufferLayout, size: GPUExtent3DDict): void } }
  has?(object: object): boolean
  get?(object: object): { texture?: GPUTexture }
}

/**
 * A map of the shade plants leave on the ground round the camera, one byte a texel. It is
 * indexed by world position and repeats, so nothing is shifted when the camera moves: the
 * plants near the new centre are drawn again, a few times a second at most. A pixel reads it
 * only within reach of the centre it was drawn for, so a stale map (a camera faster than the
 * redraw) shows nothing instead of another place's shade.
 */
export class PuddleField {
  readonly data = new Uint8Array(PUDDLE_N * PUDDLE_N)
  readonly texture = new THREE.DataTexture(this.data, PUDDLE_N, PUDDLE_N, THREE.RedFormat, THREE.UnsignedByteType)
  private cx = 1e9
  private cz = 1e9
  /** Whether the last pass drew anything, so an empty map is cleared and uploaded once, not every pass. */
  private drew = true
  /**
   * What the GPU holds, once `upload` writes the map itself (WebGPU, with the texture made). A pass
   * redraws the whole map, but driving changes about 2% of it (plants coming into reach and going
   * out of it): only the squares that differ from this copy are written, not the 64 KB map.
   */
  private readonly sent = new Uint8Array(PUDDLE_N * PUDDLE_N)
  private readonly drawnTiles = new Uint8Array(PUDDLE_TILES * PUDDLE_TILES)
  private readonly gpuTiles = new Uint8Array(PUDDLE_TILES * PUDDLE_TILES)
  private rowWrites = false
  /** A pass ended since the last `upload` (the squares to write are found then). */
  private unsent = false
  private readonly dirty = new Uint8Array(PUDDLE_TILES * PUDDLE_TILES)
  private readonly scratch: Uint8Array<ArrayBuffer> = new Uint8Array(PUDDLE_N * PUDDLE_N)
  private readonly data32 = new Uint32Array(this.data.buffer)
  private readonly sent32 = new Uint32Array(this.sent.buffer)
  private readonly scratch32 = new Uint32Array(this.scratch.buffer)
  private readonly dest = { texture: null as unknown as GPUTexture, origin: { x: 0, y: 0 } }
  private readonly layout = { offset: 0, bytesPerRow: PUDDLE_TILE }
  private readonly size = { width: PUDDLE_TILE, height: PUDDLE_TILE }
  private uploadQueue: { writeTexture(dest: GPUTexelCopyTextureInfo, data: BufferSource, layout: GPUTexelCopyBufferLayout, size: GPUExtent3DDict): void } | null = null
  private readonly boundWriteSquare = (tx: number, ty: number, across: number, down: number, packed: Uint8Array<ArrayBuffer>): void => {
    this.dest.origin.x = tx * PUDDLE_TILE
    this.dest.origin.y = ty * PUDDLE_TILE
    this.layout.bytesPerRow = across * PUDDLE_TILE
    this.size.width = across * PUDDLE_TILE
    this.size.height = down * PUDDLE_TILE
    this.uploadQueue!.writeTexture(this.dest, packed, this.layout, this.size)
  }

  constructor() {
    const t = this.texture
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.magFilter = t.minFilter = THREE.LinearFilter
    t.generateMipmaps = false
    t.needsUpdate = true
  }

  get centreX(): number { return this.cx }
  get centreZ(): number { return this.cz }

  /** Start a pass centred on (x, z). */
  begin(x: number, z: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return
    if (this.drew) {
      this.data.fill(0)
      this.drawnTiles.fill(0)
    }
    this.cx = x; this.cz = z
    this.pending = false
  }

  private pending = false

  /** Draw one plant's shade. `weight` 0..1 thins it (dense growth already shades its ground). */
  splat(x: number, z: number, scale: number, weight: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(weight) || !(weight > 0.02)) return
    const dx = x - this.cx, dz = z - this.cz
    if (dx * dx + dz * dz > PUDDLE_REACH_SQ) return
    this.drawPuddle(x, z, puddleRadius(scale), weight, 0, false)
  }

  /** Draw a seated footprint with a soft outer edge on the same camera-local map. */
  splatFootprint(x: number, z: number, radius: number, weight: number, core = 0): void {
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(radius) || !(radius > 0) || !Number.isFinite(weight) || !(weight > 0.02)) return
    const dx = x - this.cx, dz = z - this.cz
    const reach = PUDDLE_REACH + radius
    if (dx * dx + dz * dz >= reach * reach) return
    this.drawPuddle(x, z, radius, weight, core, true)
  }

  private drawPuddle(x: number, z: number, radius: number, weight: number, core: number, clip: boolean): void {
    if (!Number.isFinite(radius) || !(radius > 0)) return
    const data = this.data
    const safeCore = Number.isFinite(core) && core > 0 && core < radius - 1e-4 ? core : 0
    const radiusSq = radius * radius
    const coreSq = safeCore * safeCore
    const lutScale = PUDDLE_LUT_STEPS / (radiusSq - coreSq)
    const lutOffset = 0.5 - coreSq * lutScale
    const scale255 = 255 * Math.min(1, weight)
    let i0 = Math.floor((x - radius) * INV_PUDDLE_CELL), i1 = Math.floor((x + radius) * INV_PUDDLE_CELL)
    let j0 = Math.floor((z - radius) * INV_PUDDLE_CELL), j1 = Math.floor((z + radius) * INV_PUDDLE_CELL)
    // A large footprint near the edge must not wrap into the opposite side of this camera's map.
    if (clip) {
      const firstX = Math.round(this.cx * INV_PUDDLE_CELL) - PUDDLE_N / 2
      const firstZ = Math.round(this.cz * INV_PUDDLE_CELL) - PUDDLE_N / 2
      i0 = Math.max(i0, firstX); i1 = Math.min(i1, firstX + PUDDLE_N - 1)
      j0 = Math.max(j0, firstZ); j1 = Math.min(j1, firstZ + PUDDLE_N - 1)
    }
    const txStart = (i0 + 0.5) * PUDDLE_CELL - x
    let tz = (j0 + 0.5) * PUDDLE_CELL - z
    let wrote = false
    for (let j = j0; j <= j1; j++, tz += PUDDLE_CELL) {
      const tz2 = tz * tz
      if (tz2 >= radiusSq) continue
      const remSq = radiusSq - tz2
      const row = (j & PUDDLE_MASK) * PUDDLE_N
      let tx = txStart
      for (let i = i0; i <= i1; i++, tx += PUDDLE_CELL) {
        const tx2 = tx * tx
        if (tx2 >= remSq) continue
        const rawIdx = ((tx2 + tz2) * lutScale + lutOffset) | 0
        const index = rawIdx <= 0 ? 0 : rawIdx >= PUDDLE_LUT_STEPS ? PUDDLE_LUT_STEPS : rawIdx
        const v = (scale255 * PUDDLE_FALLOFF_LUT[index] + 0.5) | 0
        if (v <= 0) continue
        const at = row + (i & PUDDLE_MASK)
        // The deepest shade wins: two plants side by side do not blacken the ground between them.
        if (v > data[at]) { data[at] = v; wrote = true }
      }
    }
    if (wrote) {
      this.pending = true
      const dt = this.drawnTiles
      const tx0 = (i0 & PUDDLE_MASK) >> 5, tx1 = (i1 & PUDDLE_MASK) >> 5
      const ty0 = (j0 & PUDDLE_MASK) >> 5, ty1 = (j1 & PUDDLE_MASK) >> 5
      if (i1 - i0 < PUDDLE_TILE && j1 - j0 < PUDDLE_TILE) {
        dt[ty0 * PUDDLE_TILES + tx0] = 1
        if (tx1 !== tx0) dt[ty0 * PUDDLE_TILES + tx1] = 1
        if (ty1 !== ty0) {
          dt[ty1 * PUDDLE_TILES + tx0] = 1
          if (tx1 !== tx0) dt[ty1 * PUDDLE_TILES + tx1] = 1
        }
      } else {
        const tyEnd = Math.min(j1, j0 + PUDDLE_N - 1)
        const txEnd = Math.min(i1, i0 + PUDDLE_N - 1)
        for (let j = j0; j <= tyEnd; j += PUDDLE_TILE) {
          const tRow = ((j & PUDDLE_MASK) >> 5) * PUDDLE_TILES
          for (let i = i0; i <= txEnd; i += PUDDLE_TILE) dt[tRow + ((i & PUDDLE_MASK) >> 5)] = 1
          dt[tRow + tx1] = 1
        }
        const tRowLast = ty1 * PUDDLE_TILES
        for (let i = i0; i <= txEnd; i += PUDDLE_TILE) dt[tRowLast + ((i & PUDDLE_MASK) >> 5)] = 1
        dt[tRowLast + tx1] = 1
      }
    }
  }

  /** Finish the pass: upload if the map changed, and point the shaders at its centre. */
  end(): void {
    if (this.pending || this.drew) {
      // On WebGPU `upload` sends what changed at the next render; otherwise three sends the map.
      if (this.rowWrites) this.unsent = true
      else this.texture.needsUpdate = true
    }
    this.drew = this.pending
    puddleU.value.y = this.cx; puddleU.value.z = this.cz
  }

  /**
   * Hand each maximal 2D rectangle of changed squares to `write` (first square across, first
   * square down, squares across, squares down) with the texels packed tightly in `packed`
   * (`across * PUDDLE_TILE` bytes per row), and mark them as sent. Unchanged squares are skipped.
   */
  takeChangedSquares(write: (tileX: number, tileY: number, across: number, down: number, packed: Uint8Array<ArrayBuffer>) => void): void {
    // Compared and copied four texels at a time: a square's row is eight words.
    const data = this.data32, sent = this.sent32, packed32 = this.scratch32, dirty = this.dirty
    const drawnTiles = this.drawnTiles, gpuTiles = this.gpuTiles
    const T = PUDDLE_TILE, W = PUDDLE_TILE >> 2, ROW = PUDDLE_N >> 2
    dirty.fill(0)
    let any = false
    for (let ty = 0; ty < PUDDLE_TILES; ty++) {
      const top = ty * T * ROW
      const rowBase = ty * PUDDLE_TILES
      for (let tx = 0; tx < PUDDLE_TILES; tx++) {
        const idx = rowBase + tx
        // Skip empty tiles untouched in both the current pass and what the GPU holds.
        if (!drawnTiles[idx] && !gpuTiles[idx]) continue
        scan: for (let y = 0, row = top + tx * W; y < T; y++, row += ROW) {
          for (let k = row, end = row + W; k < end; k++) if (data[k] !== sent[k]) { dirty[idx] = 1; any = true; break scan }
        }
      }
    }
    if (!any) {
      gpuTiles.set(drawnTiles)
      return
    }
    for (let ty = 0; ty < PUDDLE_TILES; ty++) {
      const rowBase = ty * PUDDLE_TILES
      for (let tx = 0; tx < PUDDLE_TILES;) {
        if (!dirty[rowBase + tx]) { tx++; continue }
        let across = 1
        while (tx + across < PUDDLE_TILES && dirty[rowBase + tx + across]) across++
        let down = 1
        while (ty + down < PUDDLE_TILES) {
          const nextBase = (ty + down) * PUDDLE_TILES
          let allDirty = true
          for (let dx = 0; dx < across; dx++) {
            if (!dirty[nextBase + tx + dx]) { allDirty = false; break }
          }
          if (!allDirty) break
          down++
        }
        for (let dy = 0; dy < down; dy++) {
          const b = (ty + dy) * PUDDLE_TILES
          for (let dx = 0; dx < across; dx++) dirty[b + tx + dx] = 0
        }
        const words = across * W
        const height = down * T
        const top = ty * T * ROW
        for (let y = 0, from = top + tx * W, to = 0; y < height; y++, from += ROW) {
          for (let k = 0; k < words; k++, to++) { const v = data[from + k]; packed32[to] = v; sent[from + k] = v }
        }
        write(tx, ty, across, down, this.scratch.subarray(0, words * 4 * height))
        tx += across
      }
    }
    gpuTiles.set(drawnTiles)
  }

  /**
   * Send the last pass to the GPU, at render time (`puddleU`'s render update, before the frame's
   * draws bind the map). On WebGPU with the texture made, the changed squares are written into
   * it directly; elsewhere `end` has flagged the whole map for three, as before.
   */
  upload(renderer: { backend?: unknown }): void {
    const backend = renderer.backend as PuddleBackend | undefined
    if (!backend?.isWebGPUBackend || !backend.device || !backend.has?.(this.texture)) return
    const gpu = backend.get?.(this.texture)?.texture
    if (!gpu) return
    if (!this.rowWrites) {
      // Until now three has sent the whole map (this frame's flag included): that is what it holds.
      this.rowWrites = true
      this.sent.set(this.data)
      this.gpuTiles.set(this.drawnTiles)
      return
    }
    if (!this.unsent) return
    this.unsent = false
    this.dest.texture = gpu
    this.uploadQueue = backend.device.queue
    this.takeChangedSquares(this.boundWriteSquare)
    this.uploadQueue = null
  }

  /** How deep the shade is from now on: 0 switches every reader off. */
  setDepth(depth: number): void { puddleU.value.x = Number.isFinite(depth) && depth > 0 ? depth : 0 }

  /** The map's value at a world point, 0..1, nearest texel. For tests and the lab. */
  valueAt(x: number, z: number): number {
    const i = Math.floor(x * INV_PUDDLE_CELL) & PUDDLE_MASK
    const j = Math.floor(z * INV_PUDDLE_CELL) & PUDDLE_MASK
    return this.data[j * PUDDLE_N + i] * (1 / 255)
  }

  dispose(): void { deferTextureDispose(this.texture) }
}

/** How deep the shade on the ground is now: 0 while the preview is off or nothing grows. For tests and the lab. */
export function puddleDepth(): number { return puddleU.value.x }

/** One map for the module, like the cover's track map: only one ground cover is drawn at a time. */
export const puddles = new PuddleField()
// Every terrain and ground cover draw reads this uniform: its render update sends the map's
// changed squares before the draws bind it (PuddleField.upload). The value is set by `end`.
puddleU.onRenderUpdate(({ renderer }) => { if (renderer) puddles.upload(renderer) })

const puddleShadeFn = Fn(([px, pz]: [N, N]) => {
  const out = float(0).toVar()
  If(puddleU.x.greaterThan(0.001), () => {
    const pos = vec2(px, pz).toVar()
    const d = pos.sub(vec2(puddleU.y, puddleU.z)).toVar()
    const d2 = d.dot(d).toVar()
    If(d2.lessThan(PUDDLE_REACH_SQ), () => {
      const v = texture(puddles.texture, pos.mul(INV_PUDDLE_SPAN)).level(float(0)).r.toVar()
      // Skip sqrt() + smoothstep() on open ground texels (v === 0) and inside the inner 9.5 m disc.
      If(v.greaterThan(0.001), () => {
        If(d2.greaterThan(PUDDLE_FADE_SQ), () => {
          out.assign(v.mul(invHermite(d2.sqrt(), PUDDLE_REACH, 1 / (PUDDLE_REACH - PUDDLE_FADE))).mul(puddleU.x))
        }).Else(() => {
          out.assign(v.mul(puddleU.x))
        })
      })
    })
  })
  return out
})

/**
 * The share of its light the ground at world point (x, z) loses to the plants standing on it,
 * for the terrain's pixels and for a root that must match them. One texture read, and none
 * while the preview is off or beyond the map's reach.
 */
export const puddleShadeNode = (x: N, z: N): N => puddleShadeFn(x, z)

// ---------------------------------------------------------------------------------------
// Light through the tips
// ---------------------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DirectInput = any

/** Light that has come through a leaf is warmer and greener than the light that went in, premultiplied by 0.9 / pi. */
const WRAP_INV_PI = 0.55 / Math.PI
const THROUGH_TINT_INV_PI = vec3(1.12 * 0.9 / Math.PI, 1.0 * 0.9 / Math.PI, 0.5 * 0.9 / Math.PI)

const tipDirectF16 = wgslFn(`
fn tipDirectF16(
  tip : f32, backStrength : f32, nView : vec3<f32>, lightDir : vec3<f32>,
  lightCol : vec3<f32>, diffRgb : vec3<f32>, viewDir : vec3<f32>
) -> vec3<f32> {
  if (backStrength <= 0.001 || (lightCol.r + lightCol.g + lightCol.b) <= 1e-5) { return vec3<f32>(0.0); }
  let w = f16(tip) * f16(backStrength);
  if (w <= 0.001h) { return vec3<f32>(0.0); }
  let ld = vec3<f16>(lightDir);
  let nl = dot(vec3<f16>(nView), ld);
  let wrap = clamp((nl + ${TIP_WRAP.toFixed(4)}h) * ${(1 / (1 + TIP_WRAP)).toFixed(6)}h, 0.0h, 1.0h) - clamp(nl, 0.0h, 1.0h);
  let behind = clamp(-dot(ld, vec3<f16>(viewDir)), 0.0h, 1.0h);
  let through = behind * behind * behind;
  let tint = vec3<f16>(wrap * ${WRAP_INV_PI.toFixed(6)}h) + vec3<f16>(${(1.12 * 0.9 / Math.PI).toFixed(6)}h, ${(1.0 * 0.9 / Math.PI).toFixed(6)}h, ${(0.5 * 0.9 / Math.PI).toFixed(6)}h) * through;
  return vec3<f32>(vec3<f16>(lightCol) * vec3<f16>(diffRgb) * w * tint);
}
`)

const mattePlantDirectF16 = wgslFn(`
fn mattePlantDirectF16(
  tip : f32, backStrength : f32, nView : vec3<f32>, lightDir : vec3<f32>,
  lightCol : vec3<f32>, diffRgb : vec3<f32>, viewDir : vec3<f32>
) -> vec3<f32> {
  if ((lightCol.r + lightCol.g + lightCol.b) <= 1e-5) { return vec3<f32>(0.0); }
  let ld = vec3<f16>(lightDir);
  let nl = dot(vec3<f16>(nView), ld);
  var sum = vec3<f16>(clamp(nl, 0.0h, 1.0h) * ${(1 / Math.PI).toFixed(6)}h);
  if (backStrength > 0.001) {
    let w = f16(tip) * f16(backStrength);
    if (w > 0.001h) {
      let wrap = clamp((nl + ${TIP_WRAP.toFixed(4)}h) * ${(1 / (1 + TIP_WRAP)).toFixed(6)}h, 0.0h, 1.0h) - clamp(nl, 0.0h, 1.0h);
      let behind = clamp(-dot(ld, vec3<f16>(viewDir)), 0.0h, 1.0h);
      let through = behind * behind * behind;
      sum += (vec3<f16>(wrap * ${WRAP_INV_PI.toFixed(6)}h) + vec3<f16>(${(1.12 * 0.9 / Math.PI).toFixed(6)}h, ${(1.0 * 0.9 / Math.PI).toFixed(6)}h, ${(0.5 * 0.9 / Math.PI).toFixed(6)}h) * through) * w;
    }
  }
  return vec3<f32>(vec3<f16>(lightCol) * vec3<f16>(diffRgb) * sum);
}
`)

/** A tip's extra share of a direct light (see PlantLighting), added to the diffuse light. */
function tipDirect(tip: N, lightDirection: N, lightColor: N): N {
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return tipDirectF16({
        tip, backStrength: blendU.w, nView: normalView, lightDir: lightDirection,
        lightCol: lightColor, diffRgb: diffuseColor.rgb, viewDir: positionViewDirection,
      })
    }
    const out = vec3(0).toVar()
    // Uniform guard skips per-light tip backlight math across the whole warp when disabled.
    If(blendU.w.greaterThan(0.001), () => {
      const w = tip.mul(blendU.w).toVar()
      // Skip both dot()s and cubic backlight when tip weight is zero or the light is dark/out-of-range (e.g. daytime headlights).
      If(w.greaterThan(0.001).and(lightColor.r.add(lightColor.g).add(lightColor.b).greaterThan(1e-5)), () => {
        const nl = normalView.dot(lightDirection).toVar()
        const wrap = nl.add(TIP_WRAP).mul(1 / (1 + TIP_WRAP)).clamp().sub(nl.clamp())
        const behind = lightDirection.dot(positionViewDirection).negate().clamp().toVar()
        const through = behind.mul(behind).mul(behind)
        out.assign(lightColor.mul(diffuseColor.rgb).mul(w)
          .mul(vec3(wrap.mul(WRAP_INV_PI)).add(THROUGH_TINT_INV_PI.mul(through))))
      })
    })
    return out
  })()
}

/**
 * Add the player's active fallback headlight pool (when real SpotLights are off on phone
 * Low/Medium/High and desktop Low/Medium) using the exact same Lambert + wrapped tip lighting
 * as a real HeadlightSpot (#1179). Uniform-guarded to skip 100% by day and on desktop High/Ultra.
 */
function addPoolHeadlightToPlant(tip: N, builder: THREE.NodeBuilder): void {
  const { reflectedLight } = (builder as unknown as { context: { reflectedLight: { directDiffuse: N } } }).context
  withPoolHeadlight((lightDir, lightCol) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      reflectedLight.directDiffuse.addAssign(mattePlantDirectF16({
        tip, backStrength: blendU.w, nView: normalView, lightDir,
        lightCol, diffRgb: diffuseColor.rgb, viewDir: positionViewDirection,
      }))
      return
    }
    const lambert = normalView.dot(lightDir).clamp().mul(lightCol).mul(diffuseColor.rgb).mul(1 / Math.PI)
    reflectedLight.directDiffuse.addAssign(lambert.add(tipDirect(tip, lightDir, lightCol)))
  })
}

/**
 * The standard lighting, plus what a thin leaf does with a direct light (the sun, a moon, a
 * headlight): toward its tip it catches light the ground's normal turns away from, and glows
 * when the light is behind it. `tip` is 0 at the root and 1 at the tip, so a root is lit
 * exactly as the ground is. Shadows are already in the light's colour, so a shaded plant
 * does not glow. Scaled by `terrain.vegBacklight`; with the preview off it adds nothing.
 */
export class PlantLighting extends THREE.PhysicalLightingModel {
  constructor(private readonly tip: N) { super() }

  override direct(input: DirectInput, builder: THREE.NodeBuilder): void {
    super.direct(input, builder)
    const { lightDirection, lightColor, reflectedLight } = input
    reflectedLight.directDiffuse.addAssign(tipDirect(this.tip, lightDirection, lightColor))
  }

  override indirect(builder: THREE.NodeBuilder): void {
    super.indirect(builder)
    addPoolHeadlightToPlant(this.tip, builder)
  }
}

/**
 * Matte plants for mobile GPUs: a blade at roughness 1 and metalness 0 reflects next to nothing
 * it could show as a highlight, so lighting it as pure Lambert + tip backlight + environment
 * irradiance drops GGX specular per light, the DFG LUT fetch, and the reflection lookup on every
 * overdrawn grass pixel (-5 KB WGSL, -2 texture reads/pixel).
 */
export class MattePlantLighting extends THREE.LightingModel {
  constructor(private readonly tip: N) { super() }

  override direct(input: DirectInput, builder: THREE.NodeBuilder): void {
    const { lightDirection, lightColor, reflectedLight } = input
    if (useShaderF16(builder)) {
      enableF16(builder)
      reflectedLight.directDiffuse.addAssign(mattePlantDirectF16({
        tip: this.tip, backStrength: blendU.w, nView: normalView, lightDir: lightDirection,
        lightCol: lightColor, diffRgb: diffuseColor.rgb, viewDir: positionViewDirection,
      }))
      return
    }
    const lambert = normalView.dot(lightDirection).clamp().mul(lightColor).mul(diffuseColor.rgb).mul(1 / Math.PI)
    reflectedLight.directDiffuse.addAssign(lambert.add(tipDirect(this.tip, lightDirection, lightColor)))
  }

  override indirect(builder: THREE.NodeBuilder): void {
    const { irradiance, reflectedLight } = (builder as unknown as { context: { irradiance: N; reflectedLight: N } }).context
    reflectedLight.indirectDiffuse.addAssign(irradiance.mul(diffuseColor.rgb).mul(1 / Math.PI))
    addPoolHeadlightToPlant(this.tip, builder)
  }
}

/**
 * The environment for a plant: its irradiance (one sample of the prefiltered sky at the normal),
 * and not the separate reflection sample the standard EnvironmentNode takes as well. Shares
 * EnvironmentNode's prefiltered map, so nothing extra is filtered.
 */
class EnvironmentIrradiance extends THREE.EnvironmentNode {
  /**
   * `reflection`: also give the standard model its reflection, as this same sample over pi. At
   * roughness 1 three's reflection lookup is exactly this: it turns the reflected ray all the way
   * onto the normal and reads the same prefiltered level. One sample instead of two.
   */
  constructor(envNode: N, private readonly reflection = false) { super(envNode) }
  override setup(builder: THREE.NodeBuilder): null {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const self = this as any
    let env: N = this.envNode
    if (env.isTextureNode || env.isMaterialReferenceNode) {
      const cache = self._getPMREMNodeCache(builder.renderer)
      let pmrem = cache.get(env)
      if (pmrem === undefined) { pmrem = pmremTexture(self._getEnvTexture(builder)); cache.set(env, pmrem) }
      self._pmremNode = pmrem
      this.updateBeforeType = env.isMaterialReferenceNode ? 'object' : 'render'
      env = pmrem
    }
    const irradiance = env.context({ getUV: () => normalWorld, getTextureLevel: () => float(1) }).mul(Math.PI).mul(materialEnvIntensity).mul(nightIblLevelU)
    const context = (builder as unknown as { context: { irradiance: N; radiance: N } }).context
    const sample: N = isolate(irradiance)
    context.irradiance.addAssign(sample)
    if (this.reflection) context.radiance.addAssign(sample.mul(1 / Math.PI))
    return null
  }
}

/** Give a plant material the lighting above. Call before its first build. */
export function usePlantLighting(material: THREE.MeshStandardNodeMaterial, tip: N): void {
  material.setupLightingModel = () => new PlantLighting(tip)
}

/**
 * Roughness band over which porous matte dielectric world materials (dry cliffs, rock, soil, turf,
 * basalt, bark, foliage) taper their dielectric Fresnel specular (`F0 = 0.04`, `F90 = 1.0`) to 0
 * (#1322, #1035). Smooth/wet/icy/glassy/crystalline surfaces (`roughness <= MATTE_SPECULAR_FROM`,
 * including wet shores `0.14..0.26`, glacial ice `0.18..0.34`, wet boulders `0.42`, obsidian glass
 * `0.11..0.45`, and cavern crystals `0.06..0.28`) keep 100% reflection; dry matte rock and ground
 * (`roughness >= MATTE_SPECULAR_TO`, e.g. Alpine PBR cliffs `0.72..0.96`, outcrops `0.84`, turf
 * `0.80..0.96`) drop untinted white-silver grazing Fresnel to 0 while metallic surfaces stay intact.
 */
export const MATTE_SPECULAR_FROM = 0.45
export const MATTE_SPECULAR_TO = 0.72

/** Pure CPU mirror of the porous-matte dielectric specular weight in `useMatteDielectricSpecular` (#1322). */
export function matteDielectricSpecular(r: number): number {
  if (!Number.isFinite(r)) return 0
  const t = clamp01((r - MATTE_SPECULAR_FROM) / (MATTE_SPECULAR_TO - MATTE_SPECULAR_FROM))
  return 1 - t * t * (3 - 2 * t)
}

/**
 * Attenuate dielectric `specularColor` and grazing `specularF90` on matte roughness pixels using
 * Three.js's canonical `KHR_materials_specular` setup formula, preserving metallic reflectance and
 * leaving `setupLightingModel` untouched so `TerminatorSunLightNode`'s standard-direct path and
 * snow subsurface lighting stay intact (#1322).
 */
export function useMatteDielectricSpecular(material: THREE.MeshStandardNodeMaterial): void {
  if ((material as { isMeshPhysicalNodeMaterial?: boolean }).isMeshPhysicalNodeMaterial) return
  material.setupSpecular = function (this: THREE.MeshStandardNodeMaterial) {
    const dielectricSpec = float(1).sub(smoothstep(MATTE_SPECULAR_FROM, MATTE_SPECULAR_TO, roughness))
    specularColor.assign(vec3(0.04).mul(dielectricSpec))
    specularColorBlended.assign(mix(specularColor, diffuseColor.rgb, metalness))
    specularF90.assign(mix(dielectricSpec, float(1), metalness))
  }
}

/**
 * The lighting above with one sample of the environment instead of two: irradiance only and matte
 * dielectric specular damping so grass blades never take white grazing sky Fresnel (#762, #1322).
 */
export function useRoughPlantLighting(material: THREE.MeshStandardNodeMaterial, tip: N): void {
  material.setupLightingModel = () => new PlantLighting(tip)
  plantEnvironment(material, false)
  useMatteDielectricSpecular(material)
}

/** The material's environment (its own or the scene's) as EnvironmentIrradiance. */
function plantEnvironment(material: THREE.MeshStandardNodeMaterial, reflection: boolean): void {
  material.setupEnvironment = function (this: THREE.MeshStandardNodeMaterial, builder: THREE.NodeBuilder) {
    const env = this.envNode ?? (builder as unknown as { environmentNode?: N }).environmentNode ?? null
    return env ? new EnvironmentIrradiance(env, reflection) : null
  } as THREE.MeshStandardNodeMaterial['setupEnvironment']
}

/**
 * Adaptive single-sample prefiltered environment lookup for mixed-roughness world materials
 * (terrain, stone, rock, architecture): always takes the irradiance cubemap sample once, skips
 * specular PMREM `radiance` completely on matte dielectric pixels (`roughness >= MATTE_SPECULAR_TO`)
 * so twilight/night sky reflections never wash dark rock, cliffs, or turf silver-grey (#1322), and
 * keeps full Three.js specular PMREM reflections on wet shores, ice, obsidian glass, crystals, and
 * metals.
 */
class AdaptiveRoughEnvironment extends THREE.EnvironmentNode {
  constructor(envNode: N, private readonly threshold = 0.84) { super(envNode) }
  override setup(builder: THREE.NodeBuilder): null {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const self = this as any
    let env: N = this.envNode
    if (env.isTextureNode || env.isMaterialReferenceNode) {
      const cache = self._getPMREMNodeCache(builder.renderer)
      let pmrem = cache.get(env)
      if (pmrem === undefined) { pmrem = pmremTexture(self._getEnvTexture(builder)); cache.set(env, pmrem) }
      self._pmremNode = pmrem
      this.updateBeforeType = env.isMaterialReferenceNode ? 'object' : 'render'
      env = pmrem
    }
    const irradianceBase: N = isolate(
      env.context({ getUV: () => normalWorld, getTextureLevel: () => float(1) }).mul(materialEnvIntensity).mul(nightIblLevelU),
    )
    const context = (builder as unknown as { context: { irradiance: N; radiance: N } }).context
    context.irradiance.addAssign(irradianceBase.mul(Math.PI))
    const specWeight = mix(float(1).sub(smoothstep(MATTE_SPECULAR_FROM, MATTE_SPECULAR_TO, roughness)), float(1), metalness)
    const radiance = Fn(() => {
      const out = vec3(0).toVar()
      If(specWeight.greaterThan(0.001), () => {
        If(roughness.lessThan(this.threshold), () => {
          const r = roughness.toVar()
          const r2 = r.mul(r)
          const r4 = r2.mul(r2)
          const refl = positionViewDirection.negate().reflect(normalView)
          const uv = mix(refl, normalView, r4).normalize().transformDirection(cameraWorldMatrix)
          out.assign(env.context({ getUV: () => uv, getTextureLevel: () => r }).mul(materialEnvIntensity))
        }).Else(() => {
          out.assign(irradianceBase)
        })
      })
      return out
    })()
    context.radiance.addAssign(radiance)
    return null
  }
}

/**
 * Single-sample prefiltered environment lookup for matte materials (roughness >= 0.85):
 * feeds diffuse irradiance without grazing sky specular reflection (#1322), halving PMREM fetches
 * and keeping matte bark, pebbles, ferns, and fur free of silver Fresnel washout.
 */
export function useRoughEnvironment(material: THREE.MeshStandardNodeMaterial): void {
  plantEnvironment(material, false)
  useMatteDielectricSpecular(material)
}

/**
 * Adaptive PMREM environment lookup: skips specular PMREM `radiance` on matte dielectric pixels
 * (`roughness >= MATTE_SPECULAR_TO`), runs full specular PMREM lookup on glossy/wet/icy/metallic
 * surfaces, and tapers dielectric Fresnel specular smoothly over `MATTE_SPECULAR_FROM..MATTE_SPECULAR_TO`
 * (#1322).
 */
export function useAdaptiveRoughEnvironment(material: THREE.MeshStandardNodeMaterial, threshold = 0.84): void {
  material.setupEnvironment = function (this: THREE.MeshStandardNodeMaterial, builder: THREE.NodeBuilder) {
    const env = this.envNode ?? (builder as unknown as { environmentNode?: N }).environmentNode ?? null
    return env ? new AdaptiveRoughEnvironment(env, threshold) : null
  } as THREE.MeshStandardNodeMaterial['setupEnvironment']
  useMatteDielectricSpecular(material)
}

/**
 * The sky's irradiance at the normal and no reflection: for foliage whose normals are baked to
 * face out of a crown, where a reflection turns every sky-facing spray grey (issue 762, #1322).
 */
export function usePlantIrradiance(material: THREE.MeshStandardNodeMaterial): void {
  plantEnvironment(material, false)
  useMatteDielectricSpecular(material)
}

/** Give a plant material pure matte diffuse lighting (MattePlantLighting) for mobile GPUs. */
export function useMattePlantLighting(material: THREE.MeshStandardNodeMaterial, tip: N): void {
  material.setupLightingModel = () => new MattePlantLighting(tip) as unknown as THREE.PhysicalLightingModel
  plantEnvironment(material, false)
}

/** What a tip adds to a light's diffuse term, as a multiple of the light times the leaf's colour over pi. For tests. */
export function tipLight(tip: number, nDotL: number, lightBehind: number, strength = 1): number {
  const wrap = clamp01((nDotL + TIP_WRAP) / (1 + TIP_WRAP)) - clamp01(nDotL)
  const b = clamp01(lightBehind)
  return tip * strength * (wrap * 0.55 + b * b * b * 0.9)
}

// ---------------------------------------------------------------------------------------
// Under water: seagrass, kelp, seaweed and plumes rooted in the bed
// ---------------------------------------------------------------------------------------

/** The seabed's roughness where it is not rock, as the terrain's material zones soil. */
export const BED_ROUGHNESS = 0.9
/** How far a root's normal turns to the bed's at the foot: not all the way, so a holdfast keeps some shape. */
export const BED_NORMAL = 0.85

/**
 * How much of the bed a point `height` metres up a seabed plant takes: all of it at and below
 * the bed, none above `band` metres. The plant's colour, roughness and normal follow it.
 */
export function bedShare(height: number, band: number): number { return 1 - ease(0, band, height) }

/** `bedShare` in a shader; 0 while the preview is off. */
export const bedShareNode = (height: N, band: number): N => Fn(() => {
  const out = float(0).toVar()
  // Uniform guard plus height band guard skips Hermite ramp when vegBlend is off or above the root band.
  If(blendU.x.greaterThan(0.5).and(height.lessThan(band)), () => {
    out.assign(invHermite(height, band, 1 / Math.max(1e-6, band)).mul(blendU.x))
  })
  return out
})()

// ---------------------------------------------------------------------------------------
// Trunks, root flares and the bases of large plants (#1067)
// ---------------------------------------------------------------------------------------

export type { FootGround } from './footColour'
let footGround: FootGround | null = null
const footColours = new Map<string, FootColour>()

/** The terrain whose ground plants take from here on. Set before its plants are made; labs and tests have none. */
export function setFootGround(ground: FootGround | null): void {
  for (const field of footColours.values()) field.dispose()
  footColours.clear()
  footGround = ground
}
export function currentFootGround(): FootGround | null { return footGround }

/** x: 1 while plants blend into the ground, y: how high its colour reaches up a trunk (metres), z: how dark the join is, nothing by night. */
const footState = new THREE.Vector3(1, 0.25, 0)
const footU = uniform(footState).setGroup(renderGroup).onRenderUpdate(() =>
  footState.set(vegBlend.value > 0 ? 1 : 0, Math.max(0.02, vegFootHeight.value), Math.min(1, FOOT_SHADE * vegContactShade.value) * (1 - Math.min(1, Math.max(0, skyAccessLight.night)))))

const footPhotoU = uniform(vegFootPhoto.value).setGroup(renderGroup).onRenderUpdate(() => vegFootPhoto.value)

const footTowardValue = new THREE.Vector3()
/** The way along the ground towards the one light in the sky, the sun or the night's key. */
const footTowardU: N = uniform(footTowardValue).setGroup(renderGroup).onRenderUpdate(() => footTowardValue.copy(skyAccessLight.keyDir).setY(0).normalize())
/**
 * How far ground with this normal leans towards the light. A foot leans as far, so the light falls on both alike.
 * Facing straight up it did not: the night's light stands 19 degrees high and a setting sun 3, and a foot was a dark
 * ring on a pale slope towards the one and a pale sock on ground just turned from the other.
 */
export const footLean = (normal: N): N => vec3(normal).dot(footTowardU).div(vec3(normal).y.max(0.2))

/** The share of the climb that is all ground: some 5 cm on a trunk half a metre thick. */
const FOOT_FULL = 0.2
/** How far a groove or a rib of the bark moves the climb, as a share of it: soil lies in the grooves and wears off the ribs. */
const FOOT_RIBS = 0.1
/** How much darker the ground's colour is right at the join by day, at `terrain.vegContactShade` 1. At night a dark rim is all it was. */
const FOOT_SHADE = 0.25
/** As matt as open ground is (material.ts, footGround's soil): a foot that faces up would catch the low sun on glossy bark. */
const FOOT_ROUGH = 0.9
/** What a leaf that touches the ground takes of a trunk's climb: about 3 cm. */
const FOOT_LEAF = 0.12
/**
 * A broad flat foot (`FootOptions.skirt`), as shares of `terrain.vegFootHeight`, from the look accepted for the
 * Mire's lobed plants (#568): all ground to `full`; the ground's light turned into the plant's own round by `round`;
 * the crease shaded from `full`, deepest at `crease` and gone by `clear`. None at the rim, or the rim would show.
 */
const SKIRT = { full: 0.16, round: 2.2, crease: 0.8, clear: 3.2, shade: 1.2 }
/**
 * Where a foot shows the grain of its ground (`FootOptions.grain`): whole to the first distance and gone at the second
 * (metres), before the ground trades its close tile for a broad one. And up the plant, in climbs: about 0.2 to 0.4 m.
 */
const GRAIN_NEAR = [18, 25], GRAIN_UP = [0.8, 1.6]
/** How fast a bough gets its bark back past `FootOptions.trunk`: this many metres of height for each metre out. */
const BOUGH_LIFT = 3

export interface FootOptions {
  /** The world layers this plant can stand in (material.ts). */
  layers: FootLayers
  /** This plant's share of `terrain.vegFootHeight`, for one with no bark mask that is mostly leaf. */
  reach?: number
  /** How much of a vertex is wood or stalk, 0 to 1. Only the vertex stage reads it, so it costs a pixel nothing. */
  wood?: N
  /**
   * For a tree with boughs: how far its trunk stands from its axis at the foot, root flare and all (metres,
   * in the shape's own frame). Wood further out is a bough passing over the ground and keeps its bark.
   */
  trunk?: N
  /**
   * For a foot that spreads out flat over the ground, wider than a trunk's flare. A trunk meets the ground at an angle
   * and shows where it ends; a rim lying nearly level reads as a patch laid on the ground if it is shaded where they
   * meet. Every height is then the setting's own, whatever the foot's width.
   */
  skirt?: boolean
  /**
   * For a broad foot under a tall trunk whose own colour is far from its ground's: over how many climbs the ground's
   * colour gives way to the bark's, 1 or less for the usual one. Green down to a hand's breadth over brown soil showed
   * a line all along the foot (the Mire's Rain Catcher, #568). Only the colour climbs: the light turns into the trunk's
   * own round as low as on any other, or the trunk is lit flat. Every vertex of one plant has the same number, and
   * pixels read it too, so give one the material has an input for already. Up to
   * about 8 at the setting's 0.25 m: a higher climb ends above where the vertices ask for the ground.
   */
  climbs?: N
  /**
   * The photographs of the one world this plant grows in, if its foot is to go on with their grain: one texture read a
   * pixel. Only for a plant that stands on that world's ground cover, and only on a pack that gives cover a `share` of 0.
   */
  grain?: TerrainPbrPackId
  /** For plants of several kinds in one material: true at a vertex whose kind takes its foot from the ground. The others keep their own colour and light down to the root. */
  takes?: N
}

/**
 * How much of its own colour a trunk shows at `up` of the climb (0 where it meets the ground, 1 where its bark is
 * whole), with `ribs` the bark's tone there, -1 in a groove and 1 on a rib. For tests.
 */
export function footShare(up: number, ribs = 0): number { return ease(FOOT_FULL, 1, up + ribs * FOOT_RIBS) }

/** A pixel's share of the plant's own light: none anywhere on the foot. Set with its colour, and read by its light. */
const footGlow: N = property('float', 'FootGlow')

/**
 * Root a plant's bark in the ground it stands in. Call last, once the material's nodes are set.
 *
 * Only low down: the owner asked for bark that matches its ground (#1067), and a climb of a metre read as fog
 * round the trunk on a phone. The foot takes the ground's colour, and turns to face up by the same climb. A
 * standing face takes none of the light the ground lying under it does: with the colour alone a foot on Glacial's
 * ice was beige by day beside blue shade, and black at night. Soil lies a little higher in the grooves than on the
 * ribs, and the ground's colour is darker right at the join, as where any two things touch.
 *
 * Only vertices at the foot read the shared ground colour. A pixel pays one mix. A vertex
 * higher up has no ground to give, so what the foot's vertices found is carried weighted by whether they
 * found it and divided back per pixel: a triangle from the foot to a ring far up the trunk still holds
 * the foot's own colour, not a fade to black.
 *
 * The mix goes into `diffuseColor` after three has applied the atlas, the vertex colours and the
 * instance's: a ground colour put into `colorNode` would be multiplied by the plant's tint again (#728).
 * The plant's own light is gone over the whole foot and whole again at twice its height.
 *
 * The ground never goes black at night (`outdoorMinimum`), and what stands on it is given less, and less still the
 * more it faces up (dimLightNodes.ts). So a foot painted and turned like the ground was a black hem on it. Once its
 * lights are in, its share of the sky's light is made the ground's, and it is filled up to the ground's own minimum;
 * by day both are nothing. What it has already is counted as the ground counts it, from the night's light and not from
 * the finished pixel: the sky's reflection comes on top of the ground's minimum, so it has to here. Bark that fills
 * itself (`fillBarkToGround`) counts the finished pixel and its ribs, and so leaves the foot to this.
 */
export function rootInGround(material: THREE.MeshStandardNodeMaterial, options: FootOptions): void {
  const from = footGround
  const m = material as N
  if (!from || m.rootedIn) return
  const { layers, reach = 1, wood, trunk, takes, climbs, grain, skirt = false } = options
  const full = skirt ? SKIRT.full : FOOT_FULL, ribbed = skirt ? 0 : FOOT_RIBS, round = skirt ? SKIRT.round : 1
  /** Where the bark's own colour is whole. A new node each time, as `turned` below. */
  const whole = (): N => climbs ? float(climbs).max(1) : 1
  // An own property, so two materials that differ only here never share a compiled shader.
  const key = Object.keys(layers).sort().join('+')
  m.rootedIn = `${key}:${reach}:${trunk ? 'trunk' : ''}:${takes ? 'some' : ''}:${skirt ? 'skirt' : ''}:${climbs ? 'tall' : ''}${grain ? `:${grain}` : ''}`
  const colour = footColours.get(key) ?? new FootColour(from, layers)
  footColours.set(key, colour)
  /** The ground's colour, and its weight: 1 where a vertex found it and 0 elsewhere. */
  const seen: N = varyingProperty('vec4', 'vFootGround')
  /** How far up the climb a point is: 0 on the ground, 1 where the bark is whole. A `BarkMaterial` has room for it. */
  const place: N = m.footUp ? null : varyingProperty('vec3', 'vFootUp')
  const up: N = m.footUp ?? place.x
  /** How far the ground leans towards the light (`footLean`), weighted as the colour is. */
  const lean: N = m.footSlope ?? place.y
  /** The share of the sky its ground gets, weighted the same: where a vertex puts it, and where a pixel finds it. */
  const skyAt: N = m.footSkyAt ?? place.z, sky: N = m.footSky ?? place.z

  m.setupPosition = function rootedPosition(this: N, builder: unknown) {
    const local = Object.getPrototypeOf(this).setupPosition.call(this, builder)
    // Placed, swayed and bent already, and not yet dropped over the planet's curve (curve.ts): the
    // terrain reads its colour at the same flat place.
    const at = modelWorldMatrix.mul(vec4(positionLocal, 1)).xyz.toVar()
    seen.assign(vec4(0))
    lean.assign(0)
    skyAt.assign(0)
    const radius = positionGeometry.xz.length().toVar()
    // By the trunk's width, never the plant's height: 0.6 of the setting on a stem, 1.6 on a wide root flare.
    const thick = skirt ? float(1) : radius.mul(2).add(0.5).clamp(0.6, 1.6)
    const climb = footU.y.mul(reach).mul(wood ? mix(float(FOOT_LEAF), thick, float(wood).clamp(0, 1)) : thick).toVar()
    // Up the crown the shape's own height will do: it only says the bark there is far above the ground.
    up.assign(positionGeometry.y.max(climb.mul(skirt ? 4 : 2)).div(climb))
    // A crown's vertices stop here: nothing far up the shape can touch the ground.
    const near = footU.x.greaterThan(0.5).and(positionGeometry.y.lessThan(footU.y.mul(4).add(1.5)))
    If(takes ? near.and(takes) : near, () => {
      const ground = from.reader.read(at.xz)
      // With no atlas to read, the ground is taken to pass through the plant's own foot.
      const floor = mix(at.y.sub(positionGeometry.y), ground.height, from.reader.on).toVar()
      const lift = at.y.sub(floor)
      const height = (trunk ? lift.add(radius.sub(trunk).max(0).mul(BOUGH_LIFT)) : lift).div(climb)
      up.assign(mix(height, height.max(climbs ? whole().max(4) : skirt ? 4 : 2), colour.distant(at.xz)))
      If(up.lessThan(climbs ? whole().max(SKIRT.round) : skirt ? SKIRT.round : 1 + FOOT_RIBS), () => {
        seen.assign(vec4(colour.sampleGround(at.xz), 1))
        lean.assign(footLean(ground.normal))
        skyAt.assign(ground.occlusion)
      })
    })
    return local
  }

  // The light's share: from the climb alone, as three may ask for the normal before the bark's colour is there to read.
  // A new node each time: three works a shared one out once, inside the first branch that asks.
  const turned = (to = round): N => smoothstep(full, to, up)
  // Bark with a night fill of its own leaves the foot to the one below (`fillBarkToGround`).
  m.footOwn = () => turned()
  m.setupNormal = function rootedNormal(this: N, builder: unknown) {
    const bark = vec3(Object.getPrototypeOf(this).setupNormal.call(this, builder))
    return Fn(() => {
      const out = bark.toVar()
      If(seen.w.greaterThan(1e-4).and(up.lessThan(round)), () => {
        const above = cameraViewMatrix.mul(vec4(footTowardU.mul(lean.div(seen.w)).add(vec3(0, 1, 0)).normalize(), 0)).xyz
        // The sliver keeps bark that faces straight down from cancelling it half way.
        out.assign(mix(above, out, turned()).add(vec3(0, 0, 1e-5)).normalize())
      })
      return out
    })()
  }

  m.setupDiffuseColor = function rootedDiffuse(this: N, builder: unknown) {
    Object.getPrototypeOf(this).setupDiffuseColor.call(this, builder)
    footGlow.assign(smoothstep(1, 2, up))
    // Read off the unbent world position, as the ground's is: the planet's curve slides the drawn one as the camera
    // moves. The derivatives come before any branch.
    const soil = grain ? shadeAt(positionWorld).toVar() : null
    const across = soil?.dFdx().toVar(), along = soil?.dFdy().toVar()
    // A variable is written where it is first read, which would be inside the branch, and a browser refuses that.
    for (const field of [soil, across, along]) field?.toStack()
    If(seen.w.greaterThan(1e-4), () => {
      // The bark's own tone says where it is a groove and where a rib. A mean bark is about 0.35 on this scale.
      const ribs = diffuseColor.rgb.dot(vec3(0.2126, 0.7152, 0.0722)).sqrt().sub(0.35).mul(5).clamp(-1, 1)
      const own = smoothstep(full, whole(), up.add(ribs.mul(ribbed)))
      const shade = skirt ? float(1) : smoothstep(0, 1, up).oneMinus().mul(footU.z).oneMinus()
      // Mixed as the eye sees brightness, near enough. Mixed as light, pale ground on dark bark stays pale to the
      // top of the climb and stops there: a sock.
      let ground = seen.xyz.div(seen.w).mul(shade)
      if (grain) {
        const photo = vec3(1).toVar('footGrain')
        const much = smoothstep(GRAIN_NEAR[0], GRAIN_NEAR[1], positionView.length()).oneMinus()
          .mul(smoothstep(GRAIN_UP[0], GRAIN_UP[1], up).oneMinus()).mul(terrainPbrPackReady(grain)).mul(footPhotoU).toVar()
        If(much.greaterThan(0), () => {
          photo.assign(mix(photo, flatPhotograph(grain, PACK_ROLE_COVER, soil, across, along), much))
        })
        ground = ground.mul(photo)
      }
      const blend = mix(ground.sqrt(), diffuseColor.rgb.max(0).sqrt(), own).toVar('footBlend')
      diffuseColor.assign(vec4(blend.mul(blend), diffuseColor.a))
    })
    if (skirt) {
      const crease = smoothstep(SKIRT.full, SKIRT.crease, up).mul(smoothstep(SKIRT.crease, SKIRT.clear, up).oneMinus())
      diffuseColor.rgb.mulAssign(crease.mul(footU.z.mul(SKIRT.shade)).oneMinus())
    }
  }
  // The ground is matte and shows no sky in itself (#1322). A foot that did was a pale blue plate on it, plainest where
  // it lies flat. Over the material's own rule, whichever that is.
  const reflects = m.setupSpecular
  m.setupSpecular = function rootedSpecular(this: N, ...args: unknown[]) {
    reflects.apply(this, args)
    const own = select(seen.w.greaterThan(1e-4).and(up.lessThan(round)), turned(), float(1)).toVar()
    for (const share of [specularColor, specularColorBlended, specularF90] as N[]) share.mulAssign(own)
  }
  // Round the finished light and not in the lighting model, which the shadows compare with three's own (terminatorNodes.ts).
  m.setupLighting = function rootedLighting(this: N, builder: unknown) {
    const onFoot = (): N => seen.w.greaterThan(1e-4).and(up.lessThan(round))
    // Ground takes half of the dim-light rule and a plant all of it (dimLight.ts). Every light the rule reaches is
    // multiplied by this one number, so the foot sets it to its ground's before they fall: whatever cuts or tints
    // that light, a hill's shade or a low sun, does the same to both.
    const gain = dimGainHere(builder as THREE.NodeBuilder)
    If(onFoot(), () => {
      const rgb = diffuseColor.rgb
      gain.assign(mix(dimReflectance(rgb).div(rgb.dot(vec3(0.2126, 0.7152, 0.0722)).max(1e-4)), gain, turned()))
    })
    const lit = vec3(Object.getPrototypeOf(this).setupLighting.call(this, builder))
    return Fn(() => {
      const out = lit.toVar('footLit')
      If(onFoot(), () => {
        // At night the ground's own least light, in place of the one for what stands on it.
        const standing = diffuseColor.rgb.mul(gain).mul(dimMinimumLight(this, null)).mul(open()).mul(1 / Math.PI)
        out.assign(out.add(outdoorMinimum(normalView).floor.sub(standing).mul(turned().oneMinus())).max(0))
      })
      return out
    })()
  }
  /** The sky's light the foot gets: its ground's, which a cliff beside it can halve. */
  const open = (): N => select(seen.w.greaterThan(1e-4), mix(sky.div(seen.w.max(1e-4)), float(1), turned()), float(1))
  m.aoNode = m.aoNode ? open().mul(m.aoNode) : open()
  m.roughnessNode = mix(FOOT_ROUGH, float(m.roughnessNode ?? materialRoughness), turned(1))
  if (m.emissiveNode) m.emissiveNode = vec3(m.emissiveNode).mul(footGlow)
  m.needsUpdate = true
}
