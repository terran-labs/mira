/** Camera and object motion from the velocity buffer, or from depth on lighter tiers. */
import { Matrix4, Vector3, type Camera, type Object3D } from 'three/webgpu'
import { Fn, If, Loop, abs, dot, float, getScreenPositionFromClip, getViewPosition, interleavedGradientNoise, inverseSqrt, max, screenCoordinate, vec2, vec3, vec4 } from 'three/tsl'
import { rigidCurve } from '../../../shared/previewParams'
import { copyCurveState, rigidCurveMatrix } from '../../world/curve'
import { subjectBounds } from './focusGuard'

type N = any // TSL node

/** Reproject the same point on the chassis, even if the box changes as the suspension travels. */
export class VehicleMotion {
  readonly invVehicleView = new Matrix4()
  readonly prevVehicleClip = new Matrix4()
  readonly halfExtents = new Vector3()
  private subject: Object3D | null = null
  private readonly lastWorld = new Matrix4()
  private readonly lastClip = new Matrix4()
  private readonly world = new Matrix4()
  private readonly centre = new Vector3()
  private readonly bend = new Vector3()
  private readonly offset = new Matrix4()

  /** Returns true when the subject alone can move in a stationary camera. */
  update(subject: Object3D | null, camera: Camera, now: number, cut: boolean): boolean {
    if (!subject?.visible) {
      this.subject = null
      this.halfExtents.setScalar(-1)
      return false
    }
    subject.updateWorldMatrix(true, false)
    const world = this.world.copy(subject.matrixWorld)
    if (rigidCurve.value) {
      this.centre.setFromMatrixPosition(world)
      world.premultiply(rigidCurveMatrix(copyCurveState(this.bend), this.centre, this.offset))
    }
    const bounds = subjectBounds(subject, now)
    this.centre.copy(bounds.centre)
    this.halfExtents.copy(bounds.halfExtents).addScalar(0.1)
    // A spinning wheel's rotated bounding box reaches below its actual tread.
    // Follow the lowest contact instead, leaving the road below it outside the box.
    const wheels = subject.userData.vehicleTouch?.().wheels
    if (wheels?.length) {
      let bottom = Infinity
      for (const wheel of wheels) bottom = Math.min(bottom, wheel.y - wheel.radius)
      const top = this.centre.y + this.halfExtents.y
      this.halfExtents.y = (top - bottom + 0.025) * 0.5
      this.centre.y = top - this.halfExtents.y
    }
    if (!bounds.radius) this.halfExtents.setScalar(-1)
    const reset = cut || this.subject !== subject
    const moved = !reset && !this.lastWorld.equals(world)
    this.subject = subject
    this.lastWorld.copy(world)
    this.offset.makeTranslation(this.centre.x, this.centre.y, this.centre.z)
    this.invVehicleView.multiplyMatrices(camera.matrixWorldInverse, world)
    this.prevVehicleClip.copy(this.lastClip)
    this.lastClip.multiplyMatrices(camera.projectionMatrix, this.invVehicleView)
    if (reset) this.prevVehicleClip.copy(this.lastClip)
    this.prevVehicleClip.multiply(this.offset)
    this.invVehicleView.multiply(this.offset).invert()
    return moved
  }
}

export interface MotionUniforms {
  projInv: N
  prevClipFromView: N
  invVehicleView: N
  prevVehicleClip: N
  vehicleHalfExtents: N
  /** near / (far - near), for relative depth comparisons. */
  depthBias: N
  /** Scene velocity MRT texture node (NDC delta), when temporal history is built. */
  velocityTex?: N | null
  /** 0 off; scales the motion (1 is a shutter open for the whole frame). */
  amount: N
  /** Distance in metres under which fallback camera motion fades out. */
  nearFade: N
  /** Longest smear, as a fraction of the screen. */
  maxBlur: N
  /** Optional per-frame 2D IGN offset so motion jitter never locks to screen glass (#667). */
  ditherOffset?: N
}

/** Taps along the motion. Jittered per pixel, so 10 read as a smooth smear. */
export const MOTION_TAPS = 10
const INV_MOTION_TAPS = 1 / MOTION_TAPS
const HALF_MOTION_TAPS = MOTION_TAPS * 0.5

const MIN_MOTION_LEN2 = 0.0008 * 0.0008

/** Returns the colour at `uvN`, blurred along scene motion. `colorTex` is the scene colour. */
export function motionBlurred(colorTex: N, depthTex: N, uvN: N, u: MotionUniforms): N {
  return Fn(() => {
    const c = colorTex.sample(uvN).level(float(0)).rgb.toVar()
    If(u.amount.greaterThan(0.001), () => {
      const depth = depthTex.sample(uvN).level(float(0)).r.toVar()
      // Open sky is a smooth analytic gradient; skip 10 full-res texture fetches per sky pixel.
      If(depth.lessThan(0.99995), () => {
        const motion = vec2(0).toVar()
        const assignDepthMotion = () => {
          const view = getViewPosition(uvN, depth, u.projInv).toVar()
          const local = u.invVehicleView.mul(vec4(view, 1)).toVar()
          const outside = abs(vec3(local.xyz)).sub(u.vehicleHalfExtents).toVar()
          If(max(max(outside.x, outside.y), outside.z).lessThanEqual(0), () => {
            motion.assign(uvN.sub(getScreenPositionFromClip(u.prevVehicleClip.mul(local))))
          }).Else(() => {
            const distSq = dot(view, view).toVar()
            const nearSq = u.nearFade.mul(u.nearFade).toVar()
            If(distSq.greaterThan(nearSq), () => {
              const prevUv = getScreenPositionFromClip(u.prevClipFromView.mul(vec4(view, 1)))
              const near = float(1).toVar()
              If(distSq.lessThan(nearSq.mul(4)), () => {
                const t = distSq.sqrt().div(u.nearFade).sub(1).toVar()
                near.assign(t.mul(t).mul(float(3).sub(t.mul(2))))
              })
              motion.assign(uvN.sub(prevUv).mul(near))
            })
          })
        }
        if (u.velocityTex) {
          const rawVel = u.velocityTex.sample(uvN).level(float(0)).xy.toVar()
          // REJECT_HISTORY_VELOCITY (= 4) marks procedural vertices/sprites; skip depth reprojection on valid MRT pixels.
          const velValid = max(abs(rawVel.x), abs(rawVel.y)).lessThan(2.5)
          If(velValid, () => {
            motion.assign(rawVel.mul(vec2(0.5, -0.5)))
          }).Else(() => {
            assignDepthMotion()
          })
        } else {
          assignDepthMotion()
        }
        motion.mulAssign(u.amount)
        const len2 = dot(motion, motion).toVar()
        // Skip sqrt, clamp divide, IGN, and all 10 texture taps on stationary/slow pixels.
        If(len2.greaterThan(MIN_MOTION_LEN2), () => {
          // Only normalize and clamp when motion exceeds maxBlur (~95% of moving pixels skip sqrt/div).
          If(len2.greaterThan(u.maxBlur.mul(u.maxBlur)), () => {
            motion.mulAssign(u.maxBlur.mul(inverseSqrt(len2)))
          })
          const j = interleavedGradientNoise(u.ditherOffset ? screenCoordinate.add(u.ditherOffset) : screenCoordinate)
          const step = motion.mul(INV_MOTION_TAPS).toVar()
          const sampleUv = uvN.sub(step.mul(j.sub(HALF_MOTION_TAPS))).toVar()
          const acc = vec3(c).toVar()
          // Perspective depth is affine in 1/Z. Divide by the centre's inverse
          // depth once, then fade samples across a relative depth break in either
          // direction. The centre always has unit weight, even on a thin antenna.
          const scale = float(40).div(depth.oneMinus().add(u.depthBias)).toVar()
          const weight = float(1).toVar()
          Loop(MOTION_TAPS, () => {
            const sampleDepth = depthTex.sample(sampleUv).level(float(0)).r
            const w = abs(sampleDepth.sub(depth)).mul(scale).oneMinus().saturate().toVar()
            acc.addAssign(colorTex.sample(sampleUv).level(float(0)).rgb.mul(w))
            weight.addAssign(w)
            sampleUv.subAssign(step)
          })
          c.assign(acc.div(weight))
        })
      })
    })
    return c
  })()
}
