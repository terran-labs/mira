import { Euler, Quaternion, Vector3, type Group } from 'three/webgpu'
import { carryHead, Chain } from '../../chain'
import { color, joint, mix, sides, smooth, type Coat } from '../../worldFauna/sculpt'
import { fixed, strand, type Hold } from '../../worldFauna/skin'
import { gripDepth, leg } from './legs'
import { part, type Plumage } from './plumage'
import { tail, wing } from './wings'
import type { BirdBuilder } from './types'

const upright = .695
const V = (x: number, y: number, z = 0) => new Vector3(x,y,z)
const ahead = V(1,0)
const black = color(0x100f16)

function face(ctx: Coat, head: Group, root: Group, plum: Plumage) {
  const bill = plum.tip ?? .158, base = bill - plum.bill, point = -.012 - plum.hook
  const [eyeX,eyeY,eyeZ] = plum.eye ?? [.023,.018,.058]
  const depth = plum.billDepth ?? 1
  const jaw = joint(head, 'Mandible', base, -.014*Math.min(1,depth))
  const beakTip = joint(head, 'Bill tip', bill, point)
  const lids = joint(head, 'Upper lids', eyeX, eyeY+.018)
  const bone = fixed(root,head)
  part(ctx, head, 'Upper bill', bone, (s,tier) => {
    const rows = [[base-.006,-.002,0,.026,.032],[base+.012,.001,0,.028,.034],
      [base+plum.bill*.45,.004,0,.024,.025],[bill-.017,.001,0,.019,.018],
      [bill-.005,point*.38,0,.013,.011],[bill,point,0,.001,.001]]
    for (const row of rows) {
      row[3] *= depth
      row[4] *= Math.min(1,depth)
    }
    s.loft(tier ? [rows[0],rows[2],rows[4],rows[5]] : rows,
      (_,top,_side,t) => mix(color(t < .33 ? plum.cere : 0x23232b),color(0xb2bfca),.15*Math.max(top,0)),
      { rings: tier ? 6 : 9, steps: 1 })
    if (tier) return
    for (const side of sides) {
      if (plum.beard) {
        // Short bristles follow the arch over the nostrils.
        for (let i = 0; i < 4; i++) {
          const y = .036-.006*i, z = side*(.005+.009*i)
          s.loft([[.047,y+.003,z,.009,.009],[.069,y,z,.006,.006],
            [.094-.004*i,y-.009,z*.88,.001,.001]],0x20222c,{ rings: 4, steps: 1 })
        }
      } else {
        s.oval([base+.016,.011*depth,side*.028*depth],[.005,.0025,.003],0x2d2022,.12,4)
      }
      if (plum.gape !== undefined) {
        // The cheek is convex. Follow it around to the cere so the middle
        // of the gold line cannot disappear into the face.
        s.tube([[eyeX,-.01,side*.054,.0006],[eyeX+.007,-.011,side*.052,.0012],
          [base,-.0115,side*.046,.0014],[base+.009,-.011,side*.036,.0015],
          [base+.014,-.01,side*.026*depth,.0014]],plum.gape,5,1)
      }
    }
  }, true, 2)
  part(ctx, jaw, 'Lower bill', fixed(root,jaw), (s,tier) => {
    const scale = Math.min(1,depth)
    s.loft([[0,0,0,.015*scale,.03*scale],[plum.bill*.46,-.005,0,.009*scale,.021*scale],
      [plum.bill-.013,-.005,0,.003,.006]],0x302c31,{ rings: tier ? 5 : 8, steps: 1 })
  }, true, 2)
  const eyes = joint(head, 'Orbits', eyeX, eyeY)
  part(ctx, eyes, 'Eyes', bone, (s,tier) => {
    for (const side of sides) {
      const z = side*eyeZ
      if (tier) {
        s.oval([0,0,z],[.016,.015,.01],black,0,4)
        continue
      }
      // The short upper margin ends above a round, inset iris. Both
      // corners stay level, with a small warm reflection under the rim.
      s.oval([0,0,z],[.014,.013,.008],plum.iris,0,8)
      s.oval([.002,0,side*(eyeZ+.005)],[.009,.009,.005],black,0,6)
      s.oval([.005,.004,side*(eyeZ+.009)],[.0021,.0021,.0015],0xfffaf0,0,4)
    }
  }, true, 2)
  // One lid joint covers the two globes together. The brow stays high
  // and the eye holds its shape even in the middle of a blink.
  part(ctx, lids, 'Orbital rim', fixed(root,lids), s => {
    for (const side of sides) {
      s.loft([[0,.002,side*(eyeZ-.006),.009,.002],[0,-.006,side*(eyeZ+.005),.017,.004],
        [0,-.019,side*(eyeZ+.011),.019,.004],[0,-.032,side*(eyeZ+.007),.016,.005],
        [0,-.038,side*(eyeZ-.002),.009,.002]],
      (v,h,f,t) => mix(plum.face(v,h,f,t),black,.2 + .42*t*t), { fixedUp: [1,0,0], rings: 6, steps: 1 })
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
      // The body ends at .1 across. The first flight section starts
      // outside that, and the hocks start below the back of the keel.
      // All copies of a sewn rim must get the same weights.
      if (Math.abs(p.z) > .104) wings[i].hold.weigh(p, amount, shares)
      else if (p.y < -.115 && (p.x < 0 || p.y < -.14)) legs[i].hold.weigh(p, amount, shares)
      else back.weigh(p, amount, shares)
    },
  }
  const x = .242 + plum.neck
  const local = V(0,0)
  part(ctx,body,'Flight plumage',hide,(s,tier) => {
    const rows = [
      [-.246,.018,0,.008,.021],[-.198,.006,0,.053,.063],[-.119,0,0,.088,.087],
      [-.058,-.004,0,.097,.096],[.005,-.004,0,.103,.1],[.071,0,0,.105,.099],
      [.125,.006,0,.099,.092],[.157,.016,0,.078,.077],[x-.056,.027,0,.067,.061],
      [x-.034,.041,0,.061,.061],[x-.008,.047,0,.059,.059],[x+.022,.049,0,.057,.056],
      [x+.049,.045,0,.051,.049],[x+.069,.039,0,.031,.026],[x+.08,.033,0,.012,.013],
    ]
    const selected = tier === 2 ? [0,3,5,7,10,13] : tier ? [0,1,2,3,4,5,6,7,8,10,11,12,13] : rows.map((_,i) => i)
    const profile = selected.map(i => rows[i])
    if (tier === 2) {
      // Keep the full reach of the bill in the last head section. At
      // distance a separate bill costs as much as an inner wing feather.
      profile[profile.length-1] = [x+(plum.tip ?? .158),.031-plum.hook,0,.004,.004]
    } else {
      // The far mantle has one section from rump to shoulder. Keep its
      // lower taper so the rim still turns outward when the wings close.
      profile[0] = [-.251,.03,0,.013,.025]
      profile.splice(1, 0, [-.233,.014,0,.027,.04],[-.218,.011,0,.041,.053])
      profile.splice(4, 0, [-.164,.003,0,.071,.077])
    }
    s.loft(profile, (v,h,f,t) => {
      if (tier === 2 && t === 1) return color(0x23232b)
      const throat = smooth(v.x,.105,.181), crown = smooth(v.x,x-.073,x-.016)
      const down = (1-smooth(h,-.87,-.12))*throat*(1-crown)
      v.y -= plum.throat*down
      if (!plum.hackles) {
        const neck = smooth(v.x,.116,.165) * (1 - smooth(v.x,x-.07,x-.026))
        v.y -= .014*h*neck
        v.z -= .009*f*neck
      }
      // Round the keel without moving the sockets or their seams.
      v.y -= .017*(1-smooth(h,-.82,-.16))*smooth(v.x,-.09,.08)*(1-smooth(v.x,.084,.168))
      // The scapular feathers overlap the folded secondaries. Give the
      // back a round continuation over their sockets, tapering to the tail.
      const mantle = smooth(-v.x,.06,.14) * (1-smooth(-v.x,.21,.246)) * smooth(h,-.04,.6)
      v.y += (.031 + .018*(1-h)) * mantle
      v.z += .023 * f * mantle
      const breast = plum.breast(v,h,f,t)
      const nape = plum.nape(local.set(v.x-.135,v.y-.017,v.z),h,f,smooth(v.x,.124,x))
      const cheek = plum.face(local.set(v.x-x,v.y-.043,v.z),h,f,t)
      return mix(mix(breast,nape,throat),cheek,crown)
    }, { rings: [20,10,4][tier], steps: 1, fixedUp: [0,1,0], sockets: [...wings,...legs].map(l => l.socket) })
    if (!tier) {
      // Long scapulars overlap the inner wing. The outer pair lie
      // lower on the folded secondaries, following the curve of the back.
      for (const side of sides) for (const i of [0,2]) {
        const z = side*(.052+.014*i)
        s.loft([[-.235+.021*i,.065-.013*i,.83*z,.002,.004],
          [-.181+.016*i,.095-.014*i,z,.01,.019],
          [-.107,.098-.014*i,z,.015,.021],
          [-.038,.078-.013*i,z,.016,.022],[.071,.06-.012*i,.8*z,.008,.013]],
        (p,h,f,t) => plum.breast(p,.74-.18*i,f,t).multiplyScalar(.89+.1*h+.1*t),
        { rings: 4, steps: 1, fixedUp: [0,1,0] })
      }
    }
    if (plum.hackles && !tier) {
      // The pointed gold hackles end at staggered heights over the mantle.
      for (let i = -4; i <= 4; i++) {
        const a = i*.33, h = Math.cos(a), f = Math.sin(a)
        const start = .095 + .022*Math.cos(i*4) + .024*Math.abs(f)
        s.loft([[start,.008+.102*h,.096*f,.001,.002],
          [.159,.021+.076*h,.074*f,.004,.014],
          [x-.025,.042+.061*h,.059*f,.002,.009]],
        (p,top,edge,u) => plum.nape(p,h,f,.28+.64*u).multiplyScalar(1-.27*Math.abs(edge)),
        { rings: 4, steps: 1, axis: [0,-f,h] })
      }
    }
    if (!plum.boots && !tier) {
      // A soft edge of flank plumage falls over the feathered thigh.
      for (const side of sides) {
        s.loft([[-.096,-.086,.06*side,.003,.004],[-.051,-.081,.071*side,.023,.016],
          [.011,-.074,.075*side,.036,.02],[.08,-.052,.059*side,.034,.019]],
        (v,h,f,t) => plum.breast(v,-.55+.19*h,side*.52,t).multiplyScalar(.79+.21*t),
        { rings: 7, steps: 1, fixedUp: [0,1,0] })
      }
    }
    if (plum.beard && !tier) {
      // Ragged throat feathers grow back from the chin. The unequal
      // points follow the neck and breast as the head turns above them.
      for (let i = -5; i <= 5; i++) {
        const side = i/5, z = .058*side
        const y = -.118 + .048*side*side + .012*Math.cos(3*i)
        const end = .129 + .012*Math.sin(4*i)
        s.loft([[end,y,z,.001,.002],[.166,y+.02,z,.009,.012],
          [x-.033,y+.061,.83*z,.007,.01]],
        (p,h,f,t) => plum.nape(p,h,f,t).multiplyScalar(.73+.43*t-.19*Math.abs(f)),
        { rings: 4, steps: 1 })
      }
    }
    for (const w of wings) w.draw(s,tier)
    for (const l of legs) l.draw(s,tier)
  })
}

export function bird(plum: Plumage): BirdBuilder {
  return (ctx, root) => {
    // All holds and goals share this frame, one unit from bill to tail.
    const offset = ctx.random()*2*Math.PI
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
    // A small bend at the breast acts over both links of the neck.
    const neckRise = .28*nape.position.x + head.position.x
    const { jaw, beakTip, lids } = face(ctx,head,frame,plum)
    const wings = sides.map(side => wing(body,side,plum))
    const legs = sides.map(side => leg(ctx,body,side,plum))
    skin(ctx,body,plum,back,wings,legs)
    for (const w of wings) w.tertials(ctx)
    const steer = tail(ctx,body,plum)
    const perch = V(0,-gripDepth).multiplyScalar(plum.length)
    const wanted = new Quaternion(), inverse = new Quaternion(), angles = new Euler(), origin = V(0,0)
    return {
      span: plum.span, length: plum.length, beakTip, perch,
      pose(p,t) {
        const rest = 1 - p.level
        const breath = .015 * Math.sin(1.87*t+offset) * rest
        const ripple = Math.sin(2.37*t+offset)
        // Landing arrives on one continuous flight blend. Let the feet and
        // chest lead it, hold the air in both wings, then close over the rump.
        const flare = smooth(rest,.05,.53) * (1-smooth(rest,.59,1)) * smooth(p.legs,0,.45)
        const pitch = upright*rest + breath + .49*flare
        // The breast rises against the downbeat. Counterbend the neck
        // to hold the eye steady without changing the flight path.
        const rise = -.016*(p.strokeSpeed ?? 0)*p.level*p.spread*(1-p.tuck)
        body.position.y = rise
        body.rotation.z = pitch
        neck.spread(-.45*p.headYaw, .105*rest - .23*p.headPitch - breath - rise/neckRise)
        // The neck absorbs the shoulder's movement. A roll beyond a
        // normal bank takes the head with it, including a raven's full roll.
        const roll = Math.atan2(Math.sin(root.rotation.x), Math.cos(root.rotation.x))
        const bank = -roll * (1 - smooth(Math.abs(roll), .67, 1.62))
        // Roll about the line of sight, so the bill stays on the subject.
        const tilt = (plum.cant ?? 0) * rest * Math.sin(p.headYaw)
        wanted.setFromEuler(angles.set(bank+tilt,-p.headYaw,-p.headPitch,'YZX'))
        wanted.premultiply(inverse.copy(body.quaternion).invert())
        carryHead(neck,head,origin,wanted,1.62)
        jaw.rotation.z = -.48*p.beak
        const blink = 1 - smooth(Math.abs(Math.sin(.65*t + offset + .13*ripple)),.006,.065)
        lids.scale.set(1,.14 + .86*blink,.86 + .14*blink)
        for (const w of wings) w.move(p,ripple,flare)
        steer(p, .022*Math.sin(1.87*(t-.14)+offset)*rest + .033*p.flap, flare)
        for (const l of legs) l.move(p)
      },
    }
  }
}
