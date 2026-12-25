/**
 * The far side of a portal, seen through it (#1075).
 *
 * Each frame, the linked opening that fills most of the screen gets a picture of what lies beyond
 * its other end: the scene drawn once more (fx/post/sceneView.ts) from where the player's eye is
 * carried to by the pair's turn, with that end's own plane as the near plane and the opening as
 * the window (windowCamera.ts). The disc lays the picture on itself by its own coordinates
 * (portalMesh.ts), so it is right for the eye wherever the eye is.
 *
 * One picture a frame and one picture deep: the other openings stay gas, and so does any portal
 * seen inside a picture. A pair that faces itself is never a hall of mirrors.
 *
 * Cost: one more draw of the scene while an opening is on screen and larger than MIN_SHARE of its
 * height, and nothing otherwise. The picture has the screen's shape, `portal.viewSize` pixels along
 * its longer side, so an opening of any size on screen, and one that fills it, are as sharp as each
 * other for it. The size is the quality level's (PRESET_TABLE); 0 draws none.
 *
 * What is seen moves by the far side's own motion, not the disc's: the disc is told where each
 * part of the picture stood on the opening a frame ago (portalMesh.motionOver).
 *
 * A vehicle half way through an opening is drawn on both sides of it. Before its middle has
 * crossed, the picture also draws it where the pair's turn puts it, so its nose is seen coming
 * out of the far end. After a crossing taken with the "through" view (ChaseCamera.carry), the
 * frame is still drawn from the near side while the vehicle is really at the far end: the
 * picture is then laid by the very turn the crossing used, and the frame's own draw shows the
 * vehicle where it would have been on the near side, its tail still going in.
 *
 * The picture is drawn from where a crossing would set the player's own vehicle, not from where
 * the pair's turn alone would: a crossing adds a lead where rock is close behind an opening, and
 * a lift to clear the ground (PortalGun.cross, hooks.beyond). So what is seen through an opening
 * is where the vehicle comes out, by a wall too.
 *
 * What the picture is not:
 *  - The world is streamed and bent round the player, so the far side has the detail the player's
 *    own distance from it gives it, and none of its own.
 *  - Liquid is weighed for the player's eye alone. No picture is drawn while that eye is in water
 *    or lava, and a far end that is under water while the player is not is drawn as if dry.
 */
import * as THREE from 'three/webgpu'
import type { SceneViewRequest, SceneViewSource } from '../../fx/post/sceneView'
import { movedInFrame } from '../../core/movedInFrame'
import { copyCurveState, rigidCurveMatrix } from '../../world/curve'
import { cameraInLava, cameraInWater } from '../../world/water/daylight'
import { portalViewSize } from './looks'
import { PORTAL_RADIUS } from './portalMath'
import { blankPicture, portalViewGate, type PortalMaterialRig } from './portalMesh'
import { WINDOW_NEAR_MIN, WindowCamera, aimThroughOpening, carriedFrame, openingWindow, screenOnPlane, type PlaneBox } from './windowCamera'

/** One end of a pair as it is drawn. */
export interface PortalViewEnd {
  readonly mesh: THREE.Mesh
  readonly rig: PortalMaterialRig
}

/** What the view asks of whoever owns the portals. */
export interface PortalViewHooks {
  /** Each linked opening with its other end, both ways round. */
  ends(): Iterable<readonly [near: PortalViewEnd, far: PortalViewEnd]>
  /**
   * How far beyond the pair's own turn a crossing from `near` to `far` would set the player's
   * vehicle now, metres in the world, written to `out`: the far side is drawn from there, so
   * what is seen through the opening is where the vehicle comes out. Null for the pair's own turn.
   */
  beyond?(near: PortalViewEnd, far: PortalViewEnd, out: THREE.Vector3): THREE.Vector3 | null
  /** The player's own vehicle as it is drawn, and how far its hull reaches from its middle, metres. */
  hull?(): { object: THREE.Object3D; reach: number } | null
  /** While the frame is drawn from before the last crossing: the move from the world as it is to the world drawn (ChaseCamera.drawnBefore). */
  viewBefore?(): THREE.Matrix4 | null
  /** Such a frame has lost its far side (the opening closed, or cannot be drawn): the view must cut to it. */
  viewLost?(): void
}

/** A picture this good is one a frame can be drawn through (canPass). */
const WHOLE = 0.9

/** An opening smaller than this share of the screen's height is gas: too small to be worth a scene. */
const MIN_SHARE = 0.05
/** By this share of the screen's height the far side shows in full. */
const FULL_SHARE = 0.1
/** Seconds the far side takes to come up through the gas. */
const FADE_IN = 0.25
/** Another opening takes the picture only when it is this much larger on screen: no flicker between two. */
const KEEP = 1.2

const bend = new THREE.Vector3()
const ONE = new THREE.Vector3(1, 1, 1)
const nearFrame = new THREE.Matrix4()
const toNear = new THREE.Matrix4()
const farFrame = new THREE.Matrix4()
const rigid = new THREE.Matrix4()
const eye = new THREE.Vector3()
const centre = new THREE.Vector3()
const viewProjection = new THREE.Matrix4()
const frustum = new THREE.Frustum()
const ball = new THREE.Sphere()
const reachBox: PlaneBox = [0, 0, 0, 0]
const windowBox: PlaneBox = [0, 0, 0, 0]
const carried = new THREE.Matrix4()
const spin = new THREE.Quaternion()
const offBy = new THREE.Vector3()
const setAt = new THREE.Vector3()
const discScale = new THREE.Vector3()

/** An end's own frame (x right, y up, z out of its front, metres) to the world as it is drawn over the curve. */
function drawnFrame(end: PortalViewEnd, out: THREE.Matrix4, by: THREE.Vector3 | null = null): THREE.Matrix4 {
  out.compose(by ? setAt.copy(end.mesh.position).add(by) : end.mesh.position, end.mesh.quaternion, ONE)
  return out.premultiply(rigidCurveMatrix(bend, end.mesh.position, rigid))
}

/**
 * How large an opening of `radius` metres is to an eye `distance` metres from its centre, as a
 * share of the screen's height, for a camera of `fov` degrees.
 */
export function shareOfScreen(radius: number, distance: number, fov: number): number {
  return radius / (Math.max(distance, 1e-3) * Math.tan(THREE.MathUtils.degToRad(fov) / 2))
}

/**
 * Where the disc lies in a picture whose window is `box`, for the disc's own -1..1 coordinates:
 * picture = disc * (x, y) + (z, w), from the picture's left and its bottom.
 */
export function discInPicture(radius: number, box: PlaneBox, out: THREE.Vector4): THREE.Vector4 {
  const w = box[1] - box[0], h = box[3] - box[2]
  return out.set(radius / w, radius / h, -box[0] / w, -box[2] / h)
}

export class PortalView implements SceneViewSource {
  private readonly camera = new WindowCamera()
  /** The opening whose picture was asked for this frame, and the one that has a picture now. */
  private asked: PortalViewEnd | null = null
  private live: PortalViewEnd | null = null
  private liveShare = 0
  private drawn = false
  private hidden: THREE.Mesh | null = null
  /** The discs that read the picture. None may while it is drawn into: the GPU refuses a pass that reads what it writes. */
  private readonly holding = new Set<PortalMaterialRig>()
  private readonly request: SceneViewRequest
  /** The screen's width over its height, for the picture's. */
  private aspect = 1
  /** The opening the picture before was of, its window, and the disc's plane to that frame's clip space. */
  private last: PortalViewEnd | null = null
  private readonly lastWindow = new THREE.Vector4()
  private readonly lastClip = new THREE.Matrix4()
  /** A crossing the frame is still drawn from before: the two ends, the turn it used and the vehicle. */
  private passage: { entry: PortalViewEnd; exit: PortalViewEnd; turn: THREE.Matrix4; hull: THREE.Object3D } | null = null
  /** The vehicle and the move that puts it on the far side for the picture, or on the near side for the frame. */
  private beyond: THREE.Object3D | null = null
  private readonly beyondBy = new THREE.Matrix4()
  private ghost: THREE.Object3D | null = null
  private readonly ghostBy = new THREE.Matrix4()
  private readonly unghostBy = new THREE.Matrix4()
  /** The vehicle's true place while it is drawn at another. */
  private moved: THREE.Object3D | null = null
  private readonly trueAt = new THREE.Vector3()
  private readonly trueTurn = new THREE.Quaternion()

  constructor(private readonly hooks: PortalViewHooks) {
    this.camera.name = 'portal-view'
    const camera = this.camera
    const self = this
    this.request = {
      camera,
      get width() { return portalViewSize.value * Math.min(1, self.aspect) },
      get height() { return portalViewSize.value / Math.max(1, self.aspect) },
      get moved() { return self.beyond ? self.beyondBy : self.ghost ? self.unghostBy : null },
      before() {
        // A portal inside the picture is gas, and the far end's own ring is the frame of the picture already.
        portalViewGate.value = 0
        // Every disc reads the blank picture for this draw; the one asked for gets the new one back (sceneViewDrawn).
        for (const rig of self.holding) { rig.picture.value = blankPicture(); rig.motion.value = blankPicture() }
        self.holding.clear()
        if (self.hidden) self.hidden.visible = false
        if (self.beyond) self.move(self.beyond, self.beyondBy)
      },
      after() {
        portalViewGate.value = 1
        if (self.hidden) self.hidden.visible = true
        self.hidden = null
        self.unmove()
        // For the frame's own draw, until sceneViewEnd.
        if (self.ghost) self.move(self.ghost, self.ghostBy)
      },
    }
  }

  /** Draw `hull` somewhere else for one draw of the scene. */
  private move(hull: THREE.Object3D, by: THREE.Matrix4): void {
    this.unmove()
    this.moved = hull
    this.trueAt.copy(hull.position); this.trueTurn.copy(hull.quaternion)
    hull.position.applyMatrix4(by)
    hull.quaternion.premultiply(spin.setFromRotationMatrix(by))
    hull.updateMatrixWorld(true)
    movedInFrame.places++
  }

  private unmove(): void {
    const hull = this.moved
    if (!hull) return
    this.moved = null
    hull.position.copy(this.trueAt); hull.quaternion.copy(this.trueTurn)
    hull.updateMatrixWorld(true)
    movedInFrame.places++
  }

  sceneViewEnd(): void { this.unmove() }

  /** True when `entry` shows its far side well enough for a frame to be drawn through it. */
  canPass(entry: PortalViewEnd): boolean {
    return this.live === entry && this.drawn && entry.rig.uView.value >= WHOLE
  }

  /**
   * The vehicle `hull` has just been carried from `entry` to `exit` by `turn`, and frames
   * will go on being drawn from before that (hooks.viewBefore) until the lens is through.
   */
  pass(entry: PortalViewEnd, exit: PortalViewEnd, turn: THREE.Matrix4, hull: THREE.Object3D): void {
    this.passage = { entry, exit, turn: turn.clone(), hull }
  }

  sceneView(main: THREE.PerspectiveCamera): SceneViewRequest | null {
    const last = this.last
    this.last = null
    const request = this.choose(main)
    if (request && this.asked) this.follow(main, this.asked, last)
    // A frame drawn from before a crossing, and no far side to show through the opening: it is a cut after all.
    if (!request && this.passage) this.lose()
    return request
  }

  /** Tell the disc where its plane and its window stood a frame ago, and keep this frame's for the next. */
  private follow(main: THREE.PerspectiveCamera, end: PortalViewEnd, last: PortalViewEnd | null): void {
    const { uNow, uWas, uWindow, uWindowWas, uMoving } = end.rig
    const radius = PORTAL_RADIUS * end.mesh.scale.x
    // `nearFrame` is this opening's, from `choose`.
    uNow.value.multiplyMatrices(main.projectionMatrix, main.matrixWorldInverse).multiply(nearFrame).scale(discScale.set(radius, radius, 1))
    const held = last === end
    uMoving.value = held ? 1 : 0
    uWas.value.copy(held ? this.lastClip : uNow.value)
    uWindowWas.value.copy(held ? this.lastWindow : uWindow.value)
    this.last = end
    this.lastClip.copy(uNow.value)
    this.lastWindow.copy(uWindow.value)
  }

  private lose(): void {
    this.passage = null
    this.hooks.viewLost?.()
  }

  private choose(main: THREE.PerspectiveCamera): SceneViewRequest | null {
    this.asked = null
    this.beyond = null
    this.ghost = null
    let passage = this.passage
    const before = passage ? this.hooks.viewBefore?.() ?? null : null
    // The lens is through, or the crossing was a cut after all.
    if (passage && !before) this.passage = passage = null
    if (!(portalViewSize.value > 0) || cameraInWater.value || cameraInLava.value) return null
    copyCurveState(bend)
    main.updateMatrixWorld()
    // From the projection itself: a view with an offset has another shape than its `aspect`.
    const shape = main.projectionMatrix.elements[5] / main.projectionMatrix.elements[0]
    this.aspect = Number.isFinite(shape) && shape > 0 ? shape : 1
    let best: PortalViewEnd | null = null, bestFar: PortalViewEnd | null = null, bestShare = 0, bestScore = 0
    // The opening the frame is being drawn through has the picture, whatever else is in view.
    if (passage) { best = passage.entry; bestFar = passage.exit; bestShare = 1 }
    else for (const [near, far] of this.hooks.ends()) {
      if (!near.mesh.visible || !far.mesh.visible) continue
      drawnFrame(near, nearFrame)
      centre.setFromMatrixPosition(nearFrame)
      const share = shareOfScreen(PORTAL_RADIUS * near.mesh.scale.x, centre.distanceTo(main.position), main.fov)
      // The one that has the picture keeps it against a rival of about its own size.
      const score = near === this.live ? share * KEEP : share
      if (share < MIN_SHARE || score <= bestScore) continue
      // Only from its front, and not from so near its plane that the window has no depth.
      eye.copy(main.position).applyMatrix4(toNear.copy(nearFrame).invert())
      if (!(eye.z > WINDOW_NEAR_MIN)) continue
      best = near; bestFar = far; bestShare = share; bestScore = score
    }
    if (!best || !bestFar) return null

    drawnFrame(best, nearFrame)
    toNear.copy(nearFrame).invert()
    eye.copy(main.position).applyMatrix4(toNear)
    const radius = PORTAL_RADIUS * best.mesh.scale.x
    // The part of the opening the screen shows: all the picture's pixels go there.
    let reach = screenOnPlane(main, toNear, eye, 0.04, reachBox)
    if (!reach) {
      // The opening's plane runs off the screen's edge: is any of the opening on screen at all?
      frustum.setFromProjectionMatrix(viewProjection.multiplyMatrices(main.projectionMatrix, main.matrixWorldInverse), main.coordinateSystem, main.reversedDepth)
      if (!frustum.intersectsSphere(ball.set(centre.setFromMatrixPosition(nearFrame), radius))) return null
    }
    const box = openingWindow(radius, reach, windowBox)
    if (!box) return null

    this.camera.far = main.far
    if (passage && before) {
      // By the turn the crossing used, lead and lift and all, so the far side is drawn from exactly
      // where the lens will be when it comes out; and the vehicle on the near side for the frame itself.
      carried.compose(best.mesh.position, best.mesh.quaternion, ONE).premultiply(passage.turn).premultiply(rigidCurveMatrix(bend, bestFar.mesh.position, rigid))
      this.ghost = passage.hull
      this.ghostBy.copy(before)
      this.unghostBy.copy(before).invert()
    } else {
      // By the move a crossing would make now, its lead out of the exit and its lift included.
      carriedFrame(drawnFrame(bestFar, farFrame, this.hooks.beyond?.(best, bestFar, offBy) ?? null), carried)
      // A vehicle whose nose is already through this opening is drawn coming out of the far end too.
      const hull = this.hooks.hull?.()
      if (hull) {
        centre.copy(hull.object.position).applyMatrix4(toNear)
        if (centre.z > 0 && centre.z < hull.reach && centre.x * centre.x + centre.y * centre.y < radius * radius) {
          this.beyond = hull.object
          this.beyondBy.multiplyMatrices(carried, toNear)
        }
      }
    }
    aimThroughOpening(this.camera, carried, eye, box)
    discInPicture(radius, box, best.rig.uWindow.value)
    this.asked = best
    this.liveShare = bestShare
    this.hidden = bestFar.mesh
    return this.request
  }

  sceneViewDrawn(picture: THREE.Texture, motion: THREE.Texture | null = null): void {
    const asked = this.asked
    if (!asked) return
    if (asked.rig.picture.value !== picture) asked.rig.picture.value = picture
    asked.rig.motion.value = motion ?? blankPicture()
    if (!motion) asked.rig.uMoving.value = 0
    this.holding.add(asked.rig)
    if (this.live !== asked) {
      // The picture is now another opening's: the one that had it is gas again at once.
      if (this.live) this.live.rig.uView.value = 0
      this.live = asked
    }
    this.drawn = true
  }

  /** Once a frame, before it is drawn: bring the far side up through the gas, or let it go. */
  update(dt: number): void {
    const live = this.live
    if (!live) return
    if (!this.drawn) {
      // No picture was drawn last frame: what the disc holds is stale.
      live.rig.uView.value = 0
      this.live = null
      return
    }
    this.drawn = false
    const want = THREE.MathUtils.smoothstep(this.liveShare, MIN_SHARE, FULL_SHARE)
    const now = live.rig.uView.value
    live.rig.uView.value = want <= now ? want : Math.min(want, now + Math.max(0, dt) / FADE_IN)
  }

  /** An opening was closed or moved to another pair: it holds no picture. */
  forget(end: PortalViewEnd): void {
    end.rig.uView.value = 0
    end.rig.picture.value = blankPicture()
    end.rig.motion.value = blankPicture()
    end.rig.uMoving.value = 0
    this.holding.delete(end.rig)
    if (this.last === end) this.last = null
    if (this.live === end) this.live = null
    if (this.asked === end) this.asked = null
    if (this.passage && (this.passage.entry === end || this.passage.exit === end)) this.lose()
  }

  dispose(): void {
    this.unmove()
    if (this.passage) this.lose()
    if (this.live) this.live.rig.uView.value = 0
    this.live = null
    this.asked = null
    portalViewGate.value = 1
  }
}
