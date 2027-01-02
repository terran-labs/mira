/**
 * The plan of a great cave (#1999): passages with a floor of their own, halls made of several vaults on several levels, ledges
 * and ramps of standing rock, pools, columns and shafts. Today's caves have one floor height per metre of their axis, side
 * passages included, so none can enter a hall high up or go down and come back up. Here the floor is asked at a place.
 *
 * Plain data in the cave's own frame (`s` into the hill, `t` across, heights in world metres), so it goes to the cave worker as
 * it is. No imports: the drawing for the owner is made from these same functions.
 */

/** A corner of a passage. `bank` is the floor's rise per metre towards the left of the way (to the right below zero). */
export interface DeepNode { s: number; t: number; y: number; half: number; height: number; bank?: number }
/** A passage through the rock, a lane on a hall's floor, or a ramp of rock standing in a hall. Corners lie a few metres apart. */
export interface DeepWay {
  name: string
  kind: 'tube' | 'lane' | 'ramp'
  nodes: DeepNode[]
  /** A ramp's rock goes on this far beyond its edge, on the left and on the right, metres: into the wall it runs along. */
  left?: number
  right?: number
  /** A lane's or a tube's floor runs out into the hall's over this many metres beyond its edge. */
  soft?: number
}
/**
 * A ledge: a block of rock with a level top, `long` by `wide` metres to each side of its middle. With `lean` its last metres before the
 * far edge (+s) fall by that much per metre: from the back of a level one its own floor hides all that lies below.
 */
export interface DeepLedge { name: string; s: number; t: number; long: number; wide: number; y: number; lean?: { run: number; grade: number } }
/** One vault of a hall. Its plan is a rounded box (`square` 2 is an ellipse, more is fuller); it stands on `base` and ends at `top`. */
export interface DeepVault { s: number; t: number; long: number; wide: number; base: number; top: number; square?: number }
/** A piece of a hall's floor at a height of its own, falling to the floor round it over `edge` metres. */
export interface DeepLevel { s: number; t: number; long: number; wide: number; y: number; edge: number }
export interface DeepColumn { s: number; t: number; radius: number }
export interface DeepHall { name: string; floor: number; vaults: DeepVault[]; levels: DeepLevel[]; columns: DeepColumn[] }
/**
 * A pool: an ellipse with its surface, its greatest depth and a beach. From the end at `-long` along (dirS, dirT) the bed falls
 * by `beach` per metre, so that a vehicle drives out there whatever it is; from the other shores by `bank`.
 */
export interface DeepPool { name: string; liquid: 'water' | 'lava'; s: number; t: number; dirS: number; dirT: number; long: number; wide: number; surface: number; depth: number; beach: number; bank: number }
/** A fall, `width` metres along (dirS, dirT), from `lip` down to `foot`. `shelves` are ledges in the wall behind it, at these heights, for what nests there. */
/** `sill`: its bed runs out on a lip of rock that stands in the hall, and ends this many metres behind the foot. */
export interface DeepFall { name: string; liquid: 'water' | 'lava'; s: number; t: number; dirS: number; dirT: number; width: number; lip: number; foot: number; shelves?: number[]; sill?: number }
/**
 * A long crack with glowing rock in it: a line on a wall, each corner its metre along s or t, its height and half its width. It lies
 * only on rock inside `box` (s0, t0, s1, t1), and with `beyond` (a, b, c) only where a s + b t is at least c.
 */
export interface DeepFissure { name: string; along: 's' | 't'; box: [number, number, number, number]; beyond?: [number, number, number]; line: [at: number, y: number, half: number][] }
/**
 * A launch of solid rock: its lip's middle at (s, t), the way off it, half its width, and how high the lip stands. It climbs to the
 * lip at `grade`, evenly over the last `even` metres and in one smooth curve before. `clear` metres before the lip and `land` metres
 * beyond it nothing may stand (launchCorridor.ts gives the land the same rule, #2008).
 */
export interface DeepSpur { name: string; s: number; t: number; dirS: number; dirT: number; half: number; lip: number; rise: number; grade: number; even: number; clear: number; land: number }
/** A bank of soil in daylight, `long` by `wide` metres to each side of its middle: the one green place in a cave. No way crosses it. */
export interface DeepGarden { name: string; s: number; t: number; long: number; wide: number }
/** A shaft up to the open sky. `flare` metres wider where it enters the vault. */
export interface DeepShaft { s: number; t: number; radius: number; flare: number; from: number }
export interface DeepPlan { ways: DeepWay[]; ledges: DeepLedge[]; halls: DeepHall[]; pools: DeepPool[]; falls: DeepFall[]; shafts: DeepShaft[]; gardens?: DeepGarden[]; spurs?: DeepSpur[]; fissures?: DeepFissure[]; /** Where its far mouth has its toe, if it has one. */ exit?: number; /** Where it comes near the land (nearLand), in a cave that has its place. */ near?: { s: number; t: number; radius: number }[] }

/** What a plan says about one place. Distances in plan, below zero inside. */
export interface DeepPlace {
  /** To the outline of the nearest passage or hall. */
  plan: number
  /** To the nearest vault of a hall. */
  hall: number
  /** The floor there, pools dug out, without what stands on it. */
  base: number
  /** The top of the ledge or ramp there, and the distance to its edge. -Infinity and Infinity where none is near. */
  rock: number
  rockEdge: number
  /** Passages near the place: for each four numbers, metres from its middle, half width, height, floor. */
  tubes: number
  tube: Float64Array
}

const MAX_TUBES = 6
/** Passages further off than this cannot move the rock's surface here, metres. */
export const TUBE_NEAR = 12
export const makePlace = (): DeepPlace => ({ plan: Infinity, hall: Infinity, base: 0, rock: -Infinity, rockEdge: Infinity, tubes: 0, tube: new Float64Array(MAX_TUBES * 4) })

const smooth = (a: number, b: number, v: number): number => {
  const u = (v - a) / (b - a), k = u < 0 ? 0 : u > 1 ? 1 : u
  return k * k * (3 - 2 * k)
}

/** Every so many corners a way carries a box round them, so a far place skips them at once. */
const RUN = 8
interface Run { way: DeepWay; from: number; to: number; s0: number; t0: number; s1: number; t1: number; /** The highest roof in it. */ top: number }
const runsOf = new WeakMap<DeepPlan, Run[]>()
function runs(plan: DeepPlan): Run[] {
  let out = runsOf.get(plan)
  if (out) return out
  out = []
  for (const way of plan.ways) for (let from = 0; from + 1 < way.nodes.length; from += RUN) {
    const to = Math.min(way.nodes.length - 1, from + RUN), run: Run = { way, from, to, s0: Infinity, t0: Infinity, s1: -Infinity, t1: -Infinity, top: -Infinity }
    for (let i = from; i <= to; i++) {
      const n = way.nodes[i], r = n.half + Math.max(way.left ?? 0, way.right ?? 0)
      run.s0 = Math.min(run.s0, n.s - r); run.t0 = Math.min(run.t0, n.t - r); run.s1 = Math.max(run.s1, n.s + r); run.t1 = Math.max(run.t1, n.t + r); run.top = Math.max(run.top, n.y + n.height)
    }
    out.push(run)
  }
  runsOf.set(plan, out)
  return out
}
/** Plan distance to a box, 0 inside. */
const offBox = (b: Run, s: number, t: number): number => {
  const ds = s < b.s0 ? b.s0 - s : s > b.s1 ? s - b.s1 : 0, dt = t < b.t0 ? b.t0 - t : t > b.t1 ? t - b.t1 : 0
  return ds === 0 ? dt : dt === 0 ? ds : Math.sqrt(ds * ds + dt * dt)
}

/** The nearest place on a way: metres off it, to its left above zero, and the way's sizes there. */
interface OnWay { off: number; side: number; y: number; half: number; height: number; bank: number }
const onWay: OnWay = { off: Infinity, side: 0, y: 0, half: 0, height: 0, bank: 0 }
function nearestOn(way: DeepWay, from: number, to: number, s: number, t: number, out: OnWay): void {
  const n = way.nodes
  for (let i = from; i < to; i++) {
    const a = n[i], b = n[i + 1], ds = b.s - a.s, dt = b.t - a.t, l2 = ds * ds + dt * dt
    let k = l2 > 0 ? ((s - a.s) * ds + (t - a.t) * dt) / l2 : 0
    k = k < 0 ? 0 : k > 1 ? 1 : k
    const es = s - a.s - ds * k, et = t - a.t - dt * k, off = Math.sqrt(es * es + et * et)
    if (off >= out.off) continue
    out.off = off; out.side = ds * et - dt * es < 0 ? -off : off
    out.y = a.y + (b.y - a.y) * k; out.half = a.half + (b.half - a.half) * k; out.height = a.height + (b.height - a.height) * k
    out.bank = (a.bank ?? 0) + ((b.bank ?? 0) - (a.bank ?? 0)) * k
  }
}

export function vaultPlan(v: DeepVault, s: number, t: number): number {
  const a = Math.abs(s - v.s) / v.long, b = Math.abs(t - v.t) / v.wide, n = v.square ?? 2
  const p = n === 2 ? Math.sqrt(a * a + b * b) : Math.pow(Math.pow(a, n) + Math.pow(b, n), 1 / n)
  return (p - 1) * Math.min(v.long, v.wide)
}
/** Never more than `vaultPlan`, without its roots: a vault further off than wanted is passed over by it. */
export function vaultAtLeast(v: DeepVault, s: number, t: number): number {
  const a = Math.abs(s - v.s) / v.long, b = Math.abs(t - v.t) / v.wide
  return ((a > b ? a : b) - 1) * Math.min(v.long, v.wide) - 1e-6
}
/** How full a vault's curve is from its foot to its crown: 2 is an egg, more stands up as a wall and turns over late. */
export const VAULT = 3
/** The height of a vault's roof over a place, -Infinity outside it. */
export function vaultRoof(v: DeepVault, s: number, t: number): number {
  const p = 1 + vaultPlan(v, s, t) / Math.min(v.long, v.wide)
  return p >= 1 ? -Infinity : v.base + (v.top - v.base) * Math.pow(1 - Math.pow(p, VAULT), 1 / VAULT)
}
const boxDistance = (b: { s: number; t: number; long: number; wide: number }, s: number, t: number, round: number): number => {
  const a = Math.abs(s - b.s) - b.long + round, c = Math.abs(t - b.t) - b.wide + round
  const over = Math.max(a, c)
  return (a > 0 && c > 0 ? Math.sqrt(a * a + c * c) : over) - round
}

/** Metres in from a pool's shore, below zero outside, and the metres from its beach. */
function inPool(p: DeepPool, s: number, t: number): { shore: number; beach: number } {
  const ds = s - p.s, dt = t - p.t, u = ds * p.dirS + dt * p.dirT, v = dt * p.dirS - ds * p.dirT
  const a = u / p.long, b = v / p.wide, q = Math.sqrt(a * a + b * b)
  return { shore: (1 - q) * Math.min(p.long, p.wide), beach: u + p.long }
}
/** How deep a pool's bed lies under its surface at a place, 0 outside. */
export function poolDepth(p: DeepPool, s: number, t: number): number {
  const at = inPool(p, s, t)
  return at.shore <= 0 ? 0 : Math.max(0, Math.min(p.depth, at.shore * p.bank, at.beach * p.beach))
}

/** From 1 at the edge of a level down to 0, `u` of the way out: a straight slope, rounded at both ends, hardly steeper than its mean. */
const slope = (u: number): number => {
  const r = 0.16, g = 1 / (1 - r)
  return u <= 0 ? 1 : u >= 1 ? 0 : u < r ? 1 - g * u * u / (2 * r) : u > 1 - r ? g * (1 - u) * (1 - u) / (2 * r) : 1 - g * (u - r / 2)
}
/** A hall's floor before lanes and pools. */
export function hallFloor(h: DeepHall, s: number, t: number): number {
  let y = h.floor
  for (const l of h.levels) { y += (l.y - y) * slope(boxDistance(l, s, t, Math.min(6, l.long, l.wide)) / l.edge) }
  return y
}

/** The first third of a ledge's lean is a curve, so no wheel leaves it there. */
const LEAN_IN = 1 / 3
/** The height of a ledge's top at `s`. */
export function ledgeTop(l: DeepLedge, s: number): number {
  if (!l.lean) return l.y
  const { run, grade } = l.lean, curve = run * LEAN_IN, u = Math.max(0, Math.min(run, s - (l.s + l.long - run)))
  return l.y - grade * (u < curve ? u * u / (2 * curve) : u - curve / 2)
}
/** Metres from a spur's lip back to where it begins. */
export function spurRun(k: DeepSpur): number { return k.even + 2 * (k.rise - k.grade * k.even) / k.grade }
/** How far a spur's top lies under its lip, `back` metres before it. */
export function spurDrop(k: DeepSpur, back: number): number {
  const curve = spurRun(k) - k.even, left = Math.max(0, spurRun(k) - back)
  return back <= k.even ? k.grade * Math.max(0, back) : k.rise - k.grade * left * left / (2 * curve)
}
/** Plan distance to the box from `back` metres before a spur's lip to `on` metres beyond it, `half` to each side, below zero inside. */
function spurBox(k: DeepSpur, back: number, on: number, half: number, s: number, t: number): number {
  const ds = s - k.s, dt = t - k.t, u = ds * k.dirS + dt * k.dirT, v = Math.abs(dt * k.dirS - ds * k.dirT) - half, w = Math.max(-back - u, u - on)
  return v > 0 && w > 0 ? Math.sqrt(v * v + w * w) : Math.max(v, w)
}

/** A lane or a passage that begins or ends on a hall's floor takes this many metres to run out into it. */
const SOFT = 3
/** A hall's floor goes on this far into the passages that open from it, metres. */
const DOOR = 6

/** The heap of broken rock at the foot of a ledge: how far it runs out and how high it stands against the wall, metres. */
const FOOT = 4.5, FOOT_UP = 3
/** The floor comes down to a pool's shore over this many metres. */
const SHORE = 5

/** What the plan says at (s, t). */
export function deepPlace(plan: DeepPlan, s: number, t: number, out: DeepPlace): DeepPlace {
  out.plan = out.hall = out.rockEdge = Infinity; out.rock = -Infinity; out.tubes = 0
  let hall: DeepHall | null = null
  for (const h of plan.halls) for (const v of h.vaults) {
    if (vaultAtLeast(v, s, t) >= out.hall) continue
    const d = vaultPlan(v, s, t)
    if (d < out.hall) { out.hall = d; hall = h }
  }
  out.plan = out.hall
  // The floor of the nearest passage, however far, where no hall is near.
  let nearest = Infinity, way = 0
  const all = runs(plan)
  for (let i = 0; i < all.length;) {
    const w = all[i].way
    onWay.off = Infinity
    const reach = w.kind === 'tube' ? Math.max(TUBE_NEAR, out.hall < DOOR ? 0 : nearest) : 16
    for (; i < all.length && all[i].way === w; i++) if (offBox(all[i], s, t) < Math.min(reach, onWay.off)) nearestOn(w, all[i].from, all[i].to, s, t, onWay)
    if (onWay.off === Infinity || w.kind === 'lane') continue
    const edge = onWay.off - onWay.half, side = Math.max(-onWay.half, Math.min(onWay.half, onWay.side)), y = onWay.y + onWay.bank * side
    if (w.kind === 'ramp') {
      const beyond = onWay.off - onWay.half - (onWay.side > 0 ? w.left ?? 0 : w.right ?? 0)
      if (beyond < out.rockEdge && !(out.rockEdge < 0 && out.rock > y)) { out.rock = y; out.rockEdge = beyond }
      continue
    }
    if (edge < out.plan) out.plan = edge
    if (edge < nearest) { nearest = edge; way = y }
    if (edge < TUBE_NEAR && out.tubes < MAX_TUBES) {
      const k = 4 * out.tubes++
      out.tube[k] = onWay.off; out.tube[k + 1] = onWay.half; out.tube[k + 2] = onWay.height; out.tube[k + 3] = y
    }
  }
  for (const l of plan.ledges) {
    const d = boxDistance(l, s, t, 2), top = ledgeTop(l, s)
    // Where a ramp sets out from a ledge, its first metres from the side carry the one over into the other: no kerb stands between them.
    if (d < 0 && out.rockEdge < 0) { out.rock = top + (out.rock - top) * smooth(0, 3, -out.rockEdge); out.rockEdge = Math.min(d, out.rockEdge) }
    else if (d < out.rockEdge && !(out.rockEdge < 0 && out.rock > top)) { out.rock = top; out.rockEdge = d }
  }
  for (const k of plan.spurs ?? []) {
    const d = spurBox(k, spurRun(k), 0, k.half, s, t)
    if (d < out.rockEdge && !(out.rockEdge < 0 && out.rock > k.lip)) { out.rock = k.lip - spurDrop(k, (k.s - s) * k.dirS + (k.t - t) * k.dirT); out.rockEdge = d }
  }
  const open = hall ? smooth(DOOR, 0, out.hall) : 0
  let y = open > 0 ? hallFloor(hall!, s, t) : way
  if (open > 0 && open < 1 && nearest < Infinity) y = way + (y - way) * open
  // Lanes, and passages where they run in over a hall's floor, lie in it with their own height and bank.
  for (let i = 0; i < all.length;) {
    const w = all[i].way
    onWay.off = Infinity
    const soft = w.soft ?? SOFT, skip = w.kind === 'ramp' || (w.kind === 'tube' && open === 0)
    for (; i < all.length && all[i].way === w; i++) if (!skip && offBox(all[i], s, t) < Math.min(soft, onWay.off)) nearestOn(w, all[i].from, all[i].to, s, t, onWay)
    if (onWay.off >= onWay.half + soft) continue
    const side = Math.max(-onWay.half, Math.min(onWay.half, onWay.side))
    y += (onWay.y + onWay.bank * side - y) * smooth(onWay.half + soft, onWay.half, onWay.off)
  }
  for (const p of plan.pools) {
    const at = inPool(p, s, t)
    if (at.shore <= -SHORE) continue
    // The shore itself lies a hand over the water.
    const shore = y + (p.surface + 0.12 - y) * smooth(-SHORE, 0, at.shore)
    y = shore - (at.shore > 0 ? poolDepth(p, s, t) + 0.12 * smooth(0, 1, at.shore) : 0)
  }
  // Broken rock lies at the foot of a ledge and of a ramp: a car that misses its jump slides off it, where a square corner held it.
  // It goes on under the brow at its full height: ending at the edge, it left a trench behind it that cars slipped into.
  if (out.rockEdge < FOOT && out.rock > y + 1) { const k = out.rockEdge > 0 ? 1 - out.rockEdge / FOOT : 1; y += Math.min(FOOT_UP, 0.45 * (out.rock - y)) * k * k }
  out.base = y
  return out
}

const place = makePlace()
let placedIn: DeepPlan | null = null, placedS = NaN, placedT = NaN
/** What the plan says at (s, t), kept until another place is asked: the mesher asks the same one several times over. */
export function placeAt(plan: DeepPlan, s: number, t: number): Readonly<DeepPlace> {
  if (plan !== placedIn || s !== placedS || t !== placedT) { deepPlace(plan, s, t, place); placedIn = plan; placedS = s; placedT = t }
  return place
}
/** The height a wheel stands at: the ledge or the ramp where there is one, else the floor. */
export function deepFloorAt(plan: DeepPlan, s: number, t: number): number {
  placeAt(plan, s, t)
  return place.rockEdge < 0 && place.rock > place.base ? place.rock : place.base
}
export function deepPlanDistance(plan: DeepPlan, s: number, t: number): number { return placeAt(plan, s, t).plan }

/**
 * Metres from the middle of the nearest way a driver follows, less what the way is wider than a clear lane of half width
 * `lane`: under `lane` on every way, lane and ramp, and on the ledges. Nothing may stand there.
 */
export function deepLaneDistance(plan: DeepPlan, s: number, t: number, lane: number): number {
  let best = Infinity
  for (const run of runs(plan)) {
    if (offBox(run, s, t) >= best) continue
    onWay.off = Infinity
    nearestOn(run.way, run.from, run.to, s, t, onWay)
    const free = run.way.kind === 'tube' ? Math.min(onWay.half - 2.5, 3.5) : onWay.half
    best = Math.min(best, onWay.off - Math.max(0, free - lane))
  }
  for (const l of plan.ledges) best = Math.min(best, boxDistance(l, s, t, 2) + lane)
  for (const k of plan.spurs ?? []) best = Math.min(best, spurBox(k, k.clear, k.land, k.half + 1, s, t) + lane)
  return best
}

/**
 * Where the floor lies for a body at height `y`. At a ledge's brow, where the rock may stand back from its edge, a body that hangs with
 * its middle under the top has the floor below it: told that it stood on the ledge, the ground guard lifted a car that was sliding off.
 */
export function deepFloorUnder(plan: DeepPlan, s: number, t: number, y: number): number {
  placeAt(plan, s, t)
  return place.rockEdge < 0 && place.rock > place.base && !(place.rockEdge > -2.5 && y < place.rock + 0.3) ? place.rock : place.base
}
/** Rock thinner than this over a room counts as its roof showing in the land: nothing heavy stands on it and no road crosses it, metres. */
const THIN = 10

/** Where the cave comes near the land, as discs: its mouths, its shafts, and every room with little rock over it. */
export function nearLand(plan: DeepPlan, land: (s: number, t: number) => number): { s: number; t: number; radius: number }[] {
  const out = plan.shafts.map(k => ({ s: k.s, t: k.t, radius: k.radius + k.flare }))
  for (const w of plan.ways) if (w.kind === 'tube') for (const n of w.nodes) if (land(n.s, n.t) - n.y - n.height < THIN) out.push({ s: n.s, t: n.t, radius: n.half })
  for (const h of plan.halls) for (const v of h.vaults) if (land(v.s, v.t) - v.top < THIN) out.push({ s: v.s, t: v.t, radius: Math.max(v.long, v.wide) })
  return out
}
/**
 * Whether all that a plan opens within `reach` metres of a place stays under the height `y`. Asked of boxes only, so it costs next
 * to nothing: it says no where it cannot tell, and always near a shaft. What a fall comes out of reaches behind its hall.
 */
export function deepStaysUnder(plan: DeepPlan, s: number, t: number, reach: number, y: number): boolean {
  for (const k of plan.shafts) if (Math.hypot(s - k.s, t - k.t) < k.radius + k.flare + reach) return false
  for (const r of runs(plan)) if (r.way.kind === 'tube' && r.top > y && offBox(r, s, t) < reach) return false
  for (const h of plan.halls) for (const v of h.vaults) if (v.top > y && Math.abs(s - v.s) < v.long + reach && Math.abs(t - v.t) < v.wide + reach) return false
  for (const f of plan.falls) if (f.lip + 8 > y && Math.hypot(s - f.s, t - f.t) < f.width + 20 + reach) return false
  return true
}
/** The two floors at a place, for a point of rock at height `y`: the one it lies nearest to, a ledge's top or the floor under it, and the lower of them. */
export function deepFloors(plan: DeepPlan, s: number, t: number, y: number, out: { near: number; low: number }): void {
  placeAt(plan, s, t)
  out.low = place.base
  out.near = place.rockEdge < 0.5 && place.rock > place.base && y > (place.rock + place.base) / 2 ? place.rock : place.base
}
/** The roof over a place, without its relief; -Infinity where there is no room. */
export function deepRoofAt(plan: DeepPlan, s: number, t: number): number {
  placeAt(plan, s, t)
  let roof = -Infinity
  for (const h of plan.halls) for (const v of h.vaults) roof = Math.max(roof, vaultRoof(v, s, t))
  for (let i = 0; i < place.tubes; i++) { const u = place.tube[4 * i] / place.tube[4 * i + 1]; if (u < 1) roof = Math.max(roof, place.tube[4 * i + 3] + place.tube[4 * i + 2] * Math.sqrt(1 - u * u)) }
  return roof
}
/** How much a place belongs to a hall, 0 in a passage and 1 inside. */
export function deepHallShare(plan: DeepPlan, s: number, t: number): number { return smooth(4, -4, placeAt(plan, s, t).hall) }
/** The middle of the first passage at `s`: what a caller gets that knows only the metre along the cave. */
export function deepMiddle(plan: DeepPlan, s: number): number {
  const n = plan.ways[0].nodes
  for (let i = 1; i < n.length; i++) if (n[i].s >= s) { const a = n[i - 1], k = (s - a.s) / (n[i].s - a.s || 1); return a.t + (n[i].t - a.t) * Math.max(0, k) }
  return n[n.length - 1].t
}
/** The lowest floor and the highest roof of a plan. */
export function deepHeights(plan: DeepPlan): { low: number; high: number } {
  let low = Infinity, high = -Infinity
  for (const w of plan.ways) for (const n of w.nodes) { low = Math.min(low, n.y); if (w.kind === 'tube') high = Math.max(high, n.y + n.height) }
  for (const h of plan.halls) { low = Math.min(low, h.floor); for (const v of h.vaults) high = Math.max(high, v.top) }
  for (const p of plan.pools) low = Math.min(low, p.surface - p.depth)
  return { low, high }
}
/** The plan with every height moved by `up`. */
export function raisePlan(plan: DeepPlan, up: number): DeepPlan {
  return {
    ways: plan.ways.map(w => ({ ...w, nodes: w.nodes.map(n => ({ ...n, y: n.y + up })) })), ledges: plan.ledges.map(l => ({ ...l, y: l.y + up })),
    halls: plan.halls.map(h => ({ ...h, floor: h.floor + up, vaults: h.vaults.map(v => ({ ...v, base: v.base + up, top: v.top + up })), levels: h.levels.map(l => ({ ...l, y: l.y + up })) })),
    pools: plan.pools.map(p => ({ ...p, surface: p.surface + up })), falls: plan.falls.map(f => ({ ...f, lip: f.lip + up, foot: f.foot + up, shelves: f.shelves?.map(y => y + up) })), shafts: plan.shafts.map(s => ({ ...s, from: s.from + up })), spurs: plan.spurs?.map(k => ({ ...k, lip: k.lip + up })), gardens: plan.gardens, fissures: plan.fissures?.map(f => ({ ...f, line: f.line.map(([at, y, half]): [number, number, number] => [at, y + up, half]) })), exit: plan.exit,
  }
}

/** Boxes [s0, t0, s1, t1] that hold every place whose plan distance is under `reach`. */
export function deepReachBoxes(plan: DeepPlan, reach: number): number[] {
  const out: number[] = []
  for (const r of runs(plan)) if (r.way.kind === 'tube') out.push(r.s0 - reach, r.t0 - reach, r.s1 + reach, r.t1 + reach)
  for (const h of plan.halls) for (const v of h.vaults) {
    const k = 1 + reach / Math.min(v.long, v.wide)
    out.push(v.s - v.long * k, v.t - v.wide * k, v.s + v.long * k, v.t + v.wide * k)
  }
  return out
}

/** A smooth way through a few corners: new corners about `step` metres apart, `closed` for a round. */
export function smoothWay(corners: readonly DeepNode[], step = 4, closed = false): DeepNode[] {
  const n = corners.length, out: DeepNode[] = [], at = (i: number) => closed ? corners[(i + n) % n] : corners[Math.max(0, Math.min(n - 1, i))]
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = at(i - 1), b = at(i), c = at(i + 1), d = at(i + 2)
    const ds = c.s - b.s, dt = c.t - b.t, parts = Math.max(1, Math.ceil(Math.sqrt(ds * ds + dt * dt) / step))
    for (let k = 0; k < parts; k++) {
      const u = k / parts, mix = (p: number, q: number, r: number, w: number) => 0.5 * (2 * q + (r - p) * u + (2 * p - 5 * q + 4 * r - w) * u * u + (3 * q - p - 3 * r + w) * u * u * u)
      const line = (q: number, r: number) => q + (r - q) * u
      out.push({ s: mix(a.s, b.s, c.s, d.s), t: mix(a.t, b.t, c.t, d.t), y: mix(a.y, b.y, c.y, d.y), half: line(b.half, c.half), height: line(b.height, c.height), bank: line(b.bank ?? 0, c.bank ?? 0) })
    }
  }
  out.push({ ...(closed ? out[0] : corners[n - 1]) })
  return out
}
