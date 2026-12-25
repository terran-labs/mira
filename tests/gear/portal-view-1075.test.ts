/**
 * The far side of a portal is drawn where the eye would see it (#1075).
 *
 * The bug this catches: a picture that is mirrored, offset or scaled against the opening, so what
 * is seen through a portal is not what the vehicle drives out into. Whatever lies on the eye's
 * sight line through a point of the near opening must land on that point of the disc.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { PortalView, discInPicture, type PortalViewEnd } from '../../src/gear/portal/PortalView'
import { PORTAL_RADIUS } from '../../src/gear/portal/portalMath'
import { blankPicture, type PortalMaterialRig } from '../../src/gear/portal/portalMesh'
import { WindowCamera, aimThroughOpening, carriedFrame, openingWindow, screenOnPlane, type PlaneBox } from '../../src/gear/portal/windowCamera'

const ONE = new THREE.Vector3(1, 1, 1)
/** A far end somewhere else, tilted every way. */
const farFrame = new THREE.Matrix4().compose(
  new THREE.Vector3(400, 30, -120),
  new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 1.1, -0.2)),
  ONE,
)

/** Where the picture shows what lies `t` times as far along the eye's line through disc point (x, y). */
function seenAt(camera: WindowCamera, eye: { x: number; y: number; z: number }, x: number, y: number, t: number): THREE.Vector2 {
  // In the near opening's frame, then carried: half way round the far end's up axis.
  const sx = eye.x + (x - eye.x) * t, sy = eye.y + (y - eye.y) * t, sz = eye.z + (0 - eye.z) * t
  const ndc = new THREE.Vector3(-sx, sy, -sz).applyMatrix4(farFrame).project(camera)
  return new THREE.Vector2(ndc.x * 0.5 + 0.5, ndc.y * 0.5 + 0.5)
}

describe('seeing through a portal (#1075)', () => {
  const eyes = [
    { x: 0, y: 0, z: 9 },
    { x: 1.3, y: -0.6, z: 7 },
    // Glancing: far off to one side and close to the plane.
    { x: -11, y: 0.8, z: 0.7 },
  ]
  const boxes: (PlaneBox | null)[] = [null, [-0.9, 2.2, -1.4, 0.3]]

  for (const eye of eyes) for (const reach of boxes) {
    it(`lays the far side on the disc for an eye at (${eye.x}, ${eye.y}, ${eye.z})${reach ? ', part of it on screen' : ''}`, () => {
      const box = openingWindow(PORTAL_RADIUS, reach)!
      expect(box).not.toBeNull()
      const camera = new WindowCamera()
      camera.far = 4000
      aimThroughOpening(camera, carriedFrame(farFrame, new THREE.Matrix4()), eye, box)
      const win = discInPicture(PORTAL_RADIUS, box, new THREE.Vector4())
      for (const [x, y] of [[0, 0], [box[0], box[2]], [box[1], box[3]], [box[0] * 0.5, box[3] * 0.7]]) {
        // What the disc reads at that point of itself.
        const u = (x / PORTAL_RADIUS) * win.x + win.z, v = (y / PORTAL_RADIUS) * win.y + win.w
        for (const t of [1.001, 3, 60]) {
          const at = seenAt(camera, eye, x, y, t)
          expect(at.x).toBeCloseTo(u, 4)
          expect(at.y).toBeCloseTo(v, 4)
        }
      }
    })
  }

  it('asks for no picture of an opening that is off the screen', () => {
    // An opening at the origin facing +z; a camera in front of it looking well away to one side.
    const camera = new THREE.PerspectiveCamera(20, 1, 0.1, 1000)
    camera.position.set(0, 0, 10)
    camera.lookAt(20, 0, 0)
    camera.updateMatrixWorld()
    const reach = screenOnPlane(camera, new THREE.Matrix4(), camera.position)
    expect(reach).not.toBeNull()
    expect(openingWindow(PORTAL_RADIUS, reach)).toBeNull()
    // And looking straight at it, the window is the opening itself.
    camera.fov = 60
    camera.updateProjectionMatrix()
    camera.lookAt(0, 0, 0)
    camera.updateMatrixWorld()
    const box = openingWindow(PORTAL_RADIUS, screenOnPlane(camera, new THREE.Matrix4(), camera.position))!
    expect(box[0]).toBeCloseTo(-PORTAL_RADIUS, 6)
    expect(box[3]).toBeCloseTo(PORTAL_RADIUS, 6)
  })

  it('lets no disc read the picture while the picture is being drawn', () => {
    // The bug: the disc that showed the far side went on reading the picture during the picture's
    // own draw. A GPU refuses a draw that reads what it writes, so the far side stayed black in
    // the first browser capture, with an error every frame.
    const end = (x: number): PortalViewEnd => {
      const mesh = new THREE.Mesh()
      mesh.position.set(x, 0, 0)
      mesh.updateMatrixWorld()
      // The parts of a disc's material the view sets.
      const rig = { picture: { value: blankPicture() as THREE.Texture }, uView: { value: 0 }, uWindow: { value: new THREE.Vector4() } }
      return { mesh, rig: rig as unknown as PortalMaterialRig }
    }
    const near = end(0), far = end(500)
    const view = new PortalView({ ends: () => [[near, far], [far, near]] })
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000)
    camera.position.set(0, 0, 10)
    camera.lookAt(0, 0, 0)
    camera.updateMatrixWorld()
    const picture = new THREE.Texture()
    for (let frame = 0; frame < 3; frame++) {
      const request = view.sceneView(camera)
      expect(request, 'the opening looked at asks for its far side').not.toBeNull()
      request!.before?.()
      expect(near.rig.picture.value).not.toBe(picture)
      expect(far.rig.picture.value).not.toBe(picture)
      request!.after?.()
      view.sceneViewDrawn(picture)
      // For the frame's own draw, the opening looked at shows it.
      expect(near.rig.picture.value).toBe(picture)
      view.sceneViewEnd()
      view.update(1 / 60)
    }
    // An opening that is closed holds no picture.
    view.forget(near)
    expect(near.rig.picture.value).not.toBe(picture)
    view.dispose()
  })
})
