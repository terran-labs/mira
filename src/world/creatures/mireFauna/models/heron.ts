import { MathUtils, Vector3, type Group } from 'three/webgpu'
import { Sculpt, joint, color, mix, sides, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'
import type { HeronModel } from './types'

const slate = color(0x6d899f), silver = color(0xc1d1d8), ink = color(0x203649)
const snow = color(0xfff6dc), tan = color(0xbe926a), gold = color(0xecac3e), reed = color(0x6c6948)
const unit = (v = 0) => MathUtils.clamp(v,0,1)
const plumage = {rings:12,steps:3,grain:.27}
const hackle: Paint = (p,top,side) => {
  const line = smooth(top,.36,.89)*smooth(Math.cos(13*side),.32,.91)
  return mix(mix(tan,snow,smooth(top,-.6,.44)),ink,line*(.51+.35*Math.cos(83*p.y)))
}

export function greatBlueHeron(ctx: Coat,root: Group): HeronModel {
  const body = joint(root,'body')
  const lower = joint(body,'neck',.176,.038)
  const upper = joint(lower,'throat',0,.234)
  const head = joint(upper,'head',0,.213)
  const beakTip = joint(head,'beakTip',.245,.007)
  const jaw = joint(head,'jaw',.038,.006)
  const tail = joint(body,'tail',-.207,.018)
  const coat = new Sculpt(ctx,body,'Blue mantle')
  coat.loft([[-.268,0,0,.024,.04],[-.195,.002,0,.085,.088],[-.044,0,0,.132,.13],
    [.104,0,0,.134,.124],[.181,.012,0,.095,.086],[.229,.031,0,.033,.039]],
  (_p,top,side) => mix(mix(silver,slate,smooth(top,-.76,.54)),ink,.35*side*side),plumage)
  for (const s of sides) {
    for (let i=0;i<4;i++) {
      coat.tube([[.198,.032,s*.023*i,.008],[.217,-.042,s*.026*i,.009],
        [.168-.009*i,-.153+i*.011,s*.028*i,.001]],i === 2 ? slate : snow,6)
    }
  }
  coat.finish()
  const breast = new Sculpt(ctx,lower,'Streaked breast')
  breast.loft([[0,-.053,0,.077,.074],[.025,.081,0,.064,.059],[0,.261,0,.043,.041]],hackle,
    {...plumage,axis:[0,0,-1],steps:5})
  breast.finish()
  const throat = new Sculpt(ctx,upper,'Flexible throat')
  throat.loft([[0,-.028,0,.041,.039],[-.025,.106,0,.036,.033],[0,.236,0,.038,.036]],hackle,
    {...plumage,axis:[0,0,-1],steps:5})
  throat.finish()
  const crown = new Sculpt(ctx,head,'White crown')
  crown.loft([[-.072,0,0,.014],[-.003,.014,0,.058,.05],[.079,.013,0,.019,.021]],
    (_p,top) => mix(snow,ink,smooth(top,.13,.41)*(1-smooth(top,.65,.86))),{...plumage,steps:5})
  crown.loft([[.05,.013,0,.018,.023],[.245,.007,0,.0015]],
    (_p,top) => mix(gold,tan,smooth(top,.26,.96)),{rings:9,steps:3,grain:.08})
  const gaze = new Sculpt(ctx,jaw,'Amber eyes and lower bill',true)
  gaze.loft([[.019,0,0,.007,.0105],[.201,0,0,.001]],gold,{rings:8,steps:3,grain:.08})
  for (const s of sides) {
    crown.tube([[-.011,.04,.038*s,.009],[-.082,.044,.022*s,.007],
      [-.159,.014,.015*s,.001]],ink,7)
    gaze.oval([-.01,.017,.044*s],[.009,.009,.006],gold,0,7)
    gaze.oval([-.009,.017,.049*s],[.003,.003,.002],0x182731,0,5)
  }
  crown.finish()
  gaze.finish()
  const fan = new Sculpt(ctx,tail,'Slate tail')
  fan.loft([[-.168,0,0,.009,.102],[.059,0,0,.046,.079]],slate,plumage)
  fan.finish()

  const limbs = sides.map(s => {
    const id = s < 0 ? 'L' : 'R'
    const arm = joint(body,'shoulder'+id,.074,.042,s*.096)
    const wrist = joint(arm,'wrist'+id,0,0,s*.272)
    const hand = joint(wrist,'hand'+id,0,0,s*.244)
    const options = {...plumage,axis:[-s,0,0] as [number,number,number]}
    const mantle: Paint = (p,top) => mix(mix(ink,slate,smooth(p.x,-.185,-.029)),silver,.26*top+.16)
    const inner = new Sculpt(ctx,arm,'Shoulder coverts')
    inner.loft([[-.024,0,-.042*s,.038,.114],[-.05,0,.31*s,.027,.149]],mantle,options)
    const coverts = inner.finish(true)
    const middle = new Sculpt(ctx,wrist,'Secondaries')
    middle.loft([[-.05,0,-.044*s,.027,.15],[-.034,0,.284*s,.017,.112]],mantle,options)
    const secondaries = middle.finish(true)
    const outer = new Sculpt(ctx,hand,'Slotted primaries')
    outer.loft([[-.04,0,-.032*s,.018,.112],[-.036,0,.18*s,.014,.125],
      [-.049,.013,.286*s,.005,.042]],mantle,options)
    for (let i=0;i<6;i++) {
      const x = .071-.039*i
      const reach = .341-.006*(i-2)**2
      outer.loft([[x,0,.103*s,.005,.01],[x-.017,.012,.235*s,.006,.0107],
        [x-.023-.014*i,.037,reach*s,.002,.006]],ink,{...options,rings:7,steps:2})
    }
    const primaries = outer.finish(true)
    const thigh = joint(body,'leg'+id,-.044,-.072,.048*s)
    const shin = joint(thigh,'hock'+id,0,-.235)
    const leg = new Sculpt(ctx,thigh,'Chestnut leggings')
    leg.loft([[0,.061,0,.041,.042],[0,-.25,0,.012,.011]],
      (_p,_top,_side,t) => mix(tan,reed,smooth(t,.35,.76)),plumage)
    leg.finish()
    const foot = new Sculpt(ctx,shin,'Wading shank')
    foot.loft([[0,.018,0,.012],[0,-.257,0,.009]],reed,plumage)
    for (let i=-1;i<=1;i++) {
      foot.tube([[0,-.248,0,.0033],[.054,-.26,.023*i,.003],
        [.117-.027*Math.abs(i),-.261,.049*i,.001]],reed,5,1)
    }
    foot.tube([[0,-.25,0,.003],[-.047,-.26,0,.001]],reed,5,1)
    foot.finish()
    return { s, arm, wrist, hand, coverts, secondaries, primaries, thigh, shin }
  })
  return {
    span:1.906,length:1.12,perch:new Vector3(-.044,-.568,0),beakTip,
    pose(p,t) {
      const spread = unit(p.spread)*(1-unit(p.tuck))
      const fold = 1-spread, fly = unit(p.level), legs = unit(p.legs)
      const rest = MathUtils.clamp(p.restLeg ?? 0,-1,1)*legs
      const shake = unit(p.shake)*Math.sin(28*t)
      const fluff = unit(p.ruffle)
      body.position.z = -.043*rest
      body.rotation.x = .09*shake
      body.scale.set(1,1+.055*fluff,1+.083*fluff)
      const bend = (1-unit(p.stretch))*(1-fly)
      lower.rotation.z = -.11-.61*bend-1.13*fly
      upper.rotation.z = .14+1.43*bend+2.62*fly
      head.rotation.set(0,-p.headYaw+.12*shake,-lower.rotation.z-upper.rotation.z-p.headPitch,'ZYX')
      jaw.rotation.z = -.16*unit(p.beak)
      tail.rotation.set(p.tailTwist,0,p.tailPitch)
      tail.scale.z = .64+.36*unit(p.tail)
      for (const { s,arm,wrist,hand,coverts,secondaries,primaries,thigh,shin } of limbs) {
        const flex = unit(p.flex)*spread
        const beat = MathUtils.clamp(p.flap,-1,1)*spread
        const rise = spread*p.dihedral
        // The elbow folds inward under the mantle. The wrist comes back
        // out to the flank, pointing the longest feathers over the tail.
        arm.position.set(.074-.019*fold,.042-.005*fold,s*(.096+.004*fold))
        arm.rotation.set(-s*(rise+.81*beat),-s*(1.74*fold+.38*flex),.14*fluff*spread,'YXZ')
        wrist.rotation.set(-s*.22*beat,s*(3.08*fold+.76*flex),0,'YXZ')
        hand.rotation.set(s*.37*beat,-s*(2.98*fold+.61*flex),0,'YXZ')
        coverts.rotation.z = 1.49*fold
        secondaries.rotation.z = 1.57*fold
        primaries.rotation.z = 1.53*fold
        // Overlap the broad feather bases inside the folded wing. Only
        // the tapered primaries should project past the rump.
        coverts.scale.set(1-.61*fold,1,1-.19*fold)
        secondaries.position.z = s*.06*fold
        secondaries.scale.set(1-.64*fold,1,1-.22*fold)
        primaries.scale.set(1-.40*fold,1,1+.19*fold)
        const lift = Math.max(0,s*rest)
        const step = unit(p.step)*legs*(1-Math.abs(rest))
        const phase = s*Math.sin(p.stride)
        const riseFoot = .7*step*Math.max(0,s*Math.cos(p.stride))
        thigh.rotation.z = -1.56*(1-legs)+1.07*lift+.28*step*phase+riseFoot*.52
        shin.rotation.z = -2.55*lift-riseFoot
        shin.scale.y = 1-.12*unit(p.grip)*lift
      }
    },
  }
}
