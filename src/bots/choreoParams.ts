/**
 * Bot choreography's parameters (choreo.ts, issue 535), loaded with every page so they are on the
 * registry to tune before a timeline plays. choreo.ts itself is loaded only when a timeline first
 * plays (BotManager's `choreo.play`).
 */
import { defineParam } from '../../shared/params'

const number = (id: string, label: string, value: number, min: number, max: number, step = 0.1) => defineParam({ id: `bots.choreo.${id}`, label, group: 'Bots', scope: 'client', default: value, min, max, step })
/** Metres between formation slots when a cue gives no spacing. */
export const choreoSpacing = number('spacing', 'Choreography formation spacing (m)', 10, 2, 60, 0.5)
/** How hard a formation member closes on its slot along the leader's path, m/s per metre. */
export const choreoCatchUp = number('catchUp', 'Choreography formation catch-up (1/s)', 0.5, 0, 3, 0.05)
/** Metres from a waypoint at which a bot moves on to the next. */
export const choreoReach = number('reach', 'Choreography waypoint reach (m)', 7, 1, 40, 0.5)
