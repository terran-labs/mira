import { Group, MathUtils, Quaternion, type Vector3 } from 'three/webgpu'
import { placeOf } from '../../chain'
import { fixed, strand, type Hold } from '../../worldFauna/skin'
import { Sculpt, color, joint, mix, sides, smooth, type Socket } from '../../worldFauna/sculpt'
import { limb, point, unit } from './limb'
import type { MireBuilder, MireModel, TreeFrogPose } from './types'

const fern = color(0x388646), lime = color(0x95ce48), cream = color(0xffefb0)
const honey = color(0xf6ad42), moss = color(0x224937), black = color(0x101d21)
const amber = color(0xffbf25)
const stand = .019

// The brow fades into the same green as the cheek beneath it.
function leafGreen(x: number, z: number, height: number) {
  return mix(fern,lime,.17+.64*smooth(height,-.19,.92)+.08*Math.sin(6*x+4*z))
}

export const buildTreeFrog: MireBuilder<MireModel<TreeFrogPose>> = (ctx, scale = 1) => {
  const root = new Group()
  root.scale.setScalar(scale)
  const body = joint(root,'body')
  const head = joint(body,'head',.011,.004)
  const nose = joint(head,'nose',.022,.002)
  const lids = joint(head,'lower lids',.008,.002)
  const throat = joint(head,'throat',.007,-.006)
  const legs = [true,false].flatMap(fore=>sides.map(s=>{
    const hip = point(fore ? .011 : -.019,-.002,s*.011)
    const pad = point(fore ? .021 : -.024,-.017,s*(fore ? .022 : .028))
    const pole = point(fore ? -.55 : 1,.07,s*(fore ? 1 : .95))
    const leg = limb(root,body,(fore ? 'arm' : 'leg')+(s<0 ? ' L' : ' R'),hip,pad,
      {fore,upper:fore ? .015 : .024,lower:fore ? .019 : .027},pole)
    const knee = point()
    placeOf(leg.lower,root,knee)
    const socket: Socket = {at:point(hip.x,-.004,s*.013).multiplyScalar(100),
      way:point(0,-.57,s),along:fore ? .54 : .72,across:fore ? .47 : .63}
    return {...leg,fore,s,knee,hip,socket}
  }))

  // Use centimetres for the lofts so a knee survives the distant cut for
  // whiskers on the larger animals. The bind frame takes them back to metres.
  const frame = joint(root,'centimetres')
  frame.scale.setScalar(.01)
  const trunk = strand(root,body,[{bone:head,at:point(.009),way:point(1,.22),soft:.01}])
  const skin = new Sculpt(ctx,frame,'Leaf green mantle',false,trunk)
  skin.loft([
    [-2.85,-.28,0,.18,.32],[-2.48,-.13,0,.74,.86],[-1.72,-.02,0,1.07,1.29],
    [-.94,0,0,1.25,1.52],[.01,.13,0,1.28,1.57],[.8,.27,0,1.2,1.59],
    [1.53,.39,0,1.21,1.81],[2.05,.42,0,1.16,1.84],[2.66,.42,0,.88,1.43],
    [3.11,.49,0,.53,.91],[3.32,.49,0,.21,.38],
  ],(p,h,f,t)=>{
    const cheek = smooth(t,.42,.77)
    const pale = 1-smooth(h,-.36+.16*cheek,-.19+.14*cheek)
    const stripe = smooth(h,-.33,-.18)*(1-smooth(h,-.16,.08))*(1-cheek)
    const green = leafGreen(p.x,p.z,h)
    return mix(mix(green,moss,.76*stripe),cream,.92*pale)
  },{rings:15,nearRings:24,steps:3,grain:.02,fixedUp:[0,1,0],sockets:legs.map(l=>l.socket)})

  for (const {fore,s,hip,knee,pad,upper,lower,foot,socket} of legs) {
    // In a folded leg two points on the thigh and shin can sit almost on
    // top of one another. Transfer along the loft, never across that gap.
    let along = 0
    const hold: Hold = {
      root,bones:[upper,lower,foot],
      weigh(_p,w,shares) {
        const bend = smooth(along,.30,.64), wrist = smooth(along,.74,.96)
        shares.set(upper,w*(1-bend))
        shares.set(lower,w*(bend-wrist))
        shares.set(foot,w*wrist)
      },
    }
    const station = (p: typeof hip, q: typeof hip, t: number, radius: number) =>
      [...p.clone().lerp(q,t).multiplyScalar(100).toArray(),radius]
    const r = fore ? .425 : .64
    skin.over(hold)
    skin.limb(socket,[
      station(hip,knee,.36,r),station(hip,knee,.62,r*1.03),
      station(hip,knee,.85,r*.81),station(knee,pad,0,r*.65),
      station(knee,pad,.19,r*.61),station(knee,pad,.46,r*.69),
      station(knee,pad,.76,.269),station(knee,pad,1,.219),
    ],(p,h,f,t)=>{
      along = t
      return mix(mix(fern,lime,.42+.34*h),honey,.54*smooth(t,.74,1))
    },{rings:8,nearRings:fore ? 11 : 14,steps:2,axis:[0,1,0],grain:.02})
    skin.over(fixed(root,foot))
    const x = 100*pad.x, z = 100*pad.z
    skin.loft([[x-.24,-1.67,z,.115,.16],[x+.16,-1.7,z,.17,.41],[x+.44,-1.73,z,.087,.33]],
      lime,{rings:7,steps:2,near:true})
    const digits = fore ? 4 : 5
    for (let j=0;j<digits;j++) {
      const a = (j/(digits-1)-.5)*2.14+(fore ? .19 : -.17)
      const len = (fore ? 1.27 : 1.54)-.15*Math.abs(a)
      const dx = len*Math.cos(a), dz = s*len*Math.sin(a)
      skin.loft([[x+.13,-1.68,z+dz*.14,.104],[x+dx*.59,-1.59,z+dz*.61,.088],
        [x+dx,-1.80,z+dz,.071]],(_p,h,f,t)=>mix(lime,honey,.92*t),{rings:5,steps:1,near:'only'})
      skin.loft([[x+dx-.203,-1.78,z+dz,.044],[x+dx,-1.793,z+dz,.103,.193],
        [x+dx+.206,-1.796,z+dz,.03]],honey,{rings:fore ? 6 : 5,steps:1,near:'only'})
    }
  }
  skin.over(trunk)
  for (const s of sides) {
    skin.loft([[-2.15,-.26,1.05*s,.025],[-1.64,-.32,1.31*s,.059],
      [-.91,-.27,1.51*s,.066],[.1,-.17,1.55*s,.063],[.95,0,1.63*s,.036]],
    cream,{rings:5,steps:2,near:true})
  }
  skin.finish()
  const skull = fixed(root,head)
  const mask = new Sculpt(ctx,head,'Gold rim',false,skull)
  const gaze = new Sculpt(ctx,head,'Sunlit eyes',true,skull)
  for (const s of sides) {
    const slices = ctx.mobile ? 5 : 8
    const brow = Array.from({length:slices+1},(_,i)=>{
      const a = Math.PI*i/slices
      return [.007-.0094*Math.cos(a),.006,.012*s,.0096*Math.sin(a),.0084*Math.sin(a)]
    })
    const eyeRim = (p: Vector3)=>{
      const cheek = leafGreen(1.1+100*p.x,100*p.z,(p.y-.0002)/.0116)
      return mix(cheek,fern,.85*smooth(p.z*s,.014,.020))
    }
    mask.loft(brow,eyeRim,{rings:12,steps:1})
    mask.oval([.018,.004,.005*s],[.0011,.0007,.001],moss,0,6)
    // Carry the crease around the widest part of the cheek, under the eye.
    const lip = [[.0026,-.0014,.01772*s,.00013],[.0054,-.00196,.01815*s,.00028],
      [.0108,-.002,.0181*s,.00031],[.0156,-.00164,.01434*s,.00032],
      [.0198,-.00048,.00974*s,.00033],[.0219,.00032,.00551*s,.00031],[.02254,.00046,0,.00031]]
    mask.tube(lip,moss,5,1)
    mask.tube(lip.map(([x,y,z,r])=>[x-.00011,y-.00051,z,r*1.32]),cream,5,1)
    // Concentric rings turn from a round cornea into a horizontal pupil.
    // Small dark flecks sit against the pupil, leaving the outer gold clear.
    const iris = [
      [13,4.6,4.9],[15.5,6.6,6.9],[17.1,6.94,7.12],[18.3,6.81,7.03],
      [19.2,6.43,6.79],[20.1,5.82,6.39],[20.9,5.06,6.01],[21.52,4.18,5.63],
      [21.96,3.23,5.25],[22.17,2.65,5.01],[22.28,2.28,4.88],[22.83,1.71,3.79],[23.06,.19,.39],
    ]
    gaze.loft(iris.map(([z,h,w])=>[.009+(z-17)*.00018,.009,z*s*.001,h*.001,w*.001]),
    (p,h,f,t)=>{
      if (t<.24) return eyeRim(p)
      if (t>.79) return black
      const a = Math.atan2(f,h)
      const fleck = t>.65 ? smooth(Math.cos(5*a+21*t),.83,.998) : 0
      return mix(amber,black,.54*fleck)
    },{axis:[-s,0,0],rings:9,nearRings:24,steps:1,near:true})
    gaze.oval([.012,.011,.02277*s],[.0008,.0008,.00054],0xfffbe4,0,5)
    // The translucent-looking rim rises from below, leaving the iris round.
    mask.over(fixed(root,lids))
    mask.oval([.009,.002,.0148*s],[.0078,.00165,.0077],mix(fern,lime,.28),0,10)
    mask.over(skull)
  }
  mask.finish()
  gaze.finish()
  const sac = new Sculpt(ctx,throat,'Calling sac',false,strand(root,head,[
    {bone:throat,at:point(.018,-.004),way:point(0,-1),soft:.004},
  ]))
  sac.loft([[-.014,-.004,0,.003],[-.009,-.006,0,.009,.011],
    [0,-.007,0,.013,.014],[.009,-.006,0,.009,.011],[.014,-.004,0,.003]],
    (_p,h)=>mix(honey,cream,smooth(h,-.93,.56)),{rings:12,steps:2,grain:.04})
  sac.finish()

  const side = point(0,0,1), up = point(0,1), turn = new Quaternion(), reach = point()
  return {root,model:{
    length:.062,stand,nose,halfExtents:point(.037,.024,.046),
    pose(p,t) {
      const phase = unit(p.leap), arch = Math.sin(Math.PI*phase)
      const crouch = unit(p.crouch)*(1-arch)
      const cling = unit(p.cling)*(1-arch)
      const voice = unit(p.call)*(1-arch)
      const breath = Math.sin(4.3*t+.39*Math.sin(t))
      body.position.set(-.007*crouch,-.0064*crouch+.00043*breath+.0017*voice,0)
      body.rotation.z = .31*Math.sin(2*Math.PI*phase)+.096*cling+.16*voice+.125*crouch
      head.rotation.set(0,-MathUtils.clamp(p.headYaw,-.44,.44),
        -.09*cling-MathUtils.clamp(p.headPitch,-.41,.41)+.16*voice-.13*arch,'YZX')
      head.position.y = .004+.004*voice
      const blink = unit(p.blink)
      lids.position.y = .002+.0069*blink
      lids.scale.set(1,1+4.22*blink,1+.168*blink)
      throat.scale.setScalar(.12+.056*breath+.88*voice)
      for (const {fore,s,goal,pad,foot,solve} of legs) {
        // The hands peel first and reach the new leaf ahead of the feet.
        const flight = smooth(phase,fore ? 0 : .07,fore ? .26 : .38)*(1-smooth(phase,fore ? .54 : .68,fore ? .87 : 1))
        reach.set(fore ? .039 : -.066,fore ? .004 : -.012,s*(fore ? .019 : .018))
        goal.at.copy(pad).lerp(reach,flight)
        goal.turn.setFromAxisAngle(up,-s*(fore ? .17 : -.13)*cling)
        goal.turn.multiply(turn.setFromAxisAngle(side,(fore ? -.19 : -2.89)*flight))
        solve()
        foot.scale.z = 1+(fore ? .31 : .21)*crouch
      }
    },
  }}
}
