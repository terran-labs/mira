/**
 * Launch mode (issue 922): the standing start shared by the two trucks, Omega and Cyber.
 *
 * The owner's design (23 December 2026): "Double tapping and then holding the brake should be a
 * necessary preparation for launch mode. If the brake is held again on the second tap, there
 * should be strong visual indications that launch mode is active. When the user taps the
 * throttle, they should hear the motor spin up or do some kind of cool pre-launch preparation
 * noise, and the launch should occur the moment they release the brakes."
 *
 * So, stopped on the ground:
 *   1. Tap the brake, then press it again within `launch.doubleTap` and keep holding: ARMED.
 *      The truck squats, its brake lamps pulse and the HUD says so.
 *   2. Touch the throttle (a tap is enough): the motor SPINS UP and stays spun up while the
 *      brake is held. Pulling the throttle back to reverse spins it down again.
 *   3. Release the brake: it LAUNCHES, a short surge of drive force as strong as the motor was
 *      spun up, then the truck drives as normal.
 * Releasing the brake before touching the throttle disarms quietly and nothing moves. A single
 * brake hold with the throttle is the precision creep of issue 463, untouched.
 *
 * Physics only (AGENTS.md, "nothing but physics moves a player"). This module moves nothing. It
 * hands the truck a few numbers and the truck applies them inside its own wheel loop:
 *   - `holding`: stand on the brakes instead of creeping,
 *   - `drop()` and `launchSqueeze()`: the squat. While armed the springs act as if they were
 *     that much less compressed, as a lowering suspension does, so the body sinks under its own
 *     weight into travel it already has. The bump stop does not move, so no tyre rides up into
 *     an arch, and the drop is a share of the truck's own suspension travel, so any stance, ride
 *     height or tyre squats in proportion,
 *   - `pedal`: the least forward throttle the surge commands (a tapped throttle still launches),
 *   - `forceScale` and `gripScale`: multipliers on the motor's pull and the tyres' grip. They
 *     act only on a wheel that is on the ground, so a truck in the air gets nothing from them.
 * It never sets a velocity or a pose.
 *
 * The network: the armed state rides the one bit of a state record that each vehicle kind gives
 * its own meaning (shared/protocol.ts `hoverSub`; net/index.ts sends it, net/RemotePlayer.ts
 * writes it to `remote` here). A remote copy takes armed from that bit, because a quick double
 * tap can fall between two snapshots, and derives the spin-up and the launch from the brake and
 * throttle it already receives. The squat and the launch themselves arrive in the owner's pose.
 *
 * Bots and the autopilot do not use it: the caller passes `human: false` for them.
 */
import {
  launchDoubleTap, launchEnabled, launchGrip, launchLampPulse, launchRebound, launchSpinTime, launchSquat, launchSquatFront, launchSquatTime,
  launchStandstill, launchSurge, launchSurgeTime, launchTremble,
} from '../../../shared/launchParams'

/** What the truck knows this step. */
export interface LaunchInput {
  /** The brake is held. */
  brakes: boolean
  /** The pedal, -1 to 1, already past its dead zone (0 is released). */
  throttle: number
  /** A person drives it: not a bot, not the autopilot. */
  human: boolean
  /** Every wheel or track pod is on the ground, the truck is upright, dry and not in a Zorb. */
  ready: boolean
  /** In water or lava: nothing arms and a surge under way ends. */
  wet: boolean
  /** Speed over the ground, m/s. */
  speed: number
}

/**
 * The body's up axis must point at least this far up (its world Y share) for a launch to arm:
 * a truck on its side or on a wall does not. A gate against a broken state, not a tuning.
 */
export const LAUNCH_UPRIGHT = 0.8

/** What the HUD shows: nothing, armed, the motor spinning up, fully spun up. */
export type LaunchPhase = 0 | 1 | 2 | 3

let reducedMotion: boolean | null = null
/** The player asked for less motion: the lamps hold steady instead of pulsing. Read once. */
function prefersReducedMotion(): boolean {
  if (reducedMotion === null) {
    try { reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches } catch { reducedMotion = false }
  }
  return reducedMotion
}

export class LaunchState {
  /**
   * Set by the network layer on another player's copy: the armed bit from its owner. Undefined
   * on a vehicle that decides for itself (the player's own, and every vehicle in a test).
   */
  remote: boolean | undefined = undefined
  /** The brake was held last step. */
  brakeWas = false
  /** Seconds since the brake's last press that could start a double tap. */
  sinceTap = Infinity
  /** That press happened at rest, on the ground, with no throttle: a second one may arm. */
  tapOpen = false
  /** Armed: the brake is held on the second tap. */
  armed = false
  /** The throttle has been touched while armed: the motor spins up and stays up. */
  spinning = false
  /** 0 to 1: how far the motor is spun up. */
  spin = 0
  /** Seconds of surge left. */
  surge = 0
  /** The surge's length when it began, so a slider moved mid-launch does not jump the envelope. */
  surgeSpan = 0
  /** How far the motor was spun up when the brake came off, 0 to 1: the surge's strength. */
  surgePower = 0
  /** The truck stands on its brakes and does not creep. */
  holding = false
  /** 0 to 1: how far down the squat is. */
  squat = 0
  /** 0 to 1: the surge's envelope, full for its first half and fading over its second. */
  surgeLevel = 0
  /** The least forward throttle the surge commands, 0 to 1. */
  pedal = 0
  /** Multiplier on the motor's force along the tyre (1 outside a surge). */
  forceScale = 1
  /** Multiplier on the tyre's grip (1 outside a surge). */
  gripScale = 1
  /** True on the one step a launch begins, for tests. */
  launched = false
  /** The lamp pulse's phase, in cycles. */
  lampPhase = 0

  /** Drop everything at once: a Zorb, a rescue, a new world. The network's bit is left alone. */
  reset(): void {
    this.brakeWas = false; this.sinceTap = Infinity; this.tapOpen = false
    this.armed = false; this.spinning = false; this.spin = 0
    this.surge = 0; this.surgeSpan = 0; this.surgePower = 0; this.holding = false; this.squat = 0; this.surgeLevel = 0
    this.pedal = 0; this.forceScale = 1; this.gripScale = 1; this.launched = false; this.lampPhase = 0
  }

  /** The rear axles' squat in metres for a suspension of this travel. */
  drop(travel: number): number {
    const s = this.squat
    if (!(s > 0) || !Number.isFinite(travel) || !(travel > 0)) return 0
    // Eased at both ends, so the body neither starts down nor arrives with a step.
    return s * s * (3 - 2 * s) * clamp01(finite(launchSquat.value)) * travel
  }

  /** The front axle's share of that drop (launch.squatFront): below 0 it rises, for the rake of a loaded start. */
  frontDrop(travel: number): number {
    return this.drop(travel) * Math.max(-1, Math.min(1, finite(launchSquatFront.value)))
  }

  /** The drawn body's tremble last applied, in metres, so the next call can take it off again. */
  private trembleWas = 0
  /**
   * The change to make to the drawn body's height this frame: a small tremble while the armed
   * motor spins, growing with the spin. It returns a difference from the last call, so whatever
   * else places the drawn body is left alone, and it comes back to exactly 0 when not spinning.
   * The picture only, never the physics body. Off under the reduced motion setting.
   */
  trembleStep(seconds: number): number {
    const amp = this.armed && this.spin > 0 && !prefersReducedMotion() ? Math.max(0, finite(launchTremble.value)) * this.spin : 0
    const t = finite(seconds)
    const now = amp > 0 ? amp * Math.sin(t * 2 * Math.PI * (19 + 9 * this.spin)) * (0.6 + 0.4 * Math.sin(t * 2 * Math.PI * 3.1)) : 0
    const change = now - this.trembleWas
    this.trembleWas = now
    return change
  }

  /** What the HUD shows. */
  get phase(): LaunchPhase { return !this.armed ? 0 : this.spin >= 1 ? 3 : this.spinning ? 2 : 1 }

  /**
   * The brake lamps: as the brake has them, except that an armed truck pulses them, faster as
   * the motor spins up. Steady under the reduced motion setting or with `launch.lampPulse` at 0.
   */
  lamp(brakes: boolean): boolean {
    if (!this.armed) return brakes
    if (!(finite(launchLampPulse.value) > 0) || prefersReducedMotion()) return true
    return this.lampPhase % 1 < 0.5
  }
}

/**
 * The spring's compression as the suspension load sees it during the squat: `drop` less than it
 * is, fading to the real figure as the wheel nears its bump stop, so the stop itself stays where
 * it was. Continuous, never negative, and the real squeeze whenever `drop` is 0. A negative
 * `drop` raises that axle the same way, and likewise never reaches past the bump stop.
 */
export function launchSqueeze(squeeze: number, travel: number, drop: number): number {
  if (drop > 0) return Math.max(0, squeeze - Math.min(drop, Math.max(0, travel - squeeze)))
  if (drop < 0) return Math.max(squeeze, Math.min(travel, squeeze - drop))
  return squeeze
}

const finite = (v: number, fallback = 0): number => Number.isFinite(v) ? v : fallback
const clamp01 = (v: number): number => v < 0 ? 0 : v > 1 ? 1 : v

function disarm(s: LaunchState): void {
  s.armed = false; s.spinning = false; s.spin = 0; s.holding = false; s.tapOpen = false; s.sinceTap = Infinity
}

/** One fixed step. Writes the state; the truck reads `holding`, `drop()`, `pedal`, `forceScale` and `gripScale`. */
export function stepLaunch(s: LaunchState, input: LaunchInput, dt: number): void {
  s.launched = false
  if (!Number.isFinite(dt) || !(dt > 0)) return
  const throttle = finite(input.throttle), speed = Math.abs(finite(input.speed, Infinity))
  const brakes = input.brakes, on = launchEnabled.value && input.human
  const pressed = brakes && !s.brakeWas
  s.brakeWas = brakes
  s.sinceTap += dt
  const still = speed < Math.max(0, finite(launchStandstill.value))
  const canArm = on && still && input.ready && !input.wet && throttle === 0

  // A surge under way: it lasts until the brake, a reverse pedal or liquid ends it. In the air its
  // clock runs on but it drives nothing: only a wheel on the ground has a force to scale.
  if (s.surge > 0) {
    if (!on || throttle < 0 || brakes || input.wet) s.surge = 0
    else s.surge = Math.max(0, s.surge - dt)
  }

  // Arming. The player's own truck reads the double tap; a remote copy takes its owner's word.
  if (s.remote === undefined) {
    if (pressed && !s.armed) {
      if (canArm && s.tapOpen && s.sinceTap <= finite(launchDoubleTap.value)) { s.armed = true; s.tapOpen = false }
      else { s.tapOpen = canArm; s.sinceTap = 0 }
    }
  } else if (s.remote && !s.armed && on && brakes && s.surge === 0) s.armed = true
  else if (!s.remote && s.armed && brakes) disarm(s)

  if (s.armed) {
    if (!on || input.wet) disarm(s)
    else if (!brakes) {
      // The brake comes off: spun up and still standing ready, it goes. Not spun up, it just disarms.
      if (s.spin > 0 && input.ready) {
        s.surgeSpan = Math.max(dt, finite(launchSurgeTime.value))
        s.surge = s.surgeSpan
        s.surgePower = s.spin
        s.launched = true
      }
      disarm(s)
    } else if (!still || !input.ready) disarm(s)
    else {
      // A touch of throttle starts the motor and it stays up; reverse winds it down.
      if (throttle > 0) s.spinning = true
      else if (throttle < 0) s.spinning = false
      const rate = dt / Math.max(dt, finite(launchSpinTime.value, 0.8))
      s.spin = s.spinning ? Math.min(1, s.spin + rate) : Math.max(0, s.spin - 2 * rate)
      s.holding = true
      s.lampPhase += dt * Math.max(0, finite(launchLampPulse.value)) * (1 + s.spin)
    }
  }

  // The squat goes down over launch.squatTime once armed and comes back up over launch.rebound.
  if (s.armed) s.squat = Math.min(1, s.squat + dt / Math.max(dt, finite(launchSquatTime.value, 0.3)))
  else s.squat = Math.max(0, s.squat - dt / Math.max(dt, finite(launchRebound.value, 0.25)))

  const level = s.surge > 0 && s.surgeSpan > 0 ? Math.min(1, 2 * s.surge / s.surgeSpan) : 0
  const strength = level * clamp01(s.surgePower)
  s.surgeLevel = strength
  s.pedal = level
  s.forceScale = 1 + (Math.max(1, finite(launchSurge.value, 1)) - 1) * strength
  s.gripScale = 1 + (Math.max(1, finite(launchGrip.value, 1)) - 1) * strength
}
