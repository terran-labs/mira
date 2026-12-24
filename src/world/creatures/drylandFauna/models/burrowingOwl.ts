import { color, joint, mix, sides, smooth } from '../../worldFauna/sculpt'
import { sculpt } from './parts'
import type { DrylandBuilder, OwlPose } from './types'

export const burrowingOwl: DrylandBuilder<OwlPose> = (ctx, root) => {
  const umber = mix(color(0x674237),color(0x89604a),ctx.random())
  const cream = color(0xffedcc), dark = color(0x36232a), wheat = color(0xd2a46b)
  const body = sculpt(ctx,root,'breast',(s,t) => {
    const profile = [[-.023,-.067,0,.01],[-.017,-.047,0,.032,.036],[-.005,-.02,0,.044,.047],
      [0,.013,0,.049,.053],[.005,.036,0,.046,.05],[.01,.059,0,.03,.036],[.01,.073,0,.016]]
    s.loft(t === 2 ? [profile[0],profile[1],profile[3],profile[4],profile[6]] : profile,
    (p,_,side) => {
      const bar = .5+.5*Math.cos(318*p.y+5*side*side)
      const belly = mix(cream,umber,smooth(bar,.49,.85)*smooth(p.y,-.06,.018))
      return mix(umber,belly,smooth(p.x,-.016,.024))
    },{rings:[16,8,4][t],steps:t ? 1 : 2})
    if (t) return
    for (const d of sides) for (let i=0;i<5;i++) {
      const x = .028+.005*Math.sin(i*.79)
      s.oval([x,-.026+i*.013,d*(.021+.007*(i%2))],[.009,.003,.012],0x956743,.15,5)
    }
  })
  const head = sculpt(ctx,root,'crown',(s,t) => {
    if (t === 2) {
      s.loft([[-.049,0,0,.009],[-.029,0,0,.041,.05],[.011,.002,0,.046,.058],
        [.033,0,0,.037,.05],[.043,-.006,0,.019,.033]],
      (p,top) => mix(umber,cream,smooth(-top,.36,.72)+.44*smooth(p.x,.02,.04)),{rings:6,steps:1})
      s.tube([[.035,0,0,.009],[.054,-.008,0,.007],[.054,-.018,0,.002]],wheat,3,1)
      return
    }
    s.loft([[-.049,0,0,.008],[-.038,0,0,.031,.041],[-.014,.002,0,.044,.055],
      [.013,.003,0,.045,.057],[.033,0,0,.035,.046],[.043,-.006,0,.017,.031]],
    (p,top,side) => mix(umber,cream,smooth(-top,.46,.81)+
      smooth(top,.36,.8)*smooth(Math.cos(p.x*310)*Math.cos(side*17),.5,.9)*.68),
    {rings:t ? 10 : 18,steps:t ? 1 : 2})
    for (const d of sides) {
      s.oval([.031,-.003,d*.024],[.016,.029,.028],0xe1b784,0,t ? 6 : 9)
      s.oval([.039,0,d*.023],[.011,.021,.02],dark,0,t ? 7 : 9)
      s.tube([[.045,.012,d*.005,.003],[.046,.021,d*.018,.005],
        [.039,.024,d*.036,.004],[.024,.02,d*.051,.001]],cream,t ? 4 : 7,t ? 1 : 2)
      if (t) continue
      s.tube([[.045,-.018,d*.005,.004],[.04,-.023,d*.022,.005],
        [.027,-.017,d*.042,.002]],cream,6,2)
    }
    s.tube([[.04,0,0,.006,.008],[.051,-.006,0,.007],
      [.055,-.012,0,.004],[.054,-.018,0,.0015]],wheat,t ? 5 : 8,t ? 1 : 2)
  })
  const nose = joint(head,'bill',.055,-.014)
  const gaze = sculpt(ctx,head,'eyes',(s,t) => {
    for (const d of sides) {
      if (t === 2) {
        // The dark front cap and gold annulus share one short eye profile.
        s.loft([[.029,0,d*.023,.012],[.047,0,d*.023,.018],[.053,0,d*.023,.009]],
          (_,__,___,a) => color(a === 1 ? 0x180e14 : 0xffbf2f),{rings:6,steps:1})
        continue
      }
      s.oval([.047,0,d*.023],[.008,.014,.014],0xffbf2f,0,t ? 8 : 9)
      s.oval([.052,0,d*.023],[.005,.01,.009],0x180e14,0,t ? 7 : 8)
      if (!t) s.oval([.056,.004,d*.019],[.0015,.0026,.0026],0xfffbe6,0,5)
    }
  },true)
  const tail = sculpt(ctx,body,'tail',(s,t) => {
    s.loft([[0,0,0,.011,.016],...(t === 2 ? [] : [[-.012,-.026,0,.009,.026]]),[-.019,-.049,0,.006,.031],
      [-.02,-.064,0,.003,.026]],(_,__,___,a) => a>.95 ? cream : a>(t ? .45 : .69) ? dark : umber,
    {rings:[10,6,3][t],steps:t ? 1 : 2})
  })
  tail.position.set(-.024,-.022,0)
  const limbs = sides.map(d => {
    const leg = sculpt(ctx,root,'tarsus',(s,t) => {
      s.tube([[0,.009,0,.014],[-.007,-.036,0,.008],...(t === 2 ? [] : [[-.003,-.062,0,.005]]),
        [.002,-.092,0,.006]],(_,__,___,a)=>mix(cream,wheat,a),[8,5,4][t],t ? 1 : 2)
      s.oval([.008,-.094,0],[.017,.005,.009],wheat,0,[6,4,3][t])
      if (!t) for (const i of [-1,0,1]) s.tube([[.006,-.093,0,.004],
        [.018,-.095,i*.007,.003],[.032-.005*Math.abs(i),-.097,i*.011,.0015]],wheat,5,1)
    })
    // Each panel runs along local Z. Rotate the whole folded fan down the flank.
    const shoulder = joint(root,'shoulder')
    const arm = sculpt(ctx,shoulder,'coverts',(s,t) => {
      s.loft([[-.009,0,0,.011,.034],[-.016,.003,.025*d,.016,.053],
        ...(t === 2 ? [] : [[-.023,.003,.061*d,.013,.055]]),[-.023,0,.087*d,.009,.047],
        [-.018,-.002,.099*d,.004,.027]],
      (_,top,side,a) => {
        // The spots repeat in step with a far wing's few rows, so every row would land on one: give it their mean.
        const spots = t ? .16 : smooth(Math.cos(a*25)*Math.cos(side*12),.36,.71)*.9
        return mix(mix(umber,cream,smooth(-top,.1,.81)),cream,spots)
      },{axis:[-d,0,0],rings:[12,6,4][t],steps:t ? 1 : 2})
      if (t) return
      for (let i=0;i<6;i++) {
        const z = d*(.012+.013*i)
        s.loft([[-.028,0,z,.004,.007],[-.06,0,z,.005,.01],
          [-.087+.003*Math.abs(3-i),-.003,z,.002,.006]],
        (_,__,___,a) => a>.85 ? cream : a>.49 ? dark : umber,{rings:5,steps:1})
        s.oval([-.007-.022*(i%2),.014,z],[.007,.002,.004],cream,0,4)
      }
    })
    const hand = sculpt(ctx,arm,'primaries',(s,t) => {
      s.loft([[-.019,0,0,.009,.044],[-.016,0,.04*d,.01,.051],
        ...(t === 2 ? [] : [[-.018,-.003,.085*d,.008,.042]]),[-.03,-.008,.123*d,.004,.024],
        [-.042,-.013,.144*d,.002,.005]],
      // Close up, dark flight feathers lie over this. A far wing has none, so it takes their shade itself.
      (_,top,__,a) => mix(mix(umber,dark,t ? .25+.75*smooth(a,.3,.7) : smooth(a,.49,.86)),cream,(t ? .3 : .65)*smooth(-top,.23,.8)),
      {axis:[-d,0,0],rings:[11,6,4][t],steps:t ? 1 : 2})
      if (t) return
      for (let i=0;i<7;i++) {
        const end = .151-.0023*(i-1)*(i-1)
        const x = -.038-.009*i
        s.loft([[.009-.009*i,0,.008*d,.004,.006],[x+.03,-.004,.48*end*d,.007,.011],
          [x+.009,-.008,.86*end*d,.004,.009],[x,-.012,end*d,.001,.004]],
        (_,__,___,a) => a>.97 ? wheat : a>.58 ? dark : umber,
        {axis:[-d,0,0],rings:5,steps:1})
      }
    })
    hand.position.z = .087*d
    return {d,leg,shoulder,arm,hand}
  })
  return {
    nose, length:.24,
    pose(p) {
      const fly = p.flight, dip = p.bob*(1-fly)
      const tilt = -1.12*fly-.19*dip, y = .137-.035*dip
      body.position.y = y
      body.rotation.z = tilt
      head.position.set(.015-.066*Math.sin(tilt),y+.066*Math.cos(tilt)-.005*dip,0)
      head.rotation.set(0,-p.yaw,p.pitch-.22*dip,'YXZ')
      gaze.scale.y = 1-.97*p.blink
      tail.rotation.z = -.18-.29*fly
      for (const {d,leg,shoulder,arm,hand} of limbs) {
        leg.position.set(-.014-.028*fly,y-.038+.033*fly,.018*d)
        leg.rotation.z = -1.43*fly
        leg.scale.y = 1-.35*dip-.41*fly
        const stretch = (d<0 ? p.stretchLeft : p.stretchRight)*(1-fly)
        const fold = 1-fly-stretch
        shoulder.position.set(.014+.026*fly,y+.033-.022*fly,.046*d)
        shoulder.rotation.set(0,-.09*d*fold,-.22*fold,'ZYX')
        arm.rotation.x = d*(1.49*fold-.13*stretch-.72*p.flap*fly)
        arm.scale.set(1-.27*fold,1,1-.45*fold)
        hand.rotation.x = d*(.04*fold-.32*p.flap*fly)
        hand.scale.z = 1-.09*fold
      }
    },
  }
}
