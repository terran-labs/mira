/** The three arrows of the guide marker (#1155, #1089, #1271) must agree on which way the target is,
 *  and the 3D golden arrow must point along the exact straight line to its rendered target
 *  (including downward through a curved planet's horizon) with zero skyward bias. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { RIM, UNITS, cameraHeading, placeMark, turnOffset } from '../../src/ui/Minimap'
import { dartTurn, guideTurn } from '../../src/ui/finder/WorldFinder'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { applyCurve, curveOffsetAt, curveParam, curveRadius, updateCurve } from '../../src/world/curve'
import { GuideArrow, arrowAim, arrowPose, buildGuideArrowGeometry, curvedAimVector, undoLocalCurveTilt } from '../../src/world/guide/GuideArrow'
import { Waypoint } from '../../src/world/guide/waypoint'
import { isBelow, whereWord, type WorldFind } from '../../src/world/guide/worldIndex'
import { waterSortOf } from '../../src/world/water/acrossSurface'

const savedCurve = curveParam.value
afterEach(() => {
  vi.unstubAllGlobals()
  curveParam.value = savedCurve
  updateCurve(new THREE.Vector3(0, 5, 0), 0)
})
const NEAR = 1e-5

function mockVehicle(pos: THREE.Vector3): Vehicle {
  const object = new THREE.Group()
  object.position.copy(pos)
  object.updateMatrixWorld(true)
  return {
    detached: false,
    object,
    zorb: { active: false, radius: 1, offset: new THREE.Vector3() },
    visualBounds: () => ({ center: [0, 0.8, 0], halfExtents: [1, 0.8, 2] }),
  } as unknown as Vehicle
}

function mockGame(camPos: THREE.Vector3, lookAt: THREE.Vector3): Game {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 4000)
  camera.position.copy(camPos)
  camera.lookAt(lookAt)
  camera.updateMatrixWorld(true)
  camera.updateProjectionMatrix()
  return {
    scene,
    camera,
    renderer: { toneMappingExposure: 1 },
  } as unknown as Game
}

const findAt = (id: string, x: number, y: number, z: number): WorldFind => ({
  id, name: 'Yeti camp', kind: 'Creature', group: 'creature', words: 'yeti', x, y, z, radius: 12,
})

describe('the way every arrow points', () => {
  const cases = [0, 40, 90, 180, 200, 315].flatMap(bearing => [0, 65, -150].map(heading => [bearing, heading] as const))
  it.each(cases)('agrees for a target at %i degrees with the camera at %i', (bearing, heading) => {
    const b = bearing * Math.PI / 180, dx = Math.sin(b) * 1500, dz = -Math.cos(b) * 1500
    // The camera's heading as the game measures it, from a camera turned by that much about +Y.
    const h = heading * Math.PI / 180, q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), h)
    const view = cameraHeading(q, 0), forward = new THREE.Vector3(0, 0, -1).applyQuaternion(q)
    // Clockwise on screen from straight ahead to the target, worked out from the scene itself.
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(q)
    const want = Math.atan2(dx * right.x + dz * right.z, dx * forward.x + dz * forward.z)
    const same = (a: number) => Math.abs(Math.atan2(Math.sin(a - want), Math.cos(a - want)))
    expect(same(dartTurn(dx, dz, view) * Math.PI / 180)).toBeLessThan(0.01)
    // The map: past the rim the arrow stands on it, on the same bearing.
    const map = turnOffset(dx, dz, view, { x: 0, y: 0 }), size = 2048
    const mark = placeMark(map.x, map.y, UNITS / size, 0, { x: 0, y: 0, distance: 0, bearing: 0, blend: 0 })
    expect(mark.blend).toBe(1); expect(Math.hypot(mark.x, mark.y)).toBeCloseTo(RIM * UNITS / 2, 3)
    expect(same(Math.atan2(mark.x, -mark.y))).toBeLessThan(0.01)
    // The arrow over the roof: its nose, turned by its own yaw, faces the target.
    const nose = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(0, arrowAim(dx, 0, dz).yaw, 0, 'YXZ'))
    expect(nose.x * dx + nose.z * dz).toBeCloseTo(1500, 3)
  })

  it('aligns the 3D arrow nose strictly with the normalized vector for level, elevated, below-ground, and vertical targets (#1271)', () => {
    const view = new THREE.Vector3(0, 0.1, -1).normalize()
    const vectors: [number, number, number][] = [
      [0, 0, -100], [100, 0, 0], [0, 0, 100], [-100, 0, 0], // level: zero upward skyward bias
      [60, 80, -100], [10, 500, -10], [0, 100, 0], // elevated peaks / sky markers / directly overhead
      [60, -80, -100], [10, -500, -10], [0, -100, 0], // valleys / caves / sea floor / directly below
    ]
    for (const [dx, dy, dz] of vectors) {
      const dir = new THREE.Vector3(dx, dy, dz)
      const want = dir.clone().normalize()
      const q = arrowPose(dir, new THREE.Quaternion(), view, new THREE.Vector3(1, 0, 0))
      const nose = new THREE.Vector3(0, 0, -1).applyQuaternion(q)
      expect(nose.x).toBeCloseTo(want.x, 5)
      expect(nose.y).toBeCloseTo(want.y, 5)
      expect(nose.z).toBeCloseTo(want.z, 5)
      const aim = arrowAim(dx, dy, dz)
      expect(aim.pitch).toBeCloseTo(Math.asin(want.y), 5)
    }
    // Degenerate zero-length and non-finite inputs never produce NaN or alter an existing valid pose.
    const keep = arrowPose(new THREE.Vector3(1, 0, -1), new THREE.Quaternion(), view)
    const before = keep.clone()
    arrowPose(new THREE.Vector3(0, 0, 0), keep, view)
    expect(keep.equals(before)).toBe(true)
    for (const bad of [[0, 0, 0], [NaN, 0, 1], [0, Infinity, 0]] as const) {
      const { yaw, pitch } = arrowAim(bad[0], bad[1], bad[2])
      expect(Number.isFinite(yaw) && Number.isFinite(pitch)).toBe(true)
    }
  })

  it('points downward through a curved planet horizon for distant same-altitude targets and level on a flat world (#1271)', () => {
    const size = 2048
    const R = curveRadius(size, curveParam.def.default)
    const bendCurved = new THREE.Vector3(0, 0, 1 / R)
    const bendFlat = new THREE.Vector3(0, 0, 0)
    const arrowAt = { x: 0, y: 10, z: 0 }

    // Same-altitude target 600 m and 1200 m away: strictly downward pitch matching exact spherical chord.
    for (const dist of [600, 1200]) {
      const target = { x: 0, y: 10, z: -dist }
      const vCurved = curvedAimVector(arrowAt, target, bendCurved, new THREE.Vector3())
      const t = dist / R
      const r = R + 10
      expect(vCurved.x).toBeCloseTo(0, 5)
      expect(vCurved.z).toBeCloseTo(-r * Math.sin(t), 3)
      expect(vCurved.y).toBeCloseTo(r * (Math.cos(t) - 1), 3)
      const q = arrowPose(vCurved, new THREE.Quaternion())
      const nose = new THREE.Vector3(0, 0, -1).applyQuaternion(q)
      const expectedPitch = Math.atan2(r * (Math.cos(t) - 1), r * Math.sin(t))
      expect(expectedPitch).toBeLessThan(-0.35) // steeper than the old 0.35 rad clamp
      expect(Math.asin(nose.y)).toBeCloseTo(expectedPitch, 5)

      const vFlat = curvedAimVector(arrowAt, target, bendFlat, new THREE.Vector3())
      expect(vFlat.y).toBeCloseTo(0, 6)
    }
  })

  it('pre-compensates local shader curvature so a curved arrow still points straight at the rendered target (#1271)', () => {
    const R = curveRadius(2048, curveParam.def.default)
    const bend = new THREE.Vector3(0, 0, 1 / R)
    const arrowFlat = new THREE.Vector3(0, 10, -80) // far from camera so local shader bend is ~6 degrees
    const targetFlat = new THREE.Vector3(0, 10, -680)
    const want = curvedAimVector(arrowFlat, targetFlat, bend, new THREE.Vector3()).normalize()
    const q = arrowPose(want, new THREE.Quaternion())
    undoLocalCurveTilt(arrowFlat, bend, q)

    // Pass both arrow origin and a unit nose point through the exact shader curve mapping.
    const noseFlat = new THREE.Vector3(0, 0, -1).applyQuaternion(q).add(arrowFlat)
    const offA = curveOffsetAt(bend, arrowFlat.x, arrowFlat.y, arrowFlat.z, { x: 0, y: 0, z: 0 })
    const offN = curveOffsetAt(bend, noseFlat.x, noseFlat.y, noseFlat.z, { x: 0, y: 0, z: 0 })
    const renderedNose = new THREE.Vector3(
      (noseFlat.x + offN.x) - (arrowFlat.x + offA.x),
      (noseFlat.y + offN.y) - (arrowFlat.y + offA.y),
      (noseFlat.z + offN.z) - (arrowFlat.z + offA.z),
    ).normalize()
    expect(renderedNose.angleTo(want)).toBeLessThan(0.015) // within <1 deg (remaining O(y/R) spherical shell stretch)
  })
})

// A boat over the sky floor was told "61 m below" by the word while both arrows pointed elsewhere (#1089).
describe('a place far more down than along', () => {
  it('is pointed at by the word, the chip and the arrow alike, from every side', () => {
    expect(whereWord(true, 3, 4)).toBe('below'); expect(guideTurn(true, 3, 4, 1)).toBe(180)
    const dir = new THREE.Vector3(3, -60, 4), want = dir.clone().normalize()
    for (let k = 0; k < 24; k++) {
      const a = k / 24 * 2 * Math.PI, view = new THREE.Vector3(Math.sin(a), -0.25, -Math.cos(a)).normalize()
      const q = arrowPose(dir, new THREE.Quaternion(), view)
      const nose = new THREE.Vector3(0, 0, -1).applyQuaternion(q), face = new THREE.Vector3(0, 1, 0).applyQuaternion(q)
      expect(nose.angleTo(want)).toBeLessThan(1e-5)
      expect(-nose.y).toBeGreaterThan(Math.sin(70 * Math.PI / 180))
      expect(Math.abs(face.dot(view))).toBeGreaterThan(0.6) // Never its thin edge.
    }
  })
  it('does not flip back and forth at the edge; overhead, or meant from over it, a place keeps its bearing', () => {
    let was = false, turns = 0
    for (let i = 0; i < 200; i++) { const now = isBelow({}, 40 + Math.sin(i) * 3, -60, was); if (now !== was) turns++; was = now }
    expect(was).toBe(true); expect(turns).toBe(1)
    expect(isBelow({}, 200, -60, was)).toBe(false)
    expect(isBelow({}, 1, 60)).toBe(false); expect(isBelow({ over: true }, 0, -60)).toBe(false)
  })
})

describe('the arrow over the roof', () => {
  it('has finite facets, a clear forward tip and a rotation bound that contains every vertex', () => {
    const g = buildGuideArrowGeometry(), p = g.getAttribute('position')
    let tip = Infinity
    for (let i = 0; i < p.count; i++) tip = Math.min(tip, p.getZ(i))
    expect(tip).toBeLessThan(0)
    for (let i = 0; i < p.count; i++) if (p.getZ(i) === tip) expect(Math.abs(p.getX(i))).toBe(0)
    for (const v of p.array) expect(Number.isFinite(v)).toBe(true)
    const vertex = new THREE.Vector3()
    for (let i = 0; i < p.count; i++) {
      expect(vertex.fromBufferAttribute(p, i).length()).toBeLessThanOrEqual(g.boundingSphere!.radius + 1e-6)
    }
    g.dispose()
  })
  it('sorts with the water, is built before play and leaves nothing behind', () => {
    const scene = new THREE.Scene(), arrow = new GuideArrow({ scene } as unknown as Game, new Waypoint(), () => null)
    expect(waterSortOf(arrow.mesh)).toBe('tracked')
    expect([...arrow.precompileMeshes()]).toEqual([arrow.mesh]); expect([...arrow.precompileQualityMeshes()]).toEqual([arrow.mesh])
    arrow.update(1 / 60)
    expect(arrow.mesh.visible).toBe(false)
    arrow.dispose()
    expect(scene.children).toHaveLength(0); expect(waterSortOf(arrow.mesh)).toBeNull()
  })

  it('points down through the horizon for a wrapped distant target and smoothly tracks overhead/at-target without NaN (#1271)', () => {
    const size = 2048
    curveParam.value = curveParam.def.default
    const playerPos = new THREE.Vector3(900, 10, 0)
    const camPos = new THREE.Vector3(900, 13, 9)
    const game = mockGame(camPos, new THREE.Vector3(900, 11, 0))
    updateCurve(camPos, size)

    const w = new Waypoint()
    // Target across the +X/-X wrap seam: 700 m east of x=900 wraps to x=-448.
    w.toggle(findAt('far-east', -448, 10, 0), size)
    w.update(1 / 60, { x: playerPos.x, y: playerPos.y, z: playerPos.z }, size)

    const vehicle = mockVehicle(playerPos)
    const arrow = new GuideArrow(game, w, () => vehicle)
    applyCurve(arrow.mesh.material as THREE.Material)
    arrow.update(1 / 60)

    const bend = new THREE.Vector3(camPos.x, camPos.z, 1 / curveRadius(size, curveParam.value))
    const want = curvedAimVector(arrow.mesh.position, { x: 1600, y: 10, z: 0 }, bend, new THREE.Vector3()).normalize()
    const noseFlat = new THREE.Vector3(0, 0, -1).applyQuaternion(arrow.mesh.quaternion).add(arrow.mesh.position)
    const offA = curveOffsetAt(bend, arrow.mesh.position.x, arrow.mesh.position.y, arrow.mesh.position.z, { x: 0, y: 0, z: 0 })
    const offN = curveOffsetAt(bend, noseFlat.x, noseFlat.y, noseFlat.z, { x: 0, y: 0, z: 0 })
    const renderedNose = new THREE.Vector3(
      (noseFlat.x + offN.x) - (arrow.mesh.position.x + offA.x),
      (noseFlat.y + offN.y) - (arrow.mesh.position.y + offA.y),
      (noseFlat.z + offN.z) - (arrow.mesh.position.z + offA.z),
    ).normalize()
    expect(renderedNose.x).toBeGreaterThan(0.7) // pointing east across the seam
    expect(renderedNose.y).toBeLessThan(-0.35) // pointing cleanly down through the curved horizon
    expect(renderedNose.angleTo(want)).toBeLessThan(0.015) // within <1 deg (remaining O(y/R) spherical shell stretch)

    // Move target directly to the arrow's own world position: stays finite and valid with zero NaN.
    w.toggle(findAt('at-arrow', arrow.mesh.position.x, arrow.mesh.position.y, arrow.mesh.position.z), size)
    w.update(1 / 60, { x: playerPos.x, y: playerPos.y, z: playerPos.z }, size)
    arrow.update(1 / 60)
    expect(arrow.mesh.visible).toBe(true)
    const q = arrow.mesh.quaternion
    expect(Number.isFinite(q.x + q.y + q.z + q.w)).toBe(true)
    expect(Math.abs(q.length() - 1)).toBeLessThan(NEAR)

    arrow.dispose()
  })
})
