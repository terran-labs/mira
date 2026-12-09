/**
 * The organic Milky Way (#510; `organicBand` in galacticSky.ts). A preview: the shipped band in
 * production, the organic one in beta. Every setting is a shader uniform, so switching the look
 * or dragging a slider builds nothing: both looks are in the one sky shader behind a uniform branch.
 */
import { defineParam } from '../../../shared/params'

const g = 'Sky', c = 'client' as const
export const milkyWayLook = defineParam<number>({ id: 'sky.milkyWayLook', label: 'Milky Way as soft star clouds', group: g, scope: c, default: 0, betaDefault: 1, min: 0, max: 1, step: 1 })
export const milkyWayGlow = defineParam({ id: 'sky.milkyWayGlow', label: 'Milky Way glow', group: g, scope: c, default: 1, min: 0, max: 3, step: 0.05 })
export const milkyWayWidth = defineParam({ id: 'sky.milkyWayWidth', label: 'Milky Way width', group: g, scope: c, default: 1, min: 0.4, max: 2, step: 0.05 })
export const milkyWayWander = defineParam({ id: 'sky.milkyWayWander', label: 'Milky Way meander', group: g, scope: c, default: 1, min: 0, max: 3, step: 0.05 })
export const milkyWayDust = defineParam({ id: 'sky.milkyWayDust', label: 'Milky Way dust lanes', group: g, scope: c, default: 1, min: 0, max: 1.2, step: 0.05 })
export const milkyWayTint = defineParam({ id: 'sky.milkyWayTint', label: 'Milky Way colour', group: g, scope: c, default: 0.35, min: 0, max: 1, step: 0.05 })
