import { STAND } from './flight'
import { departures } from './departures'
import type { Detail, Metalwork, Point } from './metalwork'

export const sill = 3.2
export const lintel = 8
export const opening = Math.PI / 5
const edge = Math.sin(opening)*4.5
const lip = Math.cos(opening)*4.5

/** The last level metre belongs to the stand. Leave the truck lane open below.
 * Eight metres of eased grade at each end keep the crest under the wheels. */
export function rampHeight(z:number) {
  const d = Math.max(0, Math.min(37,42-z))
  const rise = d < 8 ? d*d/16 : d > 29 ? 29-(37-d)**2/16 : d-4
  return (sill+STAND)*rise/29
}

export function gangway(m:Metalwork,detail:Detail,side:number) {
  const far=detail==='far'
  const rows=far?[lip,5,9,13,34,38,42]:[lip,5,7,9,11,13,19,25,31,34,36,38,40,42]
  for(let i=1;i<rows.length;i++){
    const a=rows[i-1], b=rows[i]
    function at(x:number,z:number,h=0):Point {
      return [x*(1+Math.max(0,z-31)*.032),rampHeight(z)+h,z]
    }
    const strip=(paint:Parameters<Metalwork['face']>[0],x:number,w:number,h:number,k=h)=>
      x*w>0 && x<0
        ? m.face(paint,at(x,b,h),at(x,a,h),at(w,a,k),at(w,b,k))
        : m.face(paint,at(x,a,h),at(x,b,h),at(w,b,k),at(w,a,k))
    strip('window',-2.65,2.65,0)
    strip('iron',3.1,-3.1,-.48)
    for(const s of [-1,1]){
      const p=s*2.65,q=s*3.1
      strip('satin',p,q,0,.26)
      strip('iron',q,q,.26,-.48)
      strip('ice',s*2.44,s*2.57,.012)
      if(far)continue
      strip('warm',s*2.84,s*2.93,.13,.182)
      strip('iron',s*1.12,s*1.21,.01)
    }
    if(detail==='near'&&a>5){
      m.beam('iron',at(-2.62,a,.01),at(2.62,a,.01),.047,.027)
    }
  }
  if(far)return
  for(const s of [-1,1]){
    m.beam('enamel',[3*s,0,26],[2.8*s,rampHeight(19)-.43,19],.58,.53)
    m.beam('copper',[3*s,0,26],[2.9*s,rampHeight(29)-.44,29],.39)
    for(const z of [8,15,22,29,35,38]){
      m.beam('warm',[2.1*s,rampHeight(z)+.04,z],[1.7*s,rampHeight(z-.58)+.04,z-.58],.11,.05)
    }
  }
  // Tower numbers face the incoming driver.
  const z=12,y=rampHeight(z)+1.22
  const x=side*3.5
  m.box('window',[x,y,z],[1.36,2.55,.21])
  m.box('copper',[x,y-1.45,z],[.34,.62,.24])
  if(side<0) {
    m.box('warm',[x,y,z+.12],[.16,1.7,.06])
    m.beam('warm',[x-.37,y+.51,z+.12],[x,y+.83,z+.12],.16,.06)
  } else {
    for(const i of [-1,0,1])m.box('warm',[x,y+.8*i,z+.12],[.91,.16,.06])
    for(const i of [-1,1])m.box('warm',[x+.39*i,y+.4*i,z+.12],[.16,.81,.06])
  }
}

/** Door skins bracket the common hull in one index buffer. In flight a
 * passenger sees through the framed opening instead of the exterior glazing. */
export function hatch(m:Metalwork) {
  // Follow the barrel radius right to the jambs. A flat panel here
  // leaves a crescent of sky between the glazing and the pressure shell.
  m.turn('satin',[[4.5,sill],[4.5,4]],16,-opening,2*opening)
  m.turn('window',[[4.5,4],[4.5,6.96]],16,-opening,2*opening)
  m.turn('satin',[[4.5,6.96],[4.5,lintel]],16,-opening,2*opening)
  const inside=m.indexCount
  for(const s of [-1,1]){
    m.box('iron',[s*2.43,5.6,lip],[.45,4.8,.22])
    m.beam('satin',[s*2.22,3.96,lip],[s*2.22,7.01,lip],.16,.28)
    for(const h of [4,6.96]){
      const u=h===4?1:-1
      m.beam('warm',[s*2.16,h+u*.5,lip],[s*1.71,h,lip],.098,.11)
    }
  }
  m.box('iron',[0,3.6,lip],[5.27,.81,.22])
  m.box('iron',[0,7.48,lip],[5.27,1.04,.22])
  for(const h of [4,6.96]){
    m.box('satin',[0,h,lip],[4.58,.16,.25])
    m.box('ice',[0,h,lip-.14],[3.44,.048,.045])
  }
  return {inside,open:m.indexCount}
}

export function cabin(m:Metalwork,detail:Detail) {
  // Inward normals in the bay. A deep bronze reveal surrounds the aperture.
  const arc=2*Math.PI-2*opening
  const n=detail==='near'?48:24
  m.turn('iron',[[4.28,lintel],[4.28,sill]],n,opening,arc)
  // End at the chord of the opening so the floor never overlaps the ramp.
  m.turn('coal',[[4.5,sill],[0,sill]],n,opening,arc)
  m.turn('coal',[[4.5,sill],[0,sill]],1,-opening,2*opening)
  m.turn('iron',[[0,lintel],[4.45,lintel]],n)
  for(const s of [-1,1]){
    m.box('satin',[s*edge,5.6,lip],[.24,4.86,.38])
    m.box('warm',[s*(edge-.15),5.49,lip+.2],[.086,4.28,.07])
    m.box('ice',[s*2.46,sill+.018,.38],[.09,.025,6.22])
    for(const z of [-1.7,0,1.7])m.box('warm',[s*2.12,sill+.028,z],[.29,.038,.07])
    for(const h of [sill+.42,lintel-.55]) {
      m.beam('satin',[s*2.63,h,lip],[s*2.03,h+(h<5?-.42:.55),lip],.18,.36)
    }
  }
  m.box('ice',[0,lintel,lip],[5.2,.087,.37])
  for(const y of [sill+.15,lintel-.52]){
    m.turn('warm',[[4.20,y+.075],[4.20,y]],n,opening,arc)
  }
  for(let i=0;i<=12;i+=detail==='near'?1:2){
    const a=opening+arc*i/12, x=Math.sin(a),z=Math.cos(a)
    m.box('weld',[4.15*x,5.58,4.15*z],[.17,4.76,.19],a)
    m.beam('satin',[4.12*x,7.22,4.12*z],[3.28*x,7.94,3.28*z],.16,.18)
    if(i>0&&i<12){
      m.box('warm',[4.02*x,6.96,4.02*z],[.068,.58,.058],a)
      if(detail==='near')m.box('satin',[4.09*x,4.62,4.09*z],[.29,1.62,.22],a)
    }
  }
  m.turn('satin',[[1.54,7.91],[2.16,7.91]],n)
  m.turn('warm',[[1.48,7.9],[1.58,7.9]],n)
  return departures(m,0,5.75,-3.54,.34)
}
