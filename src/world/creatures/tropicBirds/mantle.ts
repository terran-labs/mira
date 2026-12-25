import type { BufferGeometry, Color, Group } from 'three/webgpu'
import { part, type Plumage, type Tier } from '../skyFauna/birds/plumage'
import type { BirdPose } from '../skyFauna/birds/types'
import { wing } from '../skyFauna/birds/wings'
import { joint, sides, smooth, type Coat, type Sculpt, type Socket } from '../worldFauna/sculpt'
import { fixed, type Hold } from '../worldFauna/skin'
import { sections } from './sections'

interface Coverts {
  extraReach: number
  brownShoulder?: boolean
  rootWeight: number
  foldedShoulder: [number, number, number]
  breast: (s: Sculpt, tier: Tier, sockets: Socket[]) => void
  feather: (height: number, row: number, along: number) => Color
  groom?: (geometry: BufferGeometry, tier: Tier) => void
}

export function mantle(ctx: Coat, body: Group, spine: Hold, plum: Plumage, cover: Coverts) {
  const wings = sides.map(side => wing(body,side,plum))
  const stack = joint(body,'Long coverts',.097,0)
  const bib = cover.brownShoulder ? 1 : 0
  // The first section of the arm sits just beyond the flank. Let the
  // breast keep some of that section as the scapulars turn edge-on.
  // The blend ends before the wing broadens into the secondaries.
  const root = .076 + .035*(plum.span/(2*plum.length)-.076)
  const skin: Hold = {
    root: spine.root, bones: [...spine.bones, ...wings.flatMap(w => w.hold.bones)],
    weigh(p, amount, shares) {
      const z = Math.abs(p.z)
      const wingShare = cover.rootWeight*smooth(z,root-.009,root)
        + (1-cover.rootWeight)*smooth(z,root,root+.015)
      if (wingShare < 1) spine.weigh(p,amount*(1-wingShare),shares)
      if (wingShare > 0) wings[p.z < 0 ? 0 : 1].hold.weigh(p,amount*wingShare,shares)
    },
  }
  part(ctx,body,'Breast and wings',skin,(s,tier) => {
    cover.breast(s,tier,wings.map(w => w.socket))
    const detail = ctx.mobile && !tier ? 1 : tier
    for (const w of wings) w.draw(s,detail,tier === 2)
  },false,3,cover.groom)

  // A narrow shoulder overlaps the innermost secondaries. The
  // whole patch follows the upper arm as it swings behind the back.
  for (const [i,side] of sides.entries()) {
    const arm = wings[i].hold
    part(ctx,body,'Shoulder feathers',fixed(arm.root,arm.bones[0]),(s,tier) => {
      const detail = ctx.mobile && !tier ? 1 : tier
      s.loft(sections(detail,[[-.171,.034,0,.004,.061],[-.134,.041,0,.012,.101],
        [-.065,.046,0,.023,.126],[.017,.044,0,.027,.125],
        [.096,.038,0,.019,.11],[.121,.033,0,.007,.074]],[2,3],[3]),
      (p,top,f) => {
        p.z += side*.142
        p.x += .022*(1+side*f)
        p.y -= .009*side*f
        // Slide the brown patch under the outer coverts without pulling
        // the shoulder rim or the breast along with it.
        if (bib) { p.x *= .7; p.y -= .012 }
        const row = Math.cos(62*p.x + .7*Math.cos(91*p.z))
        // These are the brown scapulars even where the patch curls
        // under. The pale lining belongs to the wing beneath them.
        return plum.wing(Math.abs(p.z),(.15-p.x)/.31,bib ? 1 : top).multiplyScalar(.98 + .06*row)
      },{ rings: (bib ? [10,6] : [10,5])[detail], steps: 1, fixedUp: [0,1,0] })
    },false,2)
  }
  // The coverts slide out of the flanks over the packed secondaries.
  // The actual wing still supplies the crossed tips.
  part(ctx,stack,'Long coverts',fixed(spine.root,stack),(s,tier) => {
    if (tier === 2) {
      // One feather bed carries the tern's crossed tips. Keep two arched
      // beds on the booby to cover the pale underside of the folded arm.
      if (bib) for (const side of sides) {
        s.loft([[-.652,.018,side*.021,.002,.002],[-.105,.013,side*.082,.058,.03],[-.005,.031,side*.077,.011,.008]],
        (_,h,f,t) => cover.feather(h,0,t),{ rings: 3, steps: 1, fixedUp: [0,1,0] })
      } else {
        s.loft([[-.652,.018,0,.004,.024],[-.005,.031,0,.045,.105]],
          (_,h,f,t) => cover.feather(h,0,t),{ rings: 3, steps: 1 })
      }
      return
    }
    // The booby has one rounded leading edge. Carry the rows in its
    // shading so the front view never sees four separate round ends.
    const count = tier || bib ? 1 : ctx.mobile ? 2 : 4
    for (const side of sides) for (let i = 0; i < count; i++) {
      const row = count === 4 ? (i-1.5)/1.5 : (2*i+1-count)/count
      const tip = count === 4 ? -.498-.019*i : -.555+.019*(count-1-i)
      const section = (x: number, y: number, z: number, width: number, depth: number) =>
        [x-.097,y+row*width,side*(bib ? .82*z : z-.42*depth*row*row),
          (count === 4 ? .46 : 1.4/count)*width,depth]
      // Keep the arch over the shoulder even in the distant silhouette.
      // A straight cut from the flank to the tip exposes the pale lining.
      s.loft(sections(tier,[section(tip,.018,.021,.002,.002),
        section(-.417,.011,.051,.019,.013),section(-.327,.003,.078,.029,.018),
        section(-.229,.002,.094,.042,.021),section(-.143,.008,.104,.05,.022),
        section(-.056,.009,.106,.052,.021),section(.011,.014,.098,.047,.018),
        section(.059,.023,.078,.036,.013),section(.092,.031,.051,.011,.004)],
        bib ? [2,4,5,6,7] : [2,4,6],[]),
      (v,h,f,t) => cover.feather(h,bib ? h : row,t),
      { rings: tier ? 4 : bib ? (ctx.mobile ? 10 : 24) : ctx.mobile ? 5 : 7, steps: 1, fixedUp: [0,1,0] })
    }
  })
  return (p: BirdPose, ripple: number, brake: number) => {
    // A dive packs the arm even if the flight pose still asks for spread.
    const open = 1-p.tuck
    const closed = smooth(1-p.spread*open,.52,1)*(1-brake*open)
    stack.scale.set(.36+(.5+.14*cover.extraReach)*closed,.53+.47*closed,.43+.57*closed)
    for (const [i,w] of wings.entries()) {
      w.move(p,ripple,brake)
      // The hands cross just past the fork of the tail.
      const [shoulder,inner,hand] = w.hold.bones
      const turn = sides[i]*closed
      if (bib) {
        // Set the entire folded arm against the flank. Move the elbow
        // and wrist with it so the skin cannot pinch at the first step.
        const arm = shoulder.parent!
        arm.position.z -= .043*turn
        arm.translateY(-.022*closed)
        arm.translateZ(-.032*turn)
      }
      const [x,y,z] = cover.foldedShoulder
      shoulder.position.set(x*closed,y*closed,z*turn)
      shoulder.rotation.y -= .19*turn
      inner.parent!.rotation.y += .135*turn
      inner.position.y = .006*closed
      inner.scale.y *= 1 - .73*closed
      inner.scale.x *= 1 - .41*closed
      inner.rotation.z += .13*closed
      hand.parent!.rotation.y -= .186*turn
      // The booby's short hand rests on the tail.
      hand.parent!.rotation.x += (.44+.12*bib)*turn
      hand.scale.z *= 1 + .44*cover.extraReach*closed
      hand.scale.x += (.22-.08*bib)*closed
    }
  }
}
