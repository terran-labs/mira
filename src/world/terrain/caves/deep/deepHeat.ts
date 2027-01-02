/**
 * Where the rock of a great cave still glows in its cracks (#1999). In the shader the cracks lie over all glass alike; drawn so, a hall
 * of water was covered in them and lost its size. Here a few long fissures run low along the walls, out of one or two places, and round
 * a pool of magma the rock is hot all over, less with every metre away from it and above it.
 *
 * Plain numbers per corner of the mesh, so it costs the picture nothing.
 */
import { smoothstep } from '../../noise'
import { type DeepFissure, type DeepHall, type DeepPlan, vaultPlan } from './deepPlan'

/** From the whole heat of magma to none: metres from its shore, and metres over it. */
const HOT_NEAR = 8, HOT_FAR = 62, HOT_LOW = 5, HOT_HIGH = 27

function onFissure(f: DeepFissure, s: number, t: number, y: number): number {
  if (s < f.box[0] || t < f.box[1] || s > f.box[2] || t > f.box[3]) return 0
  if (f.beyond && s * f.beyond[0] + t * f.beyond[1] < f.beyond[2]) return 0
  const u = f.along === 's' ? s : t
  let heat = 0
  for (let i = 1; i < f.line.length; i++) {
    const a = f.line[i - 1], b = f.line[i], du = b[0] - a[0], dy = b[1] - a[1]
    const k = Math.max(0, Math.min(1, ((u - a[0]) * du + (y - a[1]) * dy) / (du * du + dy * dy))), half = a[2] + (b[2] - a[2]) * k
    const eu = u - a[0] - du * k, ey = y - a[1] - dy * k
    heat = Math.max(heat, smoothstep(half + 0.7, half * 0.6, Math.sqrt(eu * eu + ey * ey)))
  }
  return heat
}

const offHall = (h: DeepHall, s: number, t: number): number => { let d = Infinity; for (const v of h.vaults) d = Math.min(d, vaultPlan(v, s, t)); return d }
/** 1 by the hall that holds the pool and in the passages on its side, 0 by another hall: heat does not come through the rock between two. */
function sameRoom(plan: DeepPlan, p: { s: number; t: number }, s: number, t: number): number {
  let own = Infinity, other = Infinity
  for (const h of plan.halls) { const d = offHall(h, s, t); if (offHall(h, p.s, p.t) < 0) own = Math.min(own, d); else other = Math.min(other, d) }
  return own === Infinity ? 1 : smoothstep(-1, 5, other - own)
}

/** How much of the glow the cracks at a place have, 0 to 1. */
export function deepHeat(plan: DeepPlan, s: number, t: number, y: number): number {
  let heat = 0
  for (const f of plan.fissures ?? []) heat = Math.max(heat, onFissure(f, s, t, y))
  for (const p of plan.pools) if (p.liquid === 'lava') {
    const ds = s - p.s, dt = t - p.t, shore = Math.max(0, Math.sqrt(ds * ds + dt * dt) - (p.long + p.wide) / 2)
    const hot = smoothstep(HOT_FAR, HOT_NEAR, shore) * smoothstep(HOT_HIGH, HOT_LOW, y - p.surface)
    if (hot > heat) heat = Math.max(heat, hot * sameRoom(plan, p, s, t))
  }
  return heat
}
