import { Euler, Quaternion, Vector3, type Group } from 'three/webgpu'
import { carryHead, Chain } from '../../chain'
import { color, joint, mix, sides, smooth, type Coat } from '../../worldFauna/sculpt'
import { fixed, strand, type Hold } from '../../worldFauna/skin'
import { gripDepth, leg } from './legs'
import { part, type Plumage } from './plumage'
import { tail, wing } from './wings'
import type { BirdBuilder } from './types'

const upright = .86
const V = (x: number, y: number, z = 0) => new Vector3(x,y,z)
const ahead = V(1,0)
const black = color(0x100f16)
const bill = .158

function face(ctx: Coat, head: Group, root: Group, plum: Plumage) {
  const base = bill - plum.bill, point = -.012 - plum.hook
  const jaw = joint(head, 'Mandible', base, -.014)
  const beakTip = joint(head, 'Bill tip', bill, point)
  const lids = joint(head, 'Blink', .023, .018)
  const bone = fixed(root,head)
  part(ctx, head, 'Upper bill', bone, (s,tier) => {
    const rows = [[base-.006,-.002,0,.029,.033],[base+.013,.002,0,.03,.028],
      [base+plum.bill*.42,.004,0,.024,.022],[bill-.023,.001,0,.017,.014],
      [bill-.009,point*.4,0,.011,.009],[bill,point,0,.001,.001]]
    s.loft(tier === 2 ? [rows[0],rows[5]] : tier ? [rows[0],rows[2],rows[4],rows[5]] : rows,
      (_,top,_side,t) => mix(color(t < .33 ? plum.cere : 0x23232b),color(0xb2bfca),.15*Math.max(top,0)),
      { rings: [9,6,3][tier], steps: 1 })
    if (tier) return
    for (const side of sides) {
      s.oval([base+.02,.011,side*.024],[.007,.0027,.003],0x2d2022,.12,4)
    }
  }, true)
  part(ctx, jaw, 'Lower bill', fixed(root,jaw), (s,tier) => {
    s.loft([[0,0,0,.015,.03],[plum.bill*.46,-.005,0,.009,.021],
      [plum.bill-.013,-.005,0,.003,.006]],0x302c31,{ rings: tier ? 5 : 8, steps: 1 })
  }, true, 2)
  part(ctx, lids, 'Eyes', fixed(root,lids), (s,tier) => {
    for (const side of sides) {
      const z = side*.058
      if (tier) {
        s.oval([0,0,z],[.016,.015,.01],black,0,4)
        continue
      }
      // The short upper margin ends above a round, inset iris. Both
      // corners stay level, with a small warm reflection under the rim.
      s.oval([0,0,z],[.017,.016,.01],plum.iris,0,8)
      s.oval([.002,0,side*.064],[.011,.011,.006],black,0,6)
      s.oval([.006,.005,side*.069],[.0028,.0025,.0015],0xfffaf0,0,4)
    }
  }, true, 2)
  part(ctx, head, 'Orbital rim', bone, s => {
    for (const side of sides) {
      s.tube([[.004,.026,side*.058,.002],[.019,.036,side*.058,.004],
        [.033,.035,side*.056,.003],[.04,.03,side*.053,.001]],
      (p,h,f,t) => mix(plum.face(p,h,f,t),black,.21),5,1)
    }
  }, false, 1)
  return { jaw, beakTip, lids }
}

/** A single loft from rump through breast and nape to crown. The first
 * ring of each limb is sewn to the body before the skin is weighted. */
function skin(ctx: Coat, body: Group, plum: Plumage, back: Hold,
  wings: ReturnType<typeof wing>[], legs: ReturnType<typeof leg>[]) {
  const { root } = back
  const bones = [...new Set([...back.bones, ...wings.flatMap(w => w.hold.bones), ...legs.flatMap(l => l.hold.bones)])]
  const hide: Hold = {
    root, bones,
    weigh(p, amount, shares) {
      const i = p.z < 0 ? 0 : 1
      if (Math.abs(p.z) > .104) wings[i].hold.weigh(p, amount, shares)
      else if (p.y < -.108) legs[i].hold.weigh(p, amount, shares)
      else back.weigh(p, amount, shares)
    },
  }
  const x = .242 + plum.neck
  const local = V(0,0)
  part(ctx,body,'Flight plumage',hide,(s,tier) => {
    const rows = [
      [-.267,.008,0,.024,.038],[-.2,.005,0,.056,.07],[-.119,0,0,.08,.086],
      [-.058,-.004,0,.097,.096],[.005,-.004,0,.103,.1],[.071,0,0,.101,.097],
      [.125,.009,0,.089,.085],[.157,.018,0,.076,.072],[x-.056,.027,0,.067,.061],
      [x-.034,.041,0,.067,.064],[x-.008,.052,0,.069,.065],[x+.022,.052,0,.065,.06],
      [x+.049,.046,0,.052,.047],[x+.069,.039,0,.031,.026],[x+.08,.033,0,.012,.013],
    ]
    const selected = tier === 2 ? [0,3,5,7,10,13] : tier ? [0,1,2,3,4,5,6,7,8,10,11,12,13] : rows.map((_,i) => i)
    s.loft(selected.map(i => rows[i]), (v,h,f,t) => {
      const throat = smooth(v.x,.105,.181), crown = smooth(v.x,x-.073,x-.016)
      const down = (1-smooth(h,-.87,-.12))*throat*(1-crown)
      v.y -= plum.throat*down
      const breast = plum.breast(v,h,f,t)
      const nape = plum.nape(local.set(v.x-.135,v.y-.017,v.z),h,f,smooth(v.x,.124,x))
      const cheek = plum.face(local.set(v.x-x,v.y-.043,v.z),h,f,t)
      return mix(mix(breast,nape,throat),cheek,crown)
    }, { rings: [16,10,4][tier], steps: 1, fixedUp: [0,1,0], sockets: [...wings,...legs].map(l => l.socket) })
    for (const w of wings) w.draw(s,tier)
    for (const l of legs) l.draw(s,tier)
  })
}

export function bird(plum: Plumage): BirdBuilder {
  return (ctx, root) => {
    // All holds and goals share this frame, one unit from bill to tail.
    const frame = joint(root,plum.name)
    frame.scale.setScalar(plum.length)
    const body = joint(frame,'Mantle and breast')
    const chest = joint(body,'Breastbone',.04,0)
    const nape = joint(chest,'Nape',.106,.017)
    const head = joint(nape,'Crown and cheeks',.096+plum.neck,.026)
    const back = strand(frame,body,[
      { bone: chest, at: V(.07,0), way: ahead, soft: .063 },
      { bone: nape, at: V(.155,.017), way: ahead, soft: .047 },
      { bone: head, at: V(.205+plum.neck,.043), way: ahead, soft: .04 },
    ])
    const neck = new Chain([chest,nape],head,[.34,.71],[.28,.72])
    const { jaw, beakTip, lids } = face(ctx,head,frame,plum)
    const wings = sides.map(side => wing(body,side,plum))
    const legs = sides.map(side => leg(ctx,body,side,plum))
    skin(ctx,body,plum,back,wings,legs)
    const steer = tail(ctx,body,plum)
    const perch = V(0,-gripDepth).multiplyScalar(plum.length)
    const offset = ctx.random()*2*Math.PI
    const wanted = new Quaternion(), angles = new Euler(), origin = V(0,0)
    return {
      span: plum.span, length: plum.length, beakTip, perch,
      pose(p,t) {
        const rest = 1 - p.level
        const breath = .015 * Math.sin(1.87*t+offset) * rest
        const ripple = Math.sin(2.37*t+offset)
        const pitch = upright*rest + breath
        body.rotation.z = pitch
        neck.spread(-.45*p.headYaw, .105*rest - .23*p.headPitch - breath)
        // The neck absorbs the shoulder's movement. A roll beyond a
        // normal bank takes the head with it, including a raven's full roll.
        const bank = -.48 * Math.sin(2*root.rotation.x)
        wanted.setFromEuler(angles.set(bank,-p.headYaw,-p.headPitch,'YZX'))
        wanted.premultiply(anglesToBody.copy(body.quaternion).invert())
        carryHead(neck,head,origin,wanted,1.62)
        jaw.rotation.z = -.48*p.beak
        const blink = Math.abs(Math.sin(.65*t + offset))
        lids.scale.y = .044 + .956*smooth(blink,.006,.065)
        for (const w of wings) w.move(p,ripple)
        steer(p, .022*Math.sin(1.87*(t-.14)+offset)*rest + .033*p.flap)
        for (const l of legs) l.move(p)
      },
    }
  }
}

const anglesToBody = new Quaternion()
