import { color, joint, mix, sides, smooth, type Paint } from '../../worldFauna/sculpt'
import { eyes, sculpt, span, whiskers, FINE } from './parts'
import type { DrylandBuilder, JerboaPose } from './types'

export const jerboa: DrylandBuilder<JerboaPose> = (ctx, root) => {
  const buff = mix(color(0xae7544),color(0xcf985c),ctx.random())
  const cream = color(0xffefdb), dusk = color(0x443034)
  const fur: Paint = (_,top) => mix(buff,cream,smooth(-top,-.16,.36))
  const body = sculpt(ctx,root,'rump',(s,t) => {
    if (t === 2) {
      s.loft([[-.048,0,0,.006],[-.02,0,0,.034,.03],[.012,0,0,.031,.027],
        [.04,.008,0,.01]],fur,{grain:FINE,rings:4,steps:1})
      return
    }
    s.loft([[-.048,0,0,.004],[-.037,0,0,.024,.023],[-.015,0,0,.033,.029],
      [.008,0,0,.03,.026],[.025,.004,0,.021],[.04,.008,0,.009]],
    fur,{grain:FINE,rings:t ? 8 : 15,steps:t ? 1 : 2})
  })
  const head = sculpt(ctx,root,'cheeks',(s,t) => {
    if (t === 2) {
      s.loft([[-.024,0,0,.006],[-.01,0,0,.024,.025],[.01,0,0,.024,.026],
        [.028,-.006,0,.013],[.04,-.005,0,.004]],
      (p,top) => mix(fur(p,top,0,0),dusk,smooth(p.x,.029,.039)),{grain:FINE,rings:6,steps:1})
      return
    }
    s.loft([[-.024,0,0,.005],[-.012,0,0,.021,.022],[.004,0,0,.024,.026],
      [.018,-.002,0,.019,.021],[.03,-.006,0,.011,.012],[.037,-.006,0,.004]],
    fur,{grain:FINE,rings:t ? 8 : 16,steps:t ? 1 : 2})
    s.oval([.036,-.005,0],[.004,.003,.0045],0x7e4641,0,t ? 5 : 9)
    if (t) return
    for (const d of sides) {
      s.oval([.023,-.01,d*.01],[.012,.009,.01],cream,0,8)
      s.oval([.011,.012,d*.017],[.011,.006,.007],0xf8d6ac,-.46,7)
      s.tube([[.022,-.012,d*.018,.0006],[.029,-.013,d*.011,.00055],
        [.033,-.011,d*.003,.0003]],0x834337,5,2)
    }
    whiskers(s,.026,-.006,.012,.049)
  })
  const nose = joint(head,'nose',.04,-.005)
  const gaze = eyes(ctx,head,.015,.006,.019,.0076)
  const limbs = sides.map(d => {
    const ear = sculpt(ctx,head,'ear',(s,t) => {
      s.loft([[0,-.008,0,.005,.006],...(t === 2 ? [] : [[-.002,.012,0,.006,.009]]),
        [-.003,.028,0,.006,.012],
        [-.001,.04,0,.004,.009],[.002,.044,0,.002,.003]],
      (_,top,side,a) => mix(mix(buff,color(0xedac95),smooth(-top,.2,.78)),
        dusk,smooth(a,.8,1)*.65+smooth(Math.abs(side),.76,1)*.22),
      {grain:FINE,rings:[12,7,4][t],steps:t ? 1 : 2})
      if (!t) s.loft([[.004,.005,0,.001,.002],[.003,.018,0,.002,.006],
        [.002,.029,0,.002,.009],[.003,.038,0,.001,.003]],0xd78370,{grain:FINE,rings:8,steps:2})
    })
    ear.position.set(-.01,.013,d*.013)
    const haunch = sculpt(ctx,root,'haunch',(s,t) => {
      s.loft([[-.018,0,0,.007],[0,0,0,.023,.016],[.019,0,0,.021,.014],
        [.035,0,0,.014,.011],[.045,0,0,.005]],fur,{grain:FINE,rings:[11,6,3][t],steps:t ? 1 : 2})
    })
    const shank = sculpt(ctx,root,'shank',(s,t) => {
      s.tube([[-.008,0,0,.007],[.009,0,0,.011],[.042,.001,0,.004],[.056,0,0,.003]],
        (_,__,___,a)=>mix(buff,cream,a),[9,6,3][t],t ? 1 : 2)
    })
    const foot = sculpt(ctx,root,'hind foot',(s,t) => {
      s.tube([[-.004,0,0,.003],[.012,0,0,.0045],[.04,-.005,0,.003],
        [.054,-.004,0,.005,.007],[.065,-.005,0,.002]],cream,[9,6,3][t],t ? 1 : 2)
      if (!t) for (const i of [-1,0,1]) {
        s.tube([[.049,-.004,i*.003,.003],[.062,-.006,i*.005,.0025],
          [.069-.003*Math.abs(i),-.006,i*.006,.001]],0xe9b696,6,2)
      }
    })
    const paw = sculpt(ctx,root,'washing paw',(s,t) => {
      if (t === 2) {
        s.tube([[0,0,0,.005],[.017,-.003,0,.004],[.034,0,0,.004]],cream,3,1)
        return
      }
      s.tube([[-.004,0,0,.004],[.008,-.003,0,.006],[.019,-.004,0,.003],
        [.029,0,0,.005],[.035,0,0,.002]],cream,t ? 5 : 9,t ? 1 : 2)
      if (!t) for (const i of [-1,0,1]) s.oval([.033,0,.002*i],[.004,.002,.0014],0xe2ae91,0,5)
    })
    return {d,ear,haunch,shank,foot,paw}
  })
  const tail = sculpt(ctx,root,'balance',(s,t) => {
    s.tube([[0,0,0,.004],...(t === 2 ? [] : [[.024,0,0,.003],[.058,.002,0,.0024]]),
      [.094,.004,0,.0023],[.119,0,0,.002]],buff,[9,5,3][t],t ? 1 : 2)
  })
  const brush = sculpt(ctx,root,'pennant',(s,t) => {
    s.loft([[-.002,0,0,.0022],[.017,.003,0,.0025],[.033,.001,0,.006,.005],
      [.049,.003,0,.008,.006],[.062,.005,0,.006],[.073,.009,0,.001]],
    (_,__,___,a) => mix(mix(cream,dusk,smooth(a,.14,.37)),cream,smooth(a,.64,.76)),
    {grain:FINE,rings:[12,6,3][t],steps:t ? 1 : 2})
    if (!t) for (const d of sides) s.tube([[.057,.004,0,.003],[.066,.008,.003*d,.003],
      [.072,.013,.006*d,.0002]],cream,6,2)
  })
  return {
    nose, length:.26,
    pose(p) {
      const air = .5*p.hop*(1-Math.cos(p.phase)), kick = p.hop*Math.sin(p.phase)
      const y = .061+.085*air+.012*p.upright-.007*p.groom
      const lean = .82+.42*p.upright-.44*air-.18*p.groom
      body.position.set(0,y,0)
      body.rotation.z = lean
      const x = .043*Math.cos(lean), h = y+.043*Math.sin(lean)
      head.position.set(x,h,0)
      head.rotation.set(0,-p.yaw,p.pitch-.21*p.groom+.1*kick,'YXZ')
      gaze.scale.y = 1-.96*p.blink
      for (const {d,ear,haunch,shank,foot,paw} of limbs) {
        ear.rotation.set(d*.26,-d*.36,.4+.45*air-.29*p.upright+.08*kick,'YZX')
        const kneeX = .022+.009*air-.008*kick
        const kneeY = y-.018+.008*air-.012*kick
        const heelX = -.027-.012*kick+.022*air, heelY = .01+.087*air+.009*Math.abs(kick)
        span(haunch,.037,-.012,y-.006,d*.018,kneeX,kneeY)
        span(shank,.056,kneeX,kneeY,d*.018,heelX,heelY)
        foot.position.set(heelX,heelY,d*.018)
        foot.rotation.z = -.4*air-.24*kick
        const stroke = p.groom*Math.sin(p.phase+d*.45)
        span(paw,.034,x-.002,h-.024,d*.016,
          x+.021+.006*p.groom,h-.041+.033*p.groom+.008*stroke)
      }
      const startX = -.034*Math.cos(lean), startY = y-.034*Math.sin(lean)
      const lift = .009+.13*air-.022*kick
      span(tail,.118,startX,startY,0,startX-.115,lift)
      brush.position.set(startX-.115,lift,0)
      brush.rotation.z = Math.PI-.32-.27*air+.36*kick
    },
  }
}
