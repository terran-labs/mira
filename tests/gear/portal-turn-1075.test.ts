/**
 * The one rigid move of a portal crossing (#1075), shared with the world arch (#993).
 *
 * Bugs these catch: a vehicle that comes out further along than it went in (the old 3.6 m throw),
 * faster than it went in (the old 6 m/s floor), or mirrored; a parked vehicle carried by standing
 * near a portal; and a vehicle that backs out of a portal and is not put back where it came from.
 */
import { describe, expect, it } from 'vitest'
import { Matrix4, Vector3 } from 'three/webgpu'
import { type PortalPose, portalCrossedAt, portalTurn, predictCrossing, shiftTurn, turnDirection, turnPoint, turnRotationOf } from '../../src/gear/portal/portalMath'

const entry: PortalPose = { p: [3, 2.6, -7], n: [0.6, 0, 0.8], up: [0, 1, 0] }
// The exit leans: a portal on a slope, so that the turn is a full rotation and not only a yaw.
const exit: PortalPose = { p: [140, 31, -90], n: [0.48, 0.6, -0.64], up: [-0.36, 0.8, 0.48] }
const vec = (v: { x: number; y: number; z: number }) => new Vector3(v.x, v.y, v.z)
const at = (pose: PortalPose, depth: number, side = 0, rise = 0) => {
  const n = new Vector3(...pose.n), up = new Vector3(...pose.up), right = new Vector3().crossVectors(up, n)
  return new Vector3(...pose.p).addScaledVector(n, depth).addScaledVector(right, side).addScaledVector(up, rise)
}

describe('one rigid move carries everything through a portal pair (#1075)', () => {
  const turn = portalTurn(entry, exit)

  it('is a rotation and a translation, nothing else', () => {
    const m = new Matrix4().fromArray(turn)
    expect(m.determinant()).toBeCloseTo(1, 9)
    const a = vec(turnPoint(turn, { x: 1, y: 2, z: 3 })), b = vec(turnPoint(turn, { x: -4, y: 0.5, z: 9 }))
    expect(a.distanceTo(b)).toBeCloseTo(new Vector3(1, 2, 3).distanceTo(new Vector3(-4, 0.5, 9)), 9)
  })

  it('brings a point out of the exit exactly as far through as it went into the entry', () => {
    // A metre short of the entry is a metre behind the exit: it has a metre still to come out.
    for (const depth of [4, 1, 0, -2]) {
      const out = vec(turnPoint(turn, at(entry, depth, 0.7, -1.1)))
      const rel = out.clone().sub(new Vector3(...exit.p))
      expect(rel.dot(new Vector3(...exit.n))).toBeCloseTo(-depth, 9)
      expect(rel.dot(new Vector3(...exit.up))).toBeCloseTo(-1.1, 9)
      // Not mirrored: what was on the driver's left going in is on the driver's left coming out.
      const leftIn = new Vector3().crossVectors(new Vector3(...entry.up), new Vector3(...entry.n).negate())
      const leftOut = new Vector3().crossVectors(new Vector3(...exit.up), new Vector3(...exit.n))
      expect(rel.dot(leftOut)).toBeCloseTo(at(entry, depth, 0.7, -1.1).sub(new Vector3(...entry.p)).dot(leftIn), 9)
    }
  })

  it('keeps speed and direction relative to the portal, at any pace and any angle', () => {
    for (const v of [{ x: -0.6, y: 0, z: -0.8 }, { x: -18, y: 2, z: -3 }, { x: -0.03, y: 0, z: -0.04 }]) {
      const out = vec(turnDirection(turn, v))
      expect(out.length()).toBeCloseTo(vec(v).length(), 9)
      // Speed into the entry is speed out of the exit.
      expect(out.dot(new Vector3(...exit.n))).toBeCloseTo(-vec(v).dot(new Vector3(...entry.n)), 9)
    }
    const q = turnRotationOf(turn, { x: 0, y: 0, z: 0, w: 1 })
    expect(Math.hypot(q.x, q.y, q.z, q.w)).toBeCloseTo(1, 9)
  })

  it('is undone by the same pair taken the other way, so backing out puts a vehicle back', () => {
    const back = portalTurn(exit, entry)
    const p = { x: 2.2, y: 1.9, z: -6.1 }
    const round = vec(turnPoint(back, turnPoint(turn, p)))
    expect(round.distanceTo(vec(p))).toBeLessThan(1e-9)
  })

  it('moves a correction through with everything else', () => {
    const lifted = shiftTurn(turn, 0, 0.4, 0)
    const p = { x: 1, y: 2, z: 3 }
    expect(vec(turnPoint(lifted, p)).sub(vec(turnPoint(turn, p))).distanceTo(new Vector3(0, 0.4, 0))).toBeLessThan(1e-9)
    expect(vec(turnDirection(lifted, p)).distanceTo(vec(turnDirection(turn, p)))).toBe(0)
  })
})

describe('a portal carries only what actually passes through it (#1075)', () => {
  it('counts a change of side inside the opening, and where in the step it happened', () => {
    expect(portalCrossedAt(entry, at(entry, 0.3), at(entry, -0.1))).toBeCloseTo(0.75, 9)
    // Crawling: a millimetre a step still crosses, once.
    expect(portalCrossedAt(entry, at(entry, 0.0005), at(entry, -0.0005))).toBeCloseTo(0.5, 6)
  })

  it('never carries a parked vehicle, one passing beside, or one coming from behind', () => {
    expect(portalCrossedAt(entry, at(entry, 0.2), at(entry, 0.2))).toBeNull()
    expect(portalCrossedAt(entry, at(entry, 0.2), at(entry, 0.05))).toBeNull()
    expect(portalCrossedAt(entry, at(entry, -0.2), at(entry, -0.2))).toBeNull()
    expect(portalCrossedAt(entry, at(entry, -0.3), at(entry, 0.3))).toBeNull()
    expect(portalCrossedAt(entry, at(entry, 0.3, 3.5), at(entry, -0.1, 3.5))).toBeNull()
  })

  it('judges a hull that needs a lead against a plane that far out in front', () => {
    expect(portalCrossedAt(entry, at(entry, 2.6), at(entry, 2.2), undefined, 2.4)).toBeCloseTo(0.5, 9)
    expect(portalCrossedAt(entry, at(entry, 2.6), at(entry, 2.5), undefined, 2.4)).toBeNull()
  })

  it('predicts the seconds to a crossing on the present path, or none', () => {
    const into = new Vector3(...entry.n).multiplyScalar(-10)
    expect(predictCrossing(entry, at(entry, 5), into)).toBeCloseTo(0.5, 9)
    expect(predictCrossing(entry, at(entry, 5), into.clone().negate())).toBeNull()
    expect(predictCrossing(entry, at(entry, 5), { x: 0, y: 0, z: 0 })).toBeNull()
    expect(predictCrossing(entry, at(entry, -1), into)).toBeNull()
    expect(predictCrossing(entry, at(entry, 5, 4), into)).toBeNull()
    // A glancing path that still passes inside the rim.
    const glance = into.clone().addScaledVector(new Vector3().crossVectors(new Vector3(...entry.up), new Vector3(...entry.n)), 4)
    expect(predictCrossing(entry, at(entry, 5), glance)).toBeCloseTo(0.5, 9)
    // With rock close behind the opening the hull is taken a lead sooner, and it is still judged
    // across the opening: straight in from within the rim counts, from outside it does not.
    expect(predictCrossing(entry, at(entry, 5), into, undefined, 2)).toBeCloseTo(0.3, 9)
    expect(predictCrossing(entry, at(entry, 5, 3), into, undefined, 2)).toBeCloseTo(0.3, 9)
    expect(predictCrossing(entry, at(entry, 5, 4), into, undefined, 2)).toBeNull()
    expect(predictCrossing(entry, at(entry, 1), into, undefined, 2)).toBeNull()
  })
})
