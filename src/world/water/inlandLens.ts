/**
 * The cut through an inland sheet uses its actual indexed triangles. A river can
 * change grade inside the lens and a spring can damp waves independently of it.
 * Bake the few corners in reach once. The water vertex shader takes the flat
 * height, while the lens takes the same triangle after the planet bends it.
 */
import { Vector4, type BufferGeometry, type Mesh, type PerspectiveCamera } from 'three/webgpu'
import { Break, If, Loop, float, int, renderGroup, uniform, uniformArray, vertexIndex } from 'three/tsl'
import type { Terrain } from '../Terrain'
import { curveOffset } from '../curve'
import { alpineIceWaveScale } from '../terrain/alpineIce'
import { liquidShoal, liquidWaves } from './liquidWaves'
import { cpuDetailHeight, currentSeaDetailSnapshot } from './seaDetail'
import { waterTime } from './seaWaves'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Radius of the smallest sphere centred on the eye enclosing the near plane. */
export function lensReach(camera: PerspectiveCamera): number {
  const t = Math.tan((camera.fov ?? 60) * Math.PI / 360) / (camera.zoom || 1)
  return (camera.near ?? 0.1) * Math.sqrt(1 + t * t * (1 + (camera.aspect || 1) ** 2))
}

// Reuse the face list until the lens leaves the cached square. Mesh replacement
// naturally invalidates it. Wrapped instances query in the geometry's local frame.
interface Nearby { x: number; z: number; radius: number; faces: number[] }
const cache = new WeakMap<BufferGeometry, Nearby>()
function facesNear(g: BufferGeometry, x: number, z: number, r: number): number[] {
  let patch = cache.get(g)
  if (patch && Math.max(Math.abs(x - patch.x), Math.abs(z - patch.z)) + r <= patch.radius) return patch.faces
  const radius = r + 3
  const faces: number[] = []
  patch = { x, z, radius, faces }
  cache.set(g, patch)
  const p = g.attributes.position, index = g.index
  const n = index?.count ?? p.count
  for (let i = 0; i + 2 < n; i += 3) {
    const a = index ? index.getX(i) : i, b = index ? index.getX(i + 1) : i + 1, c = index ? index.getX(i + 2) : i + 2
    if (Math.min(p.getX(a), p.getX(b), p.getX(c)) > x + radius || Math.max(p.getX(a), p.getX(b), p.getX(c)) < x - radius ||
        Math.min(p.getZ(a), p.getZ(b), p.getZ(c)) > z + radius || Math.max(p.getZ(a), p.getZ(b), p.getZ(c)) < z - radius) continue
    faces.push(i)
  }
  return faces
}

const MAX_FACES = 48
const corners = Array.from({ length: 3 * MAX_FACES }, () => new Vector4())
const planes = Array.from({ length: 3 * MAX_FACES }, () => new Vector4())
const cornerData: N = uniformArray(corners, 'vec4').setGroup(renderGroup)
const planeData: N = uniformArray(planes, 'vec4').setGroup(renderGroup)
const counts = uniform(new Vector4()).setGroup(renderGroup)
const meshId = uniform(-1).onObjectUpdate(({ object }) => object?.id ?? -1)
const offset = { x: 0, y: 0, z: 0 }
const bounds = uniform(new Vector4()).setGroup(renderGroup)

export function clearInlandPatch(): void { counts.value.set(0, 0, 0, 0) }

export function bakeInlandPatch(camera: PerspectiveCamera, terrain: Terrain, surface: number, reach: number) {
  const eye = camera.position
  const field = liquidWaves({ kind: 'inland', liquid: 'water', frozen: false })
  const t = waterTime(), detail = currentSeaDetailSnapshot(t)
  const candidates: { mesh: Mesh; face: number; line: number; distance: number }[] = []
  const r = reach + 0.03
  // Project the rectangle onto the horizontal axes. The extra margin covers
  // raster jitter. Use the full radius for a camera with a shifted projection.
  const e = camera.matrixWorld.elements
  const h = camera.near * Math.tan(camera.fov * Math.PI / 360) / camera.zoom
  const w = h * camera.aspect
  const shifted = camera.view?.enabled || camera.filmOffset
  const cx = shifted ? 0 : -camera.near * e[8], cz = shifted ? 0 : -camera.near * e[10]
  const rx = shifted ? r : Math.abs(e[0]) * w + Math.abs(e[4]) * h + 0.03
  const rz = shifted ? r : Math.abs(e[2]) * w + Math.abs(e[6]) * h + 0.03
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
  terrain.visitLensWater?.((mesh, line) => {
    const g = mesh.geometry, box = g.boundingBox
    const x = eye.x - mesh.position.x, z = eye.z - mesh.position.z
    if (box && (x + r < box.min.x || x - r > box.max.x || z + r < box.min.z || z - r > box.max.z ||
      surface < box.min.y - 1 || surface > box.max.y + 1)) return
    const p = g.attributes.position, index = g.index
    for (const face of facesNear(g, x, z, r)) {
      const a = index ? index.getX(face) : face, b = index ? index.getX(face + 1) : face + 1, c = index ? index.getX(face + 2) : face + 2
      const dx = Math.max(0, Math.min(p.getX(a), p.getX(b), p.getX(c)) - x, x - Math.max(p.getX(a), p.getX(b), p.getX(c)))
      const dz = Math.max(0, Math.min(p.getZ(a), p.getZ(b), p.getZ(c)) - z, z - Math.max(p.getZ(a), p.getZ(b), p.getZ(c)))
      const distance = dx * dx + dz * dz
      if (distance > r * r) continue
      candidates.push({ mesh, face, line, distance })
    }
  })
  if (candidates.length > MAX_FACES) candidates.sort((a, b) => a.distance - b.distance)
  let vertices = 0, faces = 0, lo = Infinity, hi = -Infinity
  const lookup = new Map<Mesh, Map<number, Vector4>>()
  for (const { mesh, face, line } of candidates) {
    if (faces === MAX_FACES || vertices + 3 > corners.length) break
    const g = mesh.geometry, p = g.attributes.position, spacing = mesh.userData.spacing ?? 3
    let saved = lookup.get(mesh)
    if (!saved) { saved = new Map(); lookup.set(mesh, saved) }
    for (let j = 0; j < 3; j++) {
      const i = g.index ? g.index.getX(face + j) : face + j
      const v = planes[3 * faces + j]
      const prior = saved.get(i)
      if (prior) { v.copy(prior); continue }
      const x = p.getX(i) + mesh.position.x, z = p.getZ(i) + mesh.position.z, y = p.getY(i)
      const depth = y - (g.attributes.groundHeight?.getX(i) ?? terrain.heightAt(x, z))
      const calm = g.attributes.churn?.getX(i) < -0.5 ? 0.08 : 1
      const scale = 0.4 + 0.3 * (g.attributes.confluence?.getX(i) ?? 0)
      let sum = cpuDetailHeight(x, z, eye.x, eye.z, spacing, t, detail) * scale
      for (const w of field.components) {
        const length = 2 * Math.PI / Math.max(1e-4, Math.hypot(w.kx, w.kz))
        const f = Math.min(1, Math.max(0, (length / spacing - 3) / 2))
        sum += w.amplitude * f * f * (3 - 2 * f) * Math.sin(w.kx * x + w.kz * z + w.phase)
      }
      const h = Math.fround(y + sum * liquidShoal(field, depth) * calm * alpineIceWaveScale(line, y))
      corners[vertices++].set(mesh.id, i, h, 0)
      minX = Math.min(minX, x); maxX = Math.max(maxX, x)
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z)
      curveOffset(x, h, z, offset)
      v.set(x - eye.x + offset.x, z - eye.z + offset.z, h + offset.y, 0)
      saved.set(i, v.clone())
      lo = Math.min(lo, v.z); hi = Math.max(hi, v.z)
    }
    const a = planes[3 * faces], b = planes[3 * faces + 1], c = planes[3 * faces + 2]
    if (Math.max(a.x, b.x, c.x) < cx - rx || Math.min(a.x, b.x, c.x) > cx + rx ||
        Math.max(a.y, b.y, c.y) < cz - rz || Math.min(a.y, b.y, c.y) > cz + rz) continue
    b.sub(a); c.sub(a)
    const det = b.x * c.y - b.y * c.x
    if (Math.abs(det) < 1e-10) continue
    a.w = 1 / det
    faces++
  }
  if (faces) bounds.value.set(minX - 0.01, minZ - 0.01, maxX + 0.01, maxZ + 0.01)
  counts.value.set(faces * 3, faces ? vertices : 0, eye.x, eye.z)
  return { faces, lo, hi, planes, corners, vertices }
}

/** Only touched vertices are pinned. As on the sea, GPU wake normals still shade the cut. */
export function useInlandVertex(w: N, useHeight: (h: N) => void): void {
  If(counts.y.greaterThan(0).and(w.x.greaterThanEqual(bounds.x)).and(w.y.greaterThanEqual(bounds.y))
    .and(w.x.lessThanEqual(bounds.z)).and(w.y.lessThanEqual(bounds.w)), () => {
    Loop({ start: int(0), end: int(counts.y) }, ({ i }) => {
      const v = cornerData.element(i).toVar()
      If(v.x.equal(meshId).and(v.y.equal(float(vertexIndex))), () => { useHeight(v.z); Break() })
    })
  })
}

/** Highest covering sheet wins at confluences. Stay on the fitted plane outside the mesh. */
export function inlandHeight(p: N, fallback: N): N {
  const h = float(fallback).toVar()
  If(counts.x.greaterThan(0), () => {
    const q = p.xz.sub(counts.zw).toVar()
    const best = float(-1e9).toVar()
    Loop({ start: int(0), end: int(counts.x), update: '+= 3' }, ({ i }) => {
      const a = planeData.element(i).toVar(), b = planeData.element(i.add(1)).toVar(), c = planeData.element(i.add(2)).toVar()
      const d = q.sub(a.xy).toVar()
      const u = d.x.mul(c.y).sub(d.y.mul(c.x)).mul(a.w).toVar()
      const v = b.x.mul(d.y).sub(b.y.mul(d.x)).mul(a.w).toVar()
      If(u.min(v).greaterThanEqual(-1e-5).and(u.add(v).lessThanEqual(1.00001)), () => {
        best.assign(best.max(a.z.add(b.z.mul(u)).add(c.z.mul(v))))
      })
    })
    If(best.greaterThan(-1e8), () => { h.assign(best) })
  })
  return h
}
