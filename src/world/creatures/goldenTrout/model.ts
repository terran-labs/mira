import * as T from 'three/webgpu'
import { drain, type SliceStep } from '../../../core/sliced'
import { type panels, troutUV } from './pigment'

const {sin,cos,PI,max,min}=Math
const lerp=T.MathUtils.lerp, smooth=T.MathUtils.smoothstep
type Point=[number,number,number]
type Weight=[number,number,number]
type Panel=keyof typeof panels

// Centimetres from the snout. The jaw closes against the first five
// sections. Keep the shoulders full and pinch the wrist of the tail.
const profile=[
  [0,-.31,-.31,0],[.19,.32,-.54,.8],[.86,.97,-.82,1.32],[2.2,1.48,-1.09,1.73],
  [3.7,1.94,-1.53,1.99],[5.5,2.54,-2.28,2.22],[7.6,3.12,-2.96,2.42],
  [10,3.61,-3.6,2.61],[14,4.02,-4.16,2.76],[18,4.17,-4.25,2.61],
  [21,4.06,-4.03,2.34],[25,3.59,-3.57,2.06],[29,2.83,-2.92,1.64],
  [32,2.16,-2.13,1.21],[35,1.64,-1.59,.9],[37.3,1.69,-1.62,.65],
  [38.6,1.37,-1.36,.195],[39.55,0,0,0],
]
const mandible=[
  [0,-.34,-.34,0],[.19,-.39,-.97,.8],[1,-.53,-1.35,1.11],
  [2.2,-.87,-1.77,1.47],[3.7,-1.36,-2.12,1.73],[5.5,-1.68,-2.51,1.8],
  [7.6,-1.44,-2.74,1.49],[8.6,-2.2,-2.2,0],
]

function sample(rows:number[][],f:number) {
  const i=min(Math.floor(f),rows.length-2),u=f-i
  return rows[i].map((b,j)=>{
    const a=rows[max(0,i-1)][j], c=rows[i+1][j], d=rows[min(i+2,rows.length-1)][j]
    return b+.5*u*(c-a+u*(2*a-5*b+4*c-d+u*(3*(b-c)+d-a)))
  })
}

export function goldenTroutRig() {
  const root=new T.Group(), bones:T.Group[]=[], bind:Point[]=[]
  function joint(name:string,parent:number,x:number,y=0,z=0) {
    const bone=new T.Group(), p=bind[parent] ?? [22.5,0,0]
    bone.name=name
    bone.position.set((x-p[0])*.01,(y-p[1])*.01,(z-p[2])*.01)
    const host=bones[parent] ?? root
    host.add(bone)
    bind.push([x,y,z])
    return bones.push(bone)-1
  }
  const breast=joint('Shoulder',-1,15)
  const head=joint('Skull',breast,10),jaw=joint('Lower jaw',head,5.4,-1.44)
  const back=joint('Back',breast,20),loin=joint('Loin',back,26)
  const wrist=joint('Caudal peduncle',loin,32),fan=joint('Caudal rays',wrist,37.4)
  const dorsal=joint('Dorsal',breast,18.2,3.6),anal=joint('Anal',loin,27.4,-2.59)
  const paired=[-1,1].map(side=>({
    side, gill:joint('Gill cover',head,5.6,.1,side*1.94),
    breastFin:joint('Pectoral',breast,9.67,-1.69,side*2.22),
    bellyFin:joint('Pelvic',back,20.9,-3.45,side*.96),
  }))
  root.updateMatrixWorld(true)
  function pose(beat:number,breath:number,fold:number,bend:number,roll:number) {
    bones[breast].rotation.set(roll,.038*sin(beat),0)
    bones[head].rotation.y=.06*sin(beat+.9)-.18*bend
    bones[jaw].rotation.z=.17*breath
    for (const {side,gill,breastFin,bellyFin} of paired) {
      bones[gill].rotation.y=-side*(.017+.083*(1-breath))
      bones[breastFin].rotation.y=-side*(1-fold)*(.42+.16*sin(beat+side))
      bones[bellyFin].rotation.y=-side*(1-fold)*.29
    }
    bones[dorsal].rotation.z=-.85*fold
    bones[anal].rotation.z=.51*fold
    bones[back].rotation.y=.087*sin(beat-.9)+.22*bend
    bones[loin].rotation.y=.15*sin(beat-1.62)+.41*bend
    bones[wrist].rotation.y=.23*sin(beat-2.4)+.44*bend
    bones[fan].rotation.y=.32*sin(beat-3.12)+.23*bend
  }
  return {root,bones,pose,head,jaw,breast,back,loin,wrist,fan,dorsal,anal,paired}
}

export function goldenTroutGeometry(rig:ReturnType<typeof goldenTroutRig>,level:0|1|2) {
  return drain(goldenTroutGeometrySteps(rig, level))
}

export function* goldenTroutGeometrySteps(rig:ReturnType<typeof goldenTroutRig>,level:0|1|2): Generator<SliceStep, T.BufferGeometry> {
  const positions:number[]=[], colors:number[]=[], uv:number[]=[], faces:number[]=[]
  const index:number[]=[], weights:number[]=[]
  const {head,jaw,breast,back,loin,wrist,fan,dorsal,anal,paired}=rig
  const color=new T.Color()
  const sides=[28,16,10][level],steps=[3,2,1][level]
  const fixed=(bone:number):Weight=>[bone,bone,0]
  function spine(x:number):Weight {
    if (x<15) return [head,breast,smooth(x,8.4,14)]
    if (x<23) return [breast,back,smooth(x,16,23)]
    if (x<29) return [back,loin,smooth(x,23,29)]
    if (x<35) return [loin,wrist,smooth(x,29,35)]
    return [wrist,fan,smooth(x,35,40)]
  }
  function point([x,y,z]:Point,[a,b,t]:Weight,panel?:Panel,u=x/40,v=.5+y*.1,tint=0xffffff) {
    const id=positions.length/3
    // Short, rounded snout. Carry the lips and nostrils with the skull.
    const fore=x+.91*(1-smooth(x,0,5.6))
    positions.push(.01*(fore-22.5),.01*y,.01*z)
    index.push(a,b,0,0)
    weights.push(1-t,t,0,0)
    uv.push(...(panel ? troutUV(panel,u,v) : [.985,.82]))
    color.set(tint)
    colors.push(color.r,color.g,color.b)
    return id
  }
  function quad(a:number,b:number,c:number,d:number,flip=false) {
    if (a!==b && a!==c && b!==c) faces.push(a,flip ? c : b,flip ? b : c)
    if (a!==c && a!==d && c!==d) faces.push(a,flip ? d : c,flip ? c : d)
  }
  // Both poles collapse to a single vertex. Every loop is closed, including
  // the thin rim of the gill cover and the wet inner surface of the lip.
  function shell(n:number,count:number,vertex:(i:number,a:number)=>number,flip=false) {
    let last:number[]=[]
    for (let i=0;i<=n;i++) {
      const ring=i===0 || i===n ? Array<number>(count).fill(vertex(i,0)) :
        Array.from({length:count},(_,j)=>vertex(i,2*PI*j/count))
      if (i) for (let j=0;j<count;j++) {
        const k=(j+1)%count
        quad(last[j],ring[j],ring[k],last[k],flip)
      }
      last=ring
    }
  }
  for (const rows of [profile,mandible]) {
    const lower=rows===mandible
    shell(steps*(rows.length-1),sides,(i,a)=>{
      const [x,high,low,w]=sample(rows,i/steps)
      const oral=lower ? sin(a) : -sin(a)
      const inset=1-smooth(x,3.92,6.52)
      // A rounded lip with a broad, nearly flat inside surface. Carry
      // the same UVs round the rim so that a shut mouth has a hairline.
      const inside=oral<=0 ? .5+.5*oral : .5+.5*(1-(1-oral)**8)
      const u=lerp(.5+.5*oral,inside,inset)
      const y=lower ? lerp(low,high,u) : lerp(high,low,u)
      const z=w*cos(a)*(lower ? 1-.16*smooth(x,3.5,6.2) : 1)
      const lip=oral>.29 && x<5.22
      return point([x,y,z],lower ? [jaw,head,smooth(x,3.46,5.91)] : spine(x),
        'flank',x/40,y*.1+.5,lip ? 0x5b3529 : lower ? 0xffedb0 : 0xffffff)
    })
    if (level === 0) yield
  }
  function oval(center:Point,radii:Point,bone:number,tint:number) {
    const n=[6,4,3][level]
    shell(n,n*2,(i,a)=>{
      const t=i*PI/n
      return point([center[0]-radii[0]*cos(t),center[1]+radii[1]*sin(t)*sin(a),
        center[2]+radii[2]*sin(t)*cos(a)],fixed(bone),undefined,0,0,tint)
    })
  }
  // Ray from base to tip (u), swept from leading to trailing edge (v).
  // Join the two membranes all the way round. Keep the fin base buried
  // inside its host and gradually transfer the outer rays to the hinge.
  function fin(panel:Panel,axis:Point,base:number,hinge:number,
      surface:(u:number,v:number)=>Point,reverse=false) {
    const m=[6,4,2][level],n=(panel==='tail' ? [22,14,7] : [12,7,4])[level]
    const start=positions.length/3
    const stride=n+1,layer=stride*(m+1)
    for (const sign of [1,-1]) for (let i=0;i<=m;i++) for (let j=0;j<=n;j++) {
      const u=i/m,v=j/n
      const corner=smooth(u,.72,1)*(1-smooth(min(v,1-v),0,.21))
      const p=surface(u-corner*(panel==='paired' ? .119 : .055),v+corner*(.5-v)*.088)
      const taper=min(1,(1-u)*9,v*14,(1-v)*14)
      const thickness=sign*(.006+taper*(.033+(panel==='tail' ? .306 : .145)*(1-u)**2+.029*sin(PI*u)*cos(j*PI)))
      for (let k=0;k<3;k++) p[k]+=axis[k]*thickness
      const support:Weight=hinge===base ? spine(p[0]) : [base,hinge,smooth(u,0,.75)]
      const q=point(p,support,panel,u,v)
      if (i && j) quad(q-stride-1,q-1,q,q-stride,reverse!== (sign<0))
    }
    function rim(a:number,b:number) { quad(a,b,b+layer,a+layer,!reverse) }
    for (let i=0;i<m;i++) {
      const a=start+i*stride
      rim(a,a+stride)
      rim(a+n+stride,a+n)
    }
    for (let j=0;j<n;j++) {
      const a=start+j
      rim(a+stride*m,a+stride*m+1)
      rim(a+1,a)
    }
  }
  fin('tail',[0,0,1],wrist,fan,(u,v)=>{
    const h=v*2-1
    return [36.45+u*(7.05+1.22*h*h)-.2*h*u,
      h*(1.38+u*3.46)-.18*u+.22*u*sin(2*PI*v),0]
  })
  fin('dorsal',[0,0,1],breast,dorsal,(u,v)=>[
    16.35+6.45*v+u*(2.55+1.16*v),3.43-.31*v+u*(3.72-2.24*v+.66*sin(v*PI)) ,0],true)
  fin('adipose',[0,0,1],wrist,wrist,(u,v)=>[
    31.87+1.98*v+u*1.38,1.72-.25*v+u*(1.11+.47*sin(PI*v)-.41*v),0],true)
  fin('dorsal',[0,0,1],loin,anal,(u,v)=>[
    26.1+4.6*v+u*(3.57-1.45*v),-2.61+.98*v-u*(3.28-1.41*v+.28*sin(PI*v)),0])
  if (level === 0) yield
  for (const {side,gill,breastFin,bellyFin} of paired) {
    const n=[14,7,4][level]
    shell(n,n*2,(i,a)=>{
      const t=i*PI/n
      const x=6.89-2.22*cos(t)+.24*sin(t)*sin(a)
      const y=-.31+2.46*sin(t)*sin(a)
      const z=side*(1.56+.207*(x-6)+.54*sin(t)*cos(a)-.14*y*y)
      return point([x,y,z],[head,gill,smooth(x,5.2,8)],'flank',x/40,y*.1+.5,
        i===n-1 ? 0xe4b38f : 0xffffff)
    },side<0)
    const Z=side
    // One domed eye. The iris and pupil share edges instead of stacking
    // intersecting spheres. Tilt it forward to follow the taper of the skull.
    const rings=[
      [0,-.52,0x55301c],[1.13,-.24,0x715327],[1.01,.07,0x725727],
      [.93,.15,0x332418],[.845,.187,0x261f15],[.808,.202,0xb8771c],
      [.661,.264,0xf9cf66],[.624,.279,0x131f23],[.4,.359,0x091418],[0,.392,0x090e13],
    ]
    shell(rings.length-1,[30,18,10][level],(i,a)=>{
      const [radius,d,tint]=rings[i],x=radius*cos(a),y=radius*sin(a)
      return point([3.49+x-.25*d,.55+y*.96+.18*d,Z*(1.82+d+.235*x-.21*y)],
        fixed(head),undefined,0,0,tint)
    },side>0)
    if (level<2) {
      oval([3.17,.92,2.067*Z],[.149,.116,.072],head,0xfffbd3)
      oval([1.46,.46,1.026*Z],[.22,.124,.19],head,0x483420)
    }
    fin('paired',[0,0,Z],breast,breastFin,(u,v)=>[
      9.14+.83*v+u*(4.6+.98*sin(PI*v)-.52*v),
      -2.03+.97*v-u*(2.04-1.76*v+.48*sin(PI*v)),
      Z*(1.41+.12*v+1.39*(1-(1-u)**4)+.51*u)],side<0)
    fin('paired',[0,0,Z],back,bellyFin,(u,v)=>[
      19.51+2.19*v+u*(3.42-.38*v),
      -3.52+.41*v-u*(2.65-1.41*v+.16*sin(v*PI)),
      Z*(.86+.74*u)],side<0)
    if (level === 0) yield
  }
  const mesh=new T.BufferGeometry()
  mesh.setIndex(faces)
  mesh.setAttribute('position',new T.Float32BufferAttribute(positions,3))
  mesh.setAttribute('skinIndex',new T.Uint16BufferAttribute(index,4))
  mesh.setAttribute('skinWeight',new T.Float32BufferAttribute(weights,4))
  mesh.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
  mesh.setAttribute('color',new T.Float32BufferAttribute(colors,3))
  mesh.computeVertexNormals()
  // The forehead loops are close together. Area weighting alone leaves
  // their spacing visible in a reflection seen from directly upstream.
  const normal=mesh.getAttribute('normal'), a=new T.Vector3(), b=new T.Vector3()
  const count=steps*(profile.length-1)-1
  const src=normal.clone()
  for (let i=0;i<count;i++) for (let j=0;j<sides;j++) {
    const k=i*sides+1+j
    a.fromBufferAttribute(src,k).multiplyScalar(2)
    if (i) a.add(b.fromBufferAttribute(src,k-sides))
    if (i+1<count) a.add(b.fromBufferAttribute(src,k+sides))
    a.normalize()
    normal.setXYZ(k,a.x,a.y,a.z)
  }
  return mesh
}
