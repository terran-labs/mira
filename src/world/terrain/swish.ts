/**
 * Tracks through the grass: where wheels, treads and a rolling Zorb have pushed plants over.
 *
 * Unlike a hovercraft's downwash (the fluttering benders in groundcover.ts), something that
 * touches the ground pushes plants away from itself and down as it passes, leaves them lying in its
 * track, and they stand back up slowly over a few seconds without wobbling. That needs a
 * memory of where it has been, so this is a small map of the ground round the camera: one
 * cell every SWISH_CELL metres, SWISH_N across, holding how bent each cell is and which way.
 *
 * Each cell's bend is set to full where a vehicle's footprint covers it, held for HOLD
 * seconds, then falls linearly to nothing over `cover.swishRise` seconds (4 by default). The shader eases
 * that with a smoothstep, so a plant starts rising gently, never moves faster than about
 * 1.5 times the average rate, and settles into the wind with zero speed: no overshoot, no pop.
 *
 * The map is addressed by world position modulo its size (the texture repeats), so it never
 * scrolls: when the camera moves, only the rows and columns that come into the window are
 * cleared. All of it is a few thousand byte writes a frame while anything is bent, and
 * nothing at all once everything has stood back up.
 */
import * as THREE from 'three/webgpu'
import { defineParam } from '../../../shared/params'

/** Cells across the map, and metres per cell: 48 m square, the camera at its centre. */
export const SWISH_N = 96
export const SWISH_CELL = 0.5
const INV_SWISH_CELL = 1 / SWISH_CELL

/** Seconds a track stays fully bent before it starts to rise. */
const HOLD = 0.5

export const coverSwishRise = defineParam({ id: 'cover.swishRise', label: 'Grass rises back after wheels, seconds', group: 'Graphics', scope: 'client', default: 4, min: 0.5, max: 10, step: 0.1 })
/** 1 lays plants in a track over by 80 degrees; the shader caps the lean just short of flat. */
export const coverSwishBend = defineParam({ id: 'cover.swishBend', label: 'How far wheels lay the grass over', group: 'Graphics', scope: 'client', default: 1, min: 0, max: 1.1, step: 0.05 })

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
  /** How firmly it touches, 0..1. */
  w: number
}

const mod = (a: number, n: number): number => ((a % n) + n) % n

export class SwishField {
  /** RGBA: the push direction (x, z) as signed bytes about 128, and the bend scaled to 0..255. */
  readonly data = new Uint8Array(SWISH_N * SWISH_N * 4)
  readonly texture = new THREE.DataTexture(this.data, SWISH_N, SWISH_N, THREE.RGBAFormat, THREE.UnsignedByteType)
  /** Bend per cell: 1 + HOLD / rise when just pressed, falling to 0. Kept in floats so slow decay is exact. */
  private readonly bend = new Float32Array(SWISH_N * SWISH_N)
  private readonly dirX = new Float32Array(SWISH_N * SWISH_N)
  private readonly dirZ = new Float32Array(SWISH_N * SWISH_N)
  /** The bend a byte of 255 stands for: the shader multiplies back by this. */
  top = 1
  /** World cell at the window's low corner, in cells. */
  private ox = NaN
  private oz = NaN
  /** Compact list of cells with bend > 0 so update() decays only bent cells instead of all 9,216. */
  private readonly activeList = new Int32Array(SWISH_N * SWISH_N)
  private readonly activePos = new Int32Array(SWISH_N * SWISH_N).fill(-1)
  private activeCount = 0

  constructor() {
    const t = this.texture
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.magFilter = t.minFilter = THREE.LinearFilter
    t.generateMipmaps = false
    this.clearAll()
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
    const d = this.data, k = i * 4
    d[k] = 128; d[k + 1] = 128; d[k + 2] = 0; d[k + 3] = 255
    return true
  }
  private clearAll(): void {
    this.activeCount = 0
    this.activePos.fill(-1)
    this.bend.fill(0)
    const d = this.data
    for (let i = 0; i < SWISH_N * SWISH_N; i++) {
      const k = i * 4
      d[k] = 128; d[k + 1] = 128; d[k + 2] = 0; d[k + 3] = 255
    }
  }

  /** The bend at a world point, 0..1 as the shader sees it before easing. For tests. */
  bendAt(x: number, z: number): number {
    const i = mod(Math.floor(z / SWISH_CELL), SWISH_N) * SWISH_N + mod(Math.floor(x / SWISH_CELL), SWISH_N)
    return Math.min(1, this.bend[i])
  }
  /** The push direction stored at a world point, decoded. For tests. */
  pushAt(x: number, z: number): { x: number; z: number } {
    const i = mod(Math.floor(z / SWISH_CELL), SWISH_N) * SWISH_N + mod(Math.floor(x / SWISH_CELL), SWISH_N)
    return { x: (this.data[i * 4] - 128) / 127, z: (this.data[i * 4 + 1] - 128) / 127 }
  }

  /** Follow the camera, let bent cells rise, then press the footprints in. */
  update(dt: number, camX: number, camZ: number, prints: readonly Footprint[], count: number, rise: number): void {
    this.follow(camX, camZ)
    const invRise = 1 / Math.max(0.1, rise)
    const top = 1 + HOLD * invRise
    let changed = false
    if (this.activeCount > 0 && dt > 0) {
      const fall = dt * invRise, b = this.bend, d = this.data, dX = this.dirX, dZ = this.dirZ, invTop255 = 255 / top
      const list = this.activeList
      for (let idx = this.activeCount - 1; idx >= 0; idx--) {
        const i = list[idx]
        const prev = b[i]
        const v = prev > fall ? prev - fall : 0
        b[i] = v
        const o = i * 4
        // During the HOLD window (prev >= 1 && v >= 1) direction bytes stay at full push (w == 1).
        if (v < 1 || prev < 1) {
          const w = v < 1 ? v : 1
          const nx = (128.5 + 127 * dX[i] * w) | 0
          const nz = (128.5 + 127 * dZ[i] * w) | 0
          if (d[o] !== nx) { d[o] = nx; changed = true }
          if (d[o + 1] !== nz) { d[o + 1] = nz; changed = true }
        }
        const nb = ((v < top ? v : top) * invTop255 + 0.5) | 0
        if (d[o + 2] !== nb) { d[o + 2] = nb; changed = true }
        if (v <= 0) this.removeActive(i)
      }
    }
    for (let i = 0; i < count; i++) if (prints[i].w > 0 && this.stamp(prints[i], top, dt)) changed = true
    this.top = top
    if (changed) this.texture.needsUpdate = true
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
        const col = mod(dx > 0 ? prevOx + SWISH_N + k : ox + k, SWISH_N)
        for (let r = 0; r < SWISH_N; r++) {
          const idx = r * SWISH_N + col
          if (b[idx] > 0) { this.clearCell(idx); dirty = true }
        }
      }
      for (let k = 0; k < absDz; k++) {
        const rowOff = mod(dz > 0 ? prevOz + SWISH_N + k : oz + k, SWISH_N) * SWISH_N
        for (let c = 0; c < SWISH_N; c++) {
          const idx = rowOff + c
          if (b[idx] > 0) { this.clearCell(idx); dirty = true }
        }
      }
    }
    if (dirty) this.texture.needsUpdate = true
  }

  /**
   * Press one footprint in, swept from where it was last frame to where it is now, so a
   * fast vehicle leaves a continuous track. The lateral offset parts the sides of the track.
   */
  private stamp(p: Footprint, top: number, dt: number): boolean {
    const mx = p.x - p.px, mz = p.z - p.pz, moved = Math.sqrt(mx * mx + mz * mz)
    // Teleports and respawns are not drives: press only where it is now. Anything a vehicle
    // could cover in the frame (80 m/s, plus slack) is a drive, however slow the frame.
    const sweep = moved < 2 + 80 * Math.max(dt, 1 / 60)
    const invCell = INV_SWISH_CELL
    const steps = sweep ? Math.min(128, Math.max(1, Math.ceil(moved * invCell))) : 1
    const invSteps = 1 / steps
    const r = p.halfWidth, reach = Math.max(0, p.halfLength - r)
    const moving = sweep && moved > 0.06
    const tx = p.travelX ?? (moving ? mx / moved : p.fx)
    const tz = p.travelZ ?? (moving ? mz / moved : p.fz)
    const r2 = r * r, rHalf = r * 0.5, rHalf2 = rHalf * rHalf, invR = 1 / Math.max(r, 0.1), invBand = r > 0 ? 2 / r : 0, invTop255 = 255 / top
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
      const colStart = mod(i0, SWISH_N)
      let row = mod(j0, SWISH_N)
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
            // Core cells (d2 <= (r*0.5)^2) have smooth(r, r*0.5, d) == 1 without taking sqrt.
            let fade = 1
            if (d2 > rHalf2) {
              const t = (r - Math.sqrt(d2)) * invBand
              fade = t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t)
            }
            const a = fade * p.w
            if (a > 0) {
              const k = rowOff + col, want = a * top
              const previous = bend[k]
              if (want >= previous) {
                const fresh = previous < 0.55 * want
                const turning = !fresh && s === steps && moved > 0.06 && dirX[k] * tx + dirZ[k] * tz < 0.4
                if (fresh || turning) {
                  const side = ((z - cz) * tx - (x - cx) * tz) * invR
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
                    const angle = from + Math.max(-limit, Math.min(limit, turn))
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
                if (e[o] !== nx) { e[o] = nx; hit = true }
                if (e[o + 1] !== nz) { e[o + 1] = nz; hit = true }
                if (e[o + 2] !== nb) { e[o + 2] = nb; hit = true }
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

  dispose(): void { this.texture.dispose() }
}
