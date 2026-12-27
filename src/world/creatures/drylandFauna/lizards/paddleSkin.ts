import * as T from 'three/webgpu'
import {
  attribute, float, Fn, If, mix, normalLocal, normalView, positionGeometry, positionLocal, positionView,
  smoothstep, uv, varying, vec3,
} from 'three/tsl'
import { applyCurve } from '../../../curve'
import { DESERT_SHADOWS } from '../../../terrain/biomeFlora/biomeFloraMaterial'
import { plantShadowMask } from '../../../terrain/plantShadows'
import { rootInGround, usePlantIrradiance } from '../../../terrain/vegBlend'

// The blade's grid can also wrap once around a stock. One more instance
// per fan, in the same draw. From buried sand lip to old overlapping bases.
const profile=[
  [.44,-.085],[.34,.002],[.235,.04],[.173,.058],[.138,.076],
  [.145,.123],[.129,.182],[.067,.169],[.001,.128],
]
function sheathVertex(turn:number,up:number) {
  const a=turn*2*Math.PI
  const i=Math.min(7,Math.floor(up*8)), k=up*8-i
  const radius=profile[i][0]*(1-k)+profile[i+1][0]*k
  const y=profile[i][1]*(1-k)+profile[i+1][1]*k
  const fold=Math.cos(6*a+2.7*up+.43*Math.sin(3*a))
  const r=radius*(1+.07*Math.sin(3*a)+.054*fold+.13*(1-up)*Math.cos(a))
  return new T.Vector3(r*Math.cos(a),y+.021*fold*Math.pow(Math.sin(Math.PI*up),2)*up,r*Math.sin(a))
}

export function sheathGrid(g:T.BufferGeometry,rings:number,across:number) {
  const values:number[]=[]
  const base=new T.Vector3()
  for (let i=0;i<=rings;i++) for (let j=0;j<=across;j++) {
    const a=i/rings,b=j/across, eps=.001
    const p=sheathVertex(a,b)
    const around=sheathVertex(a+eps,b).sub(sheathVertex(a-eps,b))
    const along=sheathVertex(a,Math.min(1,b+eps)).sub(sheathVertex(a,Math.max(0,b-eps)))
    const n=along.cross(around).normalize()
    p.sub(base.fromBufferAttribute(g.getAttribute('position'),i*(across+1)+j))
    values.push(p.x,p.y,p.z,n.x,n.y,n.z,.5-.5*Math.cos(Math.PI*a),2*b-1)
  }
  // One vertex buffer for the three extra attributes on a phone.
  const data=new T.InterleavedBuffer(new Float32Array(values),8)
  g.setAttribute('stockDelta',new T.InterleavedBufferAttribute(data,3,0))
  g.setAttribute('stockNormal',new T.InterleavedBufferAttribute(data,3,3))
  g.setAttribute('uv',new T.InterleavedBufferAttribute(data,2,6))
}

export function paddleSkin(near:boolean,mobile:boolean) {
  const mat=new T.MeshStandardNodeMaterial({side:T.DoubleSide,roughness:.79})
  mat.name=near?'Paddle fan veins':'Paddle fan'
  mat.userData.foliage=true
  if (mobile) mat.userData.leanFog='fx'
  // x is the fraction still attached, or -1 for the stock. Its matrix
  // carries only uniform size and translation. zw are the local sand grade.
  const state=attribute('paddle','vec4')
  mat.positionNode=Fn(()=>{
    const p=positionLocal.toVar()
    If(state.x.lessThan(0),()=>{
      const delta=attribute('stockDelta','vec3')
      const n=attribute('stockNormal','vec3')
      const slope=state.zw
      const foot=positionGeometry.add(delta)
      p.addAssign(delta.add(vec3(0,foot.xz.dot(slope),0)).mul(state.y))
      normalLocal.assign(n.sub(vec3(slope.x,0,slope.y).mul(n.y)).normalize())
    })
    return p
  })()
  const season=varying(state.xy)
  const t=uv().x, side=uv().y.abs()
  const blade=smoothstep(.13,.39,t).mul(smoothstep(0,.01,season.x.add(1)))
  const rim=smoothstep(.76,1,side).mul(blade)
  const worn=smoothstep(.51,1,t).mul(season.y).mul(blade)
  // Instance colour supplies the sage or dry ochre. Straw wears in from
  // the tip and the exposed edge, leaving the middle of a young blade dark.
  const edge=mix(vec3(1),vec3(1.47,1.24,1.04),rim.mul(t).mul(season.x.max(0)))
  const tip=mix(vec3(1),vec3(2.2,1.1,.49),worn)
  let colour=attribute('bladeTone','vec3').mul(edge).mul(tip)
  if (near) {
    const line=t.mul(37).sub(side.mul(2.7)).sub(side.mul(side).mul(2.1)).add(t.mul(24).sin().mul(.18))
    const resolved=smoothstep(.18,.48,line.fwidth()).oneMinus()
    const vein=smoothstep(.32,.49,line.fract().sub(.5).abs())
    const spine=smoothstep(.008,.12,side).oneMinus()
    const flesh=blade.mul(rim.oneMinus())
    colour=colour.mul(vein.mul(resolved).mul(.105).add(spine.mul(.14)).mul(flesh).add(1))
    // Relief in metres. Fade before the spacing falls below two pixels.
    const relief=spine.mul(.0023).mul(flesh)
    const detail=vein.mul(.00024).mul(flesh)
    const dx=positionView.dFdx(), dy=positionView.dFdy()
    const r=dy.cross(normalView), s=normalView.cross(dx), det=dx.dot(r)
    const hx=relief.dFdx().add(detail.dFdx().mul(resolved))
    const hy=relief.dFdy().add(detail.dFdy().mul(resolved))
    const grad=r.mul(hx).add(s.mul(hy)).mul(det.sign())
    mat.normalNode=normalView.mul(det.abs().max(1e-8)).sub(grad).normalize()
  }
  mat.colorNode=mix(vec3(.95,.84,.71),colour,smoothstep(-1,0,season.x))
  mat.maskShadowNode=plantShadowMask(DESERT_SHADOWS)
  usePlantIrradiance(mat)
  // Exclude the fallen board. Otherwise it takes the sand's colour over
  // its entire length at the very moment a lizard should notice it.
  rootInGround(mat,{layers:{shore:true},wood:float(1),takes:state.x.abs().greaterThan(.01)})
  applyCurve(mat,'instance')
  return mat
}
