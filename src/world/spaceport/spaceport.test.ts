// A broken port can trap the biggest truck, snap a ship through the rails or
// submit invalid geometry that makes a whole assembly disappear.
import { describe, expect, it } from 'vitest'
import { Box3, Triangle, Vector3 } from 'three/webgpu'
import { LEVIATHAN_ENVELOPE, LEVIATHAN_MIN_CEILING, LEVIATHAN_MIN_HALF_WIDTH } from '../architecture/grammar'
import { PIN, portPose } from './flight'
import { buildShuttle } from './shuttle'
import { buildPort } from './tower'

const budgets = { near: 35_000, middle: 12_000, far: 5_000 }

for (const detail of ['near', 'middle', 'far'] as const) {
  describe(detail, () => {
    const { tower, ship, arms, pose } = buildPort(detail, () => 0, -1, true)
    const meshes = [tower, ship, ...arms, buildShuttle(detail)]

    it('draws complete indexed surfaces within the per-port budget', () => {
      let triangles = 0
      for (const mesh of meshes) {
        const g = mesh.geometry
        const count = g.getAttribute('position').count
        expect(count).toBeGreaterThan(0)
        for (const key of ['position', 'normal', 'surfaceId']) {
          const a = g.getAttribute(key)
          expect(a.count).toBe(count)
          expect(a.array.every(Number.isFinite)).toBe(true)
        }
        const index = g.getIndex()!
        expect(index.count % 3).toBe(0)
        expect(index.array.every(i => i < count)).toBe(true)
        triangles += index.count / 3
        expect(mesh.material).toBe(tower.material)
        expect(g.groups).toHaveLength(0)
      }
      expect(meshes.length).toBeLessThanOrEqual(5)
      expect(triangles).toBeLessThanOrEqual(budgets[detail])
    })

    it('keeps the full truck sweep open through both ends of the lift and mount', () => {
      const { width, height, length } = LEVIATHAN_ENVELOPE
      const half = Math.max(5, LEVIATHAN_MIN_HALF_WIDTH, width / 2)
      const clear = Math.max(7, LEVIATHAN_MIN_CEILING, height)
      // The first five centimetres include the paint on the driving surface.
      const lane = new Box3(new Vector3(-half + .001, .05, -30 - length), new Vector3(half - .001, clear, 12 + length))
      const g = tower.geometry, p = g.getAttribute('position'), index = g.getIndex()!
      const face = new Triangle()
      let blocked = false
      for (let i = 0; i < index.count; i += 3) {
        face.a.fromBufferAttribute(p, index.getX(i))
        face.b.fromBufferAttribute(p, index.getX(i + 1))
        face.c.fromBufferAttribute(p, index.getX(i + 2))
        if (lane.intersectsTriangle(face)) { blocked = true; break }
      }
      expect(blocked).toBe(false)

      const box = new Box3()
      let lowest = Infinity
      for (let i = 0; i <= 1000; i++) {
        pose(i / 1000)
        for (const mesh of [ship, ...arms]) {
          mesh.updateMatrix()
          if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox()
          box.copy(mesh.geometry.boundingBox!).applyMatrix4(mesh.matrix)
          lowest = Math.min(lowest, box.min.y)
        }
      }
      expect(lowest).toBeGreaterThan(clear)
    })
  })
}

it('joins each manoeuvre continuously and keeps the pins seated throughout lowering', () => {
  const joins = [.12, .15, .29, .315, .32, .33, .4, .425, .46, .51, .63, .64, .67, .755, .77, .8, .82]
  for (const t of joins) {
    const a = portPose(t - 1e-8), b = portPose(t + 1e-8)
    for (const key of Object.keys(a) as (keyof typeof a)[]) {
      expect(Math.abs(a[key] - b[key])).toBeLessThan(.0001)
    }
  }
  for (let i = 0; i <= 1000; i++) {
    const t = i / 1000, p = portPose(t)
    expect(Object.values(p).every(Number.isFinite)).toBe(true)
    if (t >= .46 && t <= .64) {
      expect(p.pitch).toBe(0)
      expect(p.z).toBe(0)
      expect(p.spread).toBe(0)
      expect(p.armY).toBeCloseTo(p.y + PIN, 6)
    }
  }
})
