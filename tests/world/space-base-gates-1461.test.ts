import { expect, it } from 'vitest'
import { Box3, Ray, Triangle, Vector3 } from 'three/webgpu'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { buildArrivalCourtPlan } from '../../src/world/architecture/arrivalCourt'
import { ARES_BASE_IDS, BASE_ARCHETYPE_IDS, DESERT_SANCTUARY_IDS, type SpaceBasePlan } from '../../src/world/architecture/grammar'
import { buildSpaceBaseGeometry, type RoleMeshData } from '../../src/world/architecture/meshBuilder'

// A gate can stand on a road or under one. Its stonework must never break through
// the driving surface. Use the drawn faces so the cornice and trim count too.
function crosses(mesh: RoleMeshData, floor: Triangle): boolean {
  const box = new Box3().setFromPoints([floor.a, floor.b, floor.c])
  const ray = new Ray(), end = new Vector3(), hit = new Vector3()
  const { positions, indices } = mesh
  for (let i = 0; i < indices.length; i++) {
    const a = ray.origin.fromArray(positions, 3 * indices[i])
    end.fromArray(positions, 3 * indices[i % 3 === 2 ? i - 2 : i + 1])
    if (Math.max(a.y, end.y) < box.min.y || Math.min(a.y, end.y) > box.max.y) continue
    ray.direction.subVectors(end, a)
    if (ray.intersectTriangle(floor.a, floor.b, floor.c, false, hit) && a.distanceToSquared(hit) <= ray.direction.lengthSq()) return true
  }
  return false
}

function check(plan: SpaceBasePlan) {
  const gates = plan.primitives.filter(p => p.kind === 'arch' || p.kind === 'ogee-arch')
  if (!gates.length) return
  const roads = plan.primitives.filter(p => p.kind === 'deck' || p.kind === 'ramp' || p.kind === 'skybridge' || p.kind === 'overpass')
  const { positions, indices } = buildSpaceBaseGeometry({ ...plan, primitives: roads }, 1, false).meshes.deck
  for (const gate of gates) {
    const { meshes, bounds } = buildSpaceBaseGeometry({ ...plan, primitives: [gate] }, 0, false)
    const floor = new Triangle(), box = new Box3(new Vector3(...bounds.min), new Vector3(...bounds.max))
    for (let i = 0; i < indices.length; i += 3) {
      floor.a.fromArray(positions, 3 * indices[i])
      floor.b.fromArray(positions, 3 * indices[i + 1])
      floor.c.fromArray(positions, 3 * indices[i + 2])
      if (Math.max(floor.a.y, floor.b.y, floor.c.y) <= gate.y + 0.5 || !box.intersectsTriangle(floor)) continue
      expect(Object.values(meshes).some(m => crosses(m, floor)), `${plan.archetype} seed ${plan.seed} at ${gate.x}, ${gate.z}`).toBe(false)
    }
  }
}

it.each([907400, 42, 7, 1])('keeps gates out of elevated driving surfaces in seed %i', seed => {
  for (const id of [...BASE_ARCHETYPE_IDS, ...DESERT_SANCTUARY_IDS, ...ARES_BASE_IDS, 'tropic-harbour', 'shard-crown'] as const) {
    check(generateWorldSpaceBase(id, 1, seed))
  }
  check(generateWorldSpaceBase('pavilion-hangar', 7, seed))
  check(buildArrivalCourtPlan(2, seed, () => 0))
})

// An arch without a frame round it had a notch in its crown and two holes in its shoulders: over some of its opening no
// stone stood above the curve. Asked from straight above, along the whole opening.
it('closes the stone over every unframed arch', () => {
  let asked = 0
  for (const id of DESERT_SANCTUARY_IDS) {
    const plan = generateWorldSpaceBase(id, 1, 907400)
    for (const gate of plan.primitives) {
      if (gate.kind !== 'ogee-arch' || gate.pishtaq !== false) continue
      const { positions, indices } = buildSpaceBaseGeometry({ ...plan, primitives: [gate] }, 0, false).meshes.shell
      const ray = new Ray(new Vector3(), new Vector3(0, -1, 0)), a = new Vector3(), b = new Vector3(), c = new Vector3(), hit = new Vector3()
      for (let i = -9; i <= 9; i++) {
        const across = i / 10 * gate.halfSpan
        ray.origin.set(gate.x + across * Math.cos(gate.yaw), 100, gate.z - across * Math.sin(gate.yaw))
        let top = -Infinity, under = Infinity
        for (let k = 0; k < indices.length; k += 3) {
          a.fromArray(positions, 3 * indices[k]); b.fromArray(positions, 3 * indices[k + 1]); c.fromArray(positions, 3 * indices[k + 2])
          if (ray.intersectTriangle(a, b, c, false, hit)) { top = Math.max(top, hit.y); under = Math.min(under, hit.y) }
        }
        expect(top - under, `${id}: stone over the opening, ${across.toFixed(1)} m from its middle`).toBeGreaterThan(gate.frameWidth * 0.4)
      }
      asked++
    }
  }
  expect(asked).toBeGreaterThan(0)
})
