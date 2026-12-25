/**
 * How much horn one vehicle may give everyone else (#1039), so nobody becomes a car alarm.
 * World scope; free of Web Audio so that the room server, which keeps to them, can import them.
 */
import { defineParam } from '../../shared/params'

export const hornsPerMinute = defineParam({ id: 'horn.perMinute', label: 'Horn: most others hear from one vehicle a minute', group: 'Audio', scope: 'world', default: 40, min: 1, max: 120, step: 1, hidden: true })
export const hornSecondsPerMinute = defineParam({ id: 'horn.secondsPerMinute', label: 'Horn: seconds others hear from one vehicle a minute', group: 'Audio', scope: 'world', default: 20, min: 1, max: 60, step: 1, hidden: true })
