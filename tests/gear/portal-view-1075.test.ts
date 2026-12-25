/**
 * The far side of a portal is drawn where the eye would see it (#1075).
 *
 * The bug this catches: a picture that is mirrored, offset or scaled against the opening, so what
 * is seen through a portal is not what the vehicle drives out into. Whatever lies on the eye's
 * sight line through a point of the near opening must land on that point of the disc.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import { PortalView, discInPicture, type PortalViewEnd } from '../../src/gear/portal/PortalView'
import { PORTAL_RADIUS } from '../../src/gear/portal/portalMath'
import { blankPicture, createPortalMaterial, type PortalMaterialRig } from '../../src/gear/portal/portalMesh'
import { objectPivot, turnLastPivots } from '../../src/world/curve'
import { rigidCurve } from '../../shared/previewParams'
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

/** One end of a pair at `x`, with the parts of a disc's material the view sets. */
function endAt(x: number): PortalViewEnd {
  const mesh = new THREE.Mesh()
  mesh.position.set(x, 0, 0)
  mesh.updateMatrixWorld()
  const rig = {
    picture: { value: blankPicture() as THREE.Texture }, motion: { value: blankPicture() as THREE.Texture },
    uView: { value: 0 }, uMoving: { value: 0 },
    uWindow: { value: new THREE.Vector4() }, uWindowWas: { value: new THREE.Vector4() },
    uNow: { value: new THREE.Matrix4() }, uWas: { value: new THREE.Matrix4() },
  }
  return { mesh, rig: rig as unknown as PortalMaterialRig }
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

  // The bug this catches: the shader read the far side's colours as its motion, which smeared the
  // view through a moving opening, and showed the picture unfiltered, as blocks (25 December 2026).
  it('reads the picture and its motion as two textures, and the picture smoothly', () => {
    const rig = createPortalMaterial(0, uniform(0))
    type Hashed = { getUniformHash(builder: null): string }
    const hash = (node: unknown) => (node as Hashed).getUniformHash(null)
    expect(hash(rig.picture)).not.toBe(hash(rig.motion))
    expect(rig.picture.value.magFilter).toBe(THREE.LinearFilter)
    expect(rig.picture.value.minFilter).toBe(THREE.LinearFilter)
  })

  // The bug this catches: a vehicle half way through an opening is drawn at both ends in one frame, and
  // its own frame bent it round the planet about the far end. In the driver's seat the hull came apart;
  // with the two ends far from each other it would have been thrown clear (25 December 2026).
  it('bends a vehicle drawn at both ends of a pair about where each draw has it', () => {
    const was = rigidCurve.value
    rigidCurve.value = 1
    try {
      const hull = new THREE.Object3D(), part = new THREE.Object3D()
      hull.userData.rigidCurveRoot = true
      hull.add(part)
      const stand = (x: number) => { hull.position.set(x, 2, 0); hull.updateMatrixWorld(true) }
      const at = (frame: number, previous = false) => objectPivot(part, frame, previous).x
      stand(10); at(1)
      stand(210); expect(at(2)).toBe(210)
      // What the far end's draw measures its motion from is where the vehicle was, taken there.
      turnLastPivots(new THREE.Matrix4().makeTranslation(200, 0, 0)); expect(at(2, true)).toBe(210)
      turnLastPivots(null)
      stand(11); expect(at(2)).toBe(11); expect(at(2, true)).toBe(10)
      stand(12); expect(at(3)).toBe(12); expect(at(3, true)).toBe(11)
    } finally { rigidCurve.value = was; turnLastPivots(null) }
  })

  it('lets no disc read the picture while the picture is being drawn', () => {
    // The bug: the disc that showed the far side went on reading the picture during the picture's
    // own draw. A GPU refuses a draw that reads what it writes, so the far side stayed black in
    // the first browser capture, with an error every frame.
    const near = endAt(0), far = endAt(500)
    const view = new PortalView({ ends: () => [[near, far], [far, near]] })
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000)
    camera.position.set(0, 0, 10)
    camera.lookAt(0, 0, 0)
    camera.updateMatrixWorld()
    const picture = new THREE.Texture(), motion = new THREE.Texture()
    for (let frame = 0; frame < 3; frame++) {
      const request = view.sceneView(camera)
      expect(request, 'the opening looked at asks for its far side').not.toBeNull()
      request!.before?.()
      expect(near.rig.picture.value).not.toBe(picture)
      expect(far.rig.picture.value).not.toBe(picture)
      expect(near.rig.motion.value).not.toBe(motion)
      request!.after?.()
      view.sceneViewDrawn(picture, motion)
      // For the frame's own draw, the opening looked at shows it.
      expect(near.rig.picture.value).toBe(picture)
      expect(near.rig.motion.value).toBe(motion)
      view.sceneViewEnd()
      view.update(1 / 60)
    }
    // An opening that is closed holds no picture.
    view.forget(near)
    expect(near.rig.picture.value).not.toBe(picture)
    view.dispose()
  })

  it('gives what is seen through an opening its own motion, not the motion of the disc it is laid on', () => {
    // The bug: the frame was told the disc's motion for everything seen in it. As the eye closed on
    // the opening that motion grew without end, and the motion blur smeared the far side, and the
    // vehicle in the middle of it, to nothing just before the crossing.
    const near = endAt(0), far = endAt(500)
    const view = new PortalView({ ends: () => [[near, far]] })
    const main = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    // Something standing still beyond the far end, and where it seems to stand beyond the near one.
    const seems = new THREE.Vector3(1.1, -0.7, -14)
    const stands = new THREE.Vector3(500 - seems.x, seems.y, -seems.z)
    const place = (p: THREE.Vector3, camera: THREE.Camera) => p.clone().applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix)
    let before: { onScreen: THREE.Vector3; inPicture: THREE.Vector3 } | null = null
    // The last of these steps is a passage at speed: the eye is nearly in the opening's plane.
    for (const [x, z] of [[0.6, 6], [0.5, 4.2], [0.4, 2.4], [0.3, 0.6]]) {
      main.position.set(x, 0.4, z)
      main.lookAt(0.2, 0, -20)
      main.updateMatrixWorld()
      const request = view.sceneView(main)!
      const now = { onScreen: place(seems, main), inPicture: place(stands, request.camera) }
      const { uNow, uWas, uWindow, uWindowWas, uMoving } = near.rig
      expect(uMoving.value).toBe(before ? 1 : 0)
      if (before) {
        // As portalMesh.motionOver has it, at the point of the disc this is seen at.
        const picture = new THREE.Vector2(now.inPicture.x, now.inPicture.y).multiplyScalar(0.5).addScalar(0.5)
        const moved = new THREE.Vector2(now.inPicture.x - before.inPicture.x, now.inPicture.y - before.inPicture.y)
        const on = (at: THREE.Vector2, box: THREE.Vector4, clip: THREE.Matrix4) => new THREE.Vector3((at.x - box.z) / box.x, (at.y - box.w) / box.y, 0).applyMatrix4(clip)
        const here = on(picture, uWindow.value, uNow.value), there = on(picture.clone().addScaledVector(moved, -0.5), uWindowWas.value, uWas.value)
        expect(here.x).toBeCloseTo(now.onScreen.x, 4)
        expect(here.y).toBeCloseTo(now.onScreen.y, 4)
        expect(here.x - there.x).toBeCloseTo(now.onScreen.x - before.onScreen.x, 4)
        expect(here.y - there.y).toBeCloseTo(now.onScreen.y - before.onScreen.y, 4)
      }
      request.before?.(); request.after?.()
      view.sceneViewDrawn(new THREE.Texture(), new THREE.Texture())
      view.sceneViewEnd()
      view.update(1 / 60)
      before = now
    }
    // Looked away from and back: what the picture before was is no longer known.
    main.position.set(0, 0, 9)
    main.lookAt(0, 0, 100)
    main.updateMatrixWorld()
    expect(view.sceneView(main)).toBeNull()
    main.lookAt(0, 0, -20)
    main.updateMatrixWorld()
    expect(view.sceneView(main)).not.toBeNull()
    expect(near.rig.uMoving.value).toBe(0)
    view.dispose()
  })
})
