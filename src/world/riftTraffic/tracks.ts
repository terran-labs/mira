import { NodeHeap } from '../../bots/nav/heap'
import { wrapCoord, wrapDelta, wrapDistance } from '../../../shared/wrap'
import type { HeightSampler } from '../terrain/sampler'

export interface Point { x: number; z: number }
// Surveyed town ramp runs from the hub to (-444, -684). Use the same
// axis for the road and the nearby shuttle pad, independent of lane width.
export function townAxis(town: Point) {
  return town.x===-588 && town.z===-736 ? Math.atan2(144,52) : undefined
}
export const distance = (a: Point, b: Point) => Math.hypot(b.x-a.x, b.z-a.z)
export const offset = (p: Point, dx: number, dz: number, forward: number, side: number) =>
  ({ x:p.x + forward*dx - side*dz, z:p.z + forward*dz + side*dx })

type Clearance = (x: number, z: number, r: number) => boolean

function pathfinder(ground: HeightSampler, clear: Clearance) {
  const {size}=ground.data
  const heap = new NodeHeap()
  // Both destinations and the steeper second pass sample the same grid.
  // Cache centimetres for a crossing, never across a change to the grade.
  const elevations = new Int32Array(Math.round(size / 8) ** 2)
  return function path(start: Point, to: Point, step: number, margin: number, used: Set<number>, uphill: number) {
    const n = Math.round(size / step), half = size / 2
    const index = (x: number, z: number) => ((z+n)%n)*n + (x+n)%n
    const key = (p: Point) => index(Math.round((p.x+half)/step), Math.round((p.z+half)/step))
    const first = key(start), last = key(to)
    const prev = new Int32Array(n*n).fill(-1)
    const cost = new Int32Array(n*n).fill(2147483647)
    const closed = new Uint8Array(n*n)
    const xAt = (i: number) => i%n*step-half
    const zAt = (i: number) => Math.floor(i/n)*step-half
    const yAt = (i: number) => elevations[i] ||= Math.round(ground.heightAt(xAt(i),zAt(i))*100)
    heap.clear()
    heap.push(first,0)
    cost[first] = 0
    while (heap.size) {
      const k = heap.pop()
      if (closed[k]) continue
      closed[k] = 1
      if (k === last) {
        const points: Point[] = []
        for (let t=k; t!==-1; t=prev[t]) {
          points.push({ x:xAt(t),z:zAt(t) })
          // The two departures may fan out at the meeting point, but
          // cannot later cross or retrace one another through a pinch.
          const exclusion=Math.floor(14/step)
          if (wrapDistance(xAt(t),zAt(t),start.x,start.z,size)>10) {
            for(let v=-exclusion;v<=exclusion;v++)for(let u=-exclusion;u<=exclusion;u++)
              used.add(index(t%n+u, Math.floor(t/n)+v))
          }
        }
        return points.reverse()
      }
      const y = yAt(k)
      for (let j=-1; j<=1; j++) for (let i=-1; i<=1; i++) {
        const b = index(k%n+i, Math.floor(k/n)+j)
        if (closed[b]) continue
        const run = (i*j ? 141 : 100)*step
        const rise = Math.abs(yAt(b)-y)
        if (rise > run*uphill || used.has(b)) continue
        const next = cost[k] + run + rise*2 + Math.max(0,rise*5-run)*6
        if (next >= cost[b]) continue
        const x=xAt(b), z=zAt(b)
        if (!clear(x,z,margin)) { closed[b]=1; continue }
        if (!clear(x-i*step/2,z-j*step/2,margin)) continue
        cost[b]=next
        prev[b]=k
        heap.push(b,next+Math.round(165*wrapDistance(x,z,to.x,to.z,size)))
      }
    }
  }
}

/** Search the periodic grid in metres. The heap and tie breaks are shared
 * with bot navigation. Both halves depart the same point near the canyon. */
export function routes(ground: HeightSampler, start: Point, town: Point, port: Point,
  clear: (x: number, z: number, r: number) => boolean, reverse: boolean) {
  const {size} = ground.data
  const path=pathfinder(ground,clear)
  for (const [step,margin,uphill] of [[8,12,.53],[8,9,.76]]) {
    const used = new Set<number>()
    const a = path(start,reverse?port:town,step,margin,used,uphill)
    if (!a) continue
    const b = path(start,reverse?town:port,step,margin,used,uphill)
    if (!b) continue
    const line = a.reverse().concat(b.slice(1))
    if(reverse)line.reverse()
    // Lift the path into a single image so bends at the seam stay local.
    for (let i=1;i<line.length;i++) {
      const p=line[i-1], q=line[i]
      q.x=p.x+wrapDelta(p.x,q.x,size)
      q.z=p.z+wrapDelta(p.z,q.z,size)
    }
    const result=smooth(line, 4)
    // A shortcut round a bend can clip the very rock that turned the
    // search. Move the centreline away before laying either wheel track.
    for (let pass=0; pass<3; pass++) {
      for (let i=3;i<result.length-3;i++){
        const p=result[i]
        if(clear(p.x,p.z,13)) continue
        const a=result[i-2], b=result[i+2], d=distance(a,b)
        if (d<.01) continue
        const dx=(b.x-a.x)/d, dz=(b.z-a.z)/d
        for (const side of [3,-3,6,-6,9,-9]) {
          const q=offset(p,dx,dz,0,side)
          if (!clear(q.x,q.z,13)) continue
          for (let j=-2;j<=2;j++) result[i+j]=offset(result[i+j],dx,dz,0,side*(1-Math.abs(j)/3))
          break
        }
      }
    }
    const centre=smooth(result,2)
    const hub=centre[0]
    hub.x+=wrapDelta(hub.x,town.x,size)
    hub.z+=wrapDelta(hub.z,town.z,size)
    const toe=centre.find(p=>distance(hub,p)>=100)
    if(!toe) continue
    const axis=townAxis(town)
    const x=axis===undefined?toe.x-hub.x:144, z=axis===undefined?toe.z-hub.z:52
    const yaw=axis??Math.atan2(toe.x-hub.x,toe.z-hub.z)
    const ux=Math.sin(yaw),uz=Math.cos(yaw)
    // Stay on the ramp to its toe, then ease into the natural road.
    const run=axis===undefined?100:156
    for(let i=1;i<centre.length;i++){
      const p=centre[i],d=distance(hub,p)
      if(d>=run+76)break
      const t=Math.max(0,(d-run)/76), blend=t*t*(3-2*t)
      p.x+=(hub.x+ux*d-p.x)*(1-blend)
      p.z+=(hub.z+uz*d-p.z)*(1-blend)
    }
    const route=circuit(centre)
    if(separated(route.points,size)){
      // Keep the surveyed bearing before conversion to a display angle.
      const length=Math.sqrt(x*x+z*z)
      return {...route,yaw,axis:{x:x/length,z:z/length}}
    }
  }
}

// Compare the swept lanes in periodic cells. A convoy cannot negotiate
// a crossing with its own tail on the timetable alone.
export function separated(path: Point[], size: number) {
  const bins=new Map<number,Array<Point & {s:number}>>()
  const n=Math.ceil(size/8), cell=size/n
  const key=(x:number,z:number)=>((x%n+n)%n)+n*((z%n+n)%n)
  const length=path.reduce((sum,p,i)=>{
    const q=path[(i+1)%path.length]
    return sum+wrapDistance(p.x,p.z,q.x,q.z,size)
  },0)
  let s=0
  for(let i=0;i<path.length;i++){
    const a=path[i],b=path[(i+1)%path.length]
    const dx=wrapDelta(a.x,b.x,size),dz=wrapDelta(a.z,b.z,size),len=Math.hypot(dx,dz)
    const count=Math.ceil(len/2)
    for(let j=0;j<count;j++){
      const x=a.x+dx*j/count,z=a.z+dz*j/count
      const gx=Math.floor(x/cell),gz=Math.floor(z/cell)
      for(let u=gx-1;u<=gx+1;u++)for(let v=gz-1;v<=gz+1;v++){
        const bucket=bins.get(key(u,v))
        if(!bucket)continue
        for(const p of bucket){
          if(s-p.s<9||length-s+p.s<9)continue
          if(wrapDistance(x,z,p.x,p.z,size)<6.4)return false
        }
      }
      const k=key(gx,gz)
      if(!bins.has(k))bins.set(k,[])
      bins.get(k)!.push({x,z,s})
      s+=len/count
    }
  }
  return true
}

function smooth(line: Point[], passes: number) {
  for (let j=0;j<passes;j++) {
    line = line.map((p,i) => {
      const a=line[i-1],b=line[i+1]
      if (!a||!b) return p
      return {x:(a.x+2*p.x+b.x)/4, z:(a.z+2*p.z+b.z)/4}
    })
  }
  return line
}

/** Widen a pair of lanes into a turning circle inside town and a longer
 * solar field circuit behind the port. Each truck drives the whole line. */
export function circuit(line: Point[]) {
  const forward: Point[]=[], back: Point[]=[]
  const lane=3.6
  for(let i=0;i<line.length;i++) {
    const a=line[Math.max(0,i-2)], b=line[Math.min(line.length-1,i+2)]
    const d=distance(a,b)
    if (d<.01) continue
    const dx=(b.x-a.x)/d,dz=(b.z-a.z)/d
    forward.push(offset(line[i],dx,dz,0,lane))
    back.push(offset(line[i],dx,dz,0,-lane))
  }
  const loop = (p: Point,from: Point, length: number) => {
    const d=distance(from,p), dx=(p.x-from.x)/d, dz=(p.z-from.z)/d
    const points:Point[]=[]
    for (let i=1;i<40;i++) {
      const t=i*Math.PI/40
      // Open the town turn earlier to pass the truck parked on the hub.
      // The curve still meets the ramp parallel to its rails.
      const s=Math.sin(t),s2=s*s
      const flare=length===16 ? 12*s2*(2-s2) : length*.7*s2
      points.push(offset(p,dx,dz,length*s, Math.cos(t)*(lane+flare)))
    }
    return points
  }
  const end=line.length-1
  const solar=loop(line[end],line[end-3],58), town=loop(line[0],line[3],16)
  return { points:[...forward,...solar,...back.reverse(),...town], port:forward.length+19, town:2*forward.length+58,
    solar:solar[19] }
}

export function canonical(p: Point,size:number) {
  return { x:wrapCoord(p.x,size),z:wrapCoord(p.z,size) }
}
