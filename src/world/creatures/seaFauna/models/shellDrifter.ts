import { Vector3, type Group } from 'three/webgpu'
import { Sculpt, color, joint, mix, sides, smooth, type Coat } from '../../worldFauna/sculpt'
import { fixed, strand } from '../../worldFauna/skin'

export function shellDrifterJoints(root: Group, scale = 1) {
  root.scale.setScalar(scale)
  const shell = joint(root,'shell')
  const hood = joint(shell,'hood',0,-.046)
  const tentacles = joint(hood,'tentacles',.029,-.009)
  // The two feelers of each pair move together at first, then part at the tips.
  const arms = sides.flatMap(s => [0,1,2].map(i => {
    const z = s*(.004+.009*i)
    const base = joint(tentacles,'Arm',.009,0,z)
    const tip = joint(base,'Curl',.028,-.006)
    return {s,i,z,base,tip}
  }))
  return { shell, hood, tentacles, arms }
}
export type ShellDrifterJoints = ReturnType<typeof shellDrifterJoints>
export type ShellDrifterSkin = ReturnType<typeof shellDrifterSkin>
const copper = color(0xb8522c), ivory = color(0xffebc3), wine = color(0x6e3446), iris = color(0xd29a53)

export function shellDrifterSkin(ctx: Coat, j: ShellDrifterJoints) {
  const { shell, hood, tentacles } = j
  const coat = new Sculpt(ctx,shell,'Chambered spiral',false,fixed(shell,shell))
  // A logarithmic centreline. Adjacent turns meet where the outer edge
  // of the smaller turn reaches the inner edge of the next.
  const coil: number[][] = []
  const growth = .183
  const thickness = Math.tanh(Math.PI*growth) + .033
  const sections = 34
  for (let i=0;i<=sections;i++) {
    const a = (i-sections)*Math.PI/9
    const r = .059*Math.exp(growth*a)
    const lip = i===sections ? 1.09 : 1
    coil.push([-.009+r*Math.sin(a),.011-r*Math.cos(a),0,r*thickness*lip,.78*r*lip])
  }
  coat.loft(coil,(_p,h,side,t) => {
    // Each rust bar curves over the outside of the chamber and narrows
    // to a point towards the preceding whorl.
    const bar = Math.cos(t*sections*2.09 + 1.73*h + .45*Math.sin(t*29))
    const bands = smooth(bar,-.41,.36)*(1-smooth(h,.12,.91))
    const nacre = mix(ivory,copper,bands*(1-smooth(t,.973,1)))
    return mix(wine,nacre,(.62+.38*smooth(t,0,.3))*(1-.29*smooth(h,.64,1)) + .05*Math.abs(side))
  },{rings:14,nearRings:18,steps:2,grain:.08})

  // The first chamber sits inside the first turn. It spans both cheeks
  // and tucks under the whorl, so even an oblique view ends on nacre.
  coat.loft([[-.021,.011,0,.001,.001],[-.017,.011,0,.009,.005],
    [-.009,.011,0,.012,.006],[0,.011,0,.009,.005],[.003,.011,0,.001,.001]],
  (_p,_h,side) => mix(copper,ivory,.16+.54*side*side),{rings:6,steps:1})

  const cut = (bone: Group, x: number, soft: number) =>
    ({ bone, at:new Vector3(x,0,0), way:new Vector3(1,0,0), soft })
  coat.over(strand(shell,shell,[cut(hood,-.001,.016)]))
  coat.loft([[-.025,-.041,0,.009,.022],[-.012,-.045,0,.022,.038],[.002,-.042,0,.029,.041],
    [.017,-.036,0,.03,.043],[.032,-.034,0,.026,.038],[.046,-.033,0,.019,.031],
    [.054,-.035,0,.009,.021],[.056,-.038,0,.003,.009]],
  (p,h) => {
    const fleck = Math.cos(p.x*397+Math.sin(p.z*224))*Math.sin(p.z*332)
    return mix(ivory,wine,smooth(h,-.35,.71)*(.53+.41*fleck))
  },{rings:14,nearRings:16,steps:2,grain:.13})
  const eyes = new Sculpt(ctx,shell,'Drifter eyes',true,fixed(shell,hood))
  for (const s of sides) {
    eyes.oval([.026,-.04,s*.039],[.011,.01,.007],iris,.08,10)
    eyes.oval([.03,-.039,s*.043],[.006,.006,.004],0x21152a,0,8,true)
    eyes.oval([.032,-.036,s*.046],[.0015,.0014,.0011],ivory,0,6,'only')
  }
  const palm = strand(shell,hood,[cut(tentacles,.027,.012)])
  coat.over(palm)
  coat.oval([.03,-.054,0],[.017,.013,.029],ivory,0,9)
  for (const {s,i,z,base,tip} of j.arms) {
    coat.over(strand(shell,palm,[cut(base,.038,.012),cut(tip,.066,.022)]))
    for (const k of sides) {
      const y = -.056 + k*.005
      const out = z + s*k*.0022
      const reach = .111 - .007*i + .004*k
      coat.loft([[.026,y,out,.004],[.042,y-.003,out*1.15,.0034],
        [.063,y-.008+.004*k,out*1.43,.0027],[.082,y-.01+.009*k,out*1.64,.0019],
        [reach,y+.012*k-.002*i,out*1.82,.00055]],
      (_p,_h,_s,t) => mix(ivory,copper,.69*smooth(t,.18,1)),
      {rings:6,steps:2,grain:.09,near:k<0 ? 'only' : true})
    }
  }
  const body = coat.finish(false, geometry => {
    // The first loft is the spiral. Its bands mirror across z = 0, so
    // the diagonals between successive rings must mirror there too.
    // Keep the smooth loft normals and stop at the first end cap.
    const index = geometry.index!.array, p = geometry.attributes.position
    for (let i = 0; i + 5 < index.length; i += 6) {
      const a = index[i], b = index[i+1], c = index[i+2], d = index[i+5]
      if (b !== a+1 || c !== d+1 || index[i+3] !== a || index[i+4] !== c) break
      if (p.getZ(a) + p.getZ(b) < 0) {
        // ABC, ACD become ABD, BCD with the same outward winding.
        index[i+2] = d
        index[i+3] = b
      }
    }
  })
  return { shell:body, eyes:eyes.finish() }
}

/** Several breaths to look out from the lip, then a long, easy return. */
export function flexDrifter(j: ShellDrifterJoints, w: number, puff: number) {
  const reach = smooth(-Math.cos(.22*w),-.79,.67)
  j.hood.position.set(-.024*(1-reach),-.046+.007*(1-reach),0)
  j.hood.scale.setScalar(.69+.31*reach)
  j.hood.rotation.z = .1*puff + .12*reach*Math.sin(.44*w)
  j.tentacles.position.x = .012 + .017*reach
  j.tentacles.rotation.set(.08*Math.sin(w*.7),.1*Math.sin(w*.9+1),-.25*puff+.12*Math.sin(w*.5))
  j.tentacles.scale.setScalar((.14+.86*reach)*(1-.12*puff))
  for (const {i,s,base,tip} of j.arms) {
    const phase = .84*w - .9*i + .56*s
    base.rotation.set(.12*s*Math.sin(phase),-.14*s*Math.cos(phase),.18*Math.sin(phase+.6))
    tip.rotation.set(0,-s*.21*Math.sin(phase-.68),.38*Math.cos(phase-1.2)+.45*(1-reach))
  }
}
