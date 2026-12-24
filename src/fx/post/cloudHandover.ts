/**
 * The handover between the two cloud fidelities (#954, slice C): the sky dome's painted clouds and the
 * marched volume. When a graphics level crosses the line where the march exists, the two used to swap in
 * one frame. Here the march's share of the cloud picture moves between 0 and 1 over `post.cloudHandover`
 * seconds, and the dome takes the rest, so the two always add to 1.
 *
 * Nothing in here draws. PostChain asks each live frame what to draw and writes the share to the one
 * uniform the march's composite reads (`u.cloudActive`); the dome reads one minus it
 * (`AlienSkyMesh.cloudDomeBlend`, through `Environment.setVolumetricCloudsActive`).
 */

import { postCloudDetailFootprint, postCloudFarSmooth, postClouds, postCloudUpsample } from './params'

/**
 * The settings a graphics level sets that the march reads live each frame, and that are not part of the
 * post graph's key (those the kept graph already holds). A step below the march writes the lower level's
 * values on the step frame: `post.clouds` 0 would empty the volume in that frame, half a swap. For the
 * length of a fade out the march is drawn as the level it is leaving drew it, so each is held at the last
 * value it had while the level still asked for the march.
 *
 * One hold for the page, not one a post chain: the march's shader reads the settings with no chain in hand, and
 * the game makes one chain (main.ts). A second one stepping beside it would release this hold, or start it, for both.
 */
const HELD_MARCH_SETTINGS = [postClouds, postCloudUpsample, postCloudDetailFootprint, postCloudFarSmooth] as const
const heldValues = new Map<object, number>()
let marchLeaving = false

/**
 * A level-driven setting as the march must read it: live, except while the march fades out below its
 * level, when it is the value the level being left had. Read it wherever the march's path reads one of
 * HELD_MARCH_SETTINGS. Any other setting comes back live.
 */
export function marchSetting(param: { value: unknown }): number {
  const live = Number(param.value)
  return marchLeaving ? heldValues.get(param) ?? live : live
}

/**
 * What the three level-driven numbers outside the post chain remember across a level step (Environment.ts):
 * the cloud shadow strength, the limb shaft strength and the ice in the march's high cloud. A level row moves
 * all of them on the step frame, and the world is updated before the post chain has begun the fade.
 */
export interface StepHold { cloudShadows: number; limbWithMarch: number; limbWithDome: number; lastLimb: number; marchClouds: number }
export const newStepHold = (): StepHold => ({ cloudShadows: 0, limbWithMarch: 0, limbWithDome: 0, lastLimb: 0, marchClouds: 0 })

/**
 * weather.cloudShadows as the shadow must read it. A step below the march takes the setting to 0 on the
 * step frame; while the march is still drawn and no longer asked for, its shadow keeps the strength it had
 * and fades with the march's share instead. With `seconds` (post.cloudHandover) at 0 there is no fade and
 * nothing is held: the number is the live one on every frame, the step frame included, as before #954.
 */
export function steppedCloudShadows(hold: StepHold, live: number, marchDrawn: boolean, marchWanted: boolean, seconds: number): number {
  if (live > 0) hold.cloudShadows = live
  return seconds > 0 && marchDrawn && !marchWanted ? hold.cloudShadows : live
}

/**
 * sky.limbShafts as the sky must read it. The level row turns the shafts on and off at the same step as the
 * march, so across a fade they move with the march's `share`, between the strength the level with the march
 * has and the strength the level without it has, and are held for the one frame on which the level has
 * changed and the post chain has not yet started the fade. With `seconds` at 0 there is no fade, and the
 * strength is the live one on every frame, as before #954: a one-frame hold there is a lag nothing explains.
 */
export function steppedLimbShafts(hold: StepHold, live: number, marchDrawn: boolean, marchWanted: boolean, share: number, seconds: number): number {
  let limb = live
  if (!(seconds > 0)) {
    // Kept current, so a fade length raised in play starts from true values.
    if (marchDrawn && marchWanted) hold.limbWithMarch = live
    else if (!marchDrawn) hold.limbWithDome = live
  } else if (marchDrawn && share < 1) {
    const above = marchWanted ? live : hold.limbWithMarch, below = marchWanted ? hold.limbWithDome : live
    limb = below + (above - below) * share
  } else if (marchDrawn) {
    // The frame of a step down: the level no longer asks for the march and the fade has not begun.
    if (marchWanted) hold.limbWithMarch = live
    else limb = hold.limbWithMarch
  }
  // The frame the level turns them on, the post chain has not yet said whether the march will fade in.
  else if (live > hold.lastLimb) limb = hold.lastLimb
  else hold.limbWithDome = live
  hold.lastLimb = live
  return limb
}

/**
 * How much of the march's high ice cloud the sun's halo has to ring it, 0 to 1: post.clouds, up to 1. Only the
 * march has that cloud, so across a fade the halo keeps the strength of the level with the march and moves with
 * the march's `share`. It is not marchSetting: on the step frame down nothing is held yet, so the halo would go
 * out for that frame, come back whole, and go out again in one frame at the end of the fade. With `seconds` at 0
 * it is the live setting on every frame, as before #954.
 */
export function steppedMarchIce(hold: StepHold, live: number, marchDrawn: boolean, share: number, seconds: number): number {
  if (live > 0) hold.marchClouds = live
  return seconds > 0 && marchDrawn ? Math.min(1, live > 0 ? live : hold.marchClouds) * share : Math.min(1, live)
}

/** Frames the march draws at a share of 0 before it starts to show, so its history is settled when it does. */
export const CLOUD_HANDOVER_WARM_FRAMES = 8
/**
 * The longest frame a fade counts in full. A level step is where a slow frame is most likely (0.39 s on a
 * Pixel 11 Pro, #954): counted whole it would carry the fade most of its way in one frame, which is the cut
 * the fade exists to remove.
 */
export const CLOUD_HANDOVER_MAX_DT = 1 / 20

export interface CloudHandoverFrame {
  /** The level and the world want the march: `post.clouds` on, effects drawn or kept through a shed. */
  wanted: boolean
  /** The graph in use has the march's passes and the world has cloud to draw. */
  able: boolean
  /** Seconds since the last live frame. */
  dt: number
  /** `post.cloudHandover`: how long the whole fade takes. 0 swaps in one frame, as before #954. */
  seconds: number
  /** No picture to be continuous with: a covered draw or a new world. Go straight to the end. */
  snap: boolean
}

export interface CloudHandoverState {
  /** Whether the march's passes are drawn this frame. True for the whole of a fade, in both directions. */
  draw: boolean
  /** The march's share of the cloud picture. The dome's is 1 minus this. */
  share: number
  /** The march's passes are drawn this frame and were not on the last: its history starts again. */
  resumed: boolean
  /** The march's passes stopped this frame because a fade out ran to its end: nothing on screen changed. */
  faded: boolean
}

export class CloudHandover {
  private progress = 0
  private warm = 0
  private drawing = false
  /** Nothing has been drawn yet, or everything was released: the first frame goes straight to its end. */
  private fresh = true
  /** The march is drawn but no longer asked for: it is on its way out, whatever its share is this frame. */
  private leaving = false
  private readonly state: CloudHandoverState = { draw: false, share: 0, resumed: false, faded: false }

  /**
   * `holdsMarch`: this fade holds the march's settings while it leaves. The mist's fade (#954, slice F) is
   * a second one of these stepped beside the clouds', and must not touch what the clouds hold.
   */
  constructor(private readonly holdsMarch = true) {}

  /** One live frame. The returned object is reused: read it before the next call. */
  step(frame: CloudHandoverFrame): CloudHandoverState {
    const s = this.state
    const instant = frame.snap || this.fresh || !(frame.seconds > 0)
    this.fresh = false
    if (!frame.able) {
      // The graph cannot draw the march (a graph without its passes, or a world without cloud): the dome
      // has the whole sky, at once. Where that follows a level step it is a cut, and PostChain counts it.
      this.progress = 0
      this.warm = 0
    } else if (instant) {
      this.progress = frame.wanted ? 1 : 0
      this.warm = frame.wanted ? CLOUD_HANDOVER_WARM_FRAMES : 0
    } else {
      const dt = Number.isFinite(frame.dt) ? Math.min(CLOUD_HANDOVER_MAX_DT, Math.max(0, frame.dt)) : 0
      const move = dt / frame.seconds
      if (frame.wanted) {
        // Draw first, show after: the march's history has nothing in it on its first frames.
        if (this.progress <= 0 && this.warm < CLOUD_HANDOVER_WARM_FRAMES) this.warm++
        else this.progress = Math.min(1, this.progress + move)
      } else {
        this.progress = Math.max(0, this.progress - move)
        if (this.progress <= 0) this.warm = 0
      }
    }
    const draw = frame.able && (frame.wanted || this.progress > 0)
    s.resumed = draw && !this.drawing
    s.faded = this.drawing && !draw && frame.able && !instant
    s.draw = draw
    this.leaving = draw && !frame.wanted
    // While the level asks for the march its settings are the ones to keep; once it stops asking and the
    // march is still drawn, they are held (marchSetting above).
    if (this.holdsMarch) {
      if (frame.wanted) for (const p of HELD_MARCH_SETTINGS) heldValues.set(p, Number(p.value))
      marchLeaving = draw && !frame.wanted
    }
    // Eased at both ends, so neither picture starts or stops moving with a visible corner.
    s.share = draw ? this.progress * this.progress * (3 - 2 * this.progress) : 0
    this.drawing = draw
    return s
  }

  /** Forget the fade: nothing is drawn (post off, Minimal, graphs released). The next frame goes straight to its end. */
  reset(): void {
    this.progress = 0
    this.warm = 0
    this.drawing = false
    this.fresh = true
    this.leaving = false
    this.state.draw = false; this.state.share = 0; this.state.resumed = false; this.state.faded = false
    if (this.holdsMarch) marchLeaving = false
  }

  /** The march's share as of the last frame. */
  get share(): number { return this.state.share }
  /**
   * Whether a fade is under way: the march is drawn and either does not yet have the whole cloud picture or
   * is on its way out. The second matters on the first frame of a fade out, and on any frame the clock did
   * not move, when the share is still exactly 1.
   */
  get fading(): boolean { return this.state.draw && (this.state.share < 1 || this.leaving) }
}
