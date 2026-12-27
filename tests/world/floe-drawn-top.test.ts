/**
 * An ice slab as it is drawn: its top against the solid top vehicles stand on, and its wall (issue #1019).
 *
 * The bug this catches: every vehicle on a giant slab hovered, by up to 25 cm halfway out. The world's
 * curve bends only a mesh's corners, and the slab's flat top had none between its middle and its rim, so
 * the ice was drawn as a straight cut under a tyre drawn at its true, bent place.
 *
 * And the bug its wall had: chips are cut as a share of the radius, so on a giant they were metres deep
 * and the sea showed right up to the snow where the wall should be.
 *
 * The first looks at what the game draws: the build, the size and the triangles Floes picked for that camera.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { seaFloeDamping, seaFloeGiant, seaFloeMassShare, seaFloeMid, seaFloeNear, seaFloePeriod, seaFloeRefMass, seaFloeTipAtRim, seaFloeTipSmall } from '../../shared/seaFloeParams'
import { curveOffset, updateCurve } from '../../src/world/curve'
import { Floes } from '../../src/world/terrain/floes/Floes'
import { buildFloeGeometry, CAP_RADII, FLOE_LODS, floeSolid } from '../../src/world/terrain/floes/geometry'
import { FLOE_FREEBOARD, type FloePlan } from '../../src/world/terrain/floes/plan'
import { FLOE_DRIFT_SHAPES, FLOE_SHAPES, TONGUE, TONGUE_RADIUS, TONGUE_SHAPE, floeOutline } from '../../src/world/terrain/floes/shape'

/** The side of the world, metres. */
const WORLD = 2048
/** The smallest radius the planner places (floes/plan.ts), and on up to the widest slab. */
const SMALLEST = 5, RADII = [SMALLEST, 7.2, 11, 15, 22, 30, seaFloeGiant.def.default / 2]
const PLACES = 10
/** Metres between a tyre and the ice it is seen to stand on. */
const LIMIT = 0.01

/** Where a true point is drawn. */
function drawn(p: THREE.Vector3): THREE.Vector3 {
  const o = curveOffset(p.x, p.y, p.z, { x: 0, y: 0, z: 0 })
  return p.set(p.x + o.x, p.y + o.y, p.z + o.z)
}

/** The drawn ice right under (x, z), metres, or -Infinity: the highest of the triangles there, their corners bent and flat between. */
function iceUnder(corners: THREE.Vector3[], drawnTriangles: ArrayLike<number>, x: number, z: number): number {
  let top = -Infinity
  for (let t = 0; t < drawnTriangles.length; t += 3) {
    const a = corners[drawnTriangles[t]], b = corners[drawnTriangles[t + 1]], c = corners[drawnTriangles[t + 2]]
    const area = (b.x - a.x) * (c.z - a.z) - (c.x - a.x) * (b.z - a.z)
    if (Math.abs(area) < 1e-12) continue
    const u = ((x - a.x) * (c.z - a.z) - (c.x - a.x) * (z - a.z)) / area, v = ((b.x - a.x) * (z - a.z) - (x - a.x) * (b.z - a.z)) / area
    if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue
    top = Math.max(top, a.y + (b.y - a.y) * u + (c.y - a.y) * v)
  }
  return top
}

/** A still sea with a slab of this size in the middle and one of the smallest, of the same outline, beside it: the two share a draw. Tongues come in one size. */
function sea(radius: number, shape: number): FloePlan {
  const other = shape === TONGUE_SHAPE ? radius : SMALLEST
  const none = () => new Float32Array(2)
  return { count: 2, size: WORLD, sea: 0, homeX: Float64Array.of(0, radius + other + 4), homeZ: new Float64Array(2), radius: Float32Array.of(radius, other), shape: Uint8Array.of(shape, shape),
    amp: none(), rate: none(), phaseA: none(), phaseB: none(), yaw: none(), swing: none(), swingRate: none(), swingPhase: none() }
}

describe('the drawn top of an ice slab', () => {
  // Which build is drawn is a matter of distance; the test picks its own.
  beforeEach(() => { params.set(seaFloeNear.def.id, 0); params.set(seaFloeMid.def.id, 400) })
  afterEach(() => { params.set(seaFloeNear.def.id, seaFloeNear.def.default); params.set(seaFloeMid.def.id, seaFloeMid.def.default) })

  it.each([0, 1].flatMap(build => RADII.map(radius => [build, radius] as const)))('build %s, %s m in radius: a tyre stands on the ice it is drawn on, from the middle to the solid edge', (build, radius) => {
    let worst = { off: 0, at: '' }, looked = 0
    // Over the slab's middle for the near build, off its rim for the mid one.
    const camera = new THREE.Vector3(build ? -radius - 2 : 0, 2, 0)
    if (!build) params.set(seaFloeNear.def.id, 120)
    updateCurve(camera, WORLD)
    for (let shape = 0; shape < FLOE_DRIFT_SHAPES; shape++) {
      const plan = sea(radius, shape)
      const floes = new Floes(new THREE.Scene(), { plan: () => plan, revision: () => 1, roomTime: () => 0, riders: () => [], view: out => out.copy(camera),
        tuning: () => ({ tipGiant: seaFloeTipAtRim.value, tipSmall: seaFloeTipSmall.value, refMass: seaFloeRefMass.value, period: seaFloePeriod.value, damping: seaFloeDamping.value, giantRadius: seaFloeGiant.value / 2, gravity: 9.81, massShare: seaFloeMassShare.value }) }, null)
      floes.update()
      const mesh = floes.meshes[build * FLOE_SHAPES + shape], { position } = mesh.geometry.attributes, { start, count } = mesh.geometry.drawRange
      expect(mesh.count, 'both slabs in the one draw').toBe(2)
      const triangles = Array.from(mesh.geometry.index!.array).slice(start, start + count), at = new THREE.Matrix4()
      for (let i = 0; i < plan.count; i++) {
        mesh.getMatrixAt(i, at)
        const corners = Array.from({ length: position.count }, (_, v) => drawn(new THREE.Vector3().fromBufferAttribute(position, v).applyMatrix4(at)))
        const r = plan.radius[i], solid = floeSolid(shape, r).top, rim = solid.length / 3
        // Out toward each corner of the solid top and the middle of each of its sides.
        for (let side = 0; side < rim * 2; side++) {
          const a = side >> 1, b = side % 2 ? (a + 1) % rim : a
          const x = (solid[a * 3] + solid[b * 3]) / 2 / r, z = (solid[a * 3 + 2] + solid[b * 3 + 2]) / 2 / r
          for (let place = 0; place < PLACES; place++) {
            const share = place / (PLACES - 1), tyre = drawn(new THREE.Vector3(x * share, 0, z * share).applyMatrix4(at)), off = tyre.y - iceUnder(corners, triangles, tyre.x, tyre.z)
            looked++
            if (!(Math.abs(off) <= Math.abs(worst.off))) worst = { off, at: `the slab ${r} m in radius, shape ${shape}, side ${side}, ${Math.round(share * 100)}% of the way out` }
          }
        }
      }
      floes.dispose()
    }
    expect(looked).toBeGreaterThan(0)
    expect(Math.abs(worst.off), `${(worst.off * 100).toFixed(1)} cm of air under the tyre (negative: sunk in) at ${worst.at}`).toBeLessThan(LIMIT)
  })
})

describe('the drawn top of a tongue', () => {
  afterEach(() => { params.set(seaFloeNear.def.id, seaFloeNear.def.default); params.set(seaFloeMid.def.id, seaFloeMid.def.default) })

  it.each([0, 1])('build %s: a tyre on its way over stands on the ice it is drawn on, and no crack under it is wider than a hand', build => {
    // The bug: the cracks are open to the eye and closed to a wheel. A wide one, or a plate set too high or low, shows the wheel rolling on air or through ice.
    const HAND = 0.15, STEP = 0.03, UNEVEN = 0.03
    params.set(seaFloeNear.def.id, build ? 0 : 120); params.set(seaFloeMid.def.id, 400)
    const camera = new THREE.Vector3(0, 2, 0), plan = sea(TONGUE_RADIUS, TONGUE_SHAPE)
    updateCurve(camera, WORLD)
    const floes = new Floes(new THREE.Scene(), { plan: () => plan, revision: () => 1, roomTime: () => 0, riders: () => [], view: out => out.copy(camera),
      tuning: () => ({ tipGiant: seaFloeTipAtRim.value, tipSmall: seaFloeTipSmall.value, refMass: seaFloeRefMass.value, period: seaFloePeriod.value, damping: seaFloeDamping.value, giantRadius: seaFloeGiant.value / 2, gravity: 9.81, massShare: seaFloeMassShare.value }) }, null)
    floes.update()
    const mesh = floes.meshes[build * FLOE_SHAPES + TONGUE_SHAPE], { position } = mesh.geometry.attributes, { start, count } = mesh.geometry.drawRange
    const triangles = Array.from(mesh.geometry.index!.array).slice(start, start + count), at = new THREE.Matrix4()
    mesh.getMatrixAt(0, at)
    const corners = Array.from({ length: position.count }, (_, v) => drawn(new THREE.Vector3().fromBufferAttribute(position, v).applyMatrix4(at)))
    let cracks = 0, widest = 0
    for (let z = -3; z <= 3; z++) {
      let open = 0
      for (let x = TONGUE.hinge + STEP; x < TONGUE.joint; x += STEP) {
        const tyre = drawn(new THREE.Vector3(x / TONGUE_RADIUS, 0, z / TONGUE_RADIUS).applyMatrix4(at))
        if (Math.abs(tyre.y - iceUnder(corners, triangles, tyre.x, tyre.z)) <= UNEVEN) open = 0
        else { if (!open) cracks++; open += STEP; widest = Math.max(widest, open) }
      }
    }
    floes.dispose()
    expect(cracks, 'the cracks are there to be seen').toBeGreaterThan(8)
    expect(widest, 'metres of nothing drawn under a tyre').toBeLessThanOrEqual(HAND + STEP)
  })
})

describe('the drawn wall of an ice slab', () => {
  it.each([SMALLEST, seaFloeGiant.def.default / 2])('%s m in radius: from beside it, ice shows under the snow all the way round, just below the waterline', radius => {
    // An eye 30 degrees above the slab's own plane, as from a chase camera while the near rim is up.
    const down = Math.PI / 6, missing: string[] = [], hit = new THREE.Vector3(), ray = new THREE.Ray(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
    for (let shape = 0; shape < FLOE_SHAPES; shape++) for (let build = 0; build < FLOE_LODS; build++) {
      const { positions, indices, ranges } = buildFloeGeometry(shape, build, CAP_RADII), { start, count } = ranges[0]
      const corner = (out: THREE.Vector3, v: number) => out.set(positions[v * 3] * radius, positions[v * 3 + 1], positions[v * 3 + 2] * radius)
      const o = floeOutline(shape), n = o.length / 2
      for (let side = 0; side < n; side++) for (const along of [0.1, 0.3, 0.5, 0.7, 0.9]) {
        const j = (side + 1) % n, ex = o[j * 2] - o[side * 2], ez = o[j * 2 + 1] - o[side * 2 + 1], length = Math.hypot(ex, ez)
        // The outline runs counter-clockwise, so inward is to the left of a side. The sight line passes 20 cm under the waterline at the rim.
        ray.direction.set(-ez / length * Math.cos(down), -Math.sin(down), ex / length * Math.cos(down))
        ray.origin.set((o[side * 2] + ex * along) * radius, -FLOE_FREEBOARD - 0.2, (o[side * 2 + 1] + ez * along) * radius).addScaledVector(ray.direction, -1)
        let seen = false
        for (let t = start; t < start + count && !seen; t += 3) seen = ray.intersectTriangle(corner(a, indices[t]), corner(b, indices[t + 1]), corner(c, indices[t + 2]), false, hit) !== null
        if (!seen) missing.push(`shape ${shape}, build ${build}, side ${side} at ${along}`)
      }
    }
    expect(missing).toEqual([])
  })
})
