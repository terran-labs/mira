import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import {
  HARP_MALLET_REST, HARP_SIZE, HARP_STRIKES, HARP_TOPS, iceHarpShape, MALLET_GRIP, MALLET_HEAD,
} from '../../src/world/yetiCamp/iceHarpShape'

const V = THREE.Vector3

function eachFace(g: THREE.BufferGeometry, read: (t: THREE.Triangle) => void) {
  const indices = g.getIndex()!, p = g.getAttribute('position'), t = new THREE.Triangle()
  for (let i = 0; i < indices.count; i += 3) {
    t.a.fromBufferAttribute(p, indices.getX(i))
    t.b.fromBufferAttribute(p, indices.getX(i + 1))
    t.c.fromBufferAttribute(p, indices.getX(i + 2))
    read(t)
  }
}

/** Work on the actual triangles, including places between the section rings. */
function contact(g: THREE.BufferGeometry, from: THREE.Vector3, direction: THREE.Vector3) {
  const ray = new THREE.Ray(from, direction), hit = new V()
  let distance = Infinity
  eachFace(g, ({ a, b, c }) => {
    if (ray.intersectTriangle(a, b, c, false, hit)) distance = Math.min(distance, from.distanceTo(hit))
  })
  expect(Number.isFinite(distance)).toBe(true)
  return ray.at(distance, hit)
}

for (const mobile of [false, true]) {
  for (const detail of [0, 1, 2] as const) {
    it(`keeps five reachable blades and a supported mallet at detail ${detail}, mobile ${mobile}`, () => {
      const parts = iceHarpShape(detail, mobile)
      const { cradle, blades, mallet } = parts
      try {
        let faces = 0, smallest = Infinity
        for (const g of Object.values(parts)) {
          for (const name of ['position', 'normal', 'color']) {
            const a = g.getAttribute(name)
            expect(a.count).toBe(g.getAttribute('position').count)
            expect(Array.from(a.array).every(Number.isFinite)).toBe(true)
          }
          eachFace(g, t => {
            faces++
            smallest = Math.min(smallest, t.getArea())
          })
        }
        expect(smallest).toBeGreaterThan(0)
        expect(faces).toBeLessThanOrEqual([150, 700, 2700][detail])
        cradle.computeBoundingBox()
        const bounds = cradle.boundingBox!
        expect(bounds.min.y).toBeCloseTo(-.06)
        expect(bounds.max.x - bounds.min.x).toBeLessThanOrEqual(HARP_SIZE.width + .001)
        expect(bounds.max.z - bounds.min.z).toBeLessThanOrEqual(HARP_SIZE.depth + .001)

        const p = blades.getAttribute('position'), id = blades.getAttribute('blade'), uv = blades.getAttribute('uv')
        const tops = Array<number>(5).fill(-Infinity)
        let uvError = 0
        for (let i = 0; i < p.count; i++) {
          const j = id.getX(i), strike = HARP_STRIKES[j]
          tops[j] = Math.max(tops[j], p.getY(i))
          uvError = Math.max(uvError, Math.abs(uv.getX(i) + strike.x - p.getX(i)),
            Math.abs(uv.getY(i) + strike.y - p.getY(i)))
        }
        expect(uvError).toBeLessThan(1e-6)
        expect(HARP_TOPS).toHaveLength(5)
        expect(HARP_STRIKES).toHaveLength(5)
        for (const [i, strike] of HARP_STRIKES.entries()) {
          expect(tops[i]).toBeCloseTo(HARP_TOPS[i].y, 5)
          const face = contact(blades, new V(strike.x, strike.y, 1), new V(0, 0, -1))
          expect(face.distanceTo(strike)).toBeLessThan(.001)
        }

        if (detail === 0) return
        const { at, along } = HARP_MALLET_REST
        expect(MALLET_HEAD.clone().sub(MALLET_GRIP).normalize().dot(along)).toBeCloseTo(1)
        // A ray from either side of the shaft's bottom seam should almost
        // meet the same point on each notch. Both cuts must carry the shaft.
        for (const x of [.185, .325]) for (const offset of [-.0001, .0001]) {
          const support = contact(cradle, new V(at.x + x, 1, at.z + offset), new V(0, -1, 0))
          const underside = contact(mallet, new V(x, -.2, offset), new V(0, 1, 0))
          expect(Math.abs(support.y - (at.y + underside.y))).toBeLessThan(.001)
        }
      } finally {
        for (const part of Object.values(parts)) part.dispose()
      }
    })
  }
}
