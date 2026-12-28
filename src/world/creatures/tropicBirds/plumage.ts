import * as T from 'three/webgpu'
import { Sculpt, smooth, type Coat, type Paint } from '../worldFauna/sculpt'
import { grip, restOf, type Hold, type Shares } from '../worldFauna/skin'

export type Tier = 0 | 1 | 2

/** All longitudinal dimensions are fractions of bill-to-tail length.
 * Wing stations measure distance from the shoulder as a share of the free span. */
export interface Plumage {
  name: string
  length: number
  span: number
  bill: number
  billDepth?: number
  /** Tip and orbit measured from the skull pivot, in body lengths. */
  tip?: number
  eye?: [number, number, number]
  hook: number
  iris: number
  cere: number
  leg: number
  /** Plumage reaches to the base of the toes. */
  boots?: boolean
  /** Narrow feathers at the nape, and the bare corner of the bill. */
  hackles?: boolean
  gape?: number
  throat: number
  /** Extra feathers under the throat, carried by the neck. */
  beard?: boolean
  /** Small head roll when looking across the shoulder on a perch. */
  cant?: number
  /** How much the outer wing sweeps in and trails the stroke. */
  sweep?: number
  wristLag?: number
  /** Forward reach of the forearm halfway through a fold, in radians. */
  wristLead: number
  /** Extra reach of the neck beyond the shoulders in flight. */
  neck: number
  breast: Paint
  nape: Paint
  face: Paint
  tail: Paint
  wing: (station: number, chord: number, top: number) => T.Color
  vane: (station: number, top: number, along: number) => T.Color
  /** Cubic Bézier controls for the leading and trailing edges from shoulder to hand. */
  outline: [[number, number], [number, number], [number, number], [number, number]]
  /** Each primary ends at [fore/aft, span, upturn]. */
  tips: [number, number, number][]
  fan: number
  wedge: number
  /** Span station where separate fingers emerge, or 1 for a continuous point. */
  split: number
}

/** Carry the bars across the shoulder, fading at the spine and the hand. */
export function covertFade(z: number) {
  return smooth(z,.012,.14) * (1 - smooth(z,.51,.76))
}

export function covertRows(z: number, chord: number) {
  const row = chord*1.6
  const bow = .033 * Math.cos(65*z + 7*row)
  return -.5 * Math.cos(6*Math.PI*(row + bow)) * covertFade(z) * (1 - smooth(chord,.24,.51))
}

/** A distant flight feather can be thinner than a nearby toe. Choose the
 * sections by silhouette at each distance, then bind all three versions
 * to the same skeleton. The hold works in units of one bird length. */
export function part(ctx: Coat, pivot: T.Group, name: string, hold: Hold,
  draw: (s: Sculpt, tier: Tier) => void, glossy = false, levels = 3,
  groom?: (geometry: T.BufferGeometry, tier: Tier) => void) {
  const { root, bones } = hold
  const frame = restOf(pivot, root)
  if (!ctx.batch) throw new Error('A bird needs the wildlife skin batch')
  const bend = { root, frame, bones, rests: bones.map(b => restOf(b, root)) }
  // A bird of this shape has been sculpted: this one wears its feathers and needs only the bones (#542).
  if (ctx.batch.worn) { ctx.batch.add(pivot, glossy, [], bend); return }
  const local = { ...ctx, batch: undefined, mobile: false }
  const geometry = (tier: Tier) => {
    const s = new Sculpt(local, pivot, name, glossy)
    draw(s, tier)
    const mesh = s.finish(true, groom && (geometry => groom(geometry, tier))) as T.Mesh
    pivot.remove(mesh)
    const g = mesh.geometry
    const p = new T.Vector3(), shares: Shares = new Map()
    const slots: number[] = [], weights: number[] = []
    for (let i = 0; i < g.attributes.position.count; i++) {
      shares.clear()
      hold.weigh(p.fromBufferAttribute(g.attributes.position, i).applyMatrix4(frame), 1, shares)
      grip(shares, bones, slots, weights)
    }
    g.setAttribute('skinIndex', new T.Uint16BufferAttribute(slots, 4))
    g.setAttribute('skinWeight', new T.Float32BufferAttribute(weights, 4))
    return g
  }
  ctx.batch.add(pivot, glossy, [geometry(0), levels > 1 ? geometry(1) : undefined, levels > 2 ? geometry(2) : undefined], bend)
}
