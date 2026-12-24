/**
 * #890: sun shadow maps read for mist on the round world.
 *
 * Bug caught: the maps' light runs straight across the flat world, so a rock on a far summit drew a
 * hard edge through mist in open sky beside a visible sun. And scraps of that shade, where the looks
 * at the maps ran out before they agreed, drew white patches on and beside the summit.
 */
import { describe, expect, it } from 'vitest'
import { Matrix4, OrthographicCamera, Vector3, Vector4, WebGPUCoordinateSystem } from 'three/webgpu'
import { cascadeAxis, drawnPlace, looksAt } from '../../src/fx/post/cascadeLight'
import { curveRadius } from '../../src/world/curve'

const R = curveRadius(2048, 0.75), CAM = { x: 470, z: -280 }
/** A flat place as drawn, from the planet's centre (curve.ts). */
const draw = (p: Vector3): Vector3 => {
  const dx = p.x - CAM.x, dz = p.z - CAM.z, d = Math.hypot(dx, dz), t = d / R, r = R + p.y
  return new Vector3(d ? dx / d * r * Math.sin(t) : 0, r * Math.cos(t), d ? dz / d * r * Math.sin(t) : 0)
}
const light = (degrees: number, azimuth: number): Vector3 => {
  const e = degrees * Math.PI / 180
  return new Vector3(Math.cos(e) * Math.cos(azimuth), Math.sin(e), Math.cos(e) * Math.sin(azimuth))
}

describe('sun shadow maps in drawn mist (#890)', () => {
  it('looks where the drawn line to the sun really passes', () => {
    for (const degrees of [7, 34, 60]) for (const azimuth of [0, 2, 4.5]) for (const far of [20, 150, 400]) {
      const sun = light(degrees, azimuth), mist = new Vector3(CAM.x - 90, 80, CAM.z + 140)
      const looked = drawnPlace(mist, sun, far, CAM, R)
      // The flat line from there, `far` on, is at a flat place that is drawn on the straight line from the mist to the sun.
      const met = draw(new Vector3(looked.x, looked.y, looked.z).addScaledVector(sun, far)), wanted = draw(mist).addScaledVector(sun, far)
      expect(met.distanceTo(wanted)).toBeLessThan(0.01)
    }
  })

  it('clears a far summit the flat line runs into, and keeps the shadow of a rock close by', () => {
    // Under an afternoon sun the drawn line passes well over what the flat line meets 300 m on.
    const sun = light(34, 0), mist = new Vector3(CAM.x + 40, 70, CAM.z)
    expect(drawnPlace(mist, sun, 300, CAM, R).y - mist.y).toBeGreaterThan(40)
    const near = drawnPlace(new Vector3(CAM.x + 5, 70, CAM.z), sun, 10, CAM, R)
    expect(Math.hypot(near.x - CAM.x - 5, near.y - 70, near.z - CAM.z)).toBeLessThan(1)
  })

  it('calls shade proven only where the looks agree on what casts it', () => {
    const sun = light(34, 0), mist = new Vector3(CAM.x + 200, 110, CAM.z)
    // What the real maps held over the summit: a caster at another distance at every look.
    const seen = [239, 355, 443]
    expect(looksAt(mist, sun, () => seen.shift() ?? 500, CAM, R)).toEqual({ shaded: true, proven: false })
    const far = [239, null] // lit where the drawn line really passes
    expect(looksAt(mist, sun, () => far.shift() ?? null, CAM, R)).toEqual({ shaded: false, proven: false })
    expect(looksAt(mist, sun, () => 120, CAM, R)).toEqual({ shaded: true, proven: true }) // the same thing, wherever it looks
    expect(looksAt(mist, sun, () => 4, CAM, R)).toEqual({ shaded: true, proven: true }) // a rock beside it
  })

  it('reads the distance to what casts a shadow from the map, in both depth directions', () => {
    const sun = light(34, 2), caster = new Vector3(100, 90, -40), mist = caster.clone().addScaledVector(sun, -120)
    for (const reversed of [false, true]) {
      const camera = new OrthographicCamera(-200, 200, 200, -200, 1, 900)
      camera.coordinateSystem = WebGPUCoordinateSystem
      camera.position.copy(mist).addScaledVector(sun, 500); camera.lookAt(mist); camera.updateMatrixWorld(true); camera.updateProjectionMatrix()
      const matrix = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      if (reversed) matrix.premultiply(new Matrix4().set(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 1, 0, 0, 0, 1))
      const axis = cascadeAxis(matrix, reversed, new Vector4()), depth = (p: Vector3) => p.clone().applyMatrix4(matrix).z
      expect(new Vector3(axis.x, axis.y, axis.z).distanceTo(sun)).toBeLessThan(1e-5)
      expect((reversed ? depth(caster) - depth(mist) : depth(mist) - depth(caster)) * axis.w).toBeCloseTo(120, 3)
    }
  })
})
