import type { Group } from 'three/webgpu'
import { Sculpt, color, joint, mix, sides, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'

export function mireWalkerJoints(root: Group, scale = 1) {
  root.scale.setScalar(scale)
  const body = joint(root,'body')
  const head = joint(body,'head',.053)
  const tail1 = joint(body,'tail1',-.056)
  return { body, head, tail1, tail2:joint(tail1,'tail2',-.067),
    gillsL:joint(head,'gillsL',.006,.007,-.027), gillsR:joint(head,'gillsR',.006,.007,.027),
    legFL:joint(body,'legFL',.034,-.007,-.019), legFR:joint(body,'legFR',.034,-.007,.019),
    legHL:joint(body,'legHL',-.037,-.007,-.016), legHR:joint(body,'legHR',-.037,-.007,.016) }
}
export type MireWalkerJoints = ReturnType<typeof mireWalkerJoints>
export type MireWalkerSkin = ReturnType<typeof mireWalkerSkin>

const petal = color(0xffdfc9), lilac = color(0xb591c1), rose = color(0xd95273), shell = color(0xffaa86)
const blush: Paint = (p,top) => mix(petal,lilac,smooth(top,.04,1)*(.46+.19*Math.sin(292*p.z)))

export function mireWalkerSkin(ctx: Coat,j: MireWalkerJoints) {
  const skin = { rings:16,steps:2,grain:.06 }
  const body = new Sculpt(ctx,j.body,'Opal mantle')
  body.loft([[-.071,0,0,.003],[-.056,0,0,.017],[-.023,0,0,.021,.023],[.012,0,0,.023,.028],
    [.039,0,0,.022,.026],[.055,0,0,.019,.023],[.067,0,0,.004]],blush,skin)
  const head = new Sculpt(ctx,j.head,'Smiling face')
  head.loft([[-.016,0,0,.004],[0,0,0,.021,.031],[.021,0,0,.026,.039],
    [.037,-.001,0,.023,.035],[.049,-.003,0,.016,.028],[.055,-.005,0,.008,.016]],
  blush,{...skin,rings:20,steps:3})
  const eyes = new Sculpt(ctx,j.head,'Walker eyes',true)
  for (const s of sides) {
    eyes.oval([.039,.009,s*.03],[.0075,.008,.006],0x281b38,0,9)
    eyes.oval([.043,.012,s*.034],[.002,.002,.0015],0xffffff,0,5)
    head.tube([[.033,-.004,s*.037,.0006],[.047,-.009,s*.028,.001],
      [.054,-.01,s*.015,.001],[.055,-.01,0,.001]],0x823552,6)
  }
  const tail1 = new Sculpt(ctx,j.tail1,'Tail sail')
  tail1.loft([[-.084,0,0,.005,.002],[-.067,0,0,.022,.006],[-.038,.003,0,.026,.01],
    [0,0,0,.018,.017],[.012,0,0,.006]],blush,skin)
  const tail2 = new Sculpt(ctx,j.tail2,'Petal tip')
  tail2.loft([[-.069,.006,0,.001],[-.048,.005,0,.011,.003],[-.021,0,0,.019,.005],
    [0,0,0,.022,.006],[.011,0,0,.009,.003]],blush,skin)

  function plume(pivot: Group,s: number) {
    const part = new Sculpt(ctx,pivot,'Coral gill fan')
    // Four axial intervals sample the equator on both profiles. Otherwise
    // the base falls just below the distant cutoff and the whole fan vanishes.
    part.oval([0,0,s*.003],[.012,.0115,.0115],rose,0,6)
    for (let i=0;i<3;i++) {
      const y = .048-.018*i, z = s*(.019+.012*i), x = -.008-.013*i
      part.loft([[0,0,0,.005],[x*.4,y*.5,z*.5,.0035],[x,y,z,.001]],
        rose,{...skin,rings:7,axis:[s,0,0]})
      for (const edge of sides) for (let k=1;k<=4;k++) {
        const t = .21+.16*k
        part.tube([[x*t,y*t,z*t,.0015],[x*t+.008*edge,y*t+.007,z*t+.005*s,.0018],
          [x*t+.011*edge,y*t+.013,z*t+.009*s,.0003]],edge > 0 ? shell : rose,5,1)
      }
    }
    return part.finish()
  }
  function foot(pivot: Group,s: number) {
    const part = new Sculpt(ctx,pivot,'Fanned toes')
    part.loft([[0,0,-s*.006,.009],[.004,-.004,s*.009,.0115],[-.004,-.013,s*.021,.007],
      [.005,-.023,s*.031,.005],[.016,-.024,s*.036,.003,.008]],petal,{...skin,rings:9,axis:[s,0,0]})
    for (let i=-1;i<=1;i++) part.tube([[.009,-.024,s*(.034+i*.004),.002],
      [.024,-.025,s*(.036+i*.008),.0009]],shell,5,1)
    return part.finish()
  }
  return {body:body.finish(),head:head.finish(),tail1:tail1.finish(),tail2:tail2.finish(),eyes:eyes.finish(),
    gillsL:plume(j.gillsL,-1),gillsR:plume(j.gillsR,1),legFL:foot(j.legFL,-1),legFR:foot(j.legFR,1),
    legHL:foot(j.legHL,-1),legHR:foot(j.legHR,1)}
}
