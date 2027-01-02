import { lashing } from './lashing'
import type { Site } from './habitat'

/** Metres in the site's frame. +u faces water, h is always relative to site.y.
 * The lower nose of the stock Buggy is .041 m above its .69 m rest height. */
export const SLAB_RIM = 3.2, RAMP_FOOT = 3.9
export const CAIRN_COUNTS = [3,4,3,5,3,4] as const
// Use the same facets for the grooved stone and the band that hugs it.
export const hornSides=(fine:boolean,mobile:boolean)=>fine ? mobile ? 16 : 22 : 9
const deck = .73
type Point = { u: number; v: number }
type Sun = { x: number; y: number; z: number }
const at = (u: number, v: number, h = deck) => ({ u, v, h })

export function insideRim(edge: readonly Point[], u: number, v: number) {
  let odd = false
  for (let i = 0, j = edge.length - 1; i < edge.length; j = i++) {
    const a = edge[j], b = edge[i]
    if ((a.v > v) !== (b.v > v) && u < a.u + (v - a.v) * (b.u - a.u) / (b.v - a.v)) odd = !odd
  }
  return odd
}

// Ray from the basking place to the sun. Test both the back wall and
// its projecting bed. Even with a vertical sun the recess stays cool.
function shade(p: Point, du: number, dv: number, back: number, front: number, half: number, low: number, high: number) {
  if (du === 0) {
    if (p.u < back || p.u > front) return false
  } else {
    const a = (back - p.u) / du, b = (front - p.u) / du
    low = Math.max(low, Math.min(a, b))
    high = Math.min(high, Math.max(a, b))
  }
  if (low > high) return false
  const a = p.v + dv * low, b = p.v + dv * high
  return Math.min(a,b) <= half && Math.max(a,b) >= -half
}

export function slabPlan(site: Pick<Site,'seed'|'y'|'dx'|'dz'> & { rampY?: number }) {
  const ramp = { head:at(2.2,0), foot:at(RAMP_FOOT,0,(site.rampY ?? site.y) - site.y), width:.62 }
  const wall = { back:-3.12, u:-2.78, minV:-2.24, maxV:2.24, height:1.49 }
  const lip = { u:-1.61, half:1.08, low:.82, high:1.17 }
  const half = ramp.width / 2
  // Keep the runway, the two shoulders of the cut and the wall anchors
  // invariant. Only the broken outer beds vary from one pool to another.
  const a = (site.seed & 255) / 255, b = (site.seed >>> 8 & 255) / 255
  const outline = [
    at(SLAB_RIM,-half), at(SLAB_RIM,half), at(3.13,.78), at(3.22,1.11),
    at(2.92,1.89+.16*a), at(2.44,2.29), at(2.18,2.84), at(1.43,3.19),
    at(.86,3.13), at(.17,3.49), at(-.79,3.43), at(-1.44,3.17+.17*b),
    at(-2.22,3.04), at(-2.69,2.72), at(-3.04,2.32), at(-3.24,1.95),
    at(-3.26,.93), at(-3.43,.51), at(-3.29,-.38), at(-3.37,-1.32),
    at(-3.19,-2), at(-2.99,-2.4), at(-2.58,-2.79), at(-2.19,-2.93),
    at(-1.87,-3.21), at(-1.11,-3.28), at(-.71,-3.15), at(.07,-3.39-.14*a),
    at(.94,-3.32), at(1.25,-3.19), at(1.99,-3.17), at(2.31,-2.88),
    at(2.48,-2.31), at(2.95,-1.95), at(3.11,-1.4), at(3.04,-.93-.1*b),
  ]
  // Reflect only the chipped stone. The activities and the cut to
  // the water keep the same coordinates. Preserve winding and start.
  if (site.seed & 0x10000) {
    for (const p of outline) p.v *= -1
    const [north,south,...rest] = outline
    outline.splice(0,outline.length,south,north,...rest.reverse())
  }
  function topAt(u: number, v: number) {
    if (Math.abs(v) <= half && u >= ramp.head.u) {
      if (u > ramp.foot.u) return undefined
      return deck + (ramp.foot.h - deck) * (u - ramp.head.u) / (ramp.foot.u - ramp.head.u)
    }
    if (!insideRim(outline,u,v) || (u < wall.u && Math.abs(v) < wall.maxV)) return undefined
    return deck
  }
  // The high sleeper climbs past the lower one on the outer pair of cords.
  const beds = [-1,1].flatMap(side => [false,true].map(upper => {
    const v = side * 1.66, h = deck + (upper ? 1.02 : .45)
    const u = -2.17, end = h + .205, sag=.055
    const id=(side>0 ? 2 : 0)+Number(upper)
    return { u,v,h,heading:side*Math.PI/2,upper,cord:lashing(id,u,v,h,deck,sag,upper),
      anchors:[at(u,side*.98,end),at(u,side*2.34,end)], sag }
  }))
  const spots = [
    { ...at(2.16,-1.07), heading:-.31 }, { ...at(2.03,1.47), heading:.39 },
    { ...at(.54,2.48), heading:-.54 }, { ...at(-1.16,2.35), heading:.09 },
    ...[-.75,-.25,.25,.75].map(v => ({ ...at(-2.16,v), heading: v*.12 })),
  ]
  function lit(spot: Point, sun: Sun) {
    if (sun.y <= 0) return false
    const du = (sun.x*site.dx + sun.z*site.dz) / sun.y
    const dv = (sun.z*site.dx - sun.x*site.dz) / sun.y
    return !shade(spot,du,dv,wall.back,wall.u,wall.maxV,0,wall.height)
      && !shade(spot,du,dv,wall.u,lip.u,lip.half,lip.low,lip.high)
  }
  const lane = { ball:at(-1.55,-2), first:at(.91,-2), counts:CAIRN_COUNTS }
  const sand = { ...at(0,0), radius:.96 }
  const solids = [
    { rim:outline, low:-.52, high:deck },
    { rim:[at(wall.back,wall.minV),at(wall.u,wall.minV),at(wall.u,wall.maxV),at(wall.back,wall.maxV)],
      low:deck, high:deck+wall.height },
    { rim:[at(wall.u,-lip.half),at(lip.u,-lip.half),at(lip.u,lip.half),at(wall.u,lip.half)],
      low:deck+lip.low, high:deck+lip.high },
  ]
  return { seed:site.seed,outline,deck,wall,lip,ramp,beds,spots,lit,lane,sand,solids,topAt }
}

export type SlabPlan = ReturnType<typeof slabPlan>
