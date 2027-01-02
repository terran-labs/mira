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
  [-450,65,0,0],[-446,65,1,1,4,3],[-438,64,2,1.5,9,6],
  [-424,63,4,2,14,10],[-405,62,6,3,18,12],[-379,60,9,4,21,15],
  [-352,60,11,5,23,16],[-326,61,14,6,24,16],[-298,61,16,7,24,16],
  [-272,60,18,9,23,15],[-247,58,20,11,21,13],[-223,56,22,13,20,11],
  [-201,54,24,16,19,9],[-182,52,26,19,18,6],[-163,51,28,23,16,3],
  [-146,51,30,28,14],[-128,51,32,32,12],[-119,51,33,34,11],
  [-83,52,35,37,9],[-68,52,36,38,8],[-52,52,37,39,7],
  [-35,52,37.5,40,6],[-18,52,38,41,5],[0,52,38,41,4],
  [19,52,38,41,3],[38,53,38,41,2],[57,53,37,40,1],
  [76,54,36,39],[94,55,35,38],[111,56,34,37],[126,57,33,37],
  [138,58,33,37],[174,61,32,39],[185,63,32,43],[194,65,32,48],
  [205,67,32,54],[218,69,31,58],[233,71,30,60],[246,72,28,59],
  [257,73,26,56],[267,74,24,52],[276,74,21,46],[284,74,18,38],
  [291,74,15,30],[296,74,11,21],[299,74,6,12],[300,74,0,0],
]

function trunk(surface: Surface, rig: NewtRig) {
  const n = surface.mobile ? 24 : 32
  const umber = color(0x844c43), clay = color(0xb9755c), cream = color(0xf9c99a)
  const veil = color(0xd99880)
  const openings: number[][] = []
  let last: number[] = []
  for (const [x,h,r,w,d=0,b=0] of profile) {
    const ring: number[] = []
    for (let j=0; j<(r?n:1); j++) {
      const a = 2*Math.PI*j/n, y = Math.cos(a), z = Math.sin(a)
      const edge = (y>0?d:b) * Math.pow(Math.abs(y), 42)
      const crown = smooth(x,184,230)*(1-smooth(x,263,300))
      const cheek = crown * Math.pow(Math.abs(z),4)
      const p = new V(x,h+r*y+Math.sign(y)*edge+cheek*2, w*z*(1+.075*cheek*y)).multiplyScalar(.001)
      const shade = mix(clay,umber,smooth(y,-.33,.85))
        .lerp(cream,smooth(-y,.12,.8)).lerp(veil,smooth(edge,0,10))
      ring.push(surface.point(p,shade,rig.hide,1,y))
    }
    if (last.length===1) ring.forEach((v,j)=>surface.tri(last[0],ring[(j+1)%n],v))
    else if (ring.length===1) last.forEach((v,j)=>surface.tri(v,last[(j+1)%n],ring[0]))
    else if (x===174 || x===-83) {
      const span = Math.round(n/16)
      const omit = new Set<number>()
      for (const s of sides) {
        const mid = s>0 ? n/4+1 : 3*n/4-1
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
  const flesh = color(0xae6c58), pad = color(0xeeb28d), pink = color(0xffceaa)
  for (const l of rig.legs) {
    const {pivot,knee,foot,side:s,fore} = l
    const ankle = foot.clone().addScaledVector(up,l.ankle)
    const upper = knee.clone().sub(pivot), lower = ankle.clone().sub(knee)
    const hold = strand(rig.root,rig.hide,[
      {bone:l.arm,at:pivot,way:upper,soft:.025},
      {bone:l.shin,at:knee,way:upper.clone().normalize().add(lower.clone().normalize()),soft:.017},
      {bone:l.paw,at:ankle,way:lower,soft:.009},
    ])
    const between = (a:T.Vector3,b:T.Vector3,u:number) => a.clone().lerp(b,u)
    const out = new V(fore?.76:-.29,0,s*(fore?.65:.957))
    const palm = foot.clone().addScaledVector(up,.005).addScaledVector(out,.012)
    const rows: Row[] = [
      [between(pivot,knee,.42),fore?.015:.018],[between(pivot,knee,.68),fore?.013:.015],
      [between(pivot,knee,.88),.011],[knee,.0105],[between(knee,ankle,.2),.010],
      [between(knee,ankle,.49),.0095],[between(knee,ankle,.76),.0076],
      [ankle,.0068],[between(ankle,palm,.52),.006,.009],[palm,.005,.012],
      [palm.clone().addScaledVector(out,.007),0],
    ]
    const rim = openings[(fore?2:0)+(s>0?1:0)]
    surface.sweep(rows,surface.mobile?7:9,hold,flesh,pad,new V(-1),rim)
    const toes = fore ? [.019,.028,.031,.023] : [.019,.027,.033,.03,.022]
    toes.forEach((length,i) => {
      const angle = (i-(toes.length-1)/2)*.46
      const dir = out.clone().applyAxisAngle(up,s*angle)
      const root = palm.clone().addScaledVector(out,-.004).addScaledVector(dir,.008)
      const toe = (t:number,h:number) => root.clone().addScaledVector(dir,t*length).setY(h)
      surface.sweep([[root,.0038],[toe(.44,.0035),.0031],[toe(.86,.0024),.0023],
        [toe(.96,.002),.002],[toe(1,.002),0]],surface.mobile?4:5,
        fixed(rig.root,l.paw),pad,pink,up)
    })
  }
}

function plumes(surface: Surface, rig: NewtRig) {
  const stem = color(0xb34750), blush = color(0xffaaa0), blood = color(0xe26065)
  for (const {at,end,s,i,hold} of rig.gills) {
    const lift = new V(-.006,.009-i*.002,s*.007)
    const along = (t:number) => at.clone().lerp(end,t).addScaledVector(lift,4*t*(1-t))
    const rows: Row[] = []
    for (let k=0;k<=7;k++) rows.push([along(k/7),.008*(1-k/7)**.8])
    surface.sweep(rows,surface.mobile?5:7,hold,stem,blush,up,undefined,true)
    const barbs = surface.mobile ? 12 : 17
    for (const sign of sides) for (let j=0;j<barbs;j++) {
      const t = .12+.79*(j+.24*sign)/barbs
      const p = along(t), dir = along(t+.01).sub(p).normalize()
      const across = new V(0,1,-s*.42).addScaledVector(dir, -dir.y+dir.z*s*.42).normalize()
      const length = (.009+.012*4*t*(1-t))*(1-.42*t)*(1+.11*((j*7+i)%5-2))
      const tip = p.clone().addScaledVector(across,sign*length).addScaledVector(dir,.017)
      const mid = p.clone().lerp(tip,.53).addScaledVector(across,sign*.003)
      const point = (p:T.Vector3, offset:number, c:T.Color) =>
        surface.point(p.clone().addScaledVector(dir,offset),c,hold)
      const a = point(p,-.0029,stem), b = point(p,.0029,blood)
      const c = point(mid,-.0018,blood), d = point(mid,.0018,blush)
      const e = point(tip,0,blush)
      surface.tri(a,b,c)
      surface.tri(c,b,d)
      surface.tri(c,d,e)
    }
  }
}

function face(surface: Surface, rig: NewtRig) {
  const hold = fixed(rig.root,rig.head)
  for (const s of sides) {
    const eye = new V(.261,.086,s*.05)
    const axis = new V(.44,.39,s*.81).normalize()
    const u = new V().crossVectors(up,axis).normalize(), v = new V().crossVectors(axis,u)
    let prev: number[] = []
    const n = surface.mobile?12:16
    for (const [radius,height,shade] of [
      [15,-5,0x995541],[12,1,0xc6825c],[10,2,0x572b25],[9,3,0x271313],
      [8,4,0xc87a31],[6.1,5.3,0xffb862],[5.7,5.6,0x241018],[0,7,0x0d1015],
    ]) {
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
    const nostril = new V(.291,.084,s*.022)
    surface.sweep([[nostril.clone().addScaledVector(axis,-.004),.0033],[nostril,.0026],
      [nostril.clone().addScaledVector(axis,.0015),0]],7,hold,color(0x995541),color(0x361a19),up)
  }
}

export function buildNewt(mobile = false) {
  const rig = newtRig()
  const surface = new Surface(rig.bones,mobile)
  const openings = trunk(surface,rig)
  feet(surface,rig,openings)
  plumes(surface,rig)
  face(surface,rig)
  const mesh = new T.SkinnedMesh(surface.finish(),newtSkin(mobile))
  rig.root.add(mesh)
  rig.root.updateMatrixWorld(true)
  mesh.bind(new T.Skeleton(rig.bones as T.Bone[]))
  return {rig,mesh,root:rig.root}
}
