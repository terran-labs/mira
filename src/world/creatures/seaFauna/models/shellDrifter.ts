import type { Group } from 'three/webgpu'
import { Sculpt, color, joint, mix, sides, smooth, type Coat } from '../../worldFauna/sculpt'

export function shellDrifterJoints(root: Group, scale = 1) {
  root.scale.setScalar(scale)
  const shell = joint(root,'shell')
  const hood = joint(shell,'hood',.012,-.039)
  return { shell,hood,tentacles:joint(hood,'tentacles',.037,-.009) }
}
export type ShellDrifterJoints = ReturnType<typeof shellDrifterJoints>
export type ShellDrifterSkin = ReturnType<typeof shellDrifterSkin>
const copper = color(0xb8522c), ivory = color(0xffebc3), wine = color(0x6e3446), iris = color(0xd29a53)

export function shellDrifterSkin(ctx: Coat,j: ShellDrifterJoints) {
  const shell = new Sculpt(ctx,j.shell,'Chambered spiral')
  const hood = new Sculpt(ctx,j.hood,'Speckled hood')
  const tentacles = new Sculpt(ctx,j.tentacles,'Drifting feelers')
  const eyes = new Sculpt(ctx,j.hood,'Drifter eyes',true)
  const coil: number[][] = []
  // The radius nearly triples with each revolution. The last chamber opens
  // towards the hood, with bars swept backwards towards the umbilicus.
  for (let i=0;i<=28;i++) {
    const a = (i-28)*Math.PI/8
    const r = .055*Math.exp(.18*a)
    coil.push([-.021+r*Math.cos(a-.91),r*Math.sin(a-.91),0,.72*r,.93*r])
  }
  shell.loft(coil,(_p,top,side,t) => {
    const stripe = Math.sin(105*t+1.8*top+Math.abs(side))
    return mix(wine,mix(ivory,copper,smooth(stripe,-.3,.47)*smooth(top,-.84,.32)),smooth(t,0,.27))
  },{rings:16,steps:2,grain:.11})
  hood.loft([[-.034,0,0,.008,.021],[-.013,.009,0,.03,.044],[.008,.013,0,.035,.047],
    [.027,.012,0,.032,.04],[.045,.014,0,.018,.03],[.056,.013,0,.006,.014]],
  (p,top) => mix(ivory,wine,smooth(top,-.28,.81)*(.6+.38*Math.cos(512*p.x)*Math.sin(370*p.z))),
  {rings:16,steps:3,grain:.14})
  tentacles.oval([0,0,0],[.018,.016,.029],ivory,0,9)
  for (const s of sides) {
    eyes.oval([.021,.007,s*.043],[.01,.009,.007],iris,0,9)
    eyes.oval([.024,.006,s*.047],[.005,.005,.004],0x21152a,0,7)
    for (let i=0;i<6;i++) {
      const q = i/5, z = s*(.003+.023*q), lift = .019*Math.sin(i*4)
      tentacles.loft([[-.005,0,z,.0032],[.015,-.004,1.1*z,.0031],[.03,-.009+lift*.45,1.26*z,.0024],
        [.051-.01*q,-.009+lift,1.5*z,.0016],[.069-.017*q,.001+lift,1.73*z,.0006]],
      (_p,_h,_s,t) => mix(ivory,copper,.75*smooth(t,.22,1)),{rings:7,steps:2,grain:.09})
    }
  }
  return {shell:shell.finish(),hood:hood.finish(),tentacles:tentacles.finish(),eyes:eyes.finish()}
}
