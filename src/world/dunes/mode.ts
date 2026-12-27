import { DUNE_SECONDS, type CreatureEvent } from '../../../shared/creatureEvents'
import { wrapDelta } from '../../../shared/wrap'
import type { Face } from './face'

// A square of loose sand with free edges. Each pair has the same frequency
// when interchanged. A track excites one direction more than the other.
// Equal amplitudes in (4,8) would run straight nodes through the flowers.
const pairs = [[2,8],[4,8],[2,12]] as const
export const crossGain=.72
export const waveSpeed=57
export const ridgeWidth=.0189
export const ridgeRise=.042
export const wakeRise=.6*ridgeRise
export function modeOf(span:number,index:number) {
  const [m,n]=pairs[index]
  const frequency=waveSpeed*Math.hypot(m,n)/(2*span)
  return {m,n,frequency}
}

export function pressure(mode:ReturnType<typeof modeOf>,u:number,v:number) {
  const {m,n}=mode,a=Math.PI*u,b=Math.PI*v
  return Math.cos(m*a)*Math.cos(n*b)+crossGain*Math.cos(n*a)*Math.cos(m*b)
}

// Derivatives turn pressure into distance from a node. Do not blow up
// where two curves cross and both derivatives vanish.
export function ridgeHeight(mode:ReturnType<typeof modeOf>,u:number,v:number) {
  const {m,n}=mode,a=Math.PI*u,b=Math.PI*v
  const du=Math.PI*(m*Math.sin(m*a)*Math.cos(n*b)+crossGain*n*Math.sin(n*a)*Math.cos(m*b))
  const dv=Math.PI*(n*Math.cos(m*a)*Math.sin(n*b)+crossGain*m*Math.cos(n*a)*Math.sin(m*b))
  const d=pressure(mode,u,v)/Math.sqrt(du*du+dv*dv+5)
  const fill=ease((Math.cos(m*a)+.61*Math.cos(m*b)+.47*crossGain*Math.cos(n*a)*Math.cos(n*b)+.85)/1.54)
  return ridgeRise*(.46+.54*fill)*Math.exp(-((d/ridgeWidth)**2)*(1.38-.64*fill))
}

export function ease(x:number) {
  const t=Math.max(0,Math.min(1,x))
  return t*t*(3-2*t)
}

export function songAt(face:Face,event:CreatureEvent,size:number) {
  if (!event.dune) return
  const [tx,tz,which,strength]=event.dune
  const x=wrapDelta(face.x,event.x/4,size),z=wrapDelta(face.z,event.z/4,size)
  const u=x*face.dx+z*face.dz,v=z*face.dx-x*face.dz
  if (Math.abs(u)>7 || Math.abs(v)>5) return
  const len=Math.hypot(tx,tz),dx=tx/len,dz=tz/len
  if (dx*face.dx+dz*face.dz<-.2) return
  const across=Math.max(-2,Math.min(2,v))
  return {
    start:event.start, strength:strength/255, u,v, dx,dz, across,
    x:face.x+face.foot*face.dx-across*face.dz,z:face.z+face.foot*face.dz+across*face.dx,
    mode:modeOf(face.span,which),
  }
}
export type Song = NonNullable<ReturnType<typeof songAt>>

export function sandEnvelope(age:number) {
  return ease(age/.65)*ease((DUNE_SECONDS-age)/9)
}
export function humEnvelope(age:number,slip=1) {
  // The tyre impulse, then the slower banks of moving sand that follow.
  const flow=age*(.68+.32*slip)
  const swell=.77+.15*Math.sin(flow*3.6)+.08*Math.sin(flow*1.45)
  return ease(age/.55)*ease((16-age)/12)*swell
}
