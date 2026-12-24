import { beforeAll, describe, expect, it } from 'vitest'
import { BufferGeometry, Euler, Matrix4, Quaternion, Vector3 } from 'three/webgpu'
import { createWorld, initPhysics } from '../../src/core/physics'
import { graniteShape, weatheredGranite, type GraniteForm } from '../../src/world/terrain/graniteBoulders/weathered'
import { graniteCollider, graniteSurface } from '../../src/world/terrain/graniteBoulders/collision'

beforeAll(async () => { await initPhysics() })

const FORMS = [0, 1, 2, 3, 4, 5, 6, 7] as GraniteForm[]
const LEVELS = [3, 1, 0]

/** Every edge used exactly twice, in opposite directions: closed, two-manifold and consistently wound. */
function openEdges(g: BufferGeometry): number {
  const index = g.index!, unmatched = new Set<string>()
  for (let i = 0; i < index.count; i += 3) {
    const ids = [index.getX(i), index.getX(i + 1), index.getX(i + 2)]
    ids.forEach((a, j) => {
      const b = ids[(j + 1) % 3]
      if (!unmatched.delete(b + ':' + a)) unmatched.add(a + ':' + b)
    })
  }
  return unmatched.size
}

/**
 * The largest connected patch of triangles whose normals lie within 4 degrees of one another, as a
 * share of the surface. A faceted rock is a few such patches meeting at straight edges.
 */
function largestFlatPatch(g: BufferGeometry): number {
  const p = g.getAttribute('position'), index = g.index!
  const T = index.count / 3, normal: Vector3[] = [], area: number[] = []
  const edges = new Map<string, number[]>()
  const a = new Vector3(), b = new Vector3(), c = new Vector3()
  let total = 0
  for (let t = 0; t < T; t++) {
    const ids = [index.getX(t * 3), index.getX(t * 3 + 1), index.getX(t * 3 + 2)]
    a.fromBufferAttribute(p, ids[0]); b.fromBufferAttribute(p, ids[1]); c.fromBufferAttribute(p, ids[2])
    const n = b.sub(a).cross(c.sub(a))
    area.push(n.length() / 2); total += n.length() / 2; normal.push(n.normalize().clone())
    for (let j = 0; j < 3; j++) {
      const key = [ids[j], ids[(j + 1) % 3]].sort((x, y) => x - y).join(':')
      const list = edges.get(key) ?? []
      list.push(t); edges.set(key, list)
    }
  }
  const near: number[][] = Array.from({ length: T }, () => [])
  for (const list of edges.values()) for (const x of list) for (const y of list) if (x !== y) near[x].push(y)
  const cos = Math.cos(4 * Math.PI / 180)
  let best = 0
  for (let s = 0; s < T; s++) {
    const patch = new Set([s]), stack = [s]
    let sum = 0
    while (stack.length) {
      const t = stack.pop()!
      sum += area[t]
      for (const o of near[t]) if (!patch.has(o) && normal[o].dot(normal[s]) > cos) { patch.add(o); stack.push(o) }
    }
    best = Math.max(best, sum / total)
  }
  return best
}

describe('Weathered granite (#821)', () => {
  it('holds the collider to the drawn surface: the near level exactly, the coarser ones close', () => {
    const world = createWorld(9.81)
    const origin = new Vector3(202.72, 68.31, -476.82)
    const rotation = new Quaternion().setFromEuler(new Euler(0.27, -0.94, 0.13, 'YXZ'))
    const scale = new Vector3(3.8, 1.7, 2.3)
    const pose = new Matrix4().compose(origin, rotation, scale)
    const peak = [0, 0, 0]
    try {
      for (const form of FORMS) {
        // ShoreBoulders.colliderShape is the near level's own geometry.
        const shape = weatheredGranite(form, 3)
        const rock = world.createCollider(graniteCollider(graniteSurface(shape, { sx: scale.x, sy: scale.y, sz: scale.z }))
          .setTranslation(origin.x, origin.y, origin.z).setRotation(rotation))
        LEVELS.forEach((detail, li) => {
          const g = weatheredGranite(form, detail)
          expect(openEdges(g), `open or reversed edges, form ${form} level ${detail}`).toBe(0)
          const p = g.getAttribute('position'), index = g.index!
          const point = (i: number) => new Vector3().fromBufferAttribute(p, i).applyMatrix4(pose)
          for (let i = 0; i < index.count; i += 3) {
            const [x, y, z] = [index.getX(i), index.getX(i + 1), index.getX(i + 2)].map(point)
            for (const q of [x, x.clone().add(y).add(z).divideScalar(3)]) {
              const hit = rock.projectPoint(q, false)
              if (!hit) throw new Error('Rapier missed a granite surface')
              peak[li] = Math.max(peak[li], q.distanceTo(hit.point))
            }
          }
          g.dispose()
        })
        world.removeCollider(rock, false)
        shape.dispose()
      }
      console.log('Granite collider to drawn surface, metres (near, mid, far)', peak)
      // The near level is the collider: only Float32 rounding at world scale.
      expect(peak[0]).toBeLessThanOrEqual(0.0001)
      // Coarser levels draw only beyond reach (a solid stone keeps its near level within 12 m), so
      // they need not touch the collider; they must still be the same stone, sampled more coarsely,
      // or the switch between levels pops. A level built in the wrong frame or scale misses by metres.
      // Bounds are shares of the stone's longest axis (3.8 m here): 8 percent mid, 12 percent far.
      expect(peak[1]).toBeLessThan(0.08 * scale.x)
      expect(peak[2]).toBeLessThan(0.12 * scale.x)
    } finally { world.free() }
  })

  it('never reads as a faceted solid: no near-coplanar patch covers more than a small share of the surface', () => {
    // The fractured blocks this replaced measured 12.9 to 19.4 percent at every level (the owner's
    // "poly art rock", 23 December 2026). Thresholds from the weathered set: near level at most
    // 2.1, mid at most 3.7, far at most 6.8 percent. The far level draws only beyond 50 m.
    const limit: Record<number, number> = { 3: 0.03, 1: 0.05, 0: 0.08 }
    const worst: Record<string, number> = {}
    for (const form of FORMS) for (const detail of LEVELS) {
      const g = weatheredGranite(form, detail)
      const share = largestFlatPatch(g)
      worst[`${form}/${detail}`] = +(share * 100).toFixed(1)
      expect(share, `form ${form} level ${detail}`).toBeLessThanOrEqual(limit[detail])
      g.dispose()
    }
    for (const detail of [1, 0]) {
      const cobble = weatheredGranite(6, detail, true)
      expect(openEdges(cobble)).toBe(0)
      expect(largestFlatPatch(cobble), `cobble level ${detail}`).toBeLessThanOrEqual(limit[detail === 1 ? 1 : 0])
      cobble.dispose()
    }
    console.log('Largest flat patch, percent of surface (form/level)', worst)
  })

  it('breaks talus chips from a block while shore cobbles stay rounded and unchanged', () => {
    // Talus chips were drawn as the round cobble, scattered like mushroom caps around broken
    // blocks (#821). Chips and cobbles share a seed, so building chips must not reshape a cobble.
    const limit: Record<number, number> = { 1: 0.05, 0: 0.08 }
    for (const detail of [1, 0]) {
      const before = weatheredGranite(6, detail, true).getAttribute('position').array
      const chip = weatheredGranite(6, detail, 'chip')
      const after = weatheredGranite(6, detail, true).getAttribute('position').array
      expect(Array.from(after)).toEqual(Array.from(before))
      expect(openEdges(chip)).toBe(0)
      expect(largestFlatPatch(chip), `chip level ${detail}`).toBeLessThanOrEqual(limit[detail])
      const p = chip.getAttribute('position').array
      expect(p.length).toBe(before.length)
      expect(p.some((v, i) => Math.abs(v - before[i]) > 0.02), 'a chip is not the cobble').toBe(true)
      chip.dispose()
    }
  })

  it('splits only the large talus blocks into a second joint set; boulders, cobbles and chips keep theirs', () => {
    // The big slabs read as one flat rectangle per side, so large blocks gained a second joint
    // set (#821 follow-up). It must not reach the rounded boulders, the shore cobbles or the chips,
    // which were already accepted: those take no extra planes and no rotated ones.
    for (const form of [0, 1, 2, 3, 4, 5] as GraniteForm[]) {
      expect(graniteShape(form).cuts.length, `form ${form}`).toBe(0)
      expect(graniteShape(form, true).cuts.length, `form ${form} cobble`).toBe(0)
    }
    expect(graniteShape(6, true).cuts.length, 'shore cobble').toBe(0)
    // Chips keep their box and oblique joints: ten planes, as before the follow-up.
    expect(graniteShape(6, 'chip').cuts.length).toBe(10)
    // Large slabs and wedges: their ten joints plus one more plane for each of four sides, and the
    // two planes of a side meet at an angle, never parallel.
    for (const form of [6, 7] as GraniteForm[]) {
      const { cuts } = graniteShape(form)
      expect(cuts.length, `form ${form}`).toBe(14)
      for (let i = 0; i < 4; i++) {
        const angle = cuts[2 + i].normal.angleTo(cuts[10 + i].normal)
        expect(angle, `form ${form} side ${i}`).toBeGreaterThan(0.45)
      }
    }
  })

  it('keeps every level the same stone: base, crown and rim agree', () => {
    for (const form of FORMS) {
      const extent = LEVELS.map(detail => {
        const g = weatheredGranite(form, detail)
        const p = g.getAttribute('position')
        let low = Infinity, high = -Infinity, reach = 0
        for (let i = 0; i < p.count; i++) {
          low = Math.min(low, p.getY(i)); high = Math.max(high, p.getY(i)); reach = Math.max(reach, Math.hypot(p.getX(i), p.getZ(i)))
        }
        g.dispose()
        return { low, high, reach }
      })
      for (const e of extent) {
        // The rim matches shoreBoulderLayout's footprint and the base is buried well below the seat.
        expect(e.reach).toBeLessThanOrEqual(1.04)
        expect(e.reach).toBeGreaterThan(0.95)
        expect(e.low).toBeLessThan(-0.78)
        expect(Math.abs(e.high - extent[0].high)).toBeLessThan(0.1)
      }
    }
  })
})
