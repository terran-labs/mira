import { Vector4 } from 'three/webgpu'
import { Fn, If, cos, exp, float, max, sin, smoothstep, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { nightVisNode } from './bioGlow'
import { nearestImage } from '../../../shared/wrap'
import type { Face } from '../dunes/face'
import { crossGain, ridgeRise, ridgeWidth, sandEnvelope, wakeRise, waveSpeed, type Song } from '../dunes/mode'
import { duneHeight } from '../dunes/params'
import type { GroundNode } from './material'

// The normal pass applies terrain.relief to the whole field. Put both
// physical heights in that pass's units before combining them.
const defaultRelief=.2
export const sandPeaks={travel:wakeRise/defaultRelief,settled:ridgeRise/defaultRelief}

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

/** Build one value for both the normal and the glints. Derivatives stay
 * outside the footprint branch, in the common terrain graph. */
export function duneRelief(at:GroundNode,dist:GroundNode,paved:GroundNode,pad:GroundNode) {
  return Fn(()=>relief(at,dist,paved,pad))().toVar()
}

function relief(at:GroundNode,dist:GroundNode,paved:GroundNode,pad:GroundNode) {
  const result=vec3(0).toVar()
  If(patch.w.greaterThan(0).and(dist.lessThan(36)),()=>{
    const p=at.sub(patch.xy).toVar()
    const q=p.sub(strike.xy).toVar()
    If(p.dot(p).lessThan(12).or(q.dot(q).lessThan(49)),()=>{
      const weight=patch.w.mul(smoothstep(14,36,dist).oneMinus()).mul(max(paved,pad).oneMinus()).toVar()
      const d=p.length().toVar()
      const a=p.dot(axis.xy), b=p.dot(axis.zw)
      const uv=vec2(a.add(b),a.sub(b)).mul(patch.z).toVar()
      const edge=max(uv.x.abs(),uv.y.abs())
      const settle=smoothstep(0,2.2,mode.w.sub(d.mul(.45)))
      const mask=smoothstep(.4,.56,edge).oneMinus().mul(settle).toVar()
      const h=float(0).toVar(), calm=float(0).toVar()
      calm.assign(mask)
      // Let each wake cross the other track. Mirroring the closer tyre
      // alone makes a hard crease along the whole centre of the track.
      If(settle.lessThan(1),()=>{
        const front=q.dot(axis.xy), lateral=q.dot(axis.zw)
        for (const offset of [-1.1,1.1]) {
          const r=vec2(front,lateral.add(offset)).length().toVar()
          const reach=smoothstep(-.6,.6,strike.z.sub(r))
          const wake=smoothstep(2,5.6,r).oneMinus().mul(reach).mul(settle.oneMinus()).toVar()
          const crest=cos(r.mul(mode.z).sub(strike.w)).mul(.5).add(.5).toVar()
          // Both heights use the same ground relief scale. At a crossing
          // only lift the grains the first crest has not already carried up.
          h.addAssign(crest.mul(crest).mul(crest).mul(wake).mul(float(sandPeaks.travel).sub(h)))
          calm.assign(max(calm,wake.mul(.65)))
        }
      })
      const glint=float(0).toVar()
      If(mask.greaterThan(0),()=>{
        // The two square modes have the same frequency. Normalise pressure
        // by the length of its gradient so each seam has a fine even width.
        const angle=vec4(uv.x,uv.x,uv.y,uv.y).add(.5).mul(mode.xyxy).toVar()
        const gain=vec4(1,crossGain,1,1)
        const c=cos(angle).mul(gain).toVar(), s=sin(angle).mul(mode.xyxy).mul(gain).toVar()
        const pressure=c.xy.dot(c.wz).toVar()
        const du=s.xy.dot(c.wz), dv=c.xy.dot(s.wz)
        const slope=vec2(du,dv).toVar()
        const d2=pressure.mul(pressure).div(slope.dot(slope).add(5))
        // Loose grains travel farther on one side of a crest. Leave gaps
        // in the thinnest ridges for the old wind ripples to show through.
        const fill=smoothstep(-.85,.69,c.x.add(c.z.mul(.61)).add(c.y.mul(c.w).mul(.47))).toVar()
        const width=fill.mul(-.64).add(1.38)
        const ridge=exp(d2.mul(-1/(ridgeWidth**2)).mul(width)).toVar()
        h.addAssign(ridge.mul(sandPeaks.settled).mul(fill.mul(.54).add(.46)).mul(mask))
        calm.mulAssign(fill.mul(.78).add(.22))
        If(nightVisNode.greaterThan(.001).and(ridge.greaterThan(.24)),()=>{
          // The Song Rings' jittered cells, in metres from the patch centre.
          // Only a few grains along each crest catch the moon at once.
          const grid=p.mul(6).add(p.yx.mul(vec2(2.1,-2.1))).toVar()
          const cell=grid.floor().toVar()
          const seed=vec3(cell,cell.x).mul(vec3(.1031,.103,.0973)).fract().toVar()
          const h=seed.add(seed.dot(seed.yzx.add(3.33))).toVar()
          const dice=h.xxy.add(h.yzz).mul(h.zyx).fract().toVar()
          const delta=grid.fract().sub(.5).sub(dice.xy.sub(.5).mul(.75)).toVar()
          const spot=smoothstep(0,.038,delta.dot(delta)).oneMinus()
          const shine=smoothstep(.13,.96,sin(mode.w.mul(.39).add(dice.z.mul(6.28))))
          glint.assign(spot.mul(shine).mul(smoothstep(.24,.91,ridge)).mul(mask).mul(nightVisNode))
        })
      })
      result.assign(vec3(h.mul(weight),calm.mul(weight).min(1),glint.mul(weight)))
    })
  })
  return result
}
