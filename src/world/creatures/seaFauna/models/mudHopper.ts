import type { Group } from 'three/webgpu'
import { Sculpt, color, joint, mix, sides, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'

export function mudHopperJoints(root: Group, scale = 1) {
  root.scale.setScalar(scale)
  const body = joint(root,'body')
  return { body, head:joint(body,'head',.024), finBack:joint(body,'finBack',.012,.012),
    tail:joint(body,'tail',-.026),finL:joint(body,'finL',.013,-.006,-.011),
    finR:joint(body,'finR',.013,-.006,.011) }
}
export type MudHopperJoints = ReturnType<typeof mudHopperJoints>
export type MudHopperSkin = ReturnType<typeof mudHopperSkin>
const bronze = color(0x947044), jade = color(0x337c72), sand = color(0xffd592), glint = color(0x80efda)
const mud: Paint = (p,top) => {
  const dapples = Math.cos(534*p.x+6*top)*Math.sin(820*p.z)
  const side = mix(bronze,jade,.48+.47*Math.sin(304*p.x))
  return mix(mix(side,sand,smooth(-top,.12,.68)),glint,smooth(dapples,.73,1))
}

export function mudHopperSkin(ctx: Coat,j: MudHopperJoints) {
  const skin = {rings:16,steps:2,grain:.08}
  const body = new Sculpt(ctx,j.body,'Reed bars')
  body.loft([[-.036,0,0,.002],[-.026,0,0,.0115,.007],[-.012,0,0,.014,.011],
    [.009,0,0,.017,.014],[.022,0,0,.016,.014],[.032,0,0,.003]],mud,skin)
  const head = new Sculpt(ctx,j.head,'Mud hopper cheeks')
  head.loft([[-.011,0,0,.004],[0,0,0,.016,.015],[.012,0,0,.017,.019],
    [.02,-.002,0,.012,.016],[.026,-.004,0,.005,.009]],mud,skin)
  const eyes = new Sculpt(ctx,j.head,'Hopper eyes',true)
  for (const s of sides) {
    head.oval([.01,.014,s*.008],[.008,.009,.008],bronze,0,8)
    eyes.oval([.013,.018,s*.009],[.006,.006,.006],0xefbc59,0,8)
    eyes.oval([.016,.019,s*.012],[.004,.004,.004],0x1a2633,0,7)
    eyes.oval([.018,.021,s*.014],[.001,.001,.001],0xffffff,0,5)
  }
  // At rest the flag lies aft. A negative rotation about Z raises its tip.
  const flag = new Sculpt(ctx,j.finBack,'Kingfisher flag')
  flag.loft([[.003,0,0,.003,.001],[0,0,0,.009,.0015],[-.011,.002,0,.012,.0014],
    [-.023,.003,0,.011,.001],[-.03,.004,0,.003,.0007]],
  (p,top) => mix(mix(jade,glint,.5+.48*Math.cos(831*p.x)),sand,smooth(-top,.69,.88)),skin)
  const tail = new Sculpt(ctx,j.tail,'Rounded fan')
  tail.loft([[-.044,.002,0,.004,.001],[-.04,0,0,.0115,.002],[-.027,0,0,.005,.002],
    [-.015,0,0,.007,.004],[0,0,0,.0115,.007],[.009,0,0,.004]],mud,{...skin,rings:12})
  function fin(pivot: Group,s: number) {
    const part = new Sculpt(ctx,pivot,'Walking paddle')
    part.loft([[0,0,-s*.004,.005],[.002,-.003,s*.007,.006],[-.003,-.009,s*.014,.006,.009],
      [-.009,-.013,s*.019,.002,.0115],[-.017,-.014,s*.023,.001,.005]],sand,
    {...skin,rings:10,axis:[s,0,0]})
    return part.finish()
  }
  return {body:body.finish(),head:head.finish(),finBack:flag.finish(),tail:tail.finish(),
    finL:fin(j.finL,-1),finR:fin(j.finR,1),eyes:eyes.finish()}
}
