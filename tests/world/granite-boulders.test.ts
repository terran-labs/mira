import { beforeAll, describe, expect, it } from 'vitest'
import { Euler, Matrix4, Quaternion, Vector3 } from 'three/webgpu'
import { createWorld, initPhysics } from '../../src/core/physics'
import { fracturedGranite, type GraniteForm } from '../../src/world/terrain/graniteBoulders/fracture'
import { graniteCollider, graniteSurface } from '../../src/world/terrain/graniteBoulders/collision'

beforeAll(async () => { await initPhysics() })

describe('Fractured granite contacts', () => {
  it('keeps every visible facet on the Rapier surface across levels, including the split and the bevels', () => {
    const world = createWorld(9.81)
    const origin = new Vector3(202.72, 68.31, -476.82)
    const rotation = new Quaternion().setFromEuler(new Euler(0.27, -0.94, 0.13, 'YXZ'))
    const scale = new Vector3(3.8, 1.7, 2.3)
    const pose = new Matrix4().compose(origin, rotation, scale)
    let peak = 0, samples = 0
    try {
      for (const form of [0, 1, 2, 3, 4, 5, 6, 7] as GraniteForm[]) {
        const shape = fracturedGranite(form, 0)
        const surface = graniteSurface(shape, { sx: scale.x, sy: scale.y, sz: scale.z })
        const rock = world.createCollider(graniteCollider(surface).setTranslation(origin.x, origin.y, origin.z).setRotation(rotation))
        for (const detail of [3, 1, 0]) {
          const g = fracturedGranite(form, detail)
          const p = g.getAttribute('position'), index = g.index!
          const point = (i: number) => new Vector3().fromBufferAttribute(p, i).applyMatrix4(pose)
          const unmatched = new Set<string>()
          for (let i = 0; i < index.count; i += 3) {
            const ids = [index.getX(i), index.getX(i + 1), index.getX(i + 2)]
            // An edge used once is a hole. Two in the same direction mean a flipped triangle.
            ids.forEach((a, j) => {
              const b = ids[(j + 1) % 3]
              if (!unmatched.delete(b + ':' + a)) unmatched.add(a + ':' + b)
            })
            const [a, b, c] = ids.map(point)
            const center = b.add(c).add(a).divideScalar(3)
            for (const q of [a, center]) {
              const hit = rock.projectPoint(q, false)
              if (!hit) throw new Error('Rapier missed a granite surface')
              peak = Math.max(peak, q.distanceTo(hit.point))
              samples++
            }
          }
          expect(unmatched.size, 'open or reversed edges on form ' + form).toBe(0)
          g.dispose()
        }
        world.removeCollider(rock, false)
        shape.dispose()
      }
      console.log('Rapier granite contacts', { samples, peakMetres: peak })
      // Allow the Float32 transform and projection to round at world scale.
      expect(peak).toBeLessThanOrEqual(0.0001)
    } finally { world.free() }
  })
})
