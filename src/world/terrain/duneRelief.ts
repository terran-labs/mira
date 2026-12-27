import { Vector4 } from 'three/webgpu'
import { If, cos, exp, max, sin, smoothstep, uniform, vec2, vec4 } from 'three/tsl'
import { nearestImage } from '../../../shared/wrap'
import type { Face } from '../dunes/face'
import { sandEnvelope, waveSpeed, type Song } from '../dunes/mode'
import { duneHeight } from '../dunes/params'
import type { GroundNode } from './material'

// xz relative to the camera's tile. Only these constants move, never a vertex.
const patch=uniform(new Vector4(0,0,0,0)).setName('dunePatch')
const axis=uniform(new Vector4())
const strike=uniform(new Vector4())
const mode=uniform(new Vector4())
let owner:Face|undefined
export function showSand(face:Face,song:Song|undefined,t:number,eye:{x:number;z:number},size:number) {
  if (!song) {
    if (owner===face) { patch.value.w=0; owner=undefined }
    return
  }
  owner=face
  const age=t-song.start
  const {dx,dz,x,z,mode:{m,n,frequency}}=song
  patch.value.set(nearestImage(x,eye.x,size),nearestImage(z,eye.z,size),1/(Math.SQRT2*face.span),
    duneHeight.value*sandEnvelope(age)*(.55+.45*song.strength))
  axis.value.set(dx,dz,-dz,dx)
  const sx=face.x+song.u*face.dx-song.v*face.dz-x, sz=face.z+song.u*face.dz+song.v*face.dx-z
  strike.value.set(sx,sz,Math.min(24,age*4),Math.min(4,age)*4)
  mode.value.set(Math.PI*m,Math.PI*n,4*Math.PI*frequency/waveSpeed,age)
}

/** Height in the existing relief band, and the share of wind wrinkles laid
 * flat by the wave. All trig is inside the patch. The normal derivatives
 * stay outside this branch in the common terrain graph. */
export function duneRelief(at:GroundNode,dist:GroundNode,paved:GroundNode,pad:GroundNode) {
  const result=vec2(0).toVar()
  If(patch.w.greaterThan(0).and(dist.lessThan(36)),()=>{
    const p=at.sub(patch.xy).toVar()
    const q=p.sub(strike.xy).toVar()
    If(p.dot(p).lessThan(12).or(q.dot(q).lessThan(49)),()=>{
      const weight=patch.w.mul(smoothstep(14,36,dist).oneMinus()).mul(max(paved,pad).oneMinus()).toVar()
      const d=p.length().toVar()
      const a=p.dot(axis.xy), b=p.dot(axis.zw)
      const uv=vec2(a.add(b),a.sub(b)).mul(patch.z).toVar()
      const edge=max(uv.x.abs(),uv.y.abs())
      const front=q.dot(axis.xy), lateral=q.dot(axis.zw)
      const r=vec2(front,lateral.abs().sub(1.1)).length().toVar()
      // Expanding rings from the two tyre lines give way to the standing mode.
      const reach=smoothstep(-.6,.6,strike.z.sub(r))
      const settle=smoothstep(0,2.2,strike.z.sub(strike.xy.length()).sub(d.mul(.45)))
      const mask=smoothstep(.4,.56,edge).oneMinus().mul(settle).toVar()
      const wake=smoothstep(2,5.6,r).oneMinus().mul(reach).mul(mask.oneMinus())
      const phase=r.mul(mode.z).sub(strike.w)
      const crest=cos(phase).mul(.5).add(.5).toVar()
      const h=crest.mul(crest).mul(crest).mul(wake).mul(.032).toVar()
      If(mask.greaterThan(0),()=>{
        // The two square modes have the same frequency. Normalise pressure
        // by the length of its gradient so each seam has a fine even width.
        const angle=vec4(uv.x,uv.x,uv.y,uv.y).add(.5).mul(mode.xyxy).toVar()
        const c=cos(angle).toVar(), s=sin(angle).mul(mode.xyxy).toVar()
        const pressure=c.xy.dot(c.wz).toVar()
        const du=s.xy.dot(c.wz), dv=c.xy.dot(s.wz)
        const slope=vec2(du,dv).toVar()
        const d2=pressure.mul(pressure).div(slope.dot(slope).add(5))
        h.addAssign(exp(d2.mul(-1/(.0063**2))).mul(.08).mul(mask))
      })
      result.assign(vec2(h.mul(weight),max(mask,wake.mul(.65)).mul(weight).min(1)))
    })
  })
  return result
}
