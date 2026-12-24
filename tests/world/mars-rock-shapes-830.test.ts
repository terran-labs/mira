import { Ray, Vector3, type BufferGeometry } from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { marsSlabVariant, marsVentifactVariant, params } from '../../shared/params'
import { buildMarsRockGeometry } from '../../src/world/terrain/MarsRocks'
import { MARS_ROCK_SKIRT_DEPTH } from '../../src/world/terrain/marsRockLayout'

const controls = [marsSlabVariant, marsVentifactVariant]
afterEach(() => {
  for (const p of controls) params.set(p.def.id, p.def.default)
})

// A scooped wall can fold through its own lip even when every edge is
// welded. Cast each edge against non-incident faces of the same rock.
function checkShell(g: BufferGeometry, vent: boolean) {
  const position = g.getAttribute('position'), normal = g.getAttribute('normal')
  const wear = g.getAttribute('marsWear')
  expect(wear.count).toBe(position.count)
  expect(wear.itemSize).toBe(2)
  expect(wear.array.every(Number.isFinite)).toBe(true)
  const points = Array.from({ length: position.count }, (_, i) => new Vector3().fromBufferAttribute(position, i))
  const indices = g.index!.array
  const edges = new Set<number>()
  const ray = new Ray(), hit = new Vector3(), ab = new Vector3(), ac = new Vector3()
  let volume = 0, undercut = false
  for (let i = 0; i < indices.length; i += 3) {
    const a = points[indices[i]], b = points[indices[i + 1]], c = points[indices[i + 2]]
    const face = ab.subVectors(b, a).cross(ac.subVectors(c, a))
    expect(face.lengthSq()).toBeGreaterThan(0)
    volume += a.dot(face) / 6
    if (Math.min(a.y, b.y, c.y) > 0.24 && face.y < 0) {
      // A continuous undercut makes a flat cap appear to hover on a stand.
      if (vent) expect(a.x + b.x + c.x).toBeLessThan(0)
      undercut = true
    }
    for (let j = 0; j < 3; j++) {
      const from = indices[i + j], to = indices[i + (j + 1) % 3]
      edges.add(from * points.length + to)
    }
  }
  expect(volume).toBeGreaterThan(0)
  expect(edges.size).toBe(indices.length)
  expect(points.length - edges.size / 2 + indices.length / 3).toBe(2)
  if (vent) expect(undercut).toBe(true)
  for (const key of edges) {
    const u = Math.floor(key / points.length), v = key % points.length
    expect(edges.has(v * points.length + u)).toBe(true)
    if (u > v) continue
    ray.origin.copy(points[u])
    ray.direction.subVectors(points[v], points[u]).normalize()
    const length = points[u].distanceTo(points[v])
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i], b = indices[i + 1], c = indices[i + 2]
      if (a === u || b === u || c === u || a === v || b === v || c === v) continue
      if (ray.intersectTriangle(points[a], points[b], points[c], false, hit)) {
        expect(hit.distanceTo(ray.origin)).toBeGreaterThan(length)
      }
    }
  }
  expect(Math.min(...points.map(p => p.y))).toBeCloseTo(-MARS_ROCK_SKIRT_DEPTH)
  for (let i = 0; i < points.length; i++) {
    expect(ab.fromBufferAttribute(normal, i).length()).toBeCloseTo(1)
  }
}

for (const kind of [0, 1] as const) for (const detail of [3, 1] as const) {
  const name = kind === 0 ? 'slab' : 'ventifact'
  it(`keeps each ${name} closed without crossings or extra triangles at detail ${detail}`, () => {
    const control = controls[kind].def.id
    const original = buildMarsRockGeometry(kind, detail)
    const budget = original.index!.count
    // One of the two kinds can still use the original while the other
    // needs the wind attribute on the same shared material.
    expect(original.getAttribute('marsWear').array.every(value => value === 0)).toBe(true)
    original.dispose()
    const shapes = new Set<string>()
    for (const look of [1, 2, 3]) {
      params.set(control, look)
      const g = buildMarsRockGeometry(kind, detail)
      params.set(controls[1 - kind].def.id, look)
      const repeat = buildMarsRockGeometry(kind, detail)
      try {
        expect(g.index!.count).toBe(budget)
        expect(g.getAttribute('position').array).toEqual(repeat.getAttribute('position').array)
        shapes.add(g.getAttribute('position').array.join(','))
        checkShell(g, kind === 1)
      } finally {
        g.dispose()
        repeat.dispose()
      }
    }
    expect(shapes.size).toBe(3)
  })
}
