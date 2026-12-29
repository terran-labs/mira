import { BufferGeometry, Float32BufferAttribute, type Vector3 } from 'three/webgpu'
import type { TerrainData } from './generate'
import { KIND_ALPINE, KIND_VOLCANIC } from './settings'
import { smoothstep } from './noise'

/** The last metre of water elevation settles into the stationary ice edge. */
export const ICE_WAVE_BLEND = 1

export function alpineIceWaveScale(line: number, level: number): number {
  if (line === -Infinity) return 0
  return Number.isFinite(line) ? smoothstep(0, ICE_WAVE_BLEND, line - level) : 1
}

export function terrainSnowHeight(data: Pick<TerrainData, 'settings' | 'layout'>): number {
  const line = data.settings.snowLine
  return line >= 2 ? 1e6 : data.layout.summitHeight * line
}

/** A frozen world has ice at every inland water elevation, even below sea level. */
export function alpineIceLine(data: Pick<TerrainData, 'settings' | 'layout'>, frozen = false): number {
  if (frozen && data.settings.kind !== KIND_VOLCANIC) return -Infinity
  return data.settings.kind === KIND_ALPINE && data.settings.alpineIceLine === 1 && data.settings.snowLine < 2
    ? terrainSnowHeight(data)
    : Infinity
}

type WaterParts = { ice?: BufferGeometry; water?: BufferGeometry }

/**
 * Cut the existing water triangles at their surveyed elevation, preserving ribbon attributes.
 * Ice and water share the same edge, including where that edge crosses diagonally through a reach.
 * Whole lakes and reaches keep their existing geometry and the caller retains ownership.
 */
export function splitWaterAtIceLine(geometry: BufferGeometry, line: number): WaterParts {
  if (line === -Infinity) return { ice: geometry }
  if (!Number.isFinite(line)) return { water: geometry }
  geometry.computeBoundingBox()
  const bounds = geometry.boundingBox!
  if (bounds.max.y < line) return { water: geometry }
  if (bounds.min.y >= line) return { ice: geometry }
  const position = geometry.getAttribute('position')
  const sourceIndex = geometry.getIndex()
  const attrs = Object.entries(geometry.attributes)
  const indexCount = sourceIndex?.count ?? position.count
  const above = (i: number) => position.getY(i) >= line
  const makeSide = (ice: boolean) => {
    const vertices = new Map<number, number>()
    const crossings = new Map<number, number>()
    const values = attrs.map((): number[] => [])
    const indices: number[] = []
    let vertexCount = 0
    const add = (i: number, j: number): number => {
      if (position.getY(i) === line) j = i
      else if (position.getY(j) === line) i = j
      const same = i === j
      const a = Math.min(i, j), b = Math.max(i, j)
      const map = same ? vertices : crossings
      const key = same ? a : a * position.count + b
      const previous = map.get(key)
      if (previous !== undefined) return previous
      const result = vertexCount++
      map.set(key, result)
      const t = same ? 0 : (line - position.getY(a)) / (position.getY(b) - position.getY(a))
      for (let k = 0; k < attrs.length; k++) {
        const [name, attr] = attrs[k]
        for (let component = 0; component < attr.itemSize; component++) {
          const from = attr.getComponent(a, component)
          const to = attr.getComponent(b, component)
          values[k].push(!same && name === 'position' && component === 1 ? line : from + (to - from) * t)
        }
      }
      return result
    }
    for (let i = 0; i < indexCount; i += 3) {
      const a = sourceIndex?.getX(i) ?? i
      const b = sourceIndex?.getX(i + 1) ?? i + 1
      const c = sourceIndex?.getX(i + 2) ?? i + 2
      const polygon: number[] = []
      const addEdge = (start: number, end: number) => {
        const keep = above(start) === ice
        if (keep) polygon.push(add(start, start))
        if (keep !== (above(end) === ice)) polygon.push(add(start, end))
      }
      addEdge(a, b)
      addEdge(b, c)
      addEdge(c, a)
      for (let j = 2; j < polygon.length; j++) {
        const i0 = polygon[0], i1 = polygon[j - 1], i2 = polygon[j]
        if (i0 !== i1 && i1 !== i2 && i2 !== i0) indices.push(i0, i1, i2)
      }
    }
    if (!indices.length) return undefined
    const side = new BufferGeometry()
    for (let k = 0; k < attrs.length; k++) {
      const [name, attr] = attrs[k]
      side.setAttribute(name, new Float32BufferAttribute(values[k], attr.itemSize))
    }
    side.setIndex(indices)
    return side
  }
  return { ice: makeSide(true), water: makeSide(false) }
}

/**
 * Keep only the liquid portion of a parabolic waterfall sheet below `line` (#598).
 * A waterfall sheet is a visual drop curtain, never solid ground ice: above `line` it is
 * dropped rather than converted into a mid-air `seaIce` slab or Rapier trimesh collider.
 * Returns the original `geometry` when wholly below `line` (or `line` is infinite), a new
 * clipped geometry when straddling `line`, or `null` when wholly at/above `line`.
 */
export function liquidFallSheetAtIceLine(geometry: BufferGeometry, line: number): BufferGeometry | null {
  if (line === -Infinity) return null
  if (!Number.isFinite(line)) return geometry
  const { ice, water } = splitWaterAtIceLine(geometry, line)
  if (ice && ice !== geometry) ice.dispose()
  return water ?? null
}

const CELL = 4
const GRID_STRIDE = 4096
type IceTriangle = {
  ax: number; ay: number; az: number
  ux: number; uy: number; uz: number
  vx: number; vy: number; vz: number
  invArea: number
}

/** Ground probes see the same ice triangles the renderer and the wheel collider use. */
export class AlpineIceGround {
  private readonly cells = new Map<number, IceTriangle[]>()

  get empty(): boolean { return this.cells.size === 0 }

  clear(): void { this.cells.clear() }

  /** Everything `other` holds too: a lake or stream that stayed through a reshape (#542). */
  merge(other: AlpineIceGround): this {
    for (const [key, from] of other.cells) {
      const cell = this.cells.get(key)
      if (cell) cell.push(...from)
      else this.cells.set(key, from.slice())
    }
    return this
  }

  add(geometry: BufferGeometry): this {
    const p = geometry.getAttribute('position')
    const index = geometry.getIndex()
    for (let i = 0; i < (index?.count ?? p.count); i += 3) {
      const a = index?.getX(i) ?? i, b = index?.getX(i + 1) ?? i + 1, c = index?.getX(i + 2) ?? i + 2
      const ax = p.getX(a), ay = p.getY(a), az = p.getZ(a)
      const bx = p.getX(b), bz = p.getZ(b), cx = p.getX(c), cz = p.getZ(c)
      const ux = bx - ax, uz = bz - az, vx = cx - ax, vz = cz - az
      const area = ux * vz - uz * vx
      if (!(Math.abs(area) >= 1e-5)) continue
      const by = p.getY(b), cy = p.getY(c)
      if (!Number.isFinite(ay) || !Number.isFinite(by) || !Number.isFinite(cy)) continue
      const tri = { ax, ay, az, ux, uy: by - ay, uz, vx, vy: cy - ay, vz, invArea: 1 / area }
      for (let z = Math.floor(Math.min(az, bz, cz) / CELL); z <= Math.floor(Math.max(az, bz, cz) / CELL); z++) {
        for (let x = Math.floor(Math.min(ax, bx, cx) / CELL); x <= Math.floor(Math.max(ax, bx, cx) / CELL); x++) {
          const key = z * GRID_STRIDE + x
          const cell = this.cells.get(key)
          if (cell) cell.push(tri)
          else this.cells.set(key, [tri])
        }
      }
    }
    return this
  }

  heightAt(x: number, z: number, normal?: Vector3): number {
    const cell = this.cells.get(Math.floor(z / CELL) * GRID_STRIDE + Math.floor(x / CELL))
    if (!cell) return -Infinity
    let top = -Infinity
    for (const t of cell) {
      const dx = x - t.ax, dz = z - t.az
      const u = (dx * t.vz - dz * t.vx) * t.invArea
      const v = (t.ux * dz - t.uz * dx) * t.invArea
      if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue
      const y = t.ay + u * t.uy + v * t.vy
      if (y <= top) continue
      top = y
      if (normal) {
        const sign = t.invArea > 0 ? -1 : 1
        normal.set(
          sign * (t.uy * t.vz - t.uz * t.vy),
          sign * (t.uz * t.vx - t.ux * t.vz),
          sign * (t.ux * t.vy - t.uy * t.vx),
        ).normalize()
      }
    }
    return top
  }
}

/** Metres a stream's ice passes below a frozen lake's, so the two never share a depth. */
export const STREAM_TUCK = 0.05

/** Metres over which a spring pool's ice thins out toward its rim. */
const POOL_THIN = 1.6

/**
 * Let a spring pool's ice thin to nothing at the rim of its disc, over the stream's own ice, which runs on under it to
 * the pool's middle: the two are one sheet with no line across it (#1383). `edge` is the stream ice's clearance from
 * its bank, read against the distance from its middle (`uv.x`), which on a pool is a place in the world.
 */
export function thinPoolIce(ice: BufferGeometry): void {
  const p = ice.getAttribute('position'), uv = ice.getAttribute('uv'), edge = ice.getAttribute('edge')
  // buildStillSurface stores the centre first and the outer ring last.
  const x = p.getX(0), z = p.getZ(0), radius = Math.hypot(p.getX(p.count - 1) - x, p.getZ(p.count - 1) - z)
  for (let i = 0; i < p.count; i++) {
    const share = Math.min(0.98, Math.max(0, (radius - Math.hypot(p.getX(i) - x, p.getZ(i) - z)) / POOL_THIN))
    edge.setX(i, 1.25 + Math.max(0.4, Math.abs(uv.getX(i))) * share / (1 - share))
  }
}

/**
 * End a frozen stream at the lakes it runs out of and into (#829). Its ribbon is carried on over
 * their still water, often at exactly their level. Flowing water thins away there (`confluence`),
 * but ice is solid: drawn on the lake's ice it flickers through as bare blue strips in the snow.
 * Triangles wholly on a lake go. A row that crosses the lake's edge passes just under its ice.
 * `within` is how far above a lake a stream still counts as lying in it. A lake's disc runs on under
 * its banks, so only where it covers the ground does it take the stream's place: the stream keeps
 * its ice down to the real shore.
 * Returns false when nothing of the stream is left.
 */
export function tuckStreamIce(
  stream: BufferGeometry, lakes: AlpineIceGround, ground: { heightAt(x: number, z: number): number }, within: number,
): boolean {
  if (lakes.empty) return true
  const p = stream.getAttribute('position')
  const covered = new Uint8Array(p.count)
  let any = false
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i), top = lakes.heightAt(x, z)
    if (p.getY(i) > top + within || ground.heightAt(x, z) > top) continue
    covered[i] = 1
    any = true
    p.setY(i, Math.min(p.getY(i), top - STREAM_TUCK))
  }
  if (!any) return true
  const index = stream.getIndex()
  const kept: number[] = []
  for (let i = 0; i < (index?.count ?? p.count); i += 3) {
    const a = index?.getX(i) ?? i, b = index?.getX(i + 1) ?? i + 1, c = index?.getX(i + 2) ?? i + 2
    if (!(covered[a] && covered[b] && covered[c])) kept.push(a, b, c)
  }
  stream.setIndex(kept)
  return kept.length > 0
}
