/**
 * Penguins at an open lead (#1019): a file walks from its home on the ice to the lead's edge, queues
 * and dithers there (Adelies mass at an edge, each reluctant to go first), goes in one after another,
 * porpoises across and hops out onto the ice on the far side, walks to a home there and mills about.
 * The next half of the cycle brings it back the other way.
 *
 * Planned from the lead plan (terrain/seaLeads.ts) by query: any ordinary lead or pool between
 * CROSS_MIN_OPEN and CROSS_MAX_OPEN across. Great leads and floe basins are never crossed. Planning
 * uses integer hashing and + - * / sqrt only; trigonometry is kept to the pose below.
 *
 * Acts, for the cast's report and captures: 'file' (walking), 'queue' (at the edge), 'enter' (the
 * lean and plop in), 'swim', 'porpoise' (out of the water mid-leap), 'exit' (the hop out), 'mill'.
 * There is no fear state because none exists.
 */
import { hash2, subSeed } from '../../terrain/noise'
import { LEAD_KIND, leadEdgeAt, type LeadPlan } from '../../terrain/seaLeads'
import type { Way } from '../ways'
import type { PenguinPose } from './models/types'
import { PENGUIN_GAP, PENGUIN_WALK, type IceWorld, type PenguinMember } from './plan'
import { penguinBank, type IceBody } from './pose'
import { leadDepthAt } from './narwhals'

/** A penguin swims at about 2 m/s at the surface and porpoises every few metres. */
export const PENGUIN_SWIM = 2.1
/** Narrowest open water (metres across the open part) a file will cross. */
export const CROSS_MIN_OPEN = 5
/**
 * Widest open water a file will cross, metres: a lead about 40 m across or less. Great leads and
 * floe basins are left out by kind as well, whatever their width there (#1019): the files cross
 * ordinary leads and pools, and the big open water belongs to the narwhals.
 */
export const CROSS_MAX_OPEN = 40
/** How many crossings a world plans, and how far a file's home sits back from the edge. */
export const LEAD_FILES = 2
const HOME_BACK = 16
/** Half the width of a whole file beside its crossing line, a bird's own room included, metres. */
const CROSS_ROOM = 2.7

export interface LeadCrossing {
  members: PenguinMember[]
  /** The crossing line: its middle on the lead, the unit direction across it, and the lead's outer radius there. */
  mx: number; mz: number; nx: number; nz: number; r: number
  /** Unit direction along the lead (the file's spread along the edge). */
  ux: number; uz: number
  /** Seconds in each part of one half cycle (side A to side B); the full cycle is twice `half`. */
  walk: number; dither: number; cascade: number; walkOff: number; mill: number; half: number
  offset: number
  sea: number
}

/** Whether a file may cross water of this kind (LEAD_KIND) and open radius, metres. No ice slab floats where one may (terrain/floes/mount.ts). */
export const penguinsCross = (kind: number, open: number): boolean =>
  open * 2 >= CROSS_MIN_OPEN && open * 2 <= CROSS_MAX_OPEN && kind !== LEAD_KIND.great && kind !== LEAD_KIND.basin

const unit = (h: number): number => (h >>> 8) / 16777216

/** Both homes and the walk to each edge: the ice a file needs clear on either side of its lead. */
export function* crossingWays({ mx, mz, nx, nz, r }: Pick<LeadCrossing, 'mx' | 'mz' | 'nx' | 'nz' | 'r'>): Generator<Way> {
  for (const side of [-1, 1]) for (let d = r + 1; d <= r + HOME_BACK + 2; d += 2) yield { x: mx + nx * d * side, z: mz + nz * d * side, radius: CROSS_ROOM }
}

/** Plan crossings for the world's leads, or none without any. */
export function planLeadCrossings(world: IceWorld, leads: LeadPlan | null): LeadCrossing[] {
  const out: LeadCrossing[] = []
  if (!leads || !leads.count) return out
  const seed = subSeed(world.seed, 0x1019)
  const caps = leads.caps
  // The kind of the shape each capsule belongs to.
  const kindOf = new Uint8Array(leads.count)
  for (let sh = 0; sh + 1 < leads.shapes.length; sh++) for (let c = leads.shapes[sh]; c < leads.shapes[sh + 1]; c++) kindOf[c] = leads.kinds[sh]
  // Candidate capsules in a hashed order; a crossing at the capsule's middle, square to it.
  const order = Array.from({ length: leads.count }, (_, i) => i).sort((a, b) => hash2(a, 1, seed) - hash2(b, 1, seed) || a - b)
  for (const c of order) {
    if (out.length >= LEAD_FILES) break
    const k = c * 5
    const r = caps[k + 4]
    if (!penguinsCross(kindOf[c], r - leads.shelf)) continue
    const mx = (caps[k] + caps[k + 2]) / 2, mz = (caps[k + 1] + caps[k + 3]) / 2
    let ux = caps[k + 2] - caps[k], uz = caps[k + 3] - caps[k + 1]
    const l = Math.sqrt(ux * ux + uz * uz)
    if (l > 1e-6) { ux /= l; uz /= l } else { ux = 1; uz = 0 }
    const nx = -uz, nz = ux
    // Both homes and the walk to each edge on solid ice, clear of every lead (this one included).
    let ok = true
    for (const { x, z, radius } of crossingWays({ mx, mz, nx, nz, r })) {
      if (!(leadEdgeAt(leads, x, z) > 0.5) || (world.clear && !world.clear(x, z, radius)) || world.ground(x, z) > world.ice + 0.5) { ok = false; break }
    }
    if (!ok || out.some(o => (o.mx - mx) ** 2 + (o.mz - mz) ** 2 < 100 * 100)) continue
    const count = 5 + (hash2(c, 4, seed) % 4)
    const members: PenguinMember[] = []
    let follow = 0
    for (let m = 0; m < count; m++) {
      if (m > 0) follow += 0.6 + 2.0 * unit(hash2(m, 7, seed ^ c))
      members.push({
        scale: 0.93 + 0.14 * unit(hash2(m, 8, seed ^ c)), gap: m * PENGUIN_GAP + 0.25 * unit(hash2(m, 9, seed ^ c)),
        back: 0.4 + 1.1 * unit(hash2(m, 6, seed ^ c)), across: (m - (count - 1) / 2) * 0.6, follow, phase: 100 * unit(hash2(m, 10, seed ^ c)),
      })
    }
    const lastGap = members[count - 1].gap
    const walk = (HOME_BACK + lastGap) / PENGUIN_WALK
    const dither = 8 + 12 * unit(hash2(c, 11, seed))
    const swim = (2 * r) / PENGUIN_SWIM
    const cascade = follow + 0.8 + swim + 0.8
    const walkOff = (HOME_BACK + lastGap) / PENGUIN_WALK
    const mill = 20 + 20 * unit(hash2(c, 12, seed))
    const half = walk + dither + cascade + walkOff + mill
    out.push({ members, mx, mz, nx, nz, r, ux, uz, walk, dither, cascade, walkOff, mill, half, offset: 2 * half * unit(hash2(c, 13, seed)), sea: leads.sea })
  }
  return out
}

const clamp01 = (u: number): number => (u < 0 ? 0 : u > 1 ? 1 : u)
const ease = (u: number): number => { const c = clamp01(u); return c * c * (3 - 2 * c) }
const wrap = (t: number, p: number): number => ((t % p) + p) % p
const yawOf = (hx: number, hz: number): number => Math.atan2(-hz, hx)
const turnTo = (a: number, b: number, k: number): number => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k

/** One penguin of a crossing at time t. Positions are continuous through every change of act. */
export function crossingPenguinAt(cr: LeadCrossing, m: number, world: IceWorld, t: number, body: IceBody, pose: PenguinPose): void {
  const member = cr.members[m]
  const full = wrap(t + cr.offset, 2 * cr.half)
  // The first half goes from side -1 to side +1, the second back again.
  const side = full < cr.half ? -1 : 1
  const u = full < cr.half ? full : full - cr.half
  const nx = cr.nx * side, nz = cr.nz * side // pointing across the lead, from start to finish
  const along = member.across
  // On its belly in the water it rides low, back and head showing.
  const swimY = cr.sea - 0.2 * member.scale
  pose.prone = 0; pose.gait = 0; pose.stride = 0; pose.flap = 0; pose.kick = 0; pose.kickPhase = 0
  pose.flipperSpread = 0.15; pose.display = 0; pose.bill = 0; pose.headYaw = 0; pose.headPitch = 0; pose.headRoll = 0
  pose.blink = wrap(t + member.phase, 4.3) < 0.14 ? Math.sin(wrap(t + member.phase, 4.3) / 0.14 * Math.PI) : 0
  body.roll = 0; body.pitch = 0
  pose.bankPitch = 0; pose.bankRoll = 0
  // Places along the crossing line (distance d from the middle, negative on the start side), offset along the lead.
  const at = (d: number, out: { x: number; z: number }) => {
    out.x = cr.mx + nx * d + cr.ux * along; out.z = cr.mz + nz * d + cr.uz * along
    return out
  }
  const p = { x: 0, z: 0 }, q = { x: 0, z: 0 }
  const homeD = cr.r + HOME_BACK + member.gap, queueD = cr.r + 0.6 + member.back
  const walkOn = (from: number, to: number, dist: number, act: string): void => {
    const k = Math.max(0, Math.min(1, dist / Math.max(1e-6, Math.abs(to - from))))
    at(from + (to - from) * k, p)
    body.x = p.x; body.z = p.z; body.y = world.ground(p.x, p.z)
    body.yaw = yawOf(nx * Math.sign(to - from), nz * Math.sign(to - from))
    // Finish the last step before changing from walking to shuffling in place.
    const step = .16 * member.scale
    pose.gait = ease(Math.min(dist, Math.abs(to - from) - dist) / step)
    pose.stride = dist / step
    pose.flipperSpread = .35
    body.act = act
  }
  const v = u - cr.walk - cr.dither, go = v - member.follow
  const peer = .5 * Math.sin(t * .23 + member.phase * 1.7)
  // 1. Walk from home to the edge, the leader first.
  if (go < 0) {
    const dist = u * PENGUIN_WALK - member.gap
    if (dist < HOME_BACK + member.gap - member.back - 0.6) {
      walkOn(-homeD, -queueD, Math.max(0, dist), dist <= 0 ? 'mill' : 'file')
      penguinBank(world, body, pose)
      return
    }
    // 2. Queue at the edge: shuffle, peer at the water, edge forward and think better of it. The sway
    // eases in after arriving and out again before going in, so nothing snaps.
    const arrived = (HOME_BACK + member.gap - member.back - 0.6 + member.gap) / PENGUIN_WALK
    const look = ease((u - arrived) / 2), sway = look * ease(-go / 1.5)
    at(-queueD + 0.15 * sway * Math.sin(t * 0.9 + member.phase), p)
    body.x = p.x; body.z = p.z; body.y = world.ground(p.x, p.z)
    body.yaw = yawOf(nx, nz) + 0.35 * sway * Math.sin(t * 0.37 + member.phase)
    // Each bird keeps peering until its own takeoff.
    pose.headPitch = .5 * look + sway * (.15 * Math.sin(t * .6 + member.phase) - .1)
    pose.headYaw = peer * look
    pose.flipperSpread = .35 + .2 * look + sway * (.25 * Math.max(0, Math.sin(t * 1.3 + member.phase)) - .15)
    pose.gait = .25 * sway * Math.max(0, Math.sin(t * .8 + member.phase))
    pose.stride = t * 3
    body.act = 'queue'
    penguinBank(world, body, pose)
    return
  }
  if (v < cr.cascade) {
    const enter = 0.8, swim = (2 * cr.r) / PENGUIN_SWIM
    if (go < enter) {
      // 3. The lean and the plop: tip forward off the edge into the water, a short arc down.
      const k = ease(go / enter)
      const edgeY = world.ground(at(-queueD, q).x, q.z)
      at(-queueD + (queueD - cr.r + 1) * k, p)
      body.x = p.x; body.z = p.z
      body.y = edgeY + (swimY - edgeY) * k + 0.35 * Math.sin(k * Math.PI)
      body.yaw = yawOf(nx, nz)
      pose.prone = k; pose.flipperSpread = .55 + .05 * k
      pose.headPitch = .5 - .8 * k
      pose.headYaw = peer * (1 - k)
      penguinBank(world, body, pose, 1 - k)
      body.act = 'enter'
      return
    }
    if (go < enter + swim) {
      // 4. Across at the surface, porpoising: a low leap every few metres.
      const s = (go - enter) * PENGUIN_SWIM
      at(-cr.r + 1 + (2 * cr.r - 2) * Math.min(1, s / (2 * cr.r - 2)), p)
      body.x = p.x; body.z = p.z
      // Porpoising: a low leap, then under, a metre or so where the lead is deep enough (less over the
      // shelf near the edges), and up into the next leap; a diver below sees them pass overhead.
      // A whole number of leaps across, so the swim ends at the surface where the hop out begins.
      const span = 2 * cr.r - 2, hop = span / Math.max(1, Math.round(span / 3.2))
      const leap = Math.sin(Math.min(s, span) / hop * Math.PI)
      const room = world.leads ? leadDepthAt(world.leads, world, p.x, p.z, world.cell ?? 4) : 0
      const under = Math.max(0, Math.min(1.1, room - 0.6))
      body.y = swimY + (leap > 0 ? 0.55 * leap : under * leap)
      body.yaw = yawOf(nx, nz)
      // Pick up the swim pitch after entry and release it before the hop out.
      const swing = ease(Math.min(s, span - s) / .5)
      const depth = Math.min(1, under)
      body.pitch = .5 * Math.cos(Math.min(s, span) / hop * Math.PI) * swing * (depth + (1 - depth) * ease(leap / .25))
      pose.prone = 1; pose.flap = swing * Math.sin(t * 9 + member.phase)
      pose.flipperSpread = .6 - .15 * swing; pose.headPitch = -.3
      body.act = leap > 0.05 ? 'porpoise' : 'swim'
      return
    }
    // 5. The hop out onto the ice on the far side.
    const k = ease((go - enter - swim) / 0.8)
    at(cr.r - 1 + (2.2) * k, p)
    const landY = world.ground(at(cr.r + 1.2, q).x, q.z)
    body.x = p.x; body.z = p.z
    body.y = swimY + (landY - swimY) * k + 0.45 * Math.sin(k * Math.PI)
    body.yaw = yawOf(nx, nz)
    pose.prone = 1 - k; pose.flipperSpread = .6 - .25 * k
    pose.headPitch = -.3 * (1 - k)
    penguinBank(world, body, pose, k)
    body.act = go - enter - swim < 0.8 ? 'exit' : 'mill'
    return
  }
  // 6. Walk off to the home on the far side, then mill there until the next crossing back.
  const w = v - cr.cascade
  const dist = Math.max(0, w * PENGUIN_WALK - (cr.members[cr.members.length - 1].gap - member.gap))
  const offDist = Math.min(dist, homeD - (cr.r + 1.2))
  walkOn(cr.r + 1.2, homeD, offDist, offDist < homeD - (cr.r + 1.2) - 1e-6 ? 'file' : 'mill')
  if (body.act === 'mill') {
    // Turning round over two seconds to face the lead again, then preening, the odd head-up call.
    const arrive = (homeD - (cr.r + 1.2) + (cr.members[cr.members.length - 1].gap - member.gap)) / PENGUIN_WALK
    // It stops preening before it sets off again: both begin and end at the pose it walks in (#1148).
    const settled = ease((w - arrive) / 2), off = ease((w - (cr.walkOff + cr.mill - 2)) / 2)
    body.yaw = turnTo(yawOf(nx, nz), yawOf(-nx, -nz), settled)
    const preen = Math.max(0, Math.sin(t * 0.21 + member.phase)) * settled * (1 - off)
    pose.headPitch = 0.6 * preen * preen
    pose.headYaw = 0.9 * Math.sin(t * 0.33 + member.phase) * preen
  }
  penguinBank(world, body, pose)
}
