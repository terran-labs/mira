/**
 * Wingtip trails stay on the wingtips at any height (issue 528). On the round planet the jet is
 * drawn rigid about its pivot while a ribbon is bent point by point, which spreads level distance
 * at height h by (R + h) / R; at 1,031 m the trails were drawn far outside the wings. The bug this
 * catches: a trail point drawn away from the wingtip it was laid at.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { curveOffsetAt, curveRadius, rigidCurveMatrix } from '../../src/world/curve'
import { trailAnchor } from '../../src/vehicles/effects/RibbonBatch'

describe('wingtip trails on a round planet', () => {
  const R = curveRadius(2048, 0.75)
  const bend = (camX: number, camZ: number) => new THREE.Vector3(camX, camZ, 1 / R)
  const drawnRibbon = (b: THREE.Vector3, p: THREE.Vector3) => { const o = curveOffsetAt(b, p.x, p.y, p.z, { x: 0, y: 0, z: 0 }); return p.clone().add(new THREE.Vector3(o.x, o.y, o.z)) }
  const drawnRigid = (b: THREE.Vector3, pivot: THREE.Vector3, p: THREE.Vector3) => p.clone().applyMatrix4(rigidCurveMatrix(b, pivot, new THREE.Matrix4()))

  it.each([0, 120, 1031, 3000])('laid at %i m, a trail point is drawn on the wingtip of the rigidly drawn jet', alt => {
    const pivot = new THREE.Vector3(40, alt, -60)
    // A chase camera 25 m behind and a little to the side; the jet banked and yawed.
    const b = bend(pivot.x + 6, pivot.z + 25)
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.1, 0.6, 0.35))
    for (const side of [-1, 1]) {
      const tip = new THREE.Vector3(side * 5.2, 0.3, 1.4).applyQuaternion(q).add(pivot)
      const want = drawnRigid(b, pivot, tip)
      const got = drawnRibbon(b, trailAnchor(pivot, tip.clone(), 1 / R))
      expect(got.distanceTo(want)).toBeLessThan(0.05)
      // Without the anchor the point would be drawn this far off at height (the bug).
      if (alt >= 1000) expect(drawnRibbon(b, tip).distanceTo(want)).toBeGreaterThan(3)
    }
  })

  it('leaves the point alone on a flat world or with rigid bending off', () => {
    const p = new THREE.Vector3(3, 900, 4)
    expect(trailAnchor(new THREE.Vector3(0, 900, 0), p.clone(), 0).equals(p)).toBe(true)
  })
})
