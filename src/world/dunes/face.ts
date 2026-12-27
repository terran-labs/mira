import { wrapDelta } from '../../../shared/wrap'
import type { WorldFaunaContext } from '../creatures/worldFauna'
import { ROAD_FLAT_HALF } from '../terrain/roadConstants'
import { designedArrival } from '../terrain/spawn'
import { hash2 } from '../terrain/noise'
import { slipAngle } from './params'

/** The origin is midway down the face. u points down the slip, v follows the crest. */
export interface Face {
  x:number; y:number; z:number; dx:number; dz:number
  seed:number; fall:number; span:number; foot:number; shelves:never[]; shore:false
}

type Land = Pick<WorldFaunaContext,'data'|'sampler'|'liquidHeightAt'|'stillWater'|'bare'|'clear'>

/** A 12 m transect, two flanks and a dry runout. Screen grid vertices with
 * four height reads before asking for any interpolated ground or obstacle tests. */
export function* findFace(ctx:Land, courts:readonly {x:number;z:number}[]=[], degrees=slipAngle.value) {
  const {data,sampler}=ctx
  if (!data.layout.spawns.length || !(data.settings.duneHeight>0)) return
  const pad=designedArrival(sampler)
  const {size,cell,resolution:n,heights:h,seed}=data
  const water=ctx.stillWater ?? ctx.liquidHeightAt, clear=ctx.bare ?? ctx.clear
  const min=Math.tan(degrees*Math.PI/180), half=size/2
  const reach=Math.min(600,half-cell), radius=Math.ceil(reach/cell)
  const cx=Math.round((pad.x+half)/cell), cz=Math.round((pad.z+half)/cell)
  let best=-Infinity, face:Face|undefined
  const stride=Math.max(1,Math.floor(4/cell))
  for (let j=-radius;j<=radius;j+=stride) {
    if ((j+radius)%(4*stride)===0) yield
    const iz=(cz+j+n-1)%(n-1)
    if (iz<1 || iz>=n-2) continue
    for (let i=-radius;i<=radius;i+=stride) {
      const dist2=(i*i+j*j)*cell*cell
      if (dist2>reach*reach || dist2<32*32) continue
      const ix=(cx+i+n-1)%(n-1)
      if (ix<1 || ix>=n-2) continue
      const k=iz*n+ix
      const ax=h[k-1]-h[k+1], az=h[k-n]-h[k+n]
      if (ax*ax+az*az<(1.6*cell*min)**2 || data.roadDist[k]<ROAD_FLAT_HALF+10 || data.volcanic[k]>.05) continue
      const norm=Math.hypot(ax,az), dx=ax/norm,dz=az/norm
      const x=ix*cell-half,z=iz*cell-half
      const H=(u:number,v=0)=>sampler.heightAt(x+dx*u-dz*v,z+dz*u+dx*v)
      const fall=H(-6)-H(6)
      if (fall<min*12 || fall>10 || H(-3)<H(0) || H(0)<H(3)) continue
      const flank=Math.min(H(-6,-4)-H(6,-4),H(-6,4)-H(6,4))
      if (flank<3) continue
      if (courts.some(c=>Math.hypot(wrapDelta(x,c.x,size),wrapDelta(z,c.z,size))<45)) continue
      // Let the foot migrate a few metres to the gentlest sand below the slide.
      for (const foot of [9,11,13]) {
        const y=H(foot)
        let rise=0
        for (const u of [foot-2,foot,foot+2]) for (const v of [-3,0,3])
          rise=Math.max(rise,Math.abs(H(u,v)-y))
        const score=flank*.55+fall*.45-rise*1.6-Math.sqrt(dist2)/600
        if (rise>.85 || !(score>best)) continue
        yield
        let open=true
        for (let u=-8;u<=foot+3 && open;u+=2) for (let v=-4;v<=4;v+=2) {
          const a=x+dx*u-dz*v,b=z+dz*u+dx*v
          const index=Math.round((a+half)/cell)+n*Math.round((b+half)/cell)
          if (Math.max(Math.abs(a),Math.abs(b))>half-3 || !(data.roadDist[index]>ROAD_FLAT_HALF+2) ||
              data.volcanic[index]>.05 || !(H(u,v)>water(a,b)+.25) ||
              (clear && !clear(a,b,1.45))) { open=false; break }
        }
        if (!open || data.spaceBases?.some(b=>Math.hypot(wrapDelta(x,b.x,size),wrapDelta(z,b.z,size))<b.footprintRadius+23)) continue
        best=score
        face={x,z,y:H(0),dx,dz,fall,foot,span:Math.hypot(12,fall)/4,seed:hash2(ix,iz,seed),shelves:[],shore:false}
      }
    }
  }
  return face
}
