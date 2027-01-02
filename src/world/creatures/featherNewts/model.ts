import * as T from 'three/webgpu'
import { color, mix, sides, smooth } from '../worldFauna/sculpt'
import { fixed, strand } from '../worldFauna/skin'
import { newtRig, type NewtRig } from './rig'
import { Surface, type Row } from './surface'
import { newtSkin } from './skin'

const V = T.Vector3
const up = new V(0,1,0)

// Millimetres along the animal, centre height, flesh depth and breadth
// (radii), then the two membranes. Both grow out of the same section.
const profile = [
  [-450,67,0,0],[-447,65,.6,.5,2,1],[-441,62,1,.8,5,3],
  [-432,59,1.6,1,8,5],[-421,57,2,1.2,11,7],[-407,56,2.6,1.5,14,9],
  [-392,56,3,1.7,17,11],[-377,57,3.7,2,19,12],[-362,59,4.4,2.5,20,13],
  [-347,62,5,3,21,14],[-332,65,6,3.6,23,15],[-317,68,7,4.1,25,16],
  [-302,70,8,4.8,25.55,17],[-287,71,9,5.5,25.1,18],[-272,71,10,6.2,23.65,18],
  [-257,70,11,7,22,17],[-242,68,12,8,20,15],[-227,65,13,9.2,19,13],
  [-212,62,14,10.7,18,11],[-197,59,15,12.5,17,9],[-182,56,16.5,15,15,7],
  [-167,53,18.5,18,13,5],[-153,51,21,21,12,3],[-140,50,24,25,10,1],
  [-128,49,26,28,9],[-119,48,28,30,8],[-83,47,31,33,6],
  [-70,47,32,34,5],[-56,47,33,35,4],[-42,47,33.7,36,3],
  [-28,47,34,36.5,2],[-14,47,34,36.5,1],[0,47,33.8,36.3],
  [15,47,33.5,36],[30,47.5,33,35.5],[45,48,32.5,35],[60,49,32,34.6],
  [75,50,31.5,34],[90,51,31,33.5],[105,52,30.5,33],[122,54,30,33],
  [138,56,29,33],[174,61,25,32],[181,62,25,34],[189,63,27,39],
  [196,65,29,46],[205,67,30,53],[218,69,30,57],[233,71,29,59],
  [246,72,28,58],[257,73,26,56],[267,74,24,52],[276,74,21,46],[284,74,18,38],
  [291,74,15,30],[296,74,11,21],[299,74,6,12],[300,74,0,0],
]

// Keep the same caps and the exact four socket rims at each distance.
const far = new Set([-450,-407,-347,-287,-227,-167,-119,-83,-14,60,138,174,218,267,300])
const mid = new Set([...far,-432,-377,-317,-257,-197,-140,-56,15,94,189,205,246,284,296])

function trunk(surface: Surface, rig: NewtRig) {
  const {level,cave} = surface
  const n = level===2 ? 8 : level===1 ? 12 : surface.mobile ? 20 : 28
  const umber = color(cave?0xe8d4d4:0x955d3e), clay = color(cave?0xffebe8:0xc58a59), cream = color(0xfff5e3)
  const veil = color(cave?0xfff4ef:0xd0dfe4)
  const openings: number[][] = []
  let last: number[] = []
  for (const [ringIndex,[x,h,r,w,d=0,b=0]] of profile.entries()) {
    if (level && !(level===2 ? far : mid).has(x)) continue
    const ring: number[] = []
    for (let j=0; j<(r?n:1); j++) {
      const a = 2*Math.PI*j/n, y = Math.cos(a), z = Math.sin(a)
      // Pinch the two outermost rows into a thin membrane. Its margin
      // follows the edge in the profile independently of the muscle.
      const fin = y>0 ? d : b
      const row = Math.min(j,Math.abs(j-n/2),n-j)
      const blend = smooth(fin,0,7)
      const amount = row===0 ? 1 : row===1 ? .54 : 0
      const wide = row===1 ? T.MathUtils.lerp(w*z, Math.sign(z)*.73,blend) : w*z
      const high = T.MathUtils.lerp(r*y,r*Math.sign(y),amount*blend)
      const edge = amount*fin
      const crown = smooth(x,184,230)*(1-smooth(x,263,300))
      const cheek = crown * Math.pow(Math.abs(z),4)
      const fold = Math.exp(-((x-202)**2/47)) * Math.abs(z)**6
      const groove = Math.max(0,1-Math.abs(y)*1.45) * smooth(x,-100,-65)*(1-smooth(x,95,122))
      const p = new V(x,h+high+Math.sign(y)*edge+cheek*2,
        wide*(1+.075*cheek*y+.08*fold-.024*groove*(ringIndex%2))).multiplyScalar(.001)
      const shade = mix(clay,umber,cave ? smooth(y,.01,.96) : smooth(y,-.18,.8))
        .lerp(cream,smooth(-y,-.06,.51)).lerp(veil,(cave ? Math.sqrt(amount) : amount)*blend)
        .lerp(clay,fold*.48)
      if (!cave) shade.lerp(cream,.72*smooth(x,234,296)*(1-smooth(-y,-.06,.51)))
      ring.push(surface.point(p,shade,rig.hide,1,y))
    }
    if (x>=181 && x<=218) surface.cheek.push(...ring)
    if (last.length===1) ring.forEach((v,j)=>surface.tri(last[0],ring[(j+1)%n],v))
    else if (ring.length===1) last.forEach((v,j)=>surface.tri(v,last[(j+1)%n],ring[0]))
    else if (x===174 || x===-83) {
      const span = Math.round(n/16)
      const omit = new Set<number>()
      for (const s of sides) {
        const mid = (s>0 ? n/4 : 3*n/4) + (level===2 ? 0 : s)
        const rim = []
        for (let k=mid-span;k<=mid+span;k++) {
          rim.push(last[k])
          if (k<mid+span) omit.add(k)
        }
        for (let k=mid+span;k>=mid-span;k--) rim.push(ring[k])
        openings.push([...rim.slice(span),...rim.slice(0,span)])
      }
      for (let j=0;j<n;j++) if (!omit.has(j)) {
        const k = (j+1)%n
        surface.tri(last[j],last[k],ring[j])
        surface.tri(last[k],ring[k],ring[j])
      }
    } else if (last.length) surface.join(last,ring)
    last = ring
  }
  return openings
}

function feet(surface: Surface, rig: NewtRig, openings: number[][]) {
  const {level,cave} = surface
  const flesh = color(cave?0xf5d7d8:0xc18a68), pad = color(cave?0xffe7df:0xf7c6b7), pink = color(0xffe6d8)
  for (const l of rig.legs) {
    const {pivot,knee,foot,side:s,fore} = l
    const ankle = foot.clone().addScaledVector(up,l.ankle)
    const upper = knee.clone().sub(pivot), lower = ankle.clone().sub(knee)
    const hold = strand(rig.root,l.arm,[
      {bone:l.shin,at:knee,way:upper.clone().normalize().add(lower.clone().normalize()),soft:.017},
      {bone:l.paw,at:ankle,way:lower,soft:.009},
    ])
    // The near edge of the upper arm lies almost on the rim. Ramp
    // from the exact trunk weights before letting the elbow pull it.
    const sleeve = (row: number) => {
      if (row>1) return hold
      const share = row===0 ? .23 : .66
      return {
        root:rig.root, bones:rig.bones,
        weigh(p:T.Vector3, amount:number, shares:Map<T.Object3D,number>) {
          rig.hide.weigh(p,amount*(1-share),shares)
          hold.weigh(p,amount*share,shares)
        },
      }
    }
    const between = (a:T.Vector3,b:T.Vector3,u:number) => a.clone().lerp(b,u)
    const out = new V(fore?.76:-.29,0,s*(fore?.65:.957))
    const palm = foot.clone().addScaledVector(up,.005).addScaledVector(out,.012)
    const arc = (a:T.Vector3,b:T.Vector3,c:T.Vector3,t:number) => between(between(a,b,t),between(b,c,t),t)
    const elbow = (t:number) => arc(between(pivot,knee,.38),knee,between(knee,ankle,.62),t)
    const wrist = (t:number) => arc(between(knee,ankle,.77),ankle,palm,t)
    const rows: Row[] = [
      [between(pivot,knee,.32),fore?.014:.016],[elbow(.08),fore?.012:.014],
      [elbow(.24),.0116],[elbow(.36),.011],[elbow(.47),.0104],[elbow(.56),.01],
      [elbow(.68),.0095],[elbow(.83),.0091],[elbow(1),.0085],
      [wrist(.03),.0071],[wrist(.32),.0063],[wrist(.57),.0055,.0067],
      [wrist(.8),.0051,.0083],[palm,.0049,.0103],
      [palm.clone().addScaledVector(out,.004),.003,.008],[palm.clone().addScaledVector(out,.008),0],
    ]
    const rim = openings[(fore?2:0)+(s>0?1:0)]
    if (level===2) {
      surface.sweep([rows[0],rows[4],[palm,.005,.014],
        [palm.clone().addScaledVector(out,.033),0]],3,hold,flesh,pad,new V(-1),rim)
      continue
    }
    const selected = level ? [0,2,4,7,9,11,13,15] : rows.map((_,i)=>i)
    surface.sweep(selected.map(j=>rows[j]),level?5:surface.mobile?6:8,
      i=>sleeve(selected[i]),flesh,pad,new V(-1),rim)
    const toes = fore ? [.019,.028,.031,.023] : [.019,.027,.033,.03,.022]
    toes.forEach((length,i) => {
      const angle = (i-(toes.length-1)/2)*.46
      const dir = out.clone().applyAxisAngle(up,s*angle)
      const root = palm.clone().addScaledVector(out,-.004).addScaledVector(dir,.0055)
      const toe = (t:number,h:number) => root.clone().addScaledVector(dir,t*(length+.0025))
        .addScaledVector(out,.003*t*(1-t)).setY(h)
      const digit: Row[] = [[root,.0032,.0035],[toe(.29,.0036),.00285],[toe(.64,.0026),.0021],
        [toe(.89,.00175),.00175],[toe(.97,.0018),.00126],[toe(1,.0018),0]]
      surface.sweep(level ? [digit[0],digit[2],digit[5]] : digit,
        level?3:surface.mobile?4:5,fixed(rig.root,l.paw),pad,pink,up)
    })
  }
}

function plumes(surface: Surface, rig: NewtRig) {
  const {level,cave} = surface
  const stem = color(cave?0xe36469:0xd37576), blush = color(0xffccc1), blood = color(cave?0xff8078:0xf28b88)
  for (const {at,end,s,i,hold} of rig.gills) {
    const lift = new V(.003,.018-i*.004,s*.012)
    const along = (t:number) => at.clone().lerp(end,t).addScaledVector(lift,4*t*(1-t))
    const rows: Row[] = []
    const knots = level===2 ? [0,.48,1] : level ? [0,.2,.46,.7,1] : [-.05,.045,.11,.2,.32,.49,.65,.83,1]
    for (const t of knots) {
      const base = level ? .006 : .0039
      rows.push([along(t),(base+.0045*Math.exp(-((t+.026)**2)/.005))*(1-t)**.67])
    }
    surface.sweep(rows,level?3:surface.mobile?5:6,hold,stem,blood,up,undefined,knots)
    if (level===2) continue
    // Trade the missing filaments for width, keeping roughly the same
    // total red area as the near fan when it hands off at 25 m.
    const barbs = level ? 14 : surface.mobile ? 16 : 19
    const breadth = level ? 1.35 : 1
    for (const sign of sides) for (let j=0;j<barbs;j++) {
      const noise = Math.sin(17*j+4.6*sign+i*31)
      const t = .156+.79*(j+.29*sign+.17*noise)/barbs
      const p = along(t), dir = along(t+.01).sub(p).normalize()
      const across = new V(0,1,-s*.42).addScaledVector(dir,-dir.y+dir.z*s*.42).normalize()
        .multiplyScalar(sign).applyAxisAngle(dir,s*(sign*.52+.65*t-.27+.16*noise))
      const length = (.011+.017*4*t*(1-t))*(1-.55*t)*(1+.2*noise)
      const row = (u:number,width:number,c:T.Color) => {
        const q = p.clone().addScaledVector(across,length*(1.38*u-.38*u*u))
          .addScaledVector(dir,(.012+.008*t)*u*(.51+.49*u)+width)
        return surface.point(q,c,hold)
      }
      let a = row(0,-.00165*breadth,stem), b = row(0,.00165*breadth,blood)
      const divisions = level || surface.mobile ? 2 : 3
      for (let k=1;k<divisions;k++) {
        const u=k/divisions, w=.00145*(1-.9*u)*breadth
        const c=row(u,-w,blood), d=row(u,w,blush)
        surface.tri(a,b,c)
        surface.tri(c,b,d)
        a=c; b=d
      }
      surface.tri(a,b,row(1,0,blush))
    }
  }
}

function face(surface: Surface, rig: NewtRig) {
  const hold = fixed(rig.root,rig.head)
  for (const s of sides) {
    const eye = new V(.261,.086,s*.049)
    const axis = new V(.39,.67,s*.63).normalize()
    const u = new V().crossVectors(up,axis).normalize(), v = new V().crossVectors(axis,u)
    let prev: number[] = []
    const n = surface.level?7:14
    for (const [radius,height,shade] of [
      [8,-2.5,0xba8173],[6.5,.1,0x8e584c],[5.5,1,0x47292a],
      [4.7,1.65,0x957044],[4.1,2.05,0x392122],[3.4,2.38,0x130e13],[0,2.94,0x090a11],
    ]) {
      if (surface.level && ![8,5.5,3.4,0].includes(radius)) continue
      const center = eye.clone().addScaledVector(axis,height*.001)
      const ring: number[] = []
      for (let k=0;k<(radius?n:1);k++) {
        const a = 2*Math.PI*k/n
        const p = center.clone().addScaledVector(u,radius*.001*Math.cos(a)).addScaledVector(v,radius*.001*Math.sin(a))
        ring.push(surface.point(p,color(shade),hold,-1))
      }
      if (!radius) prev.forEach((a,j)=>surface.tri(a,prev[(j+1)%n],ring[0]))
      else if (prev.length) surface.join(prev,ring)
      prev = ring
    }
    if (surface.level) continue
    const nostril = new V(.291,.083,s*.021)
    surface.sweep([[nostril.clone().addScaledVector(axis,-.004),.0033],[nostril,.0026],
      [nostril.clone().addScaledVector(axis,.0015),0]],7,hold,color(0x995541),color(0x361a19),up)
  }
}

export const newtParams = { length:{lake:.75,cave:.55}, near:25, middle:48 } as const
export type NewtCoat = keyof typeof newtParams.length
export type NewtLevel = 0 | 1 | 2

export function newtLevel(distance:number): NewtLevel {
  return distance<=newtParams.near ? 0 : distance<=newtParams.middle ? 1 : 2
}

export function buildNewt(mobile = false, coat: NewtCoat = 'lake', level: NewtLevel = 0) {
  const rig = newtRig()
  const surface = new Surface(rig.bones,mobile,coat==='cave',level)
  const openings = trunk(surface,rig)
  feet(surface,rig,openings)
  plumes(surface,rig)
  if (level!==2) face(surface,rig)
  const mesh = new T.SkinnedMesh(surface.finish(),newtSkin(mobile,surface.cave))
  rig.root.add(mesh)
  rig.root.updateMatrixWorld(true)
  mesh.bind(new T.Skeleton(rig.bones as T.Bone[]))
  const scale = newtParams.length[coat]/newtParams.length.lake
  rig.root.scale.setScalar(scale)
  rig.root.updateMatrixWorld(true)
  return {rig,mesh,root:rig.root,scale,level,coat}
}
