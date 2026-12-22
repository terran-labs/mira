import { BufferAttribute, BufferGeometry, Mesh, Scene, Vector3 } from 'three/webgpu'
import type { System } from '../core/Game'
import { retire } from '../core/retire'
import type { Terrain } from '../world/Terrain'
import { createLavaMaterial } from './material'
type Ground = Pick<Terrain, 'heightAt' | 'size'>
export interface TraceOptions { step?: number; maxSteps?: number; stopHeight?: number }
/** Gradient descent with backtracking never climbs or leaves the terrain. No random tie breaks. */
export function traceDownhill(terrain: Ground, start: { x: number; z: number }, options: TraceOptions = {}): Vector3[] {
  const step = options.step ?? 2, count = options.maxSteps ?? 256
  if (!(step > 0) || !Number.isFinite(step) || !Number.isFinite(count) || count < 0) throw new Error('Invalid trace options')
  if (!Number.isFinite(start.x) || !Number.isFinite(start.z) || !Number.isFinite(terrain.size) || terrain.size <= 0) throw new Error('Invalid trace start or terrain size')
  const half = terrain.size * 0.5
  const stopHeight = options.stopHeight ?? -Infinity
  const e = step * 0.25
  const minStep = step / 64
  let x = Math.max(-half, Math.min(half, start.x)), z = Math.max(-half, Math.min(half, start.z))
  const rawH = terrain.heightAt(x, z)
  let h = Number.isFinite(rawH) ? rawH : 0
  const path = [new Vector3(x, h, z)]
  for (let i = 0; i < count; i++) {
    if (h <= stopHeight) break
    const dx = terrain.heightAt(Math.max(-half, x - e), z) - terrain.heightAt(Math.min(half, x + e), z)
    const dz = terrain.heightAt(x, Math.max(-half, z - e)) - terrain.heightAt(x, Math.min(half, z + e))
    const length = Math.sqrt(dx * dx + dz * dz)
    if (!Number.isFinite(length) || length < 1e-8) break
    const invLen = 1 / length
    const ux = dx * invLen, uz = dz * invLen
    let accepted = false
    for (let s = step; s >= minStep; s *= 0.5) {
      const nx = Math.max(-half, Math.min(half, x + ux * s))
      const nz = Math.max(-half, Math.min(half, z + uz * s))
      const nh = terrain.heightAt(nx, nz)
      if (Number.isFinite(nh) && nh < h - 1e-7) { x = nx; z = nz; h = nh; path.push(new Vector3(x, nh, z)); accepted = true; break }
    }
    if (!accepted) break
  }
  return path
}
/** Two vertices per input point. UV metres follow the path so flow always travels downstream. */
export function buildRibbonGeometry(terrain: Ground, path: readonly { x: number; z: number }[], width: number, lift = 0.15): BufferGeometry {
  const n = path.length
  if (n < 2 || !Number.isFinite(width) || width <= 0 || !Number.isFinite(lift)) throw new Error('Ribbon needs two points and positive width')
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(path[i].x) || !Number.isFinite(path[i].z)) throw new Error('Ribbon points must be finite')
  }
  const positions = new Float32Array(n * 6)
  const uvs = new Float32Array(n * 4)
  const indices = new Uint32Array((n - 1) * 6)
  const halfW = width * 0.5
  let distance = 0
  let pOff = 0, uOff = 0, iOff = 0
  for (let i = 0; i < n; i++) {
    const p = path[i]
    const previous = path[i > 0 ? i - 1 : 0]
    const next = path[i + 1 < n ? i + 1 : n - 1]
    const dx = next.x - previous.x, dz = next.z - previous.z
    const length = Math.sqrt(dx * dx + dz * dz) || 1
    if (i > 0) { const sdx = p.x - previous.x, sdz = p.z - previous.z; distance += Math.sqrt(sdx * sdx + sdz * sdz) }
    const scale = halfW / length
    const ox = -dz * scale, oz = dx * scale
    const lx = p.x - ox, lz = p.z - oz
    const lh = terrain.heightAt(lx, lz)
    positions[pOff++] = lx; positions[pOff++] = (Number.isFinite(lh) ? lh : 0) + lift; positions[pOff++] = lz
    uvs[uOff++] = -halfW; uvs[uOff++] = distance
    const rx = p.x + ox, rz = p.z + oz
    const rh = terrain.heightAt(rx, rz)
    positions[pOff++] = rx; positions[pOff++] = (Number.isFinite(rh) ? rh : 0) + lift; positions[pOff++] = rz
    uvs[uOff++] = halfW; uvs[uOff++] = distance
    if (i > 0) {
      const a = (i - 1) * 2
      indices[iOff++] = a; indices[iOff++] = a + 1; indices[iOff++] = a + 2
      indices[iOff++] = a + 1; indices[iOff++] = a + 3; indices[iOff++] = a + 2
    }
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new BufferAttribute(uvs, 2))
  geometry.setIndex(new BufferAttribute(indices, 1))
  geometry.computeVertexNormals(); geometry.computeBoundingSphere()
  return geometry
}
export class LavaFlow implements System {
  readonly mesh: Mesh
  private readonly shader = createLavaMaterial(true)
  private disposed = false
  constructor(private readonly scene: Scene, terrain: Ground, path: readonly { x: number; z: number }[], width: number) {
    this.mesh = new Mesh(buildRibbonGeometry(terrain, path, width), this.shader.material); scene.add(this.mesh)
  }
  update(dt: number) { if (!this.disposed) this.shader.update(dt) }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.scene.remove(this.mesh); this.mesh.geometry.dispose(); this.shader.material.dispose(); retire(this.mesh)
  }
}
