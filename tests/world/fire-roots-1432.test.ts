import { DoubleSide, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { grow } from '../../src/world/terrain/fireFlora/plants'
import { HardParts } from '../../src/world/terrain/hardParts'

// The open end of a root cut a level step in the bark. A round trunk of the nominal
// radius would miss the lean, fluting and flat sides between the middle mesh's corners.
describe.each(['araucaria', 'fern'] as const)('Fire %s roots (#1432)', kind => {
  it.each([0, 1] as const)('buries every top rim inside the drawn trunk at level %i', lod => {
    const wood = new HardParts()
    const g = grow(kind, lod, 802, wood)
    const pos = g.getAttribute('position'), uv = g.getAttribute('uv'), index = g.index!
    // The trunk and each root are separate sweeps. Each restarts at the top of the bark tile.
    const roots = wood.struts.filter(s => s.role === 'root')
    const starts: number[] = []
    for (let i = 1; i < pos.count && starts.length < roots.length; i++) {
      if (uv.getY(i) > uv.getY(i - 1)) starts.push(i)
    }
    expect(starts).toHaveLength(9)

    // Cast outwards from inside the trunk at each rim vertex's own height.
    g.setDrawRange(0, index.array.findIndex(i => i >= starts[0]))
    const trunk = new Mesh(g, new MeshBasicMaterial({ side: DoubleSide }))
    const ray = new Raycaster(), point = new Vector3()
    let clearance = Infinity
    for (const first of starts) {
      for (let i = first; uv.getY(i) === uv.getY(first); i++) {
        point.fromBufferAttribute(pos, i)
        ray.ray.origin.set(0, point.y, 0)
        ray.ray.direction.subVectors(point, ray.ray.origin).normalize()
        const [hit] = ray.intersectObject(trunk)
        expect(hit).toBeDefined()
        clearance = Math.min(clearance, hit.distance - point.distanceTo(ray.ray.origin))
      }
    }
    trunk.material.dispose()
    g.dispose()
    expect(clearance, 'minimum bark over the open rim, in metres').toBeGreaterThan(0)
  })

  it.each([0, 1] as const)('fits the original triangle budget at level %i', lod => {
    const g = grow(kind, lod, 802)
    const limit = kind === 'araucaria' ? [11844, 3200] : [11460, 3128]
    expect(g.index!.count / 3).toBeLessThanOrEqual(limit[lod])
    g.dispose()
  })
})
