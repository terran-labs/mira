import { beforeAll, expect, it } from 'vitest'
import { initPhysics, RAPIER } from '../../src/core/physics'

beforeAll(initPhysics)

/**
 * `ZorbBall.keepOutside` (#1176) tells the front of a rock triangle from its back by the hit's face id, 0 or 1:
 * Rapier turns the normal toward the ray on both sides, and documents neither. If an engine update changes the id,
 * an opening Zorb can be squeezed through rock again, or be shut inside a hollow cliff.
 */
const sheet = { at: [-3, 0, -3, 3, 0, -3, 3, 0, 3, -3, 0, 3], of: [0, 2, 1, 0, 3, 2] }
const box = {
  at: [-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1],
  of: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 1, 2, 6, 1, 6, 5, 0, 4, 7, 0, 7, 3],
}
it.each([['a sheet', sheet, [[0, 1, 0], [0, -1, 0]]], ['a box', box, [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]]] as const)(
  'a ray knows the front of %s from its back', (name, mesh, ways) => {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    try {
      world.createCollider(RAPIER.ColliderDesc.trimesh(new Float32Array(mesh.at), new Uint32Array(mesh.of), RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)); world.step()
      const hit = (from: number[], dir: number[]) => world.castRayAndGetNormal(new RAPIER.Ray({ x: from[0], y: from[1], z: from[2] }, { x: dir[0], y: dir[1], z: dir[2] }), 10, false)!
      // Off centre, so no ray runs along an edge two triangles share.
      const off = [0.3, 0.2, 0.1]
      for (const way of ways) {
        const inward = hit(way.map((w, i) => w * 5 + (w ? 0 : off[i])), way.map(w => -w))
        expect(inward.featureId, `${name}, met from outside`).toBe(name === 'a sheet' && way[1] < 0 ? 1 : 0)
        if (name === 'a box') expect(hit(off, [...way]).featureId, 'met from inside').toBe(1)
        expect(inward.normal.x * way[0] + inward.normal.y * way[1] + inward.normal.z * way[2], 'the normal faces the ray either way').toBeCloseTo(1, 5)
      }
    } finally { world.free() }
  })
