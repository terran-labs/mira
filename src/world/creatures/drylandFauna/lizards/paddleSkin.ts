import * as T from 'three/webgpu'
import {
  attribute, cameraViewMatrix, diffuseColor, float, Fn, If, mix, normalLocal, normalView, positionGeometry, positionLocal, positionView,
  renderGroup, smoothstep, uniform, varying, vec3, vec4,
} from 'three/tsl'
import { applyCurve } from '../../../curve'
import { outdoorMinimum } from '../../../terrain/alpineCliffs/surface'
import { DESERT_SHADOWS, desertDaylight } from '../../../terrain/biomeFlora/biomeFloraMaterial'
import { holdPlantAtNight } from '../../../terrain/barkGround'
import { plantShadowMask } from '../../../terrain/plantShadows'
import { rootInGround, useMattePlantLighting, useRoughPlantLighting } from '../../../terrain/vegBlend'

// The blade's grid can also wrap once around a stock. One more instance
// per fan, in the same draw. From buried sand lip to old overlapping bases.
const profile=[
  [.40,-.10],[.286,-.051],[.207,.008],[.157,.048],[.138,.076],
  [.145,.123],[.129,.182],[.067,.169],[.001,.128],
]
function sheathVertex(turn:number,up:number) {
  const a=turn*2*Math.PI
  const i=Math.min(7,Math.floor(up*8)), k=up*8-i
  const radius=profile[i][0]*(1-k)+profile[i+1][0]*k
  const y=profile[i][1]*(1-k)+profile[i+1][1]*k
  const fold=Math.cos(6*a+2.7*up+.43*Math.sin(3*a))
  // Only the small tongues of sand between old leaf bases break the surface.
  const drift=Math.max(0,1-4*Math.abs(up-.25))*(.013*Math.cos(5*a+.31)+.011*Math.sin(3*a))
  const r=radius*(1+.07*Math.sin(3*a)+.054*fold+.13*(1-up)*Math.cos(a))
  return new T.Vector3(r*Math.cos(a),y+drift+.021*fold*Math.pow(Math.sin(Math.PI*up),2)*up,r*Math.sin(a))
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
    values.push(p.x,p.y,p.z,.5-.5*Math.cos(Math.PI*a),n.x,n.y,n.z,2*b-1)
  }
  // Pack U and V into the two W channels. At six geometry attributes plus
  // matrix and tint, Three can share the two distant levels' shader build.
  const data=new T.InterleavedBuffer(new Float32Array(values),8)
  g.setAttribute('stockDelta',new T.InterleavedBufferAttribute(data,4,0))
  g.setAttribute('stockNormal',new T.InterleavedBufferAttribute(data,4,4))
}

const daylight=uniform(1).setGroup(renderGroup).onRenderUpdate(desertDaylight)

export function paddleSkin(near:boolean,mobile:boolean) {
  const mat=new T.MeshStandardNodeMaterial({side:T.DoubleSide,roughness:.79})
  mat.name=near?'Paddle fan veins':'Paddle fan'
  mat.userData.foliage=true
  if (mobile) mat.userData.leanFog='fx'
  // The blades carry attachment, wear and vein offset. The stock has
  // x = -1, then uniform size and the local sand grade along both axes.
  const state=attribute('paddle','vec4')
  const stock=attribute('stockDelta','vec4'), face=attribute('stockNormal','vec4')
  mat.positionNode=Fn(()=>{
    const p=positionLocal.toVar()
    If(state.x.lessThan(0),()=>{
      const delta=stock.xyz, n=face.xyz
      const slope=state.zw
      const foot=positionGeometry.add(delta)
      p.addAssign(delta.add(vec3(0,foot.xz.dot(slope),0)).mul(state.y))
      normalLocal.assign(n.sub(vec3(slope.x,0,slope.y).mul(n.y)).normalize())
    })
    return p
  })()
  const season=varying(state)
  const t=stock.w, across=face.w, side=across.abs()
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
  // Ground cover's backlight and pool of headlight, plus the same outdoor
  // minimum on the unlit side. The rooted foot supplies its own share.
  const back=blade.mul(t)
  if (mobile) useMattePlantLighting(mat,back)
  else useRoughPlantLighting(mat,back)
  holdPlantAtNight(mat,float(0),float(1))
  // Exclude the fallen board. Otherwise it takes the sand's colour over
  // its entire length at the very moment a lizard should notice it.
  rootInGround(mat,{layers:{shore:true},wood:float(1),takes:state.x.abs().greaterThan(.01),skirt:true,reach:.84})
  // The drift shares the sand's slope even where the sheath turns away
  // from the sky. Count the finished light, including the root blend and
  // any headlights, and fill only the shortfall below the bare ground.
  const rooted=mat.setupLighting
  mat.setupLighting=function(builder) {
    const lit=rooted.call(this,builder) as T.Node<'vec3'>
    return Fn(()=>{
      const out=lit.toVar()
      If(season.x.lessThan(0).and(across.lessThan(0)).and(daylight.lessThan(1)),()=>{
        const normal=cameraViewMatrix.mul(vec4(season.z.negate(),1,season.w.negate(),0)).xyz.normalize()
        const shown=out.dot(vec3(.2126,.7152,.0722))
        const sand=outdoorMinimum(normal,diffuseColor.rgb,shown)
        out.addAssign(sand.floor.mul(smoothstep(-.48,0,across).oneMinus()))
      })
      return out
    })()
  }
  // The heart belongs to the plant. Only flecks along the midrib survive
  // the fall. A fixed offset per blade keeps neighbouring breaks apart.
  const attached=season.x.clamp(0,1)
  const heart=smoothstep(.13,.24,t).mul(smoothstep(.24,.43,t).oneMinus())
    .mul(smoothstep(.02,.62,side).oneMinus()).mul(attached)
  const broken=smoothstep(.27,.93,t.mul(31).add(season.z).add(t.mul(13).sin()).sin())
  const trace=smoothstep(.008,.097,side).oneMinus().mul(broken)
    .mul(smoothstep(.31,.47,t)).mul(smoothstep(.79,.94,t).oneMinus())
    .mul(attached.mul(.6).add(.4))
  const light=heart.add(trace.mul(.72)).mul(daylight.oneMinus()).mul(smoothstep(-1,0,season.x))
  mat.emissiveNode=vec3(.088,.036,.005).mul(light)
  applyCurve(mat,'instance')
  return mat
}
