import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { length2D, smoothstep } from '../../terrain/noise'
import type { HeightSampler } from '../../terrain/sampler'
import type { Point } from '../../riftTraffic/tracks'
import type { SitePoint } from '../../spaceport/schedule'
import type { Launch } from '../../spaceport/site'

export interface TownSite extends SitePoint { yaw: number; axis?: Point }
export type Station = SitePoint & { out: Point; slope: number }
export const halfWidth = 9
export const hub = 17
export const roadY = 12
const radius = 94
export const towerFoot = (side:number) => ({x:side*32,y:0,z:12})
export const straight = 745
const turn = 256
const rise = 126
const preferred = 608
type Terrain = Pick<HeightSampler,'heightAt'>

export function shift(p: SitePoint, axis: Point, d: number, dy = 0) {
  return { x:p.x+d*axis.x, y:p.y+dy, z:p.z+d*axis.z }
}
export const left = (p: Point) => ({x:p.z,z:-p.x})
export const reverse = (p: Point) => ({x:-p.x,z:-p.z})
const unit = (x:number,z:number) => {
  const d=length2D(x,z)
  return {x:x/d,z:z/d}
}
const station = (p: SitePoint, out: Point, slope=0): Station => ({...p,out,slope})
export const edge = (s: Station,w:number) => shift(s,s.out,w,w*s.slope)
export function frame(town: TownSite) {
  const forward=town.axis ?? {x:1,z:0}
  const right=left(forward)
  return {forward,right,centre:shift(town,forward,0,roadY)}
}

// Fixed 1/256 turn. Close every lap on the same sample, even on another JS engine.
function circle(start:Point) {
  const directions=[start]
  const c=.9996988186962042, s=.024541228522912288
  for(let i=1;i<turn;i++){
    const {x,z}=directions[i-1]
    directions.push({x:c*x-s*z,z:s*x+c*z})
  }
  return directions
}
// A linear change of curvature over 64 panels allows the driver to
// unwind the wheel. A circular bend directly into the straight throws
// the buggy across the road at full speed.
const blend=64
function ease(town:TownSite,ring:Point[],n:number,height:number,panels:number,sign:number,road?:Station[]) {
  const i0=n-sign*panels/2
  let dir=ring[i0%turn]
  let crest=shift(frame(town).centre,dir,radius,height)
  for(let i=1;i<=panels;i++){
    const at=i0+sign*(i-i*i/(2*panels))
    const k=Math.floor(at), f=at-k
    const a=ring[k%turn],b=ring[(k+1)%turn]
    const next=unit(a.x+f*(b.x-a.x),a.z+f*(b.z-a.z))
    const tangent=unit(-dir.z-next.z,dir.x+next.x)
    crest=shift(crest,tangent,sign*2.3071071049800046)
    road?.push(station(crest,next))
    dir=next
  }
  return crest
}
function exit(town:TownSite,ring:Point[],n:number,height:number,road?:Station[]){
  const crest=ease(town,ring,n,height,blend,1,road)
  const forward=reverse(left(ring[n%turn]))
  const end=shift(crest,forward,straight)
  return {forward,crest,end}
}

/** Inspect only tangents, in order of closeness to the study's 2.4 turns.
 * Keep clear of the landing, the town shuttle, rock crowns and map seams
 * at the launch pad. No earthworks on either end of the viaduct. */
export function surveyLaunch(town:TownSite,ground:HeightSampler,rocks: readonly (SitePoint & {radius:number;sy:number;topY?:number})[], pad:Point):Launch {
  const {size,riftStart}=ground.data
  const ring=circle(frame(town).right)
  let best=Infinity, turns=preferred, height=rise
  for(let k=0;k<32;k++){
    const n=preferred+(k%2 ? (k+1)*4 : -k*4)
    const out=ring[n%turn]
    const {forward,crest,end}=exit(town,ring,n,rise)
    const origin=shift(end,forward,64)
    if(Math.abs(wrapCoord(origin.x,size))+145>size/2 || Math.abs(wrapCoord(origin.z,size))+145>size/2) continue
    let deficit=0
    const below=(p:Point,w:number)=>{
      const x=wrapDelta(crest.x,p.x,size),z=wrapDelta(crest.z,p.z,size)
      const along=x*forward.x+z*forward.z, side=Math.abs(x*out.x+z*out.z)
      return along>=-w && along<=straight+180+w && side<(along<straight-w?12:82)+w
    }
    if((riftStart && below(riftStart,120)) || below(pad,30)) continue
    for(const rock of rocks) if(below(rock,rock.radius)) deficit=Math.max(deficit,(rock.topY??rock.y+rock.sy)+10-end.y)
    for(let d=0;d<=straight+180;d+=4){
      const p=shift(crest,forward,d)
      const span=d<straight-6?14:86
      for(let i=-span;i<=span;i+=4){
        deficit=Math.max(deficit,ground.heightAt(p.x+out.x*i,p.z+out.z*i)+14-end.y)
      }
    }
    const cost=deficit+Math.abs(n-preferred)*.2
    if(cost<best){best=cost;turns=n;height=rise+deficit}
    if(!deficit) break
  }
  const {forward,end}=exit(town,ring,turns,height)
  const origin=shift(end,forward,64)
  const mount=(side:number)=>{
    const {x,z}=towerFoot(side)
    return shift(shift(origin,forward,-z),left(forward),-x)
  }
  return {turns,height,forward,origin,end,parking:shift(shift(end,forward,24),left(forward),17),
    mounts:[mount(-1),mount(1)]}
}

function climb(town:TownSite,n:number,height:number) {
  const {centre,right}=frame(town)
  const ring=circle(right)
  // Run the crest easing backwards into the takeoff square. Unwind the
  // steering before the bank vanishes. Leave a flat throat at the gate.
  const bearing=142, panels=32, out=ring[bearing]
  const arc:Station[]=[]
  const foot=ease(town,ring,bearing,0,panels,-1,arc)
  const throat=shift(foot,left(out),4)
  arc.reverse()
  arc.unshift(station(shift(throat,left(out),hub),out),station(throat,out))
  for(let i=bearing+panels/2;i<=turn+n-blend/2;i++){
    const out=ring[i%turn]
    arc.push(station(shift(centre,out,radius),out))
  }
  exit(town,ring,n,0,arc)
  const last=arc.length-1
  for(let i=0;i<=last;i++){
    const p=arc[i]
    // Ease out of the bank ahead of the straight. A parabolic vertical
    // transition at either end avoids a kink in the tyre path at the crest.
    const t=Math.min(Math.max(0,i-2),last-i), roll=smoothstep(0,48,i-2)*smoothstep(0,75,last-i)
    p.slope=.7002075382097097*roll
    const eased=t<60?t*t/120:t-30
    const y=height*eased/(last-62)
    p.y+=i>(last+2)/2?height-y:y
  }
  const crest=arc[last]
  const tangent=reverse(left(crest.out))
  for(let i=1;i<=75;i++)arc.push(station(shift(crest,tangent,straight*i/75),crest.out))
  return arc
}

// The last eight panels spread into the sand. Survey the whole mouth,
// including the two wings beyond the normal tyre lanes.
export const mouthPanels=8
export const mouthScale=(remaining:number)=>1+.36*Math.max(0,1-remaining/mouthPanels)**2

export const maxStreetGrade=.55
const panelLength=3

function mouthHeight(toe:Station,ground:Terrain){
  const reach=halfWidth*mouthScale(0)
  let low=Infinity
  for(let j=-36;j<=36;j++){
    const w=reach*j/36
    low=Math.min(low,ground.heightAt(toe.x+w*toe.out.x,toe.z+w*toe.out.z))
  }
  return Math.min(toe.y,low-.3)
}

function seatMouth(line:Station[],ground:Terrain,sideStreet=false){
  let last=line.length-1
  let end=mouthHeight(line[last],ground)
  // On the side street the ground can fall away beyond the turning
  // circle. Keep the whole turn (78 m plus its 5 m radius), but stop
  // the flare on the last usable shoulder instead of diving off a cliff.
  if(sideStreet){
    while(hub+(last-1)*panelLength>=83 && line[last-mouthPanels].y-end>maxStreetGrade*panelLength*mouthPanels){
      line.pop()
      end=mouthHeight(line[--last],ground)
    }
  }
  // Preserve the surveyed street before the flare. Finish the descent
  // smoothly rather than stepping down at the last panel.
  const from=last-mouthPanels
  for(let i=from+1;i<=last;i++){
    line[i].y=line[from].y+(end-line[from].y)*(i-from)/mouthPanels
  }
}

function approach(start:SitePoint,axis:Point,ground:Terrain,run:number,sideStreet:boolean) {
  const out=left(axis)
  const road:Station[]=[]
  for(let d=hub;d<=run+8;d+=panelLength){
    const p=shift(start,axis,d)
    let low=Infinity,high=-Infinity
    for(let i=-9;i<=9;i+=3){
      const y=ground.heightAt(p.x+out.x*i,p.z+out.z*i)
      low=Math.min(low,y); high=Math.max(high,y)
    }
    if(d>hub)p.y=d>=run?low-.3:Math.max(start.y-(d-hub)*.2,high+.35)
    road.push(station(p,out))
  }
  for(let i=road.length-2;i>0;i--) road[i].y=Math.max(road[i].y,road[i+1].y-.65)
  for(let i=1;i<road.length;i++)road[i].y=Math.max(road[i].y,road[i-1].y-.65)
  seatMouth(road,ground,sideStreet)
  return road
}

// Cubic between two lanes with a tangent at either end.
function bend(a:SitePoint,u:Point,b:SitePoint,v:Point,length:number) {
  const c=shift(a,u,length),d=shift(b,v,-length)
  const rows:Station[]=[]
  for(let i=0;i<=32;i++){
    const t=i/32,s=1-t
    const at=(k:'x'|'z')=>s*s*s*a[k]+3*s*s*t*c[k]+3*s*t*t*d[k]+t*t*t*b[k]
    const dir=(k:'x'|'z')=>s*s*(c[k]-a[k])+2*s*t*(d[k]-c[k])+t*t*(b[k]-d[k])
    rows.push(station({x:at('x'),z:at('z'),y:a.y},unit(dir('z'),-dir('x'))))
  }
  return rows
}

export function townRoutes(town:TownSite,ground:Terrain,run=96,launch?:Launch) {
  const {centre,forward,right}=frame(town)
  const spoke=(d:Point,length:number,side=false)=>[station(centre,left(d)),...approach(centre,d,ground,length,side)]
  const road=climb(town,launch?.turns??preferred,launch?.height??rise)
  const end=road[road.length-1]
  const axis=reverse(left(end.out))
  const loop:Station[]=[]
  // Fan the lanes out beyond the two towers. The loop stays on the
  // same level as the shuttle apron and rejoins the opposite lane.
  const directions=circle(end.out)
  for(let i=0;i<=128;i++){
    const out=directions[i]
    loop.push(station(shift(shift(end,axis,116),out,30),out))
  }
  const gate=road[0],ahead=left(gate.out)
  const link=reverse(right)
  // Return to the graded plain inside the canyon wall. The valley
  // closes immediately beyond the takeoff square on the west side.
  const toe=shift(shift(centre,forward,56),right,-31)
  const runout=bend(shift(gate,ahead,hub),ahead,toe,right,34)
  for(const [i,p] of runout.entries()){
    let low=Infinity,high=-Infinity
    for(let w=-halfWidth;w<=halfWidth;w++){
      const q=edge(p,w)
      const h=ground.heightAt(q.x,q.z)
      low=Math.min(low,h)
      high=Math.max(high,h)
    }
    p.y+=(low-.3-p.y)*smoothstep(0,32,i)
    // Keep the outside tyre above the uphill shoulder until the flare.
    if(i>0&&i<=32-mouthPanels)p.y=Math.max(p.y,high+.4)
  }
  // Carry a high shoulder back to the previous panel instead of leaving
  // a single steep step. The first panel belongs to the gate.
  for(let i=runout.length-2-mouthPanels;i>0;i--){
    runout[i].y=Math.max(runout[i].y,runout[i+1].y-.75)
  }
  seatMouth(runout,ground)
  return {
    entry:spoke(forward,run),left:[station(centre,forward),...bend(shift(centre,link,hub),link,shift(gate,gate.out,-hub),gate.out,28)],
    right:spoke(right,96,true),gate,runout:[station(gate,gate.out),...runout],
    climb:road,loop,
  }
}
