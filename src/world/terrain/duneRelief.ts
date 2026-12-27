import { Vector4 } from 'three/webgpu'
import { If, cos, exp, max, sin, smoothstep, uniform, vec2, vec4 } from 'three/tsl'
import { nearestImage } from '../../../shared/wrap'
import type { Face } from '../dunes/face'
import { ridgeRise, ridgeWidth, sandEnvelope, waveSpeed, type Song } from '../dunes/mode'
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
  const travel=age*4, length=Math.max(.01,Math.hypot(sx,sz))
  const remaining=1-Math.min(1,Math.max(0,travel-1)/length)
  strike.value.set(sx*remaining,sz*remaining,Math.min(8,travel),Math.min(age,8)*4)
  mode.value.set(Math.PI*m,Math.PI*n,4*Math.PI*frequency/waveSpeed,travel-length)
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
      const settle=smoothstep(0,2.2,mode.w.sub(d.mul(.45)))
      const mask=smoothstep(.4,.56,edge).oneMinus().mul(settle).toVar()
      const wake=smoothstep(2,5.6,r).oneMinus().mul(reach).mul(settle.oneMinus()).toVar()
      const phase=r.mul(mode.z).sub(strike.w)
      const crest=cos(phase).mul(.5).add(.5).toVar()
      const h=crest.mul(crest).mul(crest).mul(wake).mul(.032).toVar()
      const calm=max(mask,wake.mul(.65)).toVar()
      If(mask.greaterThan(0),()=>{
        // The two square modes have the same frequency. Normalise pressure
        // by the length of its gradient so each seam has a fine even width.
        const angle=vec4(uv.x,uv.x,uv.y,uv.y).add(.5).mul(mode.xyxy).toVar()
        const c=cos(angle).toVar(), s=sin(angle).mul(mode.xyxy).toVar()
        const pressure=c.xy.dot(c.wz).toVar()
        const du=s.xy.dot(c.wz), dv=c.xy.dot(s.wz)
        const slope=vec2(du,dv).toVar()
        const d2=pressure.mul(pressure).div(slope.dot(slope).add(5))
        // Loose grains travel farther on one side of a crest. Leave gaps
        // in the thinnest ridges for the old wind ripples to show through.
        const fill=smoothstep(-.85,.69,c.x.add(c.z.mul(.61)).add(c.y.mul(c.w).mul(.47))).toVar()
        const width=fill.mul(-.64).add(1.38)
        const ridge=exp(d2.mul(-1/(ridgeWidth**2)).mul(width))
        h.addAssign(ridge.mul(ridgeRise/.2).mul(fill.mul(.54).add(.46)).mul(mask))
        calm.mulAssign(fill.mul(.78).add(.22))
      })
      result.assign(vec2(h.mul(weight),calm.mul(weight).min(1)))
    })
  })
  return result
}
