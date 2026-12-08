/**
 * The Cyber truck's own settings and the few numbers other modules need from it without
 * importing its class (issue 450). No renderer or physics imports, so anything may read it.
 */
import { defineParam } from '../../../shared/params'

/** Live configurations offered by the Cyber truck (vehicles/configs.ts). */
export const CYBER_CONFIG = {
  standard: 0,
  knobby: 1,
  tracks: 2,
  leviathan: 3,
} as const
export type CyberConfigId = typeof CYBER_CONFIG[keyof typeof CYBER_CONFIG]

/**
 * Height the 4x4 truck's origin rests at above the ground on its standard tyres with no lift,
 * measured on level ground (tests/vehicles2/cyber.test.ts holds the two together). The body is
 * drawn this far below the origin, so its design drawing can stand on y = 0.
 */
export const CYBER_REST_HEIGHT = 0.81

/**
 * Height the 6x6 Leviathan's origin rests at above level ground on its standard 0.76 m tyres
 * with no lift. Held in sync with physics by tests/vehicles2/cyber.test.ts.
 */
export const LEVIATHAN_REST_HEIGHT = 0.97

/**
 * Tyre size, as a multiple of the truck's standard tyre, which is already the oversized one
 * (0.62 m radius on the 4x4, 0.76 m on the 6x6 Leviathan). Applies live, as buggy.tyreSize
 * does: the body rises with the tyres and the hubs move out so they clear the body. Ground
 * speed does not change.
 */
export const cyberTireScale = defineParam({
  id: 'cyber.tireScale', label: 'Tyre size', group: 'Cyber', scope: 'world',
  default: 1, min: 0.7, max: 2, step: 0.05,
})

/**
 * Suspension lift in metres: extra spring travel, so the truck stands this much taller and its
 * wheels reach this much further into a dip. Applies live.
 */
export const cyberSuspensionLift = defineParam({
  id: 'cyber.suspensionLift', label: 'Suspension lift (m)', group: 'Cyber', scope: 'world',
  default: 0, min: -0.1, max: 0.6, step: 0.01,
})
