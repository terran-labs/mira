import type { Group } from 'three/webgpu'
import { Sculpt, color, joint, mix, sides, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'

export function sandRayJoints(root: Group, scale = 1) {
  root.scale.setScalar(scale)
  const body = joint(root,'body')
  const wingL1 = joint(body,'wingL1',0,0,-.085)
  const wingR1 = joint(body,'wingR1',0,0,.085)
  const tail1 = joint(body,'tail1',-.202)
  return { body, wingL1, wingR1, wingL2:joint(wingL1,'wingL2',0,0,-.18),
    wingR2:joint(wingR1,'wingR2',0,0,.18), tail1, tail2:joint(tail1,'tail2',-.24) }
}
export type SandRayJoints = ReturnType<typeof sandRayJoints>
export type SandRaySkin = ReturnType<typeof sandRaySkin>

const pearl = color(0xfff1db), loam = color(0xa06a43), dune = color(0xe3bb78)

function freckles(z: number): Paint {
  return (p,top) => {
    const d = Math.abs(p.z + z)
    const spot = Math.cos(72*p.x+2*Math.sin(43*d))*Math.cos(81*d+Math.sin(28*p.x))
    const back = mix(dune,loam,.15+.32*Math.sin(28*d+9*p.x)+.5*smooth(spot,.37,.92))
    return mix(pearl,back,smooth(top,-.16,.2)*(1-.72*smooth(d,.414,.45)))
  }
}

export function sandRaySkin(ctx: Coat,j: SandRayJoints) {
  const skin = {rings:22,steps:3,grain:.06}
  const body = new Sculpt(ctx,j.body,'Dappled sand disc')
  body.loft([[-.271,0,0,.009,.023],[-.204,0,0,.041,.082],[-.108,0,0,.059,.121],
    [.017,0,0,.074,.141],[.126,0,0,.068,.139],[.209,0,0,.04,.12],
    [.274,.001,0,.019,.061],[.302,.005,0,.003,.017]],freckles(0),skin)
  const eyes = new Sculpt(ctx,j.body,'Sand ray eyes',true)
  for (const s of sides) {
    body.oval([.138,.054,.057*s],[.049,.024,.028],loam,0,12)
    body.oval([.087,.061,.058*s],[.018,.006,.014],0x543633,0,8)
    eyes.oval([.15,.071,.06*s],[.019,.013,.017],0x20252d,0,10)
    eyes.oval([.158,.081,.064*s],[.004,.004,.004],pearl,0,6)
    for (let i=0; i<4; i++) {
      const x = .153-.022*i
      body.tube([[x,-.058-i*.002,s*.038,.002],[x-.009,-.052-i*.002,s*.071,.002],
        [x-.025,-.042-i*.002,s*.094,.001]],0xb48a6a,5,1)
    }
  }
  // Each panel carries a rounded return beyond the hinge. The long axis
  // of the section is the chord, so bending about X preserves the leading edge.
  function panel(pivot: Group, s: number, tip: boolean) {
    const wing = new Sculpt(ctx,pivot,'Ray panel')
    const rows = tip ? [
      [-.025,-.004,-.033,.003,.11],[-.022,0,-.018,.019,.158],[-.025,0,0,.022,.166],
      [-.041,0,.053,.017,.128],[-.058,.005,.11,.012,.081],[-.083,.011,.161,.007,.041],
      [-.095,.019,.185,.002,.008],
    ] : [
      [.018,0,-.056,.015,.146],[.023,0,0,.046,.219],[.017,0,.06,.039,.215],
      [-.003,0,.126,.029,.197],[-.025,0,.18,.022,.166],[-.026,0,.195,.016,.153],
      [-.024,0,.205,.003,.121],
    ]
    for (const row of rows) row[2] *= s
    wing.loft(rows,freckles((tip ? .265 : .085)*s),{...skin,axis:[-s,0,0]})
    return wing.finish()
  }
  const base = new Sculpt(ctx,j.tail1,'Tail base')
  base.loft([[-.266,0,0,.006],[-.24,0,0,.016],[-.12,0,0,.022],[0,0,0,.037,.049],[.038,0,0,.011]],
    freckles(0),{...skin,rings:12})
  const tail = new Sculpt(ctx,j.tail2,'Tapered streamer')
  tail.loft([[-.286,.032,0,.002],[-.194,.012,0,.007],[-.086,0,0,.012],[0,0,0,.016],[.016,0,0,.006]],
    (_,top,_side,t) => mix(loam,pearl,.48-.41*top+.21*Math.cos(23*t)),{...skin,rings:10})
  return { body:body.finish(),eyes:eyes.finish(),tail1:base.finish(),tail2:tail.finish(),
    wingL1:panel(j.wingL1,-1,false),wingR1:panel(j.wingR1,1,false),
    wingL2:panel(j.wingL2,-1,true),wingR2:panel(j.wingR2,1,true) }
}
