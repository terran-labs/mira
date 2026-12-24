import * as THREE from 'three/webgpu'
import { color, joint, mix, sides, smooth, type Coat, type Sculpt } from '../../worldFauna/sculpt'
import { black, brow, cream, face, ivory, legs, part, skeleton, velvet } from './shared'

export type ElkKind = 'bull' | 'cow' | 'calf'
export interface ElkLook {
  graze: number
  listen: number
  bugle: number
  lie: number
  chew: number
  yaw: number
  blink: number
}

export const elkScale = { bull:1, cow:.88, calf:.54 }
export const elkLegs = legs(
  {hipX:.481,hipY:1.155,upper:.394,lower:.445,cannon:.323,ankle:.079,footX:.509},
  {hipX:-.494,hipY:1.155,upper:.394,lower:.445,cannon:.323,ankle:.079,footX:-.548},
  .158,.178)

const { lerp } = THREE.MathUtils
const chocolate = color(0x503426), muzzle = color(0xb69a7d)

// Wapiti carry an undivided, sweeping beam. Each tine springs from it
// separately, the first two curving forward above the brow.
function antler(s: Sculpt, side: number, d: number) {
  const beam = [[-.066,.098,.078,.042],[-.086,.205,.155,.043],
    [-.157,.329,.294,.037],[-.304,.454,.423,.032],[-.531,.61,.494,.028],
    [-.704,.796,.476,.019],[-.821,.94,.395,.006]]
  function branch(rows: number[][], main = false) {
    s.tube(rows.map(([x,y,z,r]) => [x,y,z*side,r]),
      (p,h,f,t) => mix(velvet,cream,.22+.14*h+.57*t*t),
      d === 2 ? 4 : d ? 5 : main ? 8 : 6, d ? 1 : 2)
  }
  if (d === 2) {
    branch([beam[0],beam[3],beam[6]])
    branch([beam[1],[.184,.45,.195,.015]])
    branch([beam[3],[-.17,.91,.53,.014]])
    return
  }
  branch(beam,true)
  branch([beam[1],[.032,.233,.196,.026],[.164,.329,.195,.016],[.213,.445,.172,.006]])
  branch([beam[2],[-.041,.368,.311,.024],[.058,.482,.318,.016],[.101,.619,.287,.006]])
  branch([beam[3],[-.189,.586,.461,.026],[-.124,.761,.475,.017],[-.121,.918,.421,.006]])
  branch([beam[4],[-.439,.744,.536,.022],[-.408,.91,.528,.014],[-.427,1.02,.483,.006]])
  branch([beam[5],[-.654,.874,.492,.016],[-.649,1.067,.421,.006]])
}

export function elk(ctx: Coat, root: THREE.Group, kind: ElkKind) {
  const bull = kind === 'bull', calf = kind === 'calf'
  root.scale.setScalar(elkScale[kind])
  const fur = color(bull ? 0x98704b : calf ? 0xb37143 : 0x997555)
  const { rig, body, limb, settle } = skeleton(ctx,root,elkLegs,fur,false)
  const spots = calf ? Array.from({length:24},() => ctx.random()) : []
  part(ctx,body,'Wapiti coat',(s,d) => {
    const rows = [[-.816,.029,0,.055],[-.742,.024,0,.242,.185],
      [-.551,.005,0,.334,.257],[-.333,0,0,.301,.242],
      [-.133,-.027,0,.296,.238],[.088,-.031,0,.325,.244],
      [.312,-.017,0,.366,.259],[.473,.022,0,.352,.228],
      [.639,.018,0,.242,.191],[.716,.016,0,.104,.11]]
    s.loft(d === 2 ? [rows[0],rows[2],rows[4],rows[6],rows[8],rows[9]] : rows,
      (p,h,f,t) => {
        const mantle = mix(fur,brow,.62*smooth(h,.69,1)+.28*smooth(t,.64,.9))
        const belly = mix(mantle,cream,.45*smooth(-h,.72,.98))
        const rump = (1-smooth(p.x+.085*h,-.739,-.545))*smooth(h,-.84,.23)
        const coat = mix(belly,ivory,.92*rump)
        if (!calf || d === 2 || h < -.17 || h > .88 || t < .15 || t > .79) return coat
        const i = Math.round(t*27), j = Math.round(h*4)
        const spot = (i+j*2+(f<0 ? 1 : 0))%3 === 0 && spots[i] > .15
        return spot ? mix(coat,ivory,.81) : coat
      }, {rings:[calf ? 22 : 19,11,6][d],steps:d ? 1 : calf ? 3 : 2,coat:d ? 0 : .018})
    if (d < 2) s.tube([[-.714,.104,0,.033],[-.806,.068,0,.058],[-.842,-.071,0,.028]],cream,d ? 5 : 8,d ? 1 : 2)
  })
  const neck = joint(body,'Withers',.45,.077)
  part(ctx,neck,'Dark mane',(s,d) => {
    const width = bull ? 1 : calf ? .74 : .85
    const rows = [[-.14,0,0,.18,.177],[.03,.026,0,.248*width,.207*width],
      [.207,.014,0,.218*width,.18*width],[.438,-.029,0,.183*width,.155*width],
      [.631,-.016,0,.128,.12],[.764,0,0,.107,.108]]
    s.loft(d === 2 ? [rows[0],rows[2],rows[5]] : rows,
      (p,h,f,t) => mix(mix(bull ? chocolate : velvet,black,.48*h+.14*Math.cos(11*f)),fur,
        .58*(1-smooth(t,.05,.37))+.24*smooth(-h,.62,1)),
      {rings:[13,8,4][d],steps:d ? 1 : 2,coat:d ? 0 : bull ? .052 : .018})
  })

  const head = joint(body,'Poll')
  const size = calf ? 1.16 : 1
  head.scale.setScalar(size)
  const end = calf ? .298 : .354
  part(ctx,head,'Wapiti face',(s,d) => {
    const profile = [[-.156,.009,0,.045],[-.111,.004,0,.116,.112],
      [-.027,.002,0,.142,.139],[.066,-.006,0,.137,.126],
      [.146,-.055,0,.11,.093],[end*.69,-.108,0,.079,.082],
      [end*.93,-.135,0,.071,.077],[end,-.146,0,.046,.054]]
    s.loft(d === 2 ? [profile[0],profile[2],profile[4],profile[7]] : profile,
      (p,h,f,t) => {
        const bridge = mix(fur,chocolate,.36+.31*h+.28*t)
        const cheek = mix(bridge,cream,.58*smooth(-h,.54,.91))
        const eye = ((p.x-.084)/.084)**2+((p.y+.009)/.046)**2
        return mix(mix(cheek,muzzle,.47*smooth(t,.69,.94)),black,.74*(1-smooth(eye,.22,1.4)))
      },{rings:[15,9,4][d],steps:d ? 1 : 2,coat:d ? 0 : .008,grain:2})
    for (const side of sides) {
      if (bull) antler(s,side,d)
      if (!d) {
        s.tube([[.024,.025,side*.128,.004],[.075,.031,side*.124,.009],[.132,.007,side*.093,.004]],muzzle,6)
        s.tube([[.113,-.032,side*.104,.008],[.147,-.059,side*.091,.008],[.186,-.071,side*.082,.003]],brow,5)
      }
    }
  })
  const { eyes,nose } = face(ctx,head,.086,-.004,.119,calf ? .036 : .03,end,-.144,.069)
  const jaw = joint(head,'Chewing jaw',.054,-.098)
  part(ctx,jaw,'Chin',(s,d) => {
    s.loft([[-.024,-.003,0,.048,.074],[.071,-.043,0,.048,.069],
      [end-.095,-.099,0,.03,.064],[end-.048,-.089,0,.016,.041]],
      (p,h) => mix(muzzle,black,smooth(h,.23,.83)),{rings:d ? 6 : 9,steps:d ? 1 : 2})
  },false,1)
  const ears = sides.map(side => {
    const ear = joint(head,'Listening ear',-.081,.063,side*.084)
    part(ctx,ear,'Pale pinna',(s,d) => {
      const rows = [[0,0,0,.018,.02],[-.031,.067,side*.052,.034,.059],
        [-.052,.119,side*.124,.04,.073],[-.071,.162,side*.197,.027,.054],
        [-.071,.196,side*.248,.007,.013]]
      s.loft(d === 2 ? [rows[0],rows[2],rows[4]] : rows,
        (p,h,f,t) => mix(mix(fur,black,smooth(t,.53,.98)),cream,
          smooth(p.x+.077*t,-.002,.027)*(1-smooth(t,.66,.96))),
        {rings:[11,6,4][d],steps:d ? 1 : 2,axis:[0,1,0]})
    })
    return ear
  })
  const foldFront = [-.92,1.545,-1.42,0], foldHind = [1.06,-1.52,1.32,0]
  const forward = new THREE.Vector3(1,0,0), reach = new THREE.Vector3()
  return {
    rig, eyes, nose, ears, jaw,
    pose(p: ElkLook) {
      const dip = p.graze*(1-p.lie)
      body.position.copy(rig.trunk.position)
      body.position.y = lerp(body.position.y,.383,p.lie)
      body.quaternion.copy(rig.trunk.quaternion)
      for (let i = 0; i < 4; i++) limb(i,p.lie,i < 2 ? foldFront : foldHind,.052*p.lie)
      if (p.lie) settle()

      // Rotate the jaw separately. The caller can chew after bedding down
      // without pulling the nose, eyes or antlers along with the stroke.
      jaw.rotation.z = -.32*p.bugle-.072*p.chew
      jaw.position.z = .012*p.chew
      const turn = .62*p.yaw
      const length = lerp(.406-.091*p.listen+.237*p.bugle,.534,dip)
      const carry = .671+.173*p.listen+.074*p.bugle-.16*p.lie
      const grazeY = .046 + size*((end+.045)*Math.sin(1.04)+.144*Math.cos(1.04))
      head.position.set(.45+length*Math.cos(turn),lerp(carry,grazeY-1.155,dip),length*Math.sin(turn))
      head.rotation.set(0,-p.yaw,lerp(.06*p.listen+.53*p.bugle, -1.04,dip),'YZX')
      reach.subVectors(head.position,neck.position)
      neck.scale.x = reach.length()/.74
      neck.quaternion.setFromUnitVectors(forward,reach.normalize())
      eyes.scale.y = Math.max(.02,1-p.blink)
      for (let i = 0; i < ears.length; i++) {
        const side = sides[i]
        ears[i].rotation.set(-side*(.21*p.listen-.14*p.bugle),side*(.59*p.listen-.3*p.bugle)-.35*p.yaw,0)
      }
    },
  }
}
