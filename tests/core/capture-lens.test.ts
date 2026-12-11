import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { applyLens } from '../../src/core/captureLens'

// Bug caught: a lens whose shear does not match its offset puts the focus plane out of focus, so
// a depth-of-field take is soft everywhere instead of sharp at the subject.

/** Pixel position of `p` through `camera` with the view offset the lens asked for. */
function project(camera: THREE.PerspectiveCamera, p: THREE.Vector3, w: number, h: number, ox = 0, oy = 0): [number, number] {
  if (ox || oy) camera.setViewOffset(w, h, ox, oy, w, h)
  else camera.clearViewOffset()
  camera.updateMatrixWorld()
  const v = p.clone().project(camera)
  return [(v.x + 1) / 2 * w, (1 - v.y) / 2 * h]
}

describe('capture lens', () => {
  const w = 1920, h = 1080
  const make = () => {
    const camera = new THREE.PerspectiveCamera(40, w / h, 0.1, 5000)
    camera.position.set(3, 2, 5)
    camera.lookAt(10, 1, -20)
    camera.zoom = 0.8
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
    return camera
  }

  it('holds the focus plane on the same pixels from every aperture point, and moves the rest', () => {
    const camera = make()
    const forward = camera.getWorldDirection(new THREE.Vector3())
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion)
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion)
    const focus = 12
    const onPlane = camera.position.clone().addScaledVector(forward, focus).addScaledVector(right, 2.5).addScaledVector(up, -1.2)
    const far = camera.position.clone().addScaledVector(forward, 200)
    const sharp = project(camera, onPlane, w, h), still = project(camera, far, w, h)
    let moved = 0, expected = 0
    for (const sample of [[1, 0], [0, 1], [-0.6, 0.7], [0.3, -0.9]] as const) {
      const view = applyLens(camera, { sample, fStop: 1.4, sensorMm: 24.89, focus: focus }, w, h)
      const a = project(camera, onPlane, w, h, view.offsetX, view.offsetY)
      expect(Math.abs(a[0] - sharp[0])).toBeLessThan(1e-3)
      expect(Math.abs(a[1] - sharp[1])).toBeLessThan(1e-3)
      const b = project(camera, far, w, h, view.offsetX, view.offsetY)
      moved = Math.max(moved, Math.hypot(b[0] - still[0], b[1] - still[1]))
      // A point at depth d moves f * offset * (1 / F - 1 / d) pixels: half the blur's width from the rim.
      expected = Math.max(expected, view.focalMm / 24.89 * w * view.pupilM / 2 * Math.hypot(...sample) * (1 / focus - 1 / 200))
      view.restore()
    }
    // A far point is drawn apart, by what a real lens of that focal length and f-number would do.
    expect(moved).toBeGreaterThan(0.3)
    expect(Math.abs(moved - expected) / expected).toBeLessThan(0.02)
    expect(camera.position.toArray()).toEqual([3, 2, 5])
  })

  it('sizes the lens from the field of view and the sensor', () => {
    const camera = make()
    camera.zoom = 1; camera.updateProjectionMatrix()
    const view = applyLens(camera, { sample: [0, 0], fStop: 2, sensorMm: 36, focus: () => 10 }, w, h)
    // 40 degrees vertical at 16:9 is about 65.8 degrees across, about 28 mm on a 36 mm sensor.
    expect(view.focalMm).toBeGreaterThan(27)
    expect(view.focalMm).toBeLessThan(29)
    expect(view.pupilM).toBeCloseTo(view.focalMm / 2 / 1000, 9)
    expect(view.focusM).toBe(10)
    view.restore()
  })
})

describe('capture matte instance boxes', () => {
  // Bug caught: per-animal boxes drawn round the wrong place, so a caption or the portrait centre
  // lands beside a creature instead of on it.
  it('projects each visible animal round where three draws it, and skips faded ones', async () => {
    const { instanceRects } = await import('../../src/core/captureMatte')
    const w = 1920, h = 1080
    const camera = new THREE.PerspectiveCamera(50, w / h, 0.1, 1000)
    camera.position.set(0, 0, 0); camera.lookAt(0, 0, -1); camera.updateMatrixWorld()
    const g = new THREE.InstancedBufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 0, 1, 0], 3))
    g.setAttribute('faunaAt', new THREE.InstancedBufferAttribute(new Float32Array([4, 1, -20, 1, -3, 0, -10, 2, 0, 0, -10, 1]), 4))
    g.setAttribute('faunaTint', new THREE.InstancedBufferAttribute(new Float32Array([1, 1, 1, 1, 1, 1, 1, 0.5, 1, 1, 1, 0]), 4))
    g.instanceCount = 3
    const rects = instanceRects(new THREE.Mesh(g), camera, w, h)
    expect(rects.map((r) => r.index)).toEqual([0, 1])
    for (const { index, rect } of rects) {
      const centre = new THREE.Vector3(g.getAttribute('faunaAt').getX(index), g.getAttribute('faunaAt').getY(index), g.getAttribute('faunaAt').getZ(index)).project(camera)
      const px = (centre.x + 1) / 2 * w, py = (1 - centre.y) / 2 * h
      expect(px).toBeGreaterThan(rect[0]); expect(px).toBeLessThan(rect[2])
      expect(py).toBeGreaterThan(rect[1]); expect(py).toBeLessThan(rect[3])
    }
  })
})
