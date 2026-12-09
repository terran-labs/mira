/**
 * The packed palette's layout, shared by the two builders of the plain packed paint
 * (sharedPlain.ts packedPaletteGraph and showroom.ts plainPacked): they must build one graph, so
 * both take the slot count, the per-slot weights and the sum from here.
 *
 * Each slot is one vec4 column of a mat4 uniform: colour and roughness in one set of matrices,
 * emission and metalness in the other. A fragment's slot is its `surfaceId`; its weight is 1 and
 * every other slot's 0, so the sum is that slot's values exactly.
 */
import { vec4 } from 'three/tsl'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/**
 * Sixteen, not twelve: Omega's body has fourteen surfaces, and with twelve slots its distant build
 * fell back to a graph of its own (about 59 KB of WGSL on a cold entry).
 */
export const PALETTE_SLOTS = 16

/** Each packed matrix's four slot weights for the fragment's `idx`: 1 for its own slot, else 0. */
export function paletteWeights(idx: N): N[] {
  const w: N[] = []
  for (let b = 0; b < PALETTE_SLOTS; b += 4) {
    w.push(vec4(idx.equal(b).select(1, 0), idx.equal(b + 1).select(1, 0), idx.equal(b + 2).select(1, 0), idx.equal(b + 3).select(1, 0)).toVar())
  }
  return w
}

/** The packed matrices times their weights, summed: the fragment's slot (the others add 0). */
export function paletteSum(mats: N[], w: N[]): N {
  let sum: N = mats[0].mul(w[0])
  for (let m = 1; m < mats.length; m++) sum = sum.add(mats[m].mul(w[m]))
  return sum.toVar()
}
