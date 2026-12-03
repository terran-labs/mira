import { expect } from 'vitest'
import type { SolidMesh } from '../../src/world/terrain/reefShapes'

/**
 * What must stay true of every generated seabed shape, or a player sees through it:
 * finite numbers, every triangle shaded on the side it is wound to face, and every part a
 * watertight skin with positive volume. A closed skin whose edges all pair up and whose
 * volume is positive faces outward everywhere, so nothing is inside-out or hollow-looking.
 */
export function expectSolid(mesh: SolidMesh, where: string): void {
  const p = mesh.position, n = mesh.normal
  expect(p.length, where).toBeGreaterThan(300)
  expect(p.length % 9, where).toBe(0)
  expect(p.every(Number.isFinite) && n.every(Number.isFinite), where).toBe(true)
  expect(mesh.color.every(Number.isFinite) && mesh.surf.every(Number.isFinite), where).toBe(true)
  expect(mesh.surf.length, where).toBe((p.length / 3) * 2)
  // The glow reads four more floats a vertex. One short and every later vertex wears its
  // neighbour's: gills drawn up a stem, a crystal lit as a chimney.
  expect(mesh.bio.length, where).toBe((p.length / 3) * 4)
  expect(mesh.bio.every(Number.isFinite), where).toBe(true)
  let against = 0, slivers = 0
  for (let i = 0; i < p.length; i += 9) {
    const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2]
    const vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2]
    const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx
    if (Math.hypot(gx, gy, gz) < 1e-9) { slivers++; continue }
    for (let k = 0; k < 9; k += 3) if (gx * n[i + k] + gy * n[i + k + 1] + gz * n[i + k + 2] <= 0) against++
  }
  expect(against, `${where}: corners shaded against their winding`).toBe(0)
  expect(slivers, `${where}: zero-area triangles`).toBe(0)

  expect(mesh.parts.length, where).toBeGreaterThan(0)
  const key = (v: number): string => `${Math.round(p[v * 3] * 2000)},${Math.round(p[v * 3 + 1] * 2000)},${Math.round(p[v * 3 + 2] * 2000)}`
  for (let part = 0; part < mesh.parts.length; part += 2) {
    const edges = new Map<string, number>()
    let volume = 0
    for (let v = mesh.parts[part]; v < mesh.parts[part + 1]; v += 3) {
      const a = key(v), b = key(v + 1), c = key(v + 2)
      for (const e of [`${a}>${b}`, `${b}>${c}`, `${c}>${a}`]) edges.set(e, (edges.get(e) ?? 0) + 1)
      const i = v * 3
      volume += (p[i] * (p[i + 4] * p[i + 8] - p[i + 5] * p[i + 7])
        - p[i + 1] * (p[i + 3] * p[i + 8] - p[i + 5] * p[i + 6])
        + p[i + 2] * (p[i + 3] * p[i + 7] - p[i + 4] * p[i + 6])) / 6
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
