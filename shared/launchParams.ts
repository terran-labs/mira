/**
 * Launch mode's live settings (issue 922): the standing start of the two trucks, Omega and Cyber.
 * World scoped: they change how a truck drives, so everyone in a room shares them. The room
 * server imports this module (server/room.ts) so it can validate them. Same default on beta and
 * production (#680).
 *
 * The logic is src/vehicles/chassis/LaunchControl.ts; the sound is src/audio/launchVoice.ts.
 */
import { defineParam } from './params'

const launch = (id: string, label: string, initial: number, min: number, max: number, step: number) =>
  defineParam({ id: `launch.${id}`, label, group: 'Launch mode', scope: 'world', default: initial, min, max, step })

/** Off: a double tap of the brake does nothing and the trucks drive exactly as they did before launch mode. */
export const launchEnabled = defineParam({ id: 'launch.enabled', label: 'Launch mode (double tap and hold the brake)', group: 'Launch mode', scope: 'world', default: true })
/** Longest gap, in seconds, between the first press of the brake and the second, held one that arms the truck. */
export const launchDoubleTap = launch('doubleTap', 'Double tap window, s', 0.4, 0.15, 1, 0.05)
/** Speed over the ground, m/s, below which the truck counts as standing still. */
export const launchStandstill = launch('standstill', 'Standing still below, m/s', 0.4, 0.05, 2, 0.05)
/**
 * How far the armed truck's rear sinks into its springs, as a share of its own suspension travel,
 * whatever its stance. The bump stop does not move, so a truck resting at mid travel sinks a quarter
 * of its travel at most and a larger setting adds nothing.
 */
export const launchSquat = launch('squat', 'Rear squat, share of suspension travel', 0.25, 0, 0.5, 0.01)
/**
 * What the front axle does while the rear squats, as a multiple of the rear's drop: 1 sinks as far
 * as the rear (a level drop), 0 holds its height, below 0 rises. The rake is what shows from the
 * chase camera, which rides the body and hides a level drop.
 */
export const launchSquatFront = launch('squatFront', 'Front axle, share of the rear squat (below 0 rises)', -0.5, -1, 1, 0.05)
/**
 * How far the drawn body trembles while the motor spins up, in metres. The picture only: the
 * physics body does not move. 0, or the reduced motion setting, turns it off.
 */
export const launchTremble = launch('tremble', 'Spin-up body tremble, m', 0.006, 0, 0.03, 0.001)
/** Seconds the truck takes to settle into its squat once armed. */
export const launchSquatTime = launch('squatTime', 'Squat time, s', 0.3, 0.05, 1.5, 0.05)
/** Seconds the suspension takes to come back up once the brake is released. */
export const launchRebound = launch('rebound', 'Squat rebound, s', 0.25, 0.05, 1.5, 0.05)
/** Seconds the motor takes to spin up once the throttle is touched while armed. */
export const launchSpinTime = launch('spinTime', 'Motor spin-up, s', 0.8, 0.1, 3, 0.05)
/** Drive force during the surge of a fully spun up launch, as a multiple of the motor's normal pull. */
export const launchSurge = launch('surge', 'Surge drive force, x', 1.4, 1, 3, 0.05)
/** How much harder the tyres bite during the surge, as a multiple of their normal grip. */
export const launchGrip = launch('grip', 'Surge tyre grip, x', 1.35, 1, 2.5, 0.05)
/** Seconds the surge lasts: full for the first half, fading out over the second. */
export const launchSurgeTime = launch('surgeTime', 'Surge length, s', 0.9, 0.1, 4, 0.05)
/**
 * How often the armed truck's brake lamps pulse, per second, before the motor spins up; they pulse
 * twice as fast fully spun up. 0 holds them steady, as does the reduced motion setting. Kept at or
 * under 1.5 so the fastest pulse stays at 3 a second.
 */
export const launchLampPulse = launch('lampPulse', 'Armed lamp pulse, per second', 1.5, 0, 1.5, 0.1)
