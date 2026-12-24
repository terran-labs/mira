import * as THREE from 'three/webgpu'
import { Sculpt, color, joint, mix, sides, type Coat, type Paint } from '../../worldFauna/sculpt'
import type { LegSpec } from '../../plan'
import type { CreatureRig } from '../../rig'
import type { EmberlingBuilder } from './types'

const { lerp } = THREE.MathUtils
const charcoal = color(0x28242e), iris = color(0x494553), smoke = color(0x514c50)
const rose = color(0xe0409a), coal = color(0x19171e), flame = color(0xff7a2a), honey = color(0xffb347)
const plumage: Paint = (_, h, flank, t) =>
  mix(mix(charcoal, iris, h), smoke, -h * .8 + .13 * Math.cos(12 * flank + 19 * t))

// Sculpt's automatic width cutoffs would drop narrow feather fans and retain
// every toe in the middle mesh. Give each bone three deliberate profiles.
// The staging group never enters the scene. Only the batch owns the geometry.
export function sculptPart(ctx: Coat, parent: THREE.Group, name: string,
  sculpt: (s: Sculpt, level: number) => void, gloss = false, last = 2) {
  const batch = ctx.batch
  if (!batch) {
    const s = new Sculpt(ctx, parent, name, gloss)
    sculpt(s, 0)
    return s.finish(true)
  }
  const anchor = joint(parent, name)
  const staging = new THREE.Group()
  const single = { ...ctx, batch: undefined, mobile: false }
  const levels = [0, 1, 2].map(level => {
    if (level > last) return
    const s = new Sculpt(single, staging, name, gloss)
    sculpt(s, level)
    return (s.finish(true) as THREE.Mesh).geometry as THREE.BufferGeometry
  })
  batch.add(anchor, gloss, levels)
  return anchor
}

function leg(ctx: Coat, root: THREE.Group, spec: LegSpec) {
  const { upper: u, lower: l, cannon: c } = spec
  const upper = joint(root, 'Haunch'), lower = joint(root, 'Shin')
  const cannon = joint(root, 'Metatarsus'), foot = joint(root, 'Foot')
  const scales: Paint = (_, h, f, t) => h > .95 && Math.abs(f) < .2 && t > .2 && t < .9
    ? flame : mix(iris, charcoal, .35 + .3 * Math.cos(40 * t))
  sculptPart(ctx, upper, 'Feather trousers', (s, d) => {
    s.loft(d === 2 ? [[0,.036,0,.035],[0,-.046,0,.059],[0,-u-.013,0,.022]] : [
      [0,.046,0,.017],[0,.005,0,.064,.044],[-.006,-.059,0,.063,.042],
      [0,-u+.007,0,.039,.028],[0,-u-.022,0,.016]],
    plumage, { rings: [8,6,4][d], steps: d ? 1 : 2, coat: d ? 0 : .009, direction: 1 })
  })
  sculptPart(ctx, lower, 'Tibia', (s, d) => {
    s.tube(d === 2 ? [[0,.01,0,.023],[0,-l*.5,0,.019],[0,-l-.01,0,.014]] :
      [[0,.019,0,.019],[0,-.038,0,.025],[-.003,-l*.74,0,.012],[0,-l-.012,0,.015]],
    scales, [7,5,3][d], d ? 1 : 2)
  })
  sculptPart(ctx, cannon, 'Hock scales', (s, d) => {
    s.tube(d === 2 ? [[0,.013,0,.014],[0,-c*.5,0,.012],[0,-c-.01,0,.012]] :
      [[0,.012,0,.012],[0,-.009,0,.015],[0,-c*.66,0,.01],[0,-c-.012,0,.014]],
    scales, [7,5,3][d], d ? 1 : 2)
  })
  sculptPart(ctx, foot, 'Splayed toes', (s, d) => {
    s.loft([[-.026,.013,0,.008],[.009,.021,0,.019,.025],[d ? .079 : .041,.011,0,.009,.018]],
      iris, { rings: [9,6,3][d], steps: d ? 1 : 2 })
    if (d) return
    for (const i of [-1,0,1]) {
      const x = .094 - .02 * Math.abs(i), z = i * .039
      s.loft([[.012,.022,i*.013,.012],[.043,.013,z*.62,.012],[x-.009,.009,z,.009],[x,.008,z,.004]],
        (_p,h,_f,t) => mix(charcoal, smoke, t + h*.17), { rings: 6, steps: 1 })
    }
    s.tube([[-.006,.018,0,.011],[-.032,.009,0,.009],[-.046,.007,0,.004]], smoke)
  })
  return { upper, lower, cannon, foot }
}

export const emberling: EmberlingBuilder = (ctx, root, legs, hipHeight, variant) => {
  const trunk = joint(root, 'Emberling trunk', 0, hipHeight)
  const torso = joint(trunk, 'Torso', 0, -hipHeight)
  const rig: CreatureRig = { root, trunk, legs: legs.map(spec => leg(ctx, root, spec)), fold: [.8,.67] }
  const breast = joint(torso, 'Breast', 0, .39)
  sculptPart(ctx, breast, 'Mantle and bib', (s,d) => {
    const profile = [[-.159,.02,0,.026],[-.109,.013,0,.076,.061],[-.02,0,0,.095,.08],
      [.078,-.004,0,.098,.083],[.145,.018,0,.065,.061],[.167,.029,0,.021]]
    s.loft(d === 2 ? profile.filter((_,i) => i !== 1) : profile, plumage,
      { rings:[13,9,4][d], steps:d ? 1 : 2, coat:d ? 0 : .009 })
    if (!d) for (const side of sides) for (let i = 0; i < 3; i++) {
      const y = .068 - .022*i, z = side*(.051 + .01*i)
      s.loft([[-.139,y-.028,z*.68,.002],[-.085,y,z,.011,.007],[.014,y+.001,z,.016,.008],
        [.05,y,z*.73,.005]], plumage, { rings: 5, steps: 1 })
    }
  })

  const tail: THREE.Group[] = []
  for (let i = 0; i < 4; i++) {
    const pivot = joint(tail[i-1] ?? torso, 'Tail ' + (i+1), -.13, i ? 0 : .41)
    tail.push(pivot)
    sculptPart(ctx,pivot,i === 3 ? 'Tail fan' : 'Tail coverts',(s,d) => {
      if (i < 3) {
        const r = .043 - .009*i
        s.tube(d === 2 ? [[.012,0,0,r],[-.144,0,0,r-.009]] :
          [[.014,0,0,r],[0,0,0,r+.002],[-.094,0,0,r-.006],[-.144,0,0,r-.01]],
        plumage, [9,6,4][d], d ? 1 : 2)
        return
      }
      const tip = variant === 1 ? rose : flame
      if (d) {
        s.loft([[.018,0,0,.014,.016],[-.058,.002,0,.015,.046],[-.086,.004,0,.015,.061],[-.131,.01,0,.006,.037]],
          (_,h,f,t) => t > .6 ? tip : iris, { rings:d === 2 ? 4 : 8, steps:1 })
        return
      }
      for (let j = -3; j <= 3; j++) {
        const x = -.135 + .004*j*j, z = .019*j
        s.loft([[.02,0,0,.005,.008],[-.04,.002,z*.48,.009,.019],[x+.023,.007,z,.006,.016],
          [x,.013,z*1.04,.002,.004]], (_,h,f,t) => t > .65 ? mix(tip, variant === 1 ? rose : honey, .55*t)
            : mix(charcoal, iris, 1-Math.abs(f)), {rings:5,steps:1})
      }
    })
  }

  const arms = sides.map(side => {
    const arm = joint(torso, 'Wrist', .09,.39,side*.05)
    sculptPart(ctx,arm,'Folded primaries',(s,d) => {
      const base = [[.018,.019,0,.021],[-.058,0,side*.036,.046,.022],[-.17,-.028,side*.034,.014]]
      s.loft(base, (_,h,f,t) => d && t === 1 && h > .1 ? flame : plumage(_,h,f,t),
        {rings:[8,7,4][d],steps:d ? 1 : 2})
      if (!d) for (let i = 0; i < 4; i++) {
        const y = .024 - i*.018, z = side*(.05 - .002*i)
        s.loft([[-.017,.003,z*.75,.012,.006],[-.072,y,z,.018,.01],
          [-.148+.012*i,y-.024,z,.014,.007],[-.192+.014*i,y-.033,z*.92,.003]],
        (p,h,f,t) => t > .8 ? flame : plumage(p,h,f,t), {rings:5,steps:1})
      }
    })
    return arm
  })

  // Two independent neck links carry the head without feeding neck rotation
  // into the gaze. Aim local +X along each chord and stretch only that axis.
  const neck = [0,1].map(i => {
    const link = joint(torso,'Neck ' + (i+1))
    sculptPart(ctx,link,'Hackles',(s,d) => {
      const main = [[-.013,0,0,.042],[.113,0,0,.043]]
      if (d < 2) main.splice(1,0,[.05,i ? -.01 : .009,0,.046,.043])
      s.loft(main,(p,h,f,t) => i && h < -.72 && t >= .42 && t < .8 ? rose : plumage(p,h,f,t),
        {rings:[11,7,4][d],steps:d ? 1 : 3})
    })
    return link
  })
  const head = joint(torso,'Skull')
  const eyes = joint(head,'Eyes',.021,.009)
  const jaw = joint(head,'Chirp',.033,-.023)
  const nose = joint(head,'Snout',.095,-.014)
  const crest = joint(head,'Crest',-.004,.046)
  sculptPart(ctx,head,'Cheeks and bill',(s,d) => {
    const skull = [[-.068,.006,0,.012],[-.046,.006,0,.047,.05],[-.002,0,0,.061,.063],
      [.035,-.002,0,.05,.053],[.056,-.009,0,.029,.032],[.086,-.012,0,.016,.022],[.095,-.014,0,.006,.011]]
    s.loft(d === 2 ? [skull[0],skull[2],skull[3],skull[4],skull[6]] : skull,
      (p,h,f,t) => p.x > .053 ? mix(smoke,coal,-h) : mix(plumage(p,h,f,t),smoke,-h),
      {rings:[15,9,4][d],steps:d ? 1 : 2})
    if (!d) for (const side of sides) {
      s.oval([.073,-.002,side*.019],[.006,.003,.002],coal,.1,6)
      s.tube([[-.048,-.004,side*.044,.005],[-.02,-.016,side*.057,.008],
        [.012,-.022,side*.055,.004]], smoke,6)
    }
  })
  sculptPart(ctx,eyes,'Bright eyes',(s,d) => {
    for (const side of sides) {
      const z = side*.053
      if (!d) s.oval([0,0,z],[.026,.026,.012],rose,0,7)
      s.oval([.001,0,z*1.076],[.023,.023,.014],0x100f15,0,d ? 6 : 11)
      if (!d) {
        s.oval([.004,.002,z*1.19],[.016,.017,.009],0x08070a,0,9)
        s.oval([.012,.011,z*1.297],[.005,.005,.004],0xfffaff,0,6)
        s.oval([-.006,-.009,z*1.32],[.002,.002,.002],0xc4bfc8,0,5)
      }
    }
  },true,1)
  sculptPart(ctx,jaw,'Lower bill',(s,d) => {
    s.loft([[0,0,0,.011,.024],[.033,-.006,0,.011,.026],[.059,.003,0,.005,.013]],
      charcoal, {rings:d ? 6 : 10,steps:d ? 1 : 2})
  },false,1)
  sculptPart(ctx,crest,'Crown feathers',(s,d) => {
    const n = d ? 0 : 2
    for (let i = -n; i <= n; i++) {
      const x = -.099 + .009*i*i - .003*variant, z = .021*i
      const rows = [[.016,0,z*.34,.009,.013],[-.052,.016,z*.83,.013,d ? .038 : .016],
        [x,.025-.006*Math.abs(i),z,.004,d ? .014 : .006]]
      if (!d) rows.splice(2,0,[x+.016,.021,z,.011,.014])
      s.loft(rows,(p,h,f,t) => (variant === 2 && d !== 2) || t > .59 ? mix(flame,honey,t*t) : plumage(p,h,f,t),
        {rings:d ? 4 : 5,steps:1})
    }
  })
  const a = new THREE.Vector3(.12,.44,0), b = new THREE.Vector3(), delta = new THREE.Vector3()
  const forward = new THREE.Vector3(1,0,0)
  const wrapAngles = [.64,2.21,3.13,3.49]
  return {
    rig, nose, eyes, length: 1.035,
    pose(p,t) {
      const { curl, dip, fluff } = p
      const puff = 1 + .1*fluff
      breast.scale.set(1,1 + .06*fluff + .009*Math.sin(t*4 + variant),puff)
      for (const leg of rig.legs) leg.upper.scale.set(puff,1,puff)
      for (let i = 0; i < tail.length; i++) {
        const factor = (i ? .6 : 1)*(1-.32*p.pace)
        tail[i].rotation.set(0,lerp(p.tailYaw*factor,wrapAngles[i]-(wrapAngles[i-1] ?? 0),p.tailWrap),
          -lerp(p.tailPitch*factor,i ? 0 : .08,p.tailWrap),'YZX')
      }
      for (let i = 0; i < arms.length; i++) {
        const open = (p.arms + .18*p.armFlap)*(1-curl)
        arms[i].rotation.set(sides[i]*open*.45,sides[i]*open*1.22,.34*open)
      }
      const pitch = lerp(p.headPitch,1.14,dip)*(1-curl)
      head.rotation.set(p.tilt*(1-curl),-lerp(p.headYaw,2.36,curl),-pitch,'YZX')
      head.position.set(lerp(lerp(.293-.066*p.neck+.029*p.pace,.32,dip)+p.thrust,.116,curl),
        lerp(lerp(.445+.184*p.neck-.023*p.pace,.095,dip),.423,curl),.106*curl)
      b.set(lerp(.165+.043*dip,.132,curl),
        lerp(lerp(.448+.096*p.neck,.258,dip),.431,curl),.048*curl)
      for (let i = 0; i < 2; i++) {
        const link = neck[i]
        link.position.copy(i ? b : a)
        delta.subVectors(i ? head.position : b,link.position)
        link.scale.set(Math.max(.01,delta.length()*10),puff,puff)
        link.quaternion.setFromUnitVectors(forward,delta.normalize())
      }
      crest.rotation.set(variant === 4 ? .29 : 0,0,-(.075 + .99*p.crest)*(1-curl))
      jaw.rotation.z = -.48*p.jaw
      const blink = THREE.MathUtils.smoothstep(Math.sin(2.31*t+variant),.988,1)
      eyes.scale.y = Math.max(.018,1-Math.max(blink,p.sleep))
    },
  }
}
