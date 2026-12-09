import { expect } from 'vitest'
import type { SolidMesh } from '../../src/world/terrain/reefShapes'

/**
 * What must stay true of every generated seabed shape, or a player sees through it:
 * finite numbers, every triangle shaded on the side it is wound to face, and every part a
 * watertight skin with positive volume. A closed skin whose edges all pair up and whose
 * volume is positive faces outward everywhere, so nothing is inside-out or hollow-looking.
 */
export function expectSolid(mesh: SolidMesh, where: string): void {
  const p = mesh.position, n = mesh.normal, idx = mesh.index
  expect(idx.length, where).toBeGreaterThan(100)
  expect(idx.length % 3, where).toBe(0)
  expect(p.length % 3, where).toBe(0)
  const vCount = p.length / 3
  expect(p.every(Number.isFinite) && n.every(Number.isFinite), where).toBe(true)
  expect(mesh.color.every(Number.isFinite) && mesh.surf.every(Number.isFinite), where).toBe(true)
  expect(mesh.surf.length, where).toBe(vCount * 2)
  // The glow reads four more floats a vertex. One short and every later vertex wears its
  // neighbour's: gills drawn up a stem, a crystal lit as a chimney.
  expect(mesh.bio.length, where).toBe(vCount * 4)
  expect(mesh.bio.every(Number.isFinite), where).toBe(true)
  let against = 0, slivers = 0
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
    const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx
    if (Math.hypot(gx, gy, gz) < 1e-9) { slivers++; continue }
    for (const v of [a, b, c]) if (gx * n[v] + gy * n[v + 1] + gz * n[v + 2] <= 0) against++
  }
  expect(against, `${where}: corners shaded against their winding`).toBe(0)
  expect(slivers, `${where}: zero-area triangles`).toBe(0)

  expect(mesh.parts.length, where).toBeGreaterThan(0)
  expect(mesh.indexParts.length, where).toBe(mesh.parts.length)
  const key = (v: number): string => `${Math.round(p[v * 3] * 2000)},${Math.round(p[v * 3 + 1] * 2000)},${Math.round(p[v * 3 + 2] * 2000)}`
  for (let part = 0; part < mesh.indexParts.length; part += 2) {
    const edges = new Map<string, number>()
    let volume = 0
    for (let k = mesh.indexParts[part]; k < mesh.indexParts[part + 1]; k += 3) {
      const va = idx[k], vb = idx[k + 1], vc = idx[k + 2]
      const a = key(va), b = key(vb), c = key(vc)
      for (const e of [`${a}>${b}`, `${b}>${c}`, `${c}>${a}`]) edges.set(e, (edges.get(e) ?? 0) + 1)
      const ia = va * 3, ib = vb * 3, ic = vc * 3
      volume += (p[ia] * (p[ib + 1] * p[ic + 2] - p[ib + 2] * p[ic + 1])
        - p[ia + 1] * (p[ib] * p[ic + 2] - p[ib + 2] * p[ic])
        + p[ia + 2] * (p[ib] * p[ic + 1] - p[ib + 1] * p[ic])) / 6
    }
    let open = 0
    for (const [e, count] of edges) {
      const [from, to] = e.split('>')
      if (count !== 1 || edges.get(`${to}>${from}`) !== 1) open++
    }
    expect(open, `${where} part ${part / 2}: edges not shared by exactly two outward triangles`).toBe(0)
    expect(volume, `${where} part ${part / 2}: volume`).toBeGreaterThan(0)
  }
  for (const hull of mesh.hulls) {
    expect(hull.length, where).toBeGreaterThanOrEqual(12)
    expect(hull.every(Number.isFinite), where).toBe(true)
  }
}

/** A print of a shape that changes when its geometry or colliders do. */
export function printOf(mesh: SolidMesh): string {
  let sum = 0
  for (let i = 0; i < mesh.position.length; i++) sum += mesh.position[i] * ((i % 7) + 1)
  return `${mesh.position.length}|${sum.toFixed(2)}|${mesh.hulls.map(h => h.length).join(',')}`
}
