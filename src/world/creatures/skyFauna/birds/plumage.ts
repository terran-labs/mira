import * as T from 'three/webgpu'
import { Sculpt, joint, type Coat, type Paint } from '../../worldFauna/sculpt'

export type Tier = 0 | 1 | 2

/** All longitudinal dimensions are fractions of bill-to-tail length.
 * Wing stations measure distance from the shoulder as a share of the free span. */
export interface Plumage {
  name: string
  length: number
  span: number
  bill: number
  hook: number
  iris: number
  cere: number
  leg: number
  throat: number
  /** Extra reach of the neck beyond the shoulders in flight. */
  neck: number
  /** Tail pivot to central feather tip. */
  train: number
  breast: Paint
  nape: Paint
  face: Paint
  tail: Paint
  wing: (station: number, chord: number, top: number) => T.Color
  vane: (station: number, top: number, along: number) => T.Color
  /** Leading and trailing edges at the shoulder, elbow, wrist and hand. */
  outline: [number, number][]
  /** Each primary ends at [fore/aft, span, upturn]. */
  tips: [number, number, number][]
  fan: number
  wedge: number
  /** Span station where separate fingers emerge, or 1 for a continuous point. */
  split: number
}

/** Sculpt's automatic distance filter uses absolute radii. A bird needs to
 * retain millimetre-thin wing tips while losing much thicker toes. Author
 * each level explicitly and give the batch one anchor for all three. */
export function part(ctx: Coat, pivot: T.Group, name: string, draw: (s: Sculpt, tier: Tier) => void,
  glossy = false, levels = 3) {
  const anchor = joint(pivot, name)
  // A bird of this shape has been sculpted: this one wears its feathers and needs only the joint (#542).
  if (ctx.batch?.worn) { ctx.batch.add(anchor, glossy, []); return anchor }
  const local = { ...ctx, batch: undefined, mobile: false }
  const geometry = (tier: Tier) => {
    const s = new Sculpt(local, anchor, name, glossy)
    draw(s, tier)
    const mesh = s.finish(true) as T.Mesh
    if (ctx.batch) anchor.remove(mesh)
    return mesh.geometry
  }
  const near = geometry(0)
  ctx.batch?.add(anchor, glossy, [near, levels > 1 ? geometry(1) : undefined, levels > 2 ? geometry(2) : undefined])
  return anchor
}
