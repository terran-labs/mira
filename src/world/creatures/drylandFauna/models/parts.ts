import * as T from 'three/webgpu'
import { joint, sides, Sculpt, type Coat } from '../../worldFauna/sculpt'

export type Tier = 0 | 1 | 2

/**
 * The loft grain for these coats. The fur's strokes are sized for an animal a metre long; on
 * one a third of that they came out as long as a leg is thick and read as wood grain. Three
 * times finer puts the same number of strokes across a fennec as across a large animal.
 */
export const FINE = 3

/** Keep a single bone for the three explicitly sampled surfaces. */
export function sculpt(ctx: Coat, parent: T.Group, name: string, draw: (s: Sculpt, tier: Tier) => void,
  glossy = false, levels = 3) {
  const anchor = joint(parent, name)
  const local = { ...ctx, batch: undefined, mobile: false }
  const scratch = new T.Group()
  // Sample small features explicitly instead of filtering by absolute radius.
  function build(tier: Tier) {
    const s = new Sculpt(local, scratch, name, glossy)
    draw(s, tier)
    const mesh = s.finish(true) as T.Mesh
    scratch.remove(mesh)
    return mesh
  }
  const near = build(0)
  if (ctx.batch) {
    ctx.batch.add(anchor, glossy, [near.geometry, levels > 1 ? build(1).geometry : undefined,
      levels > 2 ? build(2).geometry : undefined])
  } else {
    anchor.add(near)
  }
  return anchor
}

/** A limb sculpted along +X. The caller supplies the two joints in the same space. */
export function span(g: T.Group, length: number, x: number, y: number, z: number, endX: number, endY: number) {
  g.position.set(x, y, z)
  g.rotation.z = Math.atan2(endY - y, endX - x)
  g.scale.x = Math.hypot(endX - x, endY - y) / length
}

export function eyes(ctx: Coat, head: T.Group, x: number, y: number, z: number, r: number) {
  const pair = sculpt(ctx, head, 'eyes', (s, tier) => {
    for (const side of sides) {
      if (tier === 2) {
        // Keep a dark eye spot on the blink joint inside the distant coat draw: a low cone
        // pointing out of the head, so where it leaves the coat it is a round dot. Three sides
        // along the head made it a triangle. Six sides, one span: the same twelve triangles.
        s.loft([[0,0,side*(z-r*.3),r*1.25],[0,0,side*(z+r*.9),r*.1]],
          0x160e12,{rings:6,steps:1})
        continue
      }
      s.oval([0, 0, side*z], [r, r*1.09, r], 0x291b18, 0, tier ? 5 : 10)
      if (tier) continue
      s.oval([r*.41, -.18*r, side*(z+.38*r)], [.57*r, .69*r, .56*r], 0x100f15, 0, 7)
      s.oval([r*.67, r*.4, side*(z+.6*r)], [.2*r, .2*r, .2*r], 0xfff7e3, 0, 5)
    }
  }, true)
  pair.position.set(x, y, 0)
  return pair
}

export function whiskers(s: Sculpt, x: number, y: number, z: number, length: number) {
  for (const side of sides) {
    for (const i of [-1, 0, 1]) {
      s.tube([[x, y, z*side, length*.012],
        [x+.12*length, y+length*(.1*i+.08), side*(z+.47*length), .008*length],
        [x+(.02+.2*i)*length, y+length*(.25*i-.04), side*(z+length), .002*length]], 0xe9ceaa, 4, 2)
    }
  }
}
