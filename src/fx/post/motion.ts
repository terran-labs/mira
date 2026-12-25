/**
 * Camera and object motion blur, from the scene velocity buffer when available and depth
 * reprojection otherwise.
 *
 * When temporal antialiasing provides the scene's velocity MRT (from CurvedVelocity in NDC),
 * solid geometry with valid history uses its per-object screen velocity directly so vehicles
 * moving with the camera stay sharp while terrain rushes past. Open sky, procedural-vertex
 * surfaces (grass, spray, waves), and non-temporal quality paths fall back to depth-based
 * camera reprojection attenuated within `nearFade` metres of the camera.
 *
 * The smear is capped (`maxBlur`, in screen fractions) so a fast camera swing, a seam
 * crossing or a respawn cannot fill the frame with streaks. Seam jumps and teleports are
 * caught on the CPU and skip one frame of blur entirely.
 */
import { Fn, If, Loop, abs, dot, float, getScreenPosition, getScreenPositionFromClip, getViewPosition, interleavedGradientNoise, inverseSqrt, max, screenCoordinate, vec2, vec3, vec4 } from 'three/tsl'

type N = any // TSL node

export interface MotionUniforms {
  projInv: N
  camWorld: N
  prevView: N
  prevProj: N
  /** Pre-multiplied prevProj * prevView * camWorld (collapses 3 mat4 multiplies into 1 per pixel). */
  prevClipFromView?: N
  /** Scene velocity MRT texture node (NDC delta), when temporal history is built. */
  velocityTex?: N | null
  /** 0 off; scales the motion (1 is a shutter open for the whole frame). */
  amount: N
  /** Distance in metres under which fallback camera motion fades out. */
  nearFade: N
  /** Longest smear, as a fraction of the screen. */
  maxBlur: N
  /**
   * A time warp (PostChain.surge): how far each point is drawn out from the middle of the screen, as
   * a share of its distance from there. It needs no motion, and takes in the sky. 0 for none.
   */
  warp?: N
  /** Optional per-frame 2D IGN offset so motion jitter never locks to screen glass (#667). */
  ditherOffset?: N
}

/** Taps along the motion. Jittered per pixel, so 10 read as a smooth smear. */
export const MOTION_TAPS = 10
const INV_MOTION_TAPS = 1 / MOTION_TAPS
const HALF_MOTION_TAPS = MOTION_TAPS * 0.5
const INV_MOTION_SAMPLES = 1 / (MOTION_TAPS + 1)
const MIN_MOTION_LEN2 = 0.0008 * 0.0008

/** Returns the colour at `uvN`, blurred along scene motion. `colorTex` is the scene colour. */
export function motionBlurred(colorTex: N, depthTex: N, uvN: N, u: MotionUniforms): N {
  return Fn(() => {
    const c = colorTex.sample(uvN).level(float(0)).rgb.toVar()
    const warping = u.warp ? u.warp.greaterThan(0.001) : null
    If(warping ? u.amount.greaterThan(0.001).or(warping) : u.amount.greaterThan(0.001), () => {
      const depth = depthTex.sample(uvN).level(float(0)).r.toVar()
      // Open sky is a smooth analytic gradient; skip 10 full-res texture fetches per sky pixel.
      const solid = depth.lessThan(0.99995)
      If(warping ? solid.or(warping) : solid, () => {
        const motion = vec2(0).toVar()
        const assignDepthMotion = () => {
          const view = getViewPosition(uvN, depth, u.projInv).toVar()
          const distSq = dot(view, view).toVar()
          const nearSq = u.nearFade.mul(u.nearFade).toVar()
          // Skip prevClipFromView mat4 multiply, perspective divide, and sqrt on near vehicle pixels.
          If(distSq.greaterThan(nearSq), () => {
            const prevUv = u.prevClipFromView
              ? getScreenPositionFromClip(u.prevClipFromView.mul(vec4(view, 1)))
              : getScreenPosition(u.prevView.mul(u.camWorld.mul(vec4(view, 1))).xyz, u.prevProj)
            // Beyond 2 * nearFade (~90% of terrain pixels), smoothstep == 1: skip sqrt and smoothstep.
            const near = float(1).toVar()
            If(distSq.lessThan(nearSq.mul(4)), () => {
              const t = distSq.sqrt().div(u.nearFade).sub(1).toVar()
              near.assign(t.mul(t).mul(float(3).sub(t.mul(2))))
            })
            motion.assign(uvN.sub(prevUv).mul(near))
          })
        }
        const assignMotion = () => {
          if (!u.velocityTex) { assignDepthMotion(); return }
          const rawVel = u.velocityTex.sample(uvN).level(float(0)).xy.toVar()
          // REJECT_HISTORY_VELOCITY (= 4) marks procedural vertices/sprites; skip depth reprojection on valid MRT pixels.
          const velValid = max(abs(rawVel.x), abs(rawVel.y)).lessThan(2.5)
          If(velValid, () => {
            motion.assign(rawVel.mul(vec2(0.5, -0.5)))
          }).Else(() => {
            assignDepthMotion()
          })
        }
        if (warping) If(solid, assignMotion)
        else assignMotion()
        motion.mulAssign(u.amount)
        if (u.warp) motion.addAssign(uvN.sub(0.5).mul(u.warp))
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
          // Roll all 10 taps into one Loop body instead of unrolling 10 copies into RenderPipeline WGSL.
          Loop(MOTION_TAPS, () => {
            // Taps from -0.5 to +0.5 of the motion, offset per pixel by the noise.
            acc.addAssign(colorTex.sample(sampleUv).level(float(0)).rgb)
            sampleUv.subAssign(step)
          })
          c.assign(acc.mul(INV_MOTION_SAMPLES))
        })
      })
    })
    return c
  })()
}
