import { color, joint, mix, sides, smooth, type Paint } from '../../worldFauna/sculpt'
import { eyes, sculpt, span, whiskers, FINE } from './parts'
import type { DrylandBuilder, PrairieDogPose } from './types'

export const prairieDog: DrylandBuilder<PrairieDogPose> = (ctx,root) => {
  const tawny = mix(color(0x99603a),color(0xc98b51),ctx.random())
  const oat = color(0xe7c193), bark = color(0x533634)
  const coat: Paint = (p,top,side) => {
    const ticking = Math.sin(p.x*93+side*12)*Math.cos(side*24)
    return mix(mix(tawny,bark,.12+.11*ticking),oat,smooth(-top,.02,.65))
  }
  const frame = joint(root,'leap')
  const body = sculpt(ctx,frame,'barrel',(s,t) => {
    if (t === 2) {
      s.loft([[-.054,0,0,.016],[.008,.01,0,.078,.075],[.088,.006,0,.079,.068],
        [.163,.009,0,.061,.055],[.222,.02,0,.021]],coat,{grain:FINE,rings:5,steps:1})
      return
    }
    s.loft([[-.054,0,0,.012],[-.034,.008,0,.05,.053],[.01,.01,0,.074,.073],
      [.062,.005,0,.078,.068],[.118,.006,0,.069,.058],[.163,.009,0,.059,.055],
      [.203,.016,0,.041,.039],[.222,.02,0,.017]],
    coat,{grain:FINE,rings:t ? 8 : 16,steps:t ? 1 : 2})
  })
  const tail = sculpt(ctx,frame,'black tip',(s,t) => {
    s.loft([[.009,0,0,.015],...(t === 2 ? [] : [[-.018,.004,0,.017]]),[-.043,.01,0,.016],
      [-.067,.023,0,.015],...(t === 2 ? [] : [[-.084,.036,0,.011]]),[-.091,.045,0,.003]],
    (_,__,___,a) => mix(tawny,color(0x302327),smooth(a,.5,.66)),
    {grain:FINE,rings:[11,6,4][t],steps:t ? 1 : 2})
  })
  const head = sculpt(ctx,frame,'face',(s,t) => {
    if (t === 2) {
      s.loft([[-.05,0,0,.014],[-.016,.002,0,.053],[.03,.001,0,.051,.049],
        [.066,-.009,0,.025,.029],[.088,-.005,0,.012,.016]],
      (p,top,side,a) => mix(coat(p,top,side,a),bark,smooth(a,.78,.97)),{grain:FINE,rings:6,steps:1})
      return
    }
    s.loft([[-.05,0,0,.01],[-.027,0,0,.046,.044],[.002,.003,0,.053,.053],
      [.03,.001,0,.049,.047],[.054,-.007,0,.033,.037],[.071,-.01,0,.022,.027],
      [.082,-.007,0,.012,.016]],coat,{grain:FINE,rings:t ? 8 : 16,steps:t ? 1 : 2})
    s.oval([.079,-.005,0],[.01,.009,.016],bark,0,t ? 5 : 9)
    for (const d of sides) {
      s.oval([-.014,.014,d*.048],[.013,.015,.008],oat,.1,t ? 4 : 8)
      s.oval([.034,.013,d*.039],[.015,.015,.01],0xf4d5af,0,t ? 4 : 8)
      if (t) continue
      s.oval([-.011,.013,d*.052],[.009,.01,.005],0x8f503a,.15,7)
      s.oval([.06,-.014,d*.016],[.021,.016,.017],0xf6d7b2,-.07,9)
      s.tube([[.052,-.022,d*.029,.001],[.064,-.026,d*.019,.0014],
        [.075,-.021,0,.0007]],bark,5,2)
    }
    if (!t) whiskers(s,.065,-.012,.026,.032)
  })
  const gaze = eyes(ctx,head,.036,.014,.043,.0095)
  const nose = joint(head,'nose',.089,-.005)
  const legs = [false,true].flatMap(front => sides.map(d => {
    const upper = sculpt(ctx,frame,front ? 'shoulder' : 'haunch',(s,t) => {
      const r = front ? .026 : .046
      s.loft([[-.032,0,0,.011],[.004,0,0,r,r*.78],[.033,.003,0,r*.92,r*.72],
        ...(t === 2 ? [] : [[.057,0,0,r*.72,r*.59]]),[.074,0,0,.009]],
        coat,{grain:FINE,rings:[11,6,4][t],steps:t ? 1 : 2})
    })
    const lower = sculpt(ctx,frame,front ? 'forearm' : 'ankle',(s,t) => {
      s.tube([[-.008,0,0,.013],[.009,.002,0,.018],...(t === 2 ? [] : [[.034,0,0,.011]]),
        [.047,0,0,.008]],(_,__,___,a) => mix(tawny,oat,a),[9,5,3][t],t ? 1 : 2)
    })
    const paw = sculpt(ctx,frame,front ? 'forepaw' : 'hind paw',(s,t) => {
      const l = front ? .035 : .052
      if (t === 2) {
        s.tube([[-.007,0,0,.008],[l*.54,0,0,.012,.015],[l,0,0,.006]],oat,3,1)
        return
      }
      s.loft([[-.009,0,0,.007],[.01,0,0,.012,.015],
        [l*.74,0,0,.01,.016],[l,0,0,.005,.009]],oat,{grain:FINE,rings:t ? 6 : 8,steps:t ? 1 : 2})
      if (!t) for (const i of [-1,0,1]) s.oval([l*.88,0,i*.008],[.009,.006,.006],oat,0,4)
    })
    if (front) joint(paw,'fingertips',.035)
    return {d,front,upper,lower,paw}
  }))
  return {
    length:.42, nose,
    pose(p) {
      const leap = p.yip, up = Math.max(p.stand,leap)
      const walk = p.walk*(1-up), reach = p.greet*(1-up)
      const rise = .006*walk*Math.sin(p.stride)**2
      const angle = .12+1.12*up+.11*leap
      const x = -.083, y = .085+rise-.014*up+.022*leap
      const dx = Math.cos(angle), dy = Math.sin(angle)
      frame.position.y = .055*leap
      body.position.set(x,y,0)
      body.rotation.z = angle
      tail.position.set(x-.034,y-.004,0)
      tail.rotation.z = .55+.38*up-.63*leap+.11*walk*Math.cos(p.stride)
      head.position.set(x+.211*dx+.025*reach,y+.211*dy+.018+.024*leap,0)
      head.rotation.set(0,-p.yaw,p.pitch+.55*leap-.12*reach,'YXZ')
      gaze.scale.y = 1-.95*p.blink
      for (const {d,front,upper,lower,paw} of legs) {
        const swing = d*(front ? 1 : -1)*walk
        const step = .036*swing*Math.sin(p.stride)
        const lift = .019*Math.max(0,swing*Math.cos(p.stride))
        const ax = x+(front ? .151*dx : .008), ay = y+(front ? .151*dy : .006)
        const z = d*(front ? .041 : .044)
        const bx = front ? ax-.021+.057*up-.014*leap : ax+.047
        const by = front ? ay-.049+.021*up+.098*leap : ay-.034
        const wx = front ? ax+.012+.069*up-.065*leap : ax-.012+.023*up
        const wy = .011+lift+(front ? up*(ay-.006)+.119*leap : .018*leap)
        span(upper,.064,ax,ay,z,bx+step*.46,by)
        span(lower,.047,bx+step*.46,by,z,wx+step,wy)
        paw.position.set(wx+step,wy,z)
        paw.rotation.z = front ? -.56*up+2.28*leap : -.46*leap
      }
    },
  }
}
