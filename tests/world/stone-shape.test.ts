/**
 * Ground stones (issue 351). The art guide: natural rocks, cobbles and pebbles are smooth and
 * rounded; flat facets belong to monoliths and structures. Ground cover carries no normals of
 * its own (it is lit with the ground's normal), so a stone's roundness is its mesh: how sharply
 * neighbouring faces turn, and whether colour runs unbroken across them. What must stay true:
 * the stone is one closed skin down into the soil, no edge of it is a hard crease, no vertex
 * carries two colours, every number is finite, and it stays a small mesh.
 */
import { describe, expect, it } from 'vitest'
import { stone } from '../../src/world/terrain/flora'

type V3 = [number, number, number]
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const unit = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l] }

/** The sharpest turn between two faces that still reads as a rounded stone, in degrees. A pyramid's edges turn 50 and more. */
const MAX_CREASE = 45
/** The most triangles a ground stone may spend: hundreds are drawn at once on a phone. */
const MAX_TRIANGLES = 96

function read() {
  const g = stone()
  const pos = g.getAttribute('position'), col = g.getAttribute('color'), shape = g.getAttribute('aShape')
  const key = (i: number) => `${pos.getX(i).toFixed(5)},${pos.getY(i).toFixed(5)},${pos.getZ(i).toFixed(5)}`
  const at = (i: number): V3 => [pos.getX(i), pos.getY(i), pos.getZ(i)]
  const faces: { n: V3; keys: string[] }[] = []
  for (let t = 0; t < pos.count; t += 3) {
    const a = at(t), b = at(t + 1), c = at(t + 2)
    let n = unit(cross(sub(b, a), sub(c, a)))
    // Faces are drawn two-sided, so winding is not kept: turn each normal outward from the stone's core.
    const mid: V3 = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3 - 0.02, (a[2] + b[2] + c[2]) / 3]
    if (dot(n, mid) < 0) n = [-n[0], -n[1], -n[2]]
    faces.push({ n, keys: [key(t), key(t + 1), key(t + 2)] })
  }
  /** Edge, by its two welded ends, to the faces that meet along it. */
  const edges = new Map<string, number[]>()
  faces.forEach((f, i) => {
    for (let e = 0; e < 3; e++) {
      const [p, q] = [f.keys[e], f.keys[(e + 1) % 3]].sort()
      const id = `${p}|${q}`
      edges.set(id, [...(edges.get(id) ?? []), i])
    }
  })
  return { pos, col, shape, key, faces, edges }
}

describe('ground stone', () => {
  it('is finite and stays a small mesh', () => {
    const { pos, col, shape } = read()
    for (const attr of [pos, col, shape]) for (const v of attr.array) expect(Number.isFinite(v)).toBe(true)
    expect(pos.count % 3).toBe(0)
    expect(pos.count / 3).toBeGreaterThan(0)
    expect(pos.count / 3).toBeLessThanOrEqual(MAX_TRIANGLES)
  })

  it('is one closed skin whose only open rim is buried in the soil', () => {
    const { pos, edges, faces } = read()
    for (const f of faces) expect(new Set(f.keys).size).toBe(3)
    let top = -Infinity
    for (let i = 0; i < pos.count; i++) top = Math.max(top, pos.getY(i))
    expect(top).toBeGreaterThan(0.1)
    for (const [id, meet] of edges) {
      expect(meet.length).toBeLessThanOrEqual(2)
      if (meet.length === 2) continue
      // An open edge: both its ends are under the ground.
      for (const end of id.split('|')) expect(Number(end.split(',')[1])).toBeLessThan(0)
    }
  })

  it('has no hard crease: neighbouring faces turn gently into each other', () => {
    const { edges, faces } = read()
    let worst = 0
    for (const meet of edges.values()) {
      if (meet.length !== 2) continue
      const turn = Math.acos(Math.min(1, dot(faces[meet[0]].n, faces[meet[1]].n))) * 180 / Math.PI
      worst = Math.max(worst, turn)
    }
    console.log(`ground stone: ${faces.length} triangles, sharpest crease ${worst.toFixed(1)} degrees`)
    expect(worst).toBeLessThanOrEqual(MAX_CREASE)
  })

  it('carries one colour and one fade at each point, so no face is outlined by a seam', () => {
    const { pos, col, shape, key } = read()
    const seen = new Map<string, string>()
    for (let i = 0; i < pos.count; i++) {
      const paint = [col.getX(i), col.getY(i), col.getZ(i), shape.getX(i), shape.getY(i), shape.getZ(i), shape.getW(i)].map((v) => v.toFixed(5)).join(',')
      const was = seen.get(key(i))
      if (was !== undefined) expect(paint).toBe(was)
      seen.set(key(i), paint)
    }
    // Stone does not sway in the wind or glow.
    for (let i = 0; i < pos.count; i++) { expect(shape.getX(i)).toBe(0); expect(shape.getZ(i)).toBe(0) }
  })
})
