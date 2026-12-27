/**
 * Tracks through the grass: where wheels, treads and a rolling Zorb have pushed plants over.
 *
 * Unlike a hovercraft's downwash (the fluttering benders in groundcover.ts), something that
 * touches the ground pushes plants away from itself and down as it passes, leaves them lying in its
 * track, and they stand back up slowly over a few seconds without wobbling. That needs a
 * memory of where it has been, so this is a small map of the ground round the camera: one
 * cell every SWISH_CELL metres, SWISH_N across, holding how bent each cell is and which way.
 *
 * Each cell's bend is set to full where a vehicle's footprint covers it, held for `cover.swishHold`
 * seconds, then falls linearly to nothing over `cover.swishRise` seconds (4 by default). The shader eases
 * that with a smoothstep, so a plant starts rising gently, never moves faster than about
 * 1.5 times the average rate, and settles into the wind with zero speed: no overshoot, no pop.
 *
 * The map is addressed by world position modulo its size (the texture repeats), so it never
 * scrolls: when the camera moves, only the rows and columns that come into the window are
 * cleared. All of it is a few thousand byte writes a frame while anything is bent, and
 * nothing at all once everything has stood back up.
 *
 * On WebGPU only the rows that changed go to the GPU (`upload`), written straight into the
 * texture three made for the map; WebGL 2, and WebGPU until the texture exists, upload the
 * whole map whenever anything changed. Either way the GPU holds exactly these bytes.
 */
import * as THREE from 'three/webgpu'
import { floor, vec2 } from 'three/tsl'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { defineParam } from '../../../shared/params'

/** Cells across the map, and metres per cell: 48 m square, the camera at its centre. */
export const SWISH_N = 96
export const SWISH_CELL = 0.5
const INV_SWISH_CELL = 1 / SWISH_CELL
const ROW_BYTES = SWISH_N * 4
/** Most clean rows between two changed runs that are written anyway, to make one write of the two. */
const ROW_GAP = 2


/** Seconds a track stays fully bent before it starts to rise (issue 708: on the registry beside the rise). At 0.5 it was rising before a camera behind the vehicle could see it (issue 822). */
export const coverSwishHold = defineParam({ id: 'cover.swishHold', label: 'Grass stays down after wheels, seconds', group: 'Graphics', scope: 'client', default: 2, min: 0, max: 5, step: 0.05 })
export const coverSwishRise = defineParam({ id: 'cover.swishRise', label: 'Grass rises back after wheels, seconds', group: 'Graphics', scope: 'client', default: 4, min: 0.5, max: 10, step: 0.1 })
/** 1 lays plants in a track over by 80 degrees; the shader caps the lean just short of flat. */
export const coverSwishBend = defineParam({ id: 'cover.swishBend', label: 'How far wheels lay the grass over', group: 'Graphics', scope: 'client', default: 1, min: 0, max: 1.1, step: 0.05 })

/**
 * Where one blade or frond reads the track map, metres from its plant's middle, packed in the one
 * spare number of a shape's colour (issue 822). The whole blade reads the map at that single place, so
 * it bends as one piece. 0 is the plant's middle, which is right for a plant narrower than a cell.
 * Millimetres, each within 2 m, so a 32 bit float holds the pair exactly.
 */
const FOOT_MM = 1000, FOOT_ROW = 4096
export function packTrackFoot(x: number, z: number): number {
  const mm = (v: number) => Math.max(-2000, Math.min(2000, Math.round(v * FOOT_MM)))
  return mm(x) * FOOT_ROW + mm(z)
}
export function unpackTrackFoot(packed: number): { x: number; z: number } {
  const x = Math.floor(packed / FOOT_ROW + 0.5)
  return { x: x / FOOT_MM, z: (packed - x * FOOT_ROW) / FOOT_MM }
}
/** `unpackTrackFoot` in a shader. */
export const trackFootNode = (packed: THREE.Node<'float'>): THREE.Node<'vec2'> => {
  const x = floor(packed.div(FOOT_ROW).add(0.5)).toVar()
  return vec2(x, packed.sub(x.mul(FOOT_ROW))).div(FOOT_MM)
}

/** A vehicle touching the ground this frame: a capsule along its heading, and where it was last frame. */
export interface Footprint {
  x: number; z: number
  /** Where the footprint's centre was last frame; the same as x, z when new or still. */
  px: number; pz: number
  /** Its heading on the ground, a unit vector. */
  fx: number; fz: number
  /** Half its length along the heading (centre to nose) and half its width. */
  travelX?: number; travelZ?: number
  halfLength: number; halfWidth: number
  /** Wheels press the entire patch and fade over this extra distance outside it. */
  shoulder?: number
  /** How firmly it touches, 0..1. */
  w: number
  /**
   * How much the plants are parted out from the footprint's middle line, 0..1 (1 when not given).
   * A wheel's patch gives 0: its plants lie along the travel (issue 533).
   */
  part?: number
  /**
   * Radians a second a plant already lying in a track may turn toward this pass (issue 533): a
   * reverse over laid grass does not flip it. Not given: as shipped, a fast turn of a crossed track.
   */
  turnRate?: number
}

/** A plant laid over less than this share of fully may take a new pass's direction at once: it is nearly upright. */
export const SWISH_FREE_TURN = 0.15

const mod = (a: number, n: number): number => ((a % n) + n) % n

/** What `upload` needs of a renderer's backend: three's WebGPU backend, or anything else (skipped). */
interface RowBackend {
  isWebGPUBackend?: boolean
  device?: { queue: { writeTexture(dest: GPUTexelCopyTextureInfo, data: BufferSource, layout: GPUTexelCopyBufferLayout, size: GPUExtent3DDict): void } }
  has?(object: object): boolean
  get?(object: object): { texture?: GPUTexture }
}

export class SwishField {
  /** RGBA: the push direction (x, z) as signed bytes about 128, and the bend scaled to 0..255. */
  readonly data = new Uint8Array(SWISH_N * SWISH_N * 4)
  readonly texture = new THREE.DataTexture(this.data, SWISH_N, SWISH_N, THREE.RGBAFormat, THREE.UnsignedByteType)
  /** Bend per cell: 1 + hold / rise when just pressed, falling to 0. Kept in floats so slow decay is exact. */
  private readonly bend = new Float32Array(SWISH_N * SWISH_N)
  private readonly dirX = new Float32Array(SWISH_N * SWISH_N)
  private readonly dirZ = new Float32Array(SWISH_N * SWISH_N)
  /** The frame each cell last turned in, so several wheels on one track turn it once a frame. */
  private readonly turnedAt = new Uint32Array(SWISH_N * SWISH_N)
  private frame = 1
  /** The bend a byte of 255 stands for: the shader multiplies back by this. */
  top = 1
  /** World cell at the window's low corner, in cells. */
  private ox = NaN
  private oz = NaN
  /** Cell offset in the repeating texture, shifted across world-wrap seams so tracks stay intact. */
  offX = 0
  offZ = 0
  private disposed = false
  /** Compact list of cells with bend > 0 so update() decays only bent cells instead of all 9,216. */
  private readonly activeList = new Int32Array(SWISH_N * SWISH_N)
  private readonly activePos = new Int32Array(SWISH_N * SWISH_N).fill(-1)
  private activeCount = 0
  /** 1 for each texture row written since it last went to the GPU (row r is cells r * SWISH_N onward). */
  private readonly rowDirty = new Uint8Array(SWISH_N)
  private anyDirty = false
  /**
   * Set once `upload` has found the map on a WebGPU device: from then on a change is sent as
   * its rows, not by flagging the whole texture for three to upload again.
   */
  private rowWrites = false
  private readonly dest = { texture: null as unknown as GPUTexture, origin: { x: 0, y: 0 } }
  private readonly layout = { offset: 0, bytesPerRow: ROW_BYTES }
  private readonly size = { width: SWISH_N, height: 1 }
  private uploadQueue: { writeTexture(dest: GPUTexelCopyTextureInfo, data: BufferSource, layout: GPUTexelCopyBufferLayout, size: GPUExtent3DDict): void } | null = null
  private readonly boundWriteRows = (row: number, rows: number): void => {
    this.dest.origin.y = row
    this.layout.offset = row * ROW_BYTES
    this.size.height = rows
    this.uploadQueue!.writeTexture(this.dest, this.data, this.layout, this.size)
  }

  constructor() {
    const t = this.texture
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.magFilter = t.minFilter = THREE.LinearFilter
    t.generateMipmaps = false
    this.clearAll()
    // The first upload is three's, of the whole map.
    this.rowDirty.fill(0)
    t.needsUpdate = true
  }

  /** The window's centre in world metres, for the shader's edge fade. */
  readonly centre = new THREE.Vector2()

  /** True while at least one cell in the track map has non-zero bend. */
  get hasActive(): boolean { return this.activeCount > 0 }

  private addActive(i: number): void {
    if (this.activePos[i] !== -1) return
    const pos = this.activeCount++
    this.activeList[pos] = i
    this.activePos[i] = pos
  }

  private removeActive(i: number): void {
    const pos = this.activePos[i]
    if (pos === -1) return
    const last = --this.activeCount
    if (pos !== last) {
      const moved = this.activeList[last]
      this.activeList[pos] = moved
      this.activePos[moved] = pos
    }
    this.activePos[i] = -1
  }

  private clearCell(i: number): boolean {
    if (this.bend[i] <= 0) return false
    this.removeActive(i)
    this.bend[i] = 0
    this.rowDirty[(i / SWISH_N) | 0] = 1
    const d = this.data, k = i * 4
    d[k] = 128; d[k + 1] = 128; d[k + 2] = 0; d[k + 3] = 255
    return true
  }
  private clearAll(): void {
    this.activeCount = 0
    this.activePos.fill(-1)
    this.bend.fill(0)
    this.rowDirty.fill(1)
    const d = this.data
    for (let i = 0; i < SWISH_N * SWISH_N; i++) {
      const k = i * 4
      d[k] = 128; d[k + 1] = 128; d[k + 2] = 0; d[k + 3] = 255
    }
  }

  /** The bend at a world point, 0..1 as the shader sees it before easing. For tests. */
  bendAt(x: number, z: number): number {
    if (!Number.isFinite(x + z)) return 0
    const i = mod(Math.floor(z / SWISH_CELL) + this.offZ, SWISH_N) * SWISH_N + mod(Math.floor(x / SWISH_CELL) + this.offX, SWISH_N)
    return Math.min(1, this.bend[i])
  }
  /** The push direction stored at a world point, decoded. For tests. */
  pushAt(x: number, z: number): { x: number; z: number } {
    if (!Number.isFinite(x + z)) return { x: 0, z: 0 }
    const i = mod(Math.floor(z / SWISH_CELL) + this.offZ, SWISH_N) * SWISH_N + mod(Math.floor(x / SWISH_CELL) + this.offX, SWISH_N)
    return { x: (this.data[i * 4] - 128) / 127, z: (this.data[i * 4 + 1] - 128) / 127 }
  }

  /**
   * Carry the track window across a toroidal world-wrap seam (`dx`, `dz` metres) without
   * clearing bent cells or uploading the texture: shifting `offX`/`offZ` keeps every bent cell
   * mapped to its existing texel while the shader adds `(offX / SWISH_N, offZ / SWISH_N)` to UV.
   */
  shiftTile(dx: number, dz: number): boolean {
    if (this.disposed || !Number.isFinite(dx + dz)) return false
    const cx = Math.round(dx * INV_SWISH_CELL), cz = Math.round(dz * INV_SWISH_CELL)
    if (Math.abs(cx * SWISH_CELL - dx) > 1e-6 || Math.abs(cz * SWISH_CELL - dz) > 1e-6) return false
    if (Number.isFinite(this.ox)) this.ox += cx
    if (Number.isFinite(this.oz)) this.oz += cz
    this.centre.x += dx
    this.centre.y += dz
    this.offX = mod(this.offX - cx, SWISH_N)
    this.offZ = mod(this.offZ - cz, SWISH_N)
    return true
  }

  /** Reset toroidal UV shift when clearing transient effects between worlds. */
  resetShift(): void {
    this.offX = 0
    this.offZ = 0
  }

  /** Follow the camera, let bent cells rise, then press the footprints in. */
  update(dt: number, camX: number, camZ: number, prints: readonly Footprint[], count: number, rise: number, hold = coverSwishHold.value): void {
    if (this.disposed || !Number.isFinite(camX + camZ)) return
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    const safeRise = Number.isFinite(rise) ? rise : 4
    const safeHold = Number.isFinite(hold) ? hold : coverSwishHold.def.default
    this.follow(camX, camZ)
    this.frame = (this.frame + 1) >>> 0 || 1
    const invRise = 1 / Math.max(0.1, safeRise)
    const top = 1 + Math.max(0, safeHold) * invRise
    let changed = false
    if (this.activeCount > 0 && safeDt > 0) {
      const fall = safeDt * invRise, b = this.bend, d = this.data, dX = this.dirX, dZ = this.dirZ, invTop255 = 255 / top
      const list = this.activeList, rows = this.rowDirty
      for (let idx = this.activeCount - 1; idx >= 0; idx--) {
        const i = list[idx]
        const prev = b[i]
        const v = prev > fall ? prev - fall : 0
        b[i] = v
        const o = i * 4
        let wrote = false
        // During the hold window (prev >= 1 && v >= 1) direction bytes stay at full push (w == 1).
        if (v < 1 || prev < 1) {
          const w = v < 1 ? v : 1
          const nx = (128.5 + 127 * dX[i] * w) | 0
          const nz = (128.5 + 127 * dZ[i] * w) | 0
          if (d[o] !== nx) { d[o] = nx; wrote = true }
          if (d[o + 1] !== nz) { d[o + 1] = nz; wrote = true }
        }
        const nb = ((v < top ? v : top) * invTop255 + 0.5) | 0
        if (d[o + 2] !== nb) { d[o + 2] = nb; wrote = true }
        if (wrote) { rows[(i / SWISH_N) | 0] = 1; changed = true }
        if (v <= 0) this.removeActive(i)
      }
    }
    for (let i = 0; i < count; i++) if (prints[i].w > 0 && this.stamp(prints[i], top, safeDt)) changed = true
    this.top = top
    if (changed) this.changed()
  }

  /** Something was written: WebGL (and WebGPU before the first `upload`) send the whole map. */
  private changed(): void {
    this.anyDirty = true
    if (this.rowWrites) return
    this.texture.needsUpdate = true
    this.rowDirty.fill(0)
    this.anyDirty = false
  }

  /**
   * Hand the rows written since the last call to `write` as runs (first row, row count), runs
   * at most ROW_GAP clean rows apart joined into one, and forget them. Every written row is
   * in exactly one run; the clean rows a run takes in hold what the GPU holds already.
   */
  takeDirtyRows(write: (row: number, rows: number) => void): void {
    if (!this.anyDirty) return
    this.anyDirty = false
    const f = this.rowDirty
    let start = -1, end = -1
    for (let r = 0; r < SWISH_N; r++) {
      if (!f[r]) continue
      f[r] = 0
      if (start >= 0 && r - end - 1 > ROW_GAP) { write(start, end - start + 1); start = -1 }
      if (start < 0) start = r
      end = r
    }
    if (start >= 0) write(start, end - start + 1)
  }

  /**
   * Send what changed to the GPU, at render time (groundcover.ts calls it from a uniform's render
   * update, before three binds the texture for the frame's draws). On WebGPU with the texture
   * made, the changed rows are written into it directly; three is not asked to upload the map
   * again. Otherwise nothing is done here: `changed` has already flagged the whole map.
   */
  upload(renderer: { backend?: unknown }): void {
    if (this.disposed) return
    const backend = renderer.backend as RowBackend | undefined
    if (!backend?.isWebGPUBackend || !backend.device || !backend.has?.(this.texture)) return
    const gpu = backend.get?.(this.texture)?.texture
    if (!gpu) return
    // Until now every change flagged a full upload, which three makes for this frame's draws.
    this.rowWrites = true
    if (!this.anyDirty) return
    this.dest.texture = gpu
    this.uploadQueue = backend.device.queue
    this.takeDirtyRows(this.boundWriteRows)
    this.uploadQueue = null
  }

  /** Move the window so the camera is at its centre, clearing the rows and columns it takes on. */
  private follow(camX: number, camZ: number): void {
    const half = SWISH_N * 0.5
    const ox = Math.floor(camX * INV_SWISH_CELL) - half, oz = Math.floor(camZ * INV_SWISH_CELL) - half
    this.centre.set((ox + half) * SWISH_CELL, (oz + half) * SWISH_CELL)
    if (ox === this.ox && oz === this.oz) return
    const dx = ox - this.ox, dz = oz - this.oz
    this.ox = ox; this.oz = oz
    // Every cell with bend == 0 already holds neutral bytes (128, 128, 0, 255), so when no cell is bent
    // scrolling the window needs zero byte writes and zero 36 KB DataTexture uploads.
    if (this.activeCount === 0) return
    let dirty = false
    if (!Number.isFinite(dx) || !Number.isFinite(dz) || Math.abs(dx) >= SWISH_N || Math.abs(dz) >= SWISH_N) {
      this.clearAll()
      dirty = true
    } else {
      // The cells entering on the leading edge share their indices with those leaving behind.
      const prevOx = ox - dx, prevOz = oz - dz, b = this.bend
      const absDx = dx < 0 ? -dx : dx, absDz = dz < 0 ? -dz : dz
      for (let k = 0; k < absDx; k++) {
        const col = mod((dx > 0 ? prevOx + SWISH_N + k : ox + k) + this.offX, SWISH_N)
        for (let r = 0; r < SWISH_N; r++) {
          const idx = r * SWISH_N + col
          if (b[idx] > 0) { this.clearCell(idx); dirty = true }
        }
      }
      for (let k = 0; k < absDz; k++) {
        const rowOff = mod((dz > 0 ? prevOz + SWISH_N + k : oz + k) + this.offZ, SWISH_N) * SWISH_N
        for (let c = 0; c < SWISH_N; c++) {
          const idx = rowOff + c
          if (b[idx] > 0) { this.clearCell(idx); dirty = true }
        }
      }
    }
    if (dirty) this.changed()
  }

  /**
   * Press one footprint in, swept from where it was last frame to where it is now, so a
   * fast vehicle leaves a continuous track. The lateral offset parts the sides of the track.
   */
  private stamp(p: Footprint, top: number, dt: number): boolean {
    if (!Number.isFinite(p.x + p.z + p.px + p.pz + p.fx + p.fz + p.halfLength + p.halfWidth + p.w)) return false
    if (p.travelX !== undefined && !Number.isFinite(p.travelX)) return false
    if (p.travelZ !== undefined && !Number.isFinite(p.travelZ)) return false
    const mx = p.x - p.px, mz = p.z - p.pz, moved = Math.sqrt(mx * mx + mz * mz)
    // Teleports and respawns are not drives: press only where it is now. Anything a vehicle
    // could cover in the frame (80 m/s, plus slack) is a drive, however slow the frame.
    const sweep = moved < 2 + 80 * Math.max(dt, 1 / 60)
    const invCell = INV_SWISH_CELL
    const steps = sweep ? Math.min(128, Math.max(1, Math.ceil(moved * invCell))) : 1
    const invSteps = 1 / steps
    const reach = Math.max(0, p.halfLength - p.halfWidth)
    const r = p.halfWidth + (p.shoulder ?? 0)
    const core = p.shoulder === undefined ? r * 0.5 : p.halfWidth
    const moving = sweep && moved > 0.06
    const tx = p.travelX ?? (moving ? mx / moved : p.fx)
    const tz = p.travelZ ?? (moving ? mz / moved : p.fz)
    const part = p.part === undefined ? 1 : Math.max(0, Math.min(1, p.part))
    const gentle = p.turnRate !== undefined, gentleTurn = gentle ? Math.max(0, p.turnRate!) * Math.max(0, dt) : 0
    const r2 = r * r, core2 = core * core, invR = 1 / Math.max(r, 0.1), invBand = r > core ? 1 / (r - core) : 0, invTop255 = 255 / top
    const sx = p.fx * (2 * reach), sz = p.fz * (2 * reach), len2 = sx * sx + sz * sz, invLen2 = len2 > 0 ? 1 / len2 : 0
    const oxMin = this.ox, oxMax = oxMin + SWISH_N - 1, ozMin = this.oz, ozMax = ozMin + SWISH_N - 1
    const reachFx = p.fx * reach, reachFz = p.fz * reach
    const padX = Math.abs(reachFx) + r, padZ = Math.abs(reachFz) + r
    // Early-out vehicles completely outside the 48 m camera swish window before sweeping.
    const sweepMinX = (sweep && p.px < p.x ? p.px : p.x) - padX
    const sweepMaxX = (sweep && p.px > p.x ? p.px : p.x) + padX
    const sweepMinZ = (sweep && p.pz < p.z ? p.pz : p.z) - padZ
    const sweepMaxZ = (sweep && p.pz > p.z ? p.pz : p.z) + padZ
    if (
      Math.floor(sweepMaxX * invCell) < oxMin || Math.floor(sweepMinX * invCell) > oxMax ||
      Math.floor(sweepMaxZ * invCell) < ozMin || Math.floor(sweepMinZ * invCell) > ozMax
    ) return false
    const bend = this.bend, dirX = this.dirX, dirZ = this.dirZ, e = this.data
    const limit = Math.min(0.35, dt * 6)
    let hit = false
    for (let s = 1; s <= steps; s++) {
      const f = s * invSteps, cx = sweep ? p.px + mx * f : p.x, cz = sweep ? p.pz + mz * f : p.z
      // The capsule's spine runs from tail to nose.
      const ax = cx - reachFx, az = cz - reachFz
      const i0 = Math.max(Math.floor((cx - padX) * invCell), oxMin), i1 = Math.min(Math.floor((cx + padX) * invCell), oxMax)
      const j0 = Math.max(Math.floor((cz - padZ) * invCell), ozMin), j1 = Math.min(Math.floor((cz + padZ) * invCell), ozMax)
      if (i0 > i1 || j0 > j1) continue
      const colStart = mod(i0 + this.offX, SWISH_N)
      let row = mod(j0 + this.offZ, SWISH_N)
      for (let j = j0; j <= j1; j++) {
        const z = (j + 0.5) * SWISH_CELL, rowOff = row * SWISH_N
        let col = colStart
        for (let i = i0; i <= i1; i++) {
          const x = (i + 0.5) * SWISH_CELL
          // Nearest point on the spine.
          const u = invLen2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * sx + (z - az) * sz) * invLen2)) : 0
          const lx = x - (ax + sx * u), lz = z - (az + sz * u)
          const d2 = lx * lx + lz * lz
          if (d2 < r2) {
            // Only the soft edge needs a square root.
            let fade = 1
            if (d2 > core2) {
              const t = (r - Math.sqrt(d2)) * invBand
              fade = t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t)
            }
            const a = fade * p.w
            if (a > 0) {
              const k = rowOff + col, want = a * top
              const previous = bend[k]
              if (want >= previous) {
                // Gently (issue 533): only a nearly upright plant takes the pass's way at once; one
                // still lying turns toward it at turnRate, so a reverse never flips it over.
                const fresh = gentle ? previous < SWISH_FREE_TURN : previous < 0.55 * want
                const turning = !fresh && s === steps && (gentle ? gentleTurn > 0 && this.turnedAt[k] !== this.frame : moved > 0.06 && dirX[k] * tx + dirZ[k] * tz < 0.4)
                if (turning && gentle) this.turnedAt[k] = this.frame
                if (fresh || turning) {
                  const side = ((z - cz) * tx - (x - cx) * tz) * invR * part
                  const invLen = 1 / Math.sqrt(1 + side * side)
                  const targetX = (tx - side * tz) * invLen, targetZ = (tz + side * tx) * invLen
                  if (fresh) {
                    dirX[k] = targetX
                    dirZ[k] = targetZ
                  } else {
                    // Crossing a fresh track: rotate toward the new pass without reversing in one frame.
                    const from = Math.atan2(dirZ[k], dirX[k])
                    const delta = Math.atan2(targetZ, targetX) - from
                    const turn = delta >= Math.PI || delta <= -Math.PI ? Math.atan2(Math.sin(delta), Math.cos(delta)) : delta
                    const most = gentle ? gentleTurn : limit
                    const angle = from + Math.max(-most, Math.min(most, turn))
                    dirX[k] = Math.cos(angle)
                    dirZ[k] = Math.sin(angle)
                  }
                }
                if (previous <= 0) this.addActive(k)
                bend[k] = want
                const o = k * 4, weight = (want < 1 ? want : 1) * 127
                const nx = (128.5 + dirX[k] * weight) | 0
                const nz = (128.5 + dirZ[k] * weight) | 0
                const nb = ((want < top ? want : top) * invTop255 + 0.5) | 0
                let wrote = false
                if (e[o] !== nx) { e[o] = nx; wrote = true }
                if (e[o + 1] !== nz) { e[o + 1] = nz; wrote = true }
                if (e[o + 2] !== nb) { e[o + 2] = nb; wrote = true }
                if (wrote) { this.rowDirty[row] = 1; hit = true }
              }
            }
          }
          if (++col === SWISH_N) col = 0
        }
        if (++row === SWISH_N) row = 0
      }
    }
    return hit
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    deferTextureDispose(this.texture)
  }
}
