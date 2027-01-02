import { Euler, Quaternion, Uint16BufferAttribute, Float32BufferAttribute, Vector3, type BufferGeometry, type Group, type Mesh } from 'three/webgpu'
import { drain, type SliceStep } from '../../../../core/sliced'
import { carryHead, Chain } from '../../chain'
import { color, joint, mix, Sculpt, sides, smooth, type Coat } from '../../worldFauna/sculpt'
import { fixed, grip, restOf, strand, type Hold, type Shares } from '../../worldFauna/skin'
import { gripDepth, leg } from './legs'
import { part, type Plumage, type Tier } from '../../tropicBirds/plumage'
import { tail, wing } from '../../tropicBirds/wings'
import type { BirdBuilder, BirdModel } from './types'

// Spine and breast, three neck links, skull, jaw, four bones in each wing
// and each leg, and a steering fan. Reserve the same palette at warmup.
export const RAPTOR_BONES = 24
const upright = .86
const V = (x: number, y: number, z = 0) => new Vector3(x,y,z)
const ahead = V(1,0)
const black = color(0x100f16)

function face(ctx: Coat, head: Group, root: Group, plum: Plumage) {
  const bill = plum.tip ?? .158, base = bill - plum.bill, point = -.012 - plum.hook
  const [eyeX,eyeY,eyeZ] = plum.eye ?? [.023,.018,.058]
  const depth = plum.billDepth ?? 1
  const jaw = joint(head, 'Mandible', base, -.014*Math.min(1,depth))
  const beakTip = joint(head, 'Bill tip', bill, point)
  const bone = fixed(root,head)
  part(ctx, head, 'Upper bill', bone, (s,tier) => {
    const rows = [[base-.006,-.002,0,.025,.032],[base+.012,.001,0,.026,.034],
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
      s.oval([base+.016,.011*depth,side*.028*depth],[.005,.0025,.003],0x2d2022,.12,4)
      if (plum.gape !== undefined) {
        // The cheek is convex. Follow it around to the cere so the middle
        // of the gold line cannot disappear into the face.
        s.tube([[eyeX,-.01,side*.054,.0006],[eyeX+.007,-.011,side*.052,.0012],
          [base,-.0115,side*.046,.0014],[base+.009,-.011,side*.036,.0015],
          [base+.014,-.01,side*.026*depth,.0014]],plum.gape,5,1)
      }
    }
  }, false, 2)
  part(ctx, jaw, 'Lower bill', fixed(root,jaw), (s,tier) => {
    const scale = Math.min(1,depth)
    s.loft([[0,0,0,.015*scale,.03*scale],[plum.bill*.46,-.005,0,.009*scale,.021*scale],
      [plum.bill-.013,-.005,0,.003,.006]],0x302c31,{ rings: tier ? 5 : 8, steps: 1 })
  }, false, 2)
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
      s.loft([[-.015,.016,z*.8,.002,.002],[.002,.016,z*.91,.003,.005],[.015,.015,z*.73,.001,.002]],
        plum.face(V(.026,.02,z),.6,side,.8), { rings: 5, steps: 1 })
      s.oval([0,0,z],[.014,.013,.008],plum.iris,0,8)
      s.oval([.002,0,side*(eyeZ+.005)],[.009,.009,.005],black,0,6)
      s.oval([.005,.004,side*(eyeZ+.009)],[.0021,.0021,.0015],0xfffaf0,0,4)
    }
  }, false, 2)
  return { jaw, beakTip }
}

function* partSteps(ctx: Coat, pivot: Group, name: string, hold: Hold,
  draw: (s: Sculpt, tier: Tier) => Generator<SliceStep, void>, glossy = false, levels = 3): Generator<SliceStep, void> {
  const { root, bones } = hold
  const frame = restOf(pivot, root)
  if (!ctx.batch) throw new Error('A bird needs the wildlife skin batch')
  const bend = { root, frame, bones, rests: bones.map(b => restOf(b, root)) }
  if (ctx.batch.worn) { ctx.batch.add(pivot, glossy, [], bend); return }
  const local = { ...ctx, batch: undefined, mobile: false }
  const built: (BufferGeometry | undefined)[] = [undefined, undefined, undefined]
  for (let t = 0; t < levels; t++) {
    const tier = t as Tier
    const s = new Sculpt(local, pivot, name, glossy)
    yield* draw(s, tier)
    yield
    const mesh = s.finish(true) as Mesh
    pivot.remove(mesh)
    const g = mesh.geometry
    const p = new Vector3(), shares: Shares = new Map()
    const slots: number[] = [], weights: number[] = []
    for (let i = 0; i < g.attributes.position.count; i++) {
      shares.clear()
      hold.weigh(p.fromBufferAttribute(g.attributes.position, i).applyMatrix4(frame), 1, shares)
      grip(shares, bones, slots, weights)
      if (i > 0 && i % 400 === 0) yield
    }
    g.setAttribute('skinIndex', new Uint16BufferAttribute(slots, 4))
    g.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4))
    built[t] = g
    yield
  }
  ctx.batch.add(pivot, glossy, built, bend)
}

/** A single loft from rump through breast and nape to crown. The first
 * ring of each limb is sewn to the body before the skin is weighted. */
function* skinSteps(ctx: Coat, body: Group, plum: Plumage, back: Hold,
  wings: ReturnType<typeof wing>[], legs: ReturnType<typeof leg>[]): Generator<SliceStep, void> {
  const { root } = back
  const bones = [...new Set([...back.bones, ...wings.flatMap(w => w.hold.bones), ...legs.flatMap(l => l.hold.bones)])]
  const hide: Hold = {
    root, bones,
    weigh(p, amount, shares) {
      const i = p.z < 0 ? 0 : 1
      // The body ends at .1 across. The first flight section starts
      // outside that. Include the front of each thigh in the leg so
      // the raised breast cannot pull its leading point out of the skin.
      // All copies of a sewn rim must get the same weights.
      if (Math.abs(p.z) > .104) {
        const arm = .76 + .24 * smooth(Math.abs(p.z), .115, .195)
        if (arm < 1) back.weigh(p, amount * (1-arm), shares)
        wings[i].hold.weigh(p, amount * arm, shares)
      } else if (p.y < -.115 && (p.x < .018 || p.y < -.14)) legs[i].hold.weigh(p, amount, shares)
      else back.weigh(p, amount, shares)
    },
  }
  const x = .242 + plum.neck
  const local = V(0,0)
  yield* partSteps(ctx,body,'Flight plumage',hide,function* (s,tier) {
    const rows = [
      [-.246,.018,0,.008,.021],[-.198,.006,0,.053,.063],[-.119,0,0,.088,.087],
      [-.058,-.004,0,.097,.096],[.005,-.004,0,.103,.1],[.071,0,0,.105,.099],
      [.125,.006,0,.099,.092],[.157,.016,0,.083,.077],[x-.056,.027,0,.064,.061],
      [x-.034,.038,0,.063,.061],[x-.008,.047,0,.059,.059],[x+.022,.049,0,.057,.056],
      [x+.049,.045,0,.051,.049],[x+.069,.039,0,.031,.026],[x+.08,.033,0,.012,.013],
    ]
    const selected = tier === 2 ? [0,2,3,5,7,9,11,12,13] : tier ? [0,1,2,3,4,5,6,7,8,10,11,12,13] : rows.map((_,i) => i)
    const profile = selected.map(i => rows[i])
    if (tier === 2) {
      // Keep the full reach of the bill in the last head section. At
      // distance a separate bill costs as much as an inner wing feather.
      profile[profile.length-1] = [x+(plum.tip ?? .158),.031-plum.hook,0,.004,.004]
    } else {
      // A gradual taper keeps the mantle round over the closing wing.
      profile[0] = [-.251,.03,0,.013,.025]
      profile.splice(1, 0, [-.233,.014,0,.027,.04],[-.218,.011,0,.041,.053])
      profile.splice(4, 0, [-.164,.003,0,.071,.077])
      if (!tier) {
        profile.splice(9,0,[.10,.002,0,.103,.096])
        profile.splice(11,0,[.141,.011,0,.089,.086])
        profile.splice(13,0,[.172,.021,0,.074,.067])
        profile.splice(15,0,[x-.045,.033,0,.064,.061])
        profile.splice(18,0,[x+.007,.048,0,.059,.058])
      }
    }
    s.loft(profile, (v,h,f,t) => {
      if (tier === 2 && t === 1) return color(0x23232b)
      const throat = smooth(v.x,.105,.181), crown = smooth(v.x,x-.073,x-.016)
      const down = (1-smooth(h,-.87,-.12))*smooth(v.x,.082,.145)*(1-smooth(v.x,.152,.224))
      v.y -= .65*plum.throat*down
      // Round the keel without moving the sockets or their seams.
      v.y -= .013*(1-smooth(h,-.82,-.16))*smooth(v.x,-.09,.067)*(1-smooth(v.x,.067,.155))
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
    if (!tier) yield
    if (!tier) {
      // Long scapulars overlap the inner wing. The outer pair lie
      // lower on the folded secondaries, following the curve of the back.
      for (const side of sides) for (const i of [0,2]) {
        const z = side*(.052+.015*i)
        s.loft([[-.226+.017*i,.036-.008*i,.82*z,.002,.004],
          [-.205+.016*i,.069-.012*i,.94*z,.009,.014],
          [-.181+.016*i,.088-.013*i,z,.014,.019],
          [-.15+.009*i,.096-.015*i,z,.016,.02],
          [-.107,.098-.016*i,z,.017,.021],
          [-.038,.078-.013*i,z,.016,.022],[.071,.06-.012*i,.8*z,.008,.013]],
        (p,h,f,t) => plum.breast(p,.74-.18*i,f,t).multiplyScalar(.86+.08*h+.075*t),
        { rings: 4, steps: 1, fixedUp: [0,1,0] })
      }
      yield
    }
    if (plum.hackles && !tier) {
      // The pointed gold hackles end at staggered heights over the mantle.
      for (let i = -4; i <= 4; i++) {
        const a = i*.33, h = Math.cos(a), f = Math.sin(a)
        const start = .106 + .013*Math.cos(i*4) + .026*Math.abs(f)
        s.loft([[start,.004+.097*h,.094*f,.001,.002],
          [.159,.021+.076*h,.074*f,.004,.014],
          [x-.025,.042+.061*h,.059*f,.002,.009]],
        (p,top,edge,u) => plum.nape(p,h,f,.28+.64*u).multiplyScalar(1-.27*Math.abs(edge)),
        { rings: 4, steps: 1, axis: [0,-f,h] })
      }
      yield
    }
    for (const w of wings) { w.draw(s,tier); if (!tier) yield }
    for (const l of legs) { l.draw(s,tier); if (!tier) yield }
  })
}

function* raptorSteps(plum: Plumage, ctx: Coat, root: Group): Generator<SliceStep, BirdModel> {
  // All holds and goals share this frame, one unit from bill to tail.
  const offset = ctx.random()*2*Math.PI
  const frame = joint(root,plum.name)
  frame.scale.setScalar(plum.length)
  const body = joint(frame,'Mantle and breast')
  const chest = joint(body,'Breastbone',.04,0)
  const base = joint(chest,'Lower neck',.065,.007)
  const nape = joint(base,'Nape',.052,.012)
  const atlas = joint(nape,'Upper neck',.045,.014)
  const head = joint(atlas,'Crown and cheeks',.04+plum.neck,.01)
  const back = strand(frame,body,[
    { bone: chest, at: V(.054,0), way: ahead, soft: .05 },
    { bone: base, at: V(.103,.007), way: ahead, soft: .04 },
    { bone: nape, at: V(.147,.019), way: ahead, soft: .034 },
    { bone: atlas, at: V(.18,.033), way: ahead, soft: .026 },
    { bone: head, at: V(.21+plum.neck,.043), way: ahead, soft: .027 },
  ])
  const neck = new Chain([chest,base,nape,atlas],head,[.25,.5,.65,.75],[.10,.18,.29,.43])
  const neckRise = .10*base.position.x + .28*nape.position.x + .57*atlas.position.x + head.position.x
  const { jaw, beakTip } = face(ctx,head,frame,plum)
  yield
  const wings = sides.map(side => wing(body,side,plum,true))
  const legs = sides.map(side => leg(ctx,body,side,plum))
  yield
  yield* skinSteps(ctx,body,plum,back,wings,legs)
  const steer = tail(ctx,body,plum)
  yield
  const perch = V(0,-gripDepth).multiplyScalar(plum.length)
  const wanted = new Quaternion(), inverse = new Quaternion(), angles = new Euler(), origin = V(0,0)
  return {
    span: plum.span, length: plum.length, beakTip, perch,
    pose(p,t) {
      const rest = 1 - p.level
      const breath = .015 * Math.sin(1.87*t+offset) * rest
      const ripple = Math.sin(2.37*t+offset)
      const pitch = upright*rest + breath
      // The breast rises against the downbeat. Counterbend the neck
      // to hold the eye steady without changing the flight path.
      const rise = -.016*(p.strokeSpeed ?? 0)*p.level*p.spread*(1-p.tuck)
      body.position.y = rise - .17*.28*(p.crouch ?? 0)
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
      for (const w of wings) w.move(p,ripple,0)
      const follow = .022*Math.sin(1.87*(t-.14)+offset)*rest + .033*p.flap
      steer(p, follow - rest*(.26 + .066*smooth(1-p.spread,.72,1)), 0, -p.tailTwist)
      for (const l of legs) l.move(p)
    },
  }
}

export function raptor(plum: Plumage): BirdBuilder {
  const builder: BirdBuilder = (ctx, root) => drain(raptorSteps(plum, ctx, root))
  builder.steps = (ctx, root) => raptorSteps(plum, ctx, root)
  return builder
}
