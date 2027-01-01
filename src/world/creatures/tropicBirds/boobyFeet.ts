import { Euler, Quaternion, Vector3, type Group } from 'three/webgpu'
import { solveLimb } from '../rig'
import { part } from './plumage'
import { color, joint, mix, smooth, type Coat } from '../worldFauna/sculpt'
import { fixed, strand } from '../worldFauna/skin'
import { sections } from './sections'

const blue = color(0x13c6e7), light = color(0x67e6ef), deep = color(0x0877b3)
const V = (x: number, y: number, z = 0) => new Vector3(x,y,z)
const pulse = (t: number, a: number, b: number, c: number, d: number) =>
  smooth(t,a,b)*(1-smooth(t,c,d))

/** The partner watches the first display and answers after a quiet beat.
 * Times are local to the pair, in seconds since the first bird began. */
export const answerDelay = 10.4
export const displayLength = 9

export interface DisplayState {
  balance: number
  left: number
  right: number
  parade: number
  point: number
  wings: number
}

export function display(t: number, out?: DisplayState): DisplayState {
  // The breast must arrive over the other foot before a toe leaves the ground.
  const shift = (s: number) => pulse(s,0,.64,2.35,2.73)
  const lift = (s: number) => pulse(s,.68,1.37,1.69,2.31)
  const point = pulse(t,5.47,6.73,7.78,displayLength)
  const dst = out ?? { balance: 0, left: 0, right: 0, parade: 0, point: 0, wings: 0 }
  dst.balance = shift(t) - shift(t-2.74)
  dst.left = lift(t)
  dst.right = lift(t-2.74)
  dst.parade = pulse(t,.02,.91,5.12,6.36)
  dst.point = point
  dst.wings = pulse(t,5.18,6.44,7.95,displayLength)
  return dst
}

// The foot travels back at strideLength * walk body lengths per cycle during
// stance. Scale the root's travel by the same walk strength or the toes slide.
export const strideLength = .26
const stance = .087
export const weightShift = stance

export function boobyFoot(ctx: Coat, body: Group, side: number) {
  const root = body.parent!, z = side*stance
  const upper = joint(body,'Thigh',-.029,-.066,.058*side)
  const lower = joint(upper,'Hock')
  const foot = joint(lower,'Heel')
  const limb = { upper, lower, foot }
  const spec = { upper: .129, lower: .122, fore: true }
  const goal = { at: V(-.014,.014,z), turn: new Quaternion(), pole: V(-1,0) }
  const angles = new Euler()
  solveLimb(limb,root,spec,goal)
  const web = joint(foot,'Web',.013,-.005)
  const ankle = strand(root,upper,[{ bone: lower, at: V(-.03,.105,z), way: V(0,-1), soft: .028 }])
  part(ctx,upper,'Leg feathers',ankle,(s,tier) => {
    s.loft(sections(tier,[[0,0,0,.052,.04],[0,-.032,0,.047,.036],
      [0,-.061,0,.036,.03],[0,-.084,0,.028,.023],[0,-.108,0,.019,.017],
      [0,-.121,0,.0155,.015],[0,-.131,0,.011,.011]],[2,4],[]),
    (_,top,f,u) => mix(mix(color(0xfff9eb),color(0xc5d8df),.31+.4*u-.25*top),blue,smooth(u,.72,.99)),
    { rings: [ctx.mobile ? 7 : 10,4,3][tier], steps: tier || ctx.mobile ? 1 : 2 })
  })
  part(ctx,lower,'Blue shank',fixed(root,lower),(s,tier) => {
    s.loft(sections(tier,[[0,.008,0,.016,.015],[0,-.018,0,.015,.014],
      [0,-.069,0,.012,.012],[0,-.107,0,.014,.015],[0,-spec.lower,0,.017,.019]],[2],[]),
    (_,h,f,u) => mix(deep,blue,.45+.37*u+.16*h),
    { rings: [ctx.mobile ? 6 : 10,4,3][tier], steps: 1 })
  })
  part(ctx,foot,'Heel and hind toe',fixed(root,foot),(s,tier) => {
    s.loft(sections(tier,[[-.04,-.01,-side*.033,.002,.003],[-.021,-.006,-side*.014,.008,.013],
      [0,.002,0,.016,.02],[.024,-.005,0,.008,.029]],[2],[]),blue,
    { rings: [ctx.mobile ? 5 : 8,3,3][tier], steps: 1, fixedUp: [0,1,0] })
  })
  // Each membrane ends in a shallow crescent between two raised rays.
  const toes = [[.111,-.086],[.162,-.011],[.14,.079]]
  const skin = strand(root,foot,[{ bone: web, at: V(.004,.008,z), way: V(1,0), soft: .024 }])
  part(ctx,web,'Swimming webs',skin,(s,tier) => {
    if (tier === 2) {
      // Keep the outer toe tips on the same ray as the raised web.
      s.loft([[0,0,0,.006,.017],[.169,-.005,0,.003,.095]],(p,h,f,t) => {
        p.x -= t*(side*f < 0 ? .051 : .022)*Math.abs(f)
        return blue
      },{ rings: 3, steps: 1, fixedUp: [0,1,0] })
      return
    }
    for (let i=0;i<2;i++) {
      const a=toes[i], b=toes[i+1]
      const mid=(a[1]+b[1])*side*.5, half=(b[1]-a[1])*.5
      s.loft(sections(tier,[[0,0,.2*mid,.006,.35*half],[.041,-.002,.5*mid,.005,.64*half],
        [.09,-.004,.8*mid,.004,.87*half],[.132,-.005,mid,.002,half]],[2],[1]),
      (v,h,f,u) => {
        const k = .5+.5*side*f
        v.x += u*u*(a[0]*(1-k)+b[0]*k-.132-.021*(1-f*f))
        return mix(deep,light,.49+.25*h+.21*u-.14*f*f)
      },{ rings: tier ? 4 : ctx.mobile ? 6 : 10, steps: 1, fixedUp: [0,1,0] })
    }
    // With four sides the left and right toe tips coincide in the bind
    // pose. Five keep the two webs distinct as the first step begins.
    for (const [x,w] of toes) {
      s.loft(sections(tier,[[0,.001,.18*w*side,.007,.008],[.43*x,0,.58*w*side,.006,.007],
        [.84*x,-.002,.92*w*side,.005,.006],[x,-.004,w*side,.004,.004],
        [x+.007,-.006,w*side,.001,.001]],[],[]),
      (_,h,f,u) => mix(blue,u===1?deep:light,u===1?.76:.42+.31*h),
      { rings: tier ? 3 : ctx.mobile ? 5 : 7, steps: 1, fixedUp: [0,1,0] })
    }
  })

  return (raised: number, stride: number, walk: number) => {
    const phase = stride/(2*Math.PI) + (side>0 ? .5 : 0)
    const cycle = phase-Math.floor(phase)
    const swing = Math.sin(Math.PI*smooth(cycle,.6,1))**2*walk
    const step = strideLength*(.3-cycle+smooth(cycle,.6,1))*walk
    goal.at.set(-.014+step+.053*raised,.014+.142*raised+.061*swing,z+side*.034*raised)
    // Keep the web flat until the heel clears the rock, and spread it
    // again before contact. The lifted foot tips outward to show the sole.
    const tip = smooth(raised,.09,.7)
    goal.turn.setFromEuler(angles.set(side*.36*tip,-side*(.135+.31*tip),-.32*tip-.16*swing,'YZX'))
    goal.pole.set(-1,0,side*.12)
    solveLimb(limb,root,spec,goal)
    web.scale.z = 1-.36*smooth(raised,.27,.94)-.17*swing
    web.rotation.z = -.11*tip
  }
}
