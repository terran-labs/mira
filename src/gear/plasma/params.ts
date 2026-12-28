/**
 * Tuning for the gear's plasma (issue 825): the bolts in flight, the bloom at the muzzle and the
 * burst where they land. Looks only: nothing here changes where a shot goes or what it does. World
 * scope, as the impacts' settings are (impact/params.ts), so everyone in a room sees one look.
 */
import { defineParam } from '../../../shared/params'

const group = 'Gear effects', scope = 'world' as const
/** Brightness of a bolt's plasma, as a share of its finished look. */
export const plasmaGlow = defineParam({ id: 'fx.plasma.glow', label: 'Plasma brightness', group, scope, default: 1, min: 0, max: 3, step: 0.05 })
/** Radius of a Plasma Tag bolt's sheath, m. Plasma Thunder's is three times it. */
export const plasmaWidth = defineParam({ id: 'fx.plasma.width', label: 'Plasma bolt width (m)', group, scope, default: 0.3, min: 0.08, max: 1, step: 0.02 })
/** How torn the plasma is: 0 a smooth streak, 1 mostly loose filaments. */
export const plasmaWisps = defineParam({ id: 'fx.plasma.wisps', label: 'Plasma wisps', group, scope, default: 0.6, min: 0, max: 1, step: 0.05 })
/** How much the plasma hides what is behind it, so its colour holds over snow and a noon sky. */
export const plasmaBody = defineParam({ id: 'fx.plasma.body', label: 'Plasma body', group, scope, default: 0.55, min: 0, max: 1, step: 0.05 })
/** The bloom where a shot leaves the hull; 0 for none. */
export const plasmaMuzzle = defineParam({ id: 'fx.plasma.muzzle', label: 'Muzzle bloom', group, scope, default: 1, min: 0, max: 3, step: 0.05 })
/** That bloom seen from the driver's own seat, as a share of what everyone else sees. */
export const plasmaMuzzleRide = defineParam({ id: 'fx.plasma.muzzleRide', label: 'Muzzle bloom from the cockpit', group, scope, default: 0.15, min: 0, max: 1, step: 0.05 })
/** Light the plasma throws on the ground and on what it passes; 0 for none. */
export const plasmaLight = defineParam({ id: 'fx.plasma.light', label: 'Plasma light on the world', group, scope, default: 1, min: 0, max: 3, step: 0.05 })
/** Share of the plasma's light volumes drawn, by graphics level (core/quality.ts): each reads the frame's depth. */
export const plasmaLightDetail = defineParam({ id: 'fx.plasma.lightDetail', label: 'Plasma light detail', group: 'Graphics', scope: 'client', default: 1, min: 0, max: 1, step: 0.05 })
