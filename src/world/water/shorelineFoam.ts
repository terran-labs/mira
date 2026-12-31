/** A local history of breakers. Positive distances are in the water, in metres. */
import * as T from 'three/webgpu'
import { abs, faceDirection, float, Fn, If, max, mix, renderGroup, smoothstep, texture, uniform } from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { swashPulse, swashCrest } from './swash'
import { liquidWaves } from './liquidWaves'
import { INLAND_BODY, SEA_BODY } from './localSurface'
import { waterSeaFrozen } from './params'
import { qualityLevel, resolvedQualityProfile } from '../../core/quality'
import { alpineIceLine } from '../terrain/alpineIce'
import type { TerrainData } from '../terrain/generate'
import { isLandlocked } from '../terrain/settings'
import { seaWake, WAKE_CELL, WAKE_N } from '../terrain/seaWake'
import type { WaterBed } from './bed'
import type { CanopyWorld } from './canopyBed'
import { currentSeaDetailSnapshot } from './seaDetail'
import { waterTime } from './seaWaves'

export const waterShoreFoamTile = defineParam({
  id: 'water.shoreFoamTile', label: 'Local breaking foam', group: 'Water', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})

const N = 256, CELLS = N * N, SPAN = 64, RATE = N / SPAN, BAND = 2.5
const clamp = (v: number) => Math.max(0, Math.min(1, v))
const wrap = (i: number, n: number) => i - Math.floor(i / n) * n

export function hasCoast(settings: CanopyWorld['settings']): boolean {
  return !settings.dry && !isLandlocked(settings)
}

/**
 * Slice the same triangles that meet the sea, including tilted rocks and the legs of
 * a base. Using the footprint of the deck would put a foam ring across open water.
 * Only the narrow band reached by breakers needs an exact nearest segment.
 */
export class ShorelineTile {
  readonly distance = new Float32Array(CELLS)
  readonly depth = new Float32Array(CELLS)
  private readonly crossings = new Int16Array(CELLS)
  private readonly rock = new Uint8Array(CELLS)
  private readonly normalX = new Float32Array(CELLS)
  private readonly normalZ = new Float32Array(CELLS)
  private readonly source = new Float32Array(CELLS)
  private readonly phase = new Float32Array(CELLS)
  private readonly decay = new Float32Array(CELLS)
  private readonly matrix = new T.Matrix4()
  private readonly a = new T.Vector3()
  private readonly d = new T.Vector3()
  private readonly b = new T.Vector3()
  private readonly c = new T.Vector3()
  private readonly bounds = new T.Sphere()
  private previous = new Float32Array(CELLS)
  private next = new Float32Array(CELLS)
  readonly pixels = new Uint8Array(CELLS * 2)
  x = NaN
  z = NaN
  private tick = -1
  private level = NaN
  private lastBuild = -Infinity
  private breaking = false
  // The scanline crossings are scratch once the distance pass finishes.
  private readonly bank = new Uint16Array(this.crossings.buffer)
  private bankCount = 0
  private draining = false
  private live = false

  private segment(x: number, z: number, u: number, v: number, solid: boolean) {
    const dx = u - x, dz = v - z
    const inv = 1 / (dx * dx + dz * dz || 1)
    // Signed scanline crossings fill the interiors, including a pier spanning a tile edge.
    if (solid && dz !== 0) {
      const end = Math.min(N, Math.ceil(Math.max(z, v) * RATE - .5))
      for (let j = Math.max(0, Math.ceil(Math.min(z, v) * RATE - .5)); j < end; j++) {
        const i = Math.max(0, Math.ceil((x + ((j + .5) / RATE - z) * dx / dz) * RATE - .5))
        if (i < N) this.crossings[j * N + i] += dz > 0 ? 1 : -1
      }
    }
    const left = Math.max(0, Math.floor((Math.min(x, u) - BAND) * RATE))
    const right = Math.min(N, Math.ceil((Math.max(x, u) + BAND) * RATE))
    const end = Math.min(N, Math.ceil((Math.max(z, v) + BAND) * RATE))
    for (let j = Math.max(0, Math.floor((Math.min(z, v) - BAND) * RATE)); j < end; j++) {
      const rz = (j + .5) / RATE - z
      for (let i = left; i < right; i++) {
        const rx = (i + .5) / RATE - x
        const t = clamp((rx * dx + rz * dz) * inv)
        const ex = rx - t * dx, ez = rz - t * dz, k = j * N + i
        const d2 = ex * ex + ez * ez
        if (d2 < this.distance[k]) {
          this.distance[k] = d2
          this.rock[k] = Number(solid)
        }
      }
    }
  }

  private slice(a: T.Vector3, b: T.Vector3, c: T.Vector3, solid: boolean) {
    const sa = a.y > this.level, sb = b.y > this.level, sc = c.y > this.level
    if (sa === sb && sb === sc) return
    // Rotate so a is the lone vertex on its side of the plane. Preserve winding.
    if (sa === sb) { const tmp = a; a = c; c = b; b = tmp }
    else if (sa === sc) { const tmp = a; a = b; b = c; c = tmp }
    const t = (this.level - a.y) / (b.y - a.y), r = (this.level - a.y) / (c.y - a.y)
    const x = a.x - this.x, z = a.z - this.z
    const bx = x + t * (b.x - a.x), bz = z + t * (b.z - a.z)
    const cx = x + r * (c.x - a.x), cz = z + r * (c.z - a.z)
    if (a.y > this.level) this.segment(bx, bz, cx, cz, solid)
    else this.segment(cx, cz, bx, bz, solid)
  }

  private terrain(bed: WaterBed) {
    const { width: n } = bed.texture.image
    const data = bed.texture.image.data as Uint16Array
    const step = bed.size / n, half = bed.size / 2, height = T.DataUtils.fromHalfFloat
    const { a, b, c, d } = this
    // Height and contour use the same anti-diagonal split as surface.ts. Include
    // triangles beyond the window so an approaching shoreline already has a normal.
    for (let j = Math.floor((this.z + half - BAND) / step); j * step < this.z + half + SPAN + BAND; j++) {
      const z = j * step - half, row = wrap(j, n) * n, below = wrap(j + 1, n) * n
      const top = Math.max(0, Math.ceil((z - this.z) * RATE - .5))
      const end = Math.min(N, Math.ceil((z + step - this.z) * RATE - .5))
      for (let i = Math.floor((this.x + half - BAND) / step); i * step < this.x + half + SPAN + BAND; i++) {
        const x = i * step - half, l = wrap(i, n), r = wrap(i + 1, n)
        a.set(x, height(data[row + l]) + bed.reference, z)
        b.set(x + step, height(data[row + r]) + bed.reference, z)
        c.set(x, height(data[below + l]) + bed.reference, z + step)
        d.set(x + step, height(data[below + r]) + bed.reference, z + step)
        this.slice(a, b, c, false)
        this.slice(d, c, b, false)
        const left = Math.max(0, Math.ceil((x - this.x) * RATE - .5))
        const right = Math.min(N, Math.ceil((x + step - this.x) * RATE - .5))
        for (let iz = top; iz < end; iz++) {
          const v = (this.z + (iz + .5) / RATE - z) / step
          for (let ix = left; ix < right; ix++) {
            const u = (this.x + (ix + .5) / RATE - x) / step
            this.depth[iz * N + ix] = this.level - (u + v <= 1
              ? a.y + (b.y - a.y) * u + (c.y - a.y) * v
              : d.y + (c.y - d.y) * (1 - u) + (b.y - d.y) * (1 - v))
          }
        }
      }
    }
  }

  private readonly obstacle = (object: T.Object3D) => {
    const mesh = object as T.InstancedMesh
    if (!mesh.isMesh) return
    const name = mesh.name
    if (!(name.startsWith('granite-') || name.startsWith('alpine-outcrop-') || name === 'benthic-rock'
      || (name.startsWith('space-base-') && name.includes('-solid-lod')))) return
    const geo = mesh.geometry, pos = geo.attributes.position, idx = geo.index
    if (!pos) return
    if (!geo.boundingSphere) geo.computeBoundingSphere()
    const { matrix, bounds, a, b, c } = this
    for (let i = 0; i < (mesh.isInstancedMesh ? mesh.count : 1); i++) {
      if (mesh.isInstancedMesh) { mesh.getMatrixAt(i, matrix); matrix.premultiply(mesh.matrixWorld) }
      else matrix.copy(mesh.matrixWorld)
      bounds.copy(geo.boundingSphere!).applyMatrix4(matrix)
      if (Math.abs(bounds.center.y - this.level) > bounds.radius ||
        Math.max(Math.abs(bounds.center.x - this.x - 32), Math.abs(bounds.center.z - this.z - 32)) > bounds.radius + 32 + BAND) continue
      for (let k = 0; k < (idx?.count ?? pos.count); k += 3) {
        a.fromBufferAttribute(pos, idx ? idx.getX(k) : k).applyMatrix4(matrix)
        b.fromBufferAttribute(pos, idx ? idx.getX(k + 1) : k + 1).applyMatrix4(matrix)
        c.fromBufferAttribute(pos, idx ? idx.getX(k + 2) : k + 2).applyMatrix4(matrix)
        this.slice(a, b, c, true)
      }
    }
  }

  /** Rows slide by whole texels. Newly exposed strips start empty, even after a camera cut. */
  recenter(cx: number, cz: number, level: number, bed: WaterBed, scene?: T.Scene) {
    const x = Math.round(cx / 2) * 2 - SPAN / 2, z = Math.round(cz / 2) * 2 - SPAN / 2
    const dx = Math.round((x - this.x - bed.size * Math.round((x - this.x) / bed.size)) * RATE)
    const dz = Math.round((z - this.z - bed.size * Math.round((z - this.z) / bed.size)) * RATE)
    if (dx || dz) {
      this.next.fill(0)
      const left = Math.max(0, -dx), right = Math.min(N, N - dx)
      for (let j = Math.max(0, -dz); j < Math.min(N, N - dz); j++) {
        for (let i = left; i < right; i++) this.next[j * N + i] = this.previous[(j + dz) * N + i + dx]
      }
      this.swap()
    }
    this.x = x; this.z = z; this.level = level
    this.crossings.fill(0); this.rock.fill(0); this.distance.fill(BAND * BAND)
    this.terrain(bed)
    scene?.traverseVisible(this.obstacle)
    let winding = 0
    for (let k = 0; k < CELLS; k++) {
      if (k % N === 0) winding = 0
      winding += this.crossings[k]
      const wet = this.depth[k] > 0 && !winding
      this.distance[k] = Math.sqrt(this.distance[k]) * (wet ? 1 : -1)
      // The dry half of the history never carries foam. Negative values
      // store wet sand there and travel with the same whole-cell recenter.
      if (wet !== (this.previous[k] > 0) || k < N || k >= CELLS - N || k % N === 0 || k % N === N - 1) this.previous[k] = 0
      this.pixels[2 * k + 1] = Math.round((.5 + this.distance[k] / (2 * BAND)) * 255)
    }
    this.breaking = false
    this.bankCount = 0
    for (let k = N; k < CELLS - N; k++) {
      const d = this.distance[k], h = this.depth[k]
      this.source[k] = 0
      if (d <= 0) {
        // Leave a texel diagonal plus the foam mask feather clear. Otherwise
        // bilinear filtering can draw a white line of sand in the water.
        if (d < -.45 && h <= 0 && h > -1.65 && !this.rock[k]) {
          this.bank[this.bankCount++] = k
          this.phase[k] = .92 + .08 * Math.sin((x + (k % N) / RATE) * .7 + (z + (k >> 8) / RATE) * .5)
        }
        continue
      }
      this.normalX[k] = (this.distance[k + 1] - this.distance[k - 1]) * RATE * .5
      this.normalZ[k] = (this.distance[k + N] - this.distance[k - N]) * RATE * .5
      if (h >= 1.5 && !this.rock[k]) {
        this.phase[k] = 0
        this.decay[k] = .98
        continue
      }
      const px = x + (k % N + .5) / RATE, pz = z + ((k >> 8) + .5) / RATE
      // Interference between two oblique ripples leaves cells that open at different rates.
      const cell = Math.sin(px * 3.1 + Math.sin(pz * 4)) * Math.sin(pz * 4.7 - px * 1.6)
      this.decay[k] = .979 + cell * .009
      const rim = this.rock[k] ? clamp(1 - d / 1.35) : 0
      const surf = clamp(1 - h / 1.5) * (.12 + .88 * clamp(1 - d / BAND))
      this.source[k] = Math.max(rim, surf) * (.78 + .22 * cell)
      if (this.source[k] > 0) this.breaking = true
      this.phase[k] = 2.6 * d + .45 * Math.sin(px * .8 + pz * .55) + .35 * cell
    }
  }
  private swap() {
    const tmp = this.previous
    this.previous = this.next
    this.next = tmp
  }

  // Remember the pressure at each world cell so a parked hull leaves no permanent froth.
  private readonly pressure = new Float32Array(WAKE_N * WAKE_N)
  // Per-cell cover-change seed bilinearly sampled onto the foam tile (no per-cell dot stamps).
  private readonly hullSeed = new Float32Array(WAKE_N * WAKE_N)

  /** Seed the history through the same wet mask used for propagation. */
  wake(x: number, z: number, strength: number) {
    if (!(strength > 0) || !Number.isFinite(x + z + strength)) return
    const u = (x - this.x) * RATE, v = (z - this.z) * RATE
    for (let j = Math.max(1, Math.floor(v - 3)); j < Math.min(N - 1, v + 3); j++) {
      for (let i = Math.max(1, Math.floor(u - 3)); i < Math.min(N - 1, u + 3); i++) {
        const k = j * N + i, dx = i + .5 - u, dz = j + .5 - v
        if (this.distance[k] <= 0) continue
        this.previous[k] = Math.max(this.previous[k], clamp(strength) * clamp(1 - (dx * dx + dz * dz) / 9))
        this.live = true
      }
    }
  }

  private hulls() {
    if (!seaWake.hasActive) { this.pressure.fill(0); return }
    const cxStart = Math.floor((this.x + 1.5 / RATE) / WAKE_CELL - .5)
    const cxEnd = Math.floor((this.x + (N - 1.5) / RATE) / WAKE_CELL - .5) + 1
    const czStart = Math.floor((this.z + 1.5 / RATE) / WAKE_CELL - .5)
    const czEnd = Math.floor((this.z + (N - 1.5) / RATE) / WAKE_CELL - .5) + 1
    let minCx = Infinity, maxCx = -Infinity, minCz = Infinity, maxCz = -Infinity
    for (let cz = czStart; cz <= czEnd; cz++) {
      const wz = (cz + .5) * WAKE_CELL
      const row = wrap(cz, WAKE_N) * WAKE_N
      for (let cx = cxStart; cx <= cxEnd; cx++) {
        const wx = (cx + .5) * WAKE_CELL
        const idx = row + wrap(cx, WAKE_N)
        const cover = seaWake.coverAt(wx, wz)
        const change = Math.abs(cover - this.pressure[idx])
        this.pressure[idx] = cover
        let strength = 0
        if (change > .01 && Math.abs(seaWake.touchAt(wx, wz) - this.level) <= seaWake.spanAt(wx, wz) + .12) {
          strength = Math.min(.8, change * 2.5)
          if (cx < minCx) minCx = cx
          if (cx > maxCx) maxCx = cx
          if (cz < minCz) minCz = cz
          if (cz > maxCz) maxCz = cz
        }
        this.hullSeed[idx] = strength
      }
    }
    if (minCx > maxCx) return
    const seed = this.hullSeed
    const i0 = Math.max(1, Math.floor(((minCx - .5) * WAKE_CELL - this.x) * RATE))
    const i1 = Math.min(N - 1, Math.ceil(((maxCx + 1.5) * WAKE_CELL - this.x) * RATE))
    const j0 = Math.max(1, Math.floor(((minCz - .5) * WAKE_CELL - this.z) * RATE))
    const j1 = Math.min(N - 1, Math.ceil(((maxCz + 1.5) * WAKE_CELL - this.z) * RATE))
    for (let j = j0; j < j1; j++) {
      const gz = (this.z + (j + .5) / RATE) / WAKE_CELL - .5
      const cz0 = Math.floor(gz), fz = gz - cz0, mz = 1 - fz
      const row0 = wrap(cz0, WAKE_N) * WAKE_N
      const row1 = wrap(cz0 + 1, WAKE_N) * WAKE_N
      const rowBase = j * N
      for (let i = i0; i < i1; i++) {
        const k = rowBase + i
        if (this.distance[k] <= 0) continue
        const gx = (this.x + (i + .5) / RATE) / WAKE_CELL - .5
        const cx0 = Math.floor(gx), fx = gx - cx0
        const col0 = wrap(cx0, WAKE_N), col1 = wrap(cx0 + 1, WAKE_N)
        const s0 = seed[row0 + col0] + (seed[row0 + col1] - seed[row0 + col0]) * fx
        const s1 = seed[row1 + col0] + (seed[row1 + col1] - seed[row1 + col0]) * fx
        const strength = s0 * mz + s1 * fz
        if (strength > 0) {
          if (strength > this.previous[k]) this.previous[k] = strength
          this.live = true
        }
      }
    }
  }

  /** One 60 Hz semi-Lagrangian step. Each backtrace stays within one cell. */
  step(t: number, wx: number, wz: number, runup = 0) {
    const old = this.previous, out = this.next
    this.live = false
    out.fill(0)
    // No advection on land. An advancing sheet soaks the bank quickly.
    // After the crest passes, drain with a 1.3 second time constant.
    const cells = runup > 0 || this.draining ? this.bankCount : 0
    this.draining = false
    for (let i = 0; i < cells; i++) {
      const k = this.bank[i]
      const reach = runup * this.phase[k]
      const wash = clamp((reach + this.depth[k]) * 4)
      const wet = Math.max(-old[k] * .987, wash * wash * (3 - 2 * wash))
      if (wet > .002) { out[k] = -wet; this.draining = true }
    }
    for (let j = 1; j < N - 1; j++) {
      for (let k = j * N + 1; k < j * N + N - 1; k++) {
        if (this.distance[k] <= 0) continue
        const src = this.source[k]
        if (!src && !old[k] && !old[k - 1] && !old[k + 1] && !old[k - N] && !old[k + N]) continue
        const nx = this.normalX[k], nz = this.normalZ[k]
        const lee = this.rock[k] ? clamp(nx * wx + nz * wz) * clamp(1 - this.distance[k] / BAND) : 0
        const pulse = .5 + .5 * Math.sin(this.phase[k] + t * 2.2)
        const push = (.25 + pulse * .6) * (1 - lee) * RATE / 60
        const dx = (wx * .55 - nx) * push, dz = (wz * .55 - nz) * push
        const ix = dx > 0 ? -1 : 1, iz = dz > 0 ? -N : N
        const a = Math.abs(dx), b = Math.abs(dz)
        const h = old[k] + (Math.max(0, old[k + ix]) - old[k]) * a
        const v = Math.max(0, old[k + iz]) * (1 - a) + Math.max(0, old[k + iz + ix]) * a
        const retained = (h + (v - h) * b) * this.decay[k]
        const f = Math.max(retained, src * pulse * pulse * (1 - .85 * lee))
        if (f > .002) { out[k] = f; this.live = true }
      }
    }
    this.swap()
  }

  density(i: number, j: number) { return Math.max(0, this.previous[j * N + i]) }

  update(cx: number, cz: number, level: number, time: number, bed: WaterBed, scene: T.Scene, runup = 0) {
    const target = Math.floor(time * 60)
    if (!Number.isFinite(cx + cz + level + target)) return false
    const moved = Math.max(Math.abs(cx - this.x - 32), Math.abs(cz - this.z - 32)) > 1
    if (target === this.tick && level === this.level && !moved) return false
    if (level !== this.level || moved || time - this.lastBuild > 2) {
      this.recenter(cx, cz, level, bed, scene)
      this.lastBuild = time
    }
    if (this.tick < 0 || target < this.tick || target - this.tick > 60) {
      this.previous.fill(0)
      this.tick = target - 1
    }
    this.tick = Math.max(this.tick, target - 4)
    if (target > this.tick) this.hulls()
    const dirty = this.live || this.breaking
    if (dirty) {
      const wind = currentSeaDetailSnapshot()
      while (this.tick < target) this.step(++this.tick / 60, wind.windCos, wind.windSin, runup)
      for (let k = 0; k < CELLS; k++) this.pixels[2 * k] = Math.abs(this.previous[k]) * 255 + .5
    } else this.tick = target
    return dirty
  }

  get active() { return this.live || this.breaking }
}

// The terrain draws before the water. Both passes ask the same window to
// advance the active world's tile and the simulation rejects duplicate ticks.
const state = new T.Vector4()
let refresh: ((p: T.Vector3, scene: T.Scene, gpu: boolean) => void) | undefined
let sharedMap: T.DataTexture | undefined
// Keep the river placeholder and sea bindings identical so the two water
// materials share one WebGPU pipeline during entry.
function foamTexture(size: number) {
  const map = new T.DataTexture(new Uint8Array(size * size * 2), size, size, T.RGFormat)
  map.magFilter = map.minFilter = T.LinearFilter
  map.name = 'Shoreline foam'
  map.needsUpdate = true
  return map
}

export function shorelineMap() {
  return sharedMap ??= foamTexture(N)
}

// The terrain and ocean read the same state through separate uniform nodes.
// Allocate the ocean node alongside the river placeholder in createShoreFoam.
// Three orders the render block by node ID, so reusing the terrain node there
// would change the ocean layout and compile a second water pipeline.
const activeWindow = () => uniform(state).setGroup(renderGroup).onRenderUpdate(({ camera, scene, renderer }) => {
  state.z = state.w = 0
  if (camera && scene && waterShoreFoamTile.value && qualityLevel.value >= 3 && !waterSeaFrozen.value) {
    refresh?.(camera.position, scene, (renderer?.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend === true)
  }
  return state
})

export const shoreWindow = activeWindow()

export function createShoreFoam(level: { readonly value: number } | null) {
  let bed: WaterBed | undefined, coast = false, tile: ShorelineTile | undefined
  let lakes: CanopyWorld['inlandLakes']
  let oldLevel = NaN, iceLine = Infinity
  const update = (p: T.Vector3, scene: T.Scene, gpu: boolean) => {
    if (!bed || !level || !sharedMap) return
    const swash = gpu && resolvedQualityProfile() === 'desktop'
    let y = level.value
    if (!coast) {
      if (!swash || !lakes) return
      let best = Infinity
      for (const lake of lakes) {
        if (lake.surface >= iceLine) continue
        const dx = lake.x - p.x, dz = lake.z - p.z
        const d = Math.hypot(dx - Math.round(dx / bed.size) * bed.size, dz - Math.round(dz / bed.size) * bed.size)
        if (d <= lake.radius + 32 && d < best) { best = d; y = lake.surface }
      }
      if (!Number.isFinite(best)) return
    }
    if (Math.abs(p.y - y) > 80) return
    if (!tile || Math.abs(oldLevel - y) > 2) {
      tile = new ShorelineTile()
      sharedMap.image.data = tile.pixels
      sharedMap.needsUpdate = true
    }
    oldLevel = y
    const time = waterTime()
    let runup = 0
    if (swash) {
      const field = liquidWaves(coast ? SEA_BODY : INLAND_BODY)
      const crest = swashCrest(field, p.x, p.z)
      let amplitude = 0
      for (const c of field.components) amplitude += c.amplitude
      const strength = Math.min(1, amplitude * (coast ? 6 : 40))
      runup = strength * (.08 + (coast ? 1.38 : 1.08) * swashPulse(time, crest))
    }
    if (tile.update(p.x, p.z, y, time, bed, scene, runup)) sharedMap.needsUpdate = true
    state.set(tile.x + 32, tile.z + 32, Number(tile.active && coast), Number(tile.active && swash))
  }
  let inert: T.DataTexture | undefined
  const window = level ? activeWindow() : uniform(new T.Vector4()).setGroup(renderGroup)
  return {
    setBed(value: WaterBed) { bed = value; coast = false; tile = undefined; lakes = undefined },
    setWorld(world: CanopyWorld & Partial<Pick<TerrainData, 'layout'>>) {
      iceLine = world.layout ? alpineIceLine({ settings: world.settings, layout: world.layout }) : Infinity
      coast = hasCoast(world.settings)
      lakes = world.settings.dry ? undefined : world.inlandLakes
      if (level) refresh = update
    },
    dispose() {
      if (refresh === update) refresh = undefined
      inert?.dispose()
      tile = undefined
      bed = undefined
    },
    foam(at: T.Node<'vec2'>, lace: () => T.Node<'float'>, streak?: () => T.Node<'float'>) {
      const sampler = texture(level ? shorelineMap() : (inert ??= foamTexture(1)))
      return Fn(() => {
        const result = float(0).toVar()
        const delta = at.sub(window.xy).toVar()
        const edge = max(abs(delta.x), abs(delta.y)).toVar()
        If(faceDirection.greaterThan(0).and(window.z.greaterThan(0)).and(edge.lessThan(32)), () => {
          const data = sampler.sample(delta.div(SPAN).add(.5)).level(float(0)).rg.toVar()
          If(data.x.greaterThan(.01), () => {
            // Tear openings in the advancing edge. The fine noise cannot light a dry texel.
            const mask = smoothstep(.06, .36, data.x.sub(abs(lace()).mul(.54))).toVar()
            if (streak) {
              // Phase 1C (#1431): keep fresh dense breakers solid while breaking aged advected
              // foam trails into downwind Langmuir streaks. Zero cost when data.x <= 0.01.
              const freshK = smoothstep(0.42, 0.82, data.x)
              const streakBand = float(0.35).add(streak().mul(0.5).add(0.5).clamp(0, 1).mul(0.65))
              mask.mulAssign(mix(streakBand, float(1), freshK))
            }
            const wet = smoothstep(.49, .54, data.y)
            result.assign(mask.mul(wet).mul(smoothstep(24, 32, edge).oneMinus()))
          })
        })
        return result
      })()
    },
  }
}
