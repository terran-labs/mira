/**
 * Lightweight Build mode parameters kept separate from BuildMode.ts so `main.ts` never
 * statically imports the 284 KiB BuildMode module + CSS into first-load startup.
 */
import { defineParam } from '../../shared/params'

/**
 * The night's least brightness while the build camera is on: seen from 100 m up on a phone, the ground was nearly black. The owner
 * chose 3 times from pictures of 1 to 4 (#542, 28 December 2026). It lifts dark ground such as Alpine's meadow; Glacial's snow and
 * sea ice already show more than that at night, and stay as they are.
 */
export const buildWorkLight = defineParam<number>({
  id: 'build.workLight', label: 'Light to build by at night, times the night\'s own least', group: 'Build', scope: 'client', default: 3, min: 1, max: 6, step: 0.25,
})
