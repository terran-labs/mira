import { defineParam } from './params'

/** Floating lily pads and lotuses that slide out of a vehicle's way (issue 1011). */
export const padHullGap = defineParam<number>({
  id: 'world.padHullGap', label: 'Lily pads: room kept round a hull (metres, 0 holds them still)', group: 'World', scope: 'world',
  default: 0.3, min: 0, max: 1.5, step: 0.05,
})
export const padNotice = defineParam<number>({
  id: 'world.padNotice', label: 'Lily pads: seconds ahead of a hull they start to move', group: 'World', scope: 'world',
  default: 1.1, min: 0.3, max: 3, step: 0.1,
})
/** The longest slide the setting allows: how far open water is measured round a pad. */
export const PAD_REACH_MOST = 8
export const padStemReach = defineParam<number>({
  id: 'world.padStemReach', label: 'Lily pads: farthest slide from the root (metres)', group: 'World', scope: 'world',
  default: 4, min: 0, max: PAD_REACH_MOST, step: 0.25,
})
export const padReturn = defineParam<number>({
  id: 'world.padReturn', label: 'Lily pads: time to drift home (seconds)', group: 'World', scope: 'world',
  default: 2.4, min: 0.5, max: 8, step: 0.1,
})
