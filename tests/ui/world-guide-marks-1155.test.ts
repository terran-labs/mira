/** The three arrows of the guide marker (#1155) must agree on which way the target is. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { RIM, UNITS, cameraHeading, placeMark, turnOffset } from '../../src/ui/Minimap'
import { dartTurn, guideTurn } from '../../src/ui/finder/WorldFinder'
import { GuideArrow, TIP_MOST, arrowAim, arrowPose, broadYaw, buildGuideArrowGeometry } from '../../src/world/guide/GuideArrow'
import { Waypoint } from '../../src/world/guide/waypoint'
import { steepTo, whereWord, type Steep } from '../../src/world/guide/worldIndex'
import { waterSortOf } from '../../src/world/water/acrossSurface'

afterEach(() => vi.unstubAllGlobals())
const NEAR = 1e-6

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
  it('reads like a compass from behind the vehicle: ahead is up the screen, right is right, behind is down', () => {
    // A chase camera facing north, a little below the arrow and a little above it.
    for (const rise of [-0.3, 0, 0.25]) {
      const view = new THREE.Vector3(0, rise, -1).normalize(), right = new THREE.Vector3(1, 0, 0), up = new THREE.Vector3().crossVectors(right, view)
      for (const [dx, dz, x, y] of [[0, -100, 0, 1], [100, 0, 1, 0], [0, 100, 0, -1], [-100, 0, -1, 0]]) {
        const q = arrowPose(arrowAim(dx, 0, dz).yaw, 0, view, new THREE.Quaternion())
        const nose = new THREE.Vector3(0, 0, -1).applyQuaternion(q), top = new THREE.Vector3(0, 1, 0).applyQuaternion(q)
        expect(nose.dot(right) * x + nose.dot(up) * y).toBeGreaterThan(0.5)
        expect(top.dot(view)).toBeLessThan(-0.5)
      }
    }
  })
  it('tips toward a summit or the sea floor, but never so far that it stops reading as an arrow', () => {
    expect(arrowAim(100, 30, 0).pitch).toBeGreaterThan(0); expect(arrowAim(100, -30, 0).pitch).toBeLessThan(0)
    for (const [flat, rise] of [[0, 500], [0, -500], [0, 0], [1, 9000]]) {
      const { yaw, pitch } = arrowAim(flat, rise, 0)
      expect(Number.isFinite(yaw)).toBe(true); expect(Math.abs(pitch)).toBeLessThanOrEqual(TIP_MOST + NEAR)
    }
  })
})

// A boat over the sky floor was told "61 m below" by the word while both arrows pointed elsewhere (#1089).
describe('a place far more down or up than along', () => {
  it('is pointed at by the word, the chip and the arrow alike, from every side', () => {
    for (const steep of [-1, 1] as Steep[]) for (let k = 0; k < 24; k++) {
      const a = k / 24 * 2 * Math.PI, view = new THREE.Vector3(Math.sin(a), -0.25, -Math.cos(a)).normalize()
      expect(whereWord(steep, 3, 4)).toBe(steep < 0 ? 'below' : 'above'); expect(guideTurn(steep, 3, 4, a)).toBe(steep < 0 ? 180 : 0)
      const aim = arrowAim(3, steep * 60, 4, steep), q = arrowPose(broadYaw(view, aim.yaw), aim.pitch, view, new THREE.Quaternion())
      const nose = new THREE.Vector3(0, 0, -1).applyQuaternion(q), face = new THREE.Vector3(0, 1, 0).applyQuaternion(q)
      expect(nose.y * steep).toBeGreaterThan(Math.sin(70 * Math.PI / 180))
      expect(Math.abs(face.dot(view))).toBeGreaterThan(0.6) // Never its thin edge.
    }
  })
  it('does not flip back and forth at the edge, and a place meant from over it is never below', () => {
    let was: Steep = 0, turns = 0
    for (let i = 0; i < 200; i++) { const now = steepTo({}, 40 + Math.sin(i) * 3, -60, was); if (now !== was) turns++; was = now }
    expect(was).toBe(-1); expect(turns).toBe(1)
    expect(steepTo({}, 200, -60, was)).toBe(0)
    expect(steepTo({ over: true }, 0, -60)).toBe(0)
  })
})

describe('the arrow over the roof', () => {
  it('is a closed, finite mesh whose faces all look outward', () => {
    const g = buildGuideArrowGeometry(), p = g.getAttribute('position'), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
    let volume = 0
    for (let i = 0; i < p.count; i += 3) { a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1); c.fromBufferAttribute(p, i + 2); volume += a.dot(b.cross(c)) / 6 }
    expect(volume).toBeGreaterThan(0.05)
    for (const v of p.array) expect(Number.isFinite(v)).toBe(true)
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
})
