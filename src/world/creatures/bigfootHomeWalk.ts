import type { BigfootHomeSite } from './bigfootHomeSite'
import type { BigfootTrail } from './bigfootTrail'
import { legOn, type CreaturePath } from './plan'

type Point = {x:number; z:number}
const distance = (a:Point,b:Point) => Math.hypot(a.x-b.x,a.z-b.z)
const blend = (p:Point,q:Point,t:number) => ({ x:p.x+(q.x-p.x)*t, z:p.z+(q.z-p.z)*t })

/** The meadow grid predates the furnishings. At the hollow we need a
 * finer grid, including the doorway which is solid to cars. Search it
 * once while placing the home, then reuse the same footprints both ways. */
export function* homeWalk(trail:BigfootTrail, site:Pick<BigfootHomeSite,'solids'|'hollow'>, end:Point, door=false) {
  const start = trail.group.stops[0]
  const { world, member } = trail
  const h = site.hollow, r = member.spec.species.radius
  const stride = .32, n = 2*Math.ceil((distance(start,end)+9)/stride)+1
  const centre = (n*n-1)/2
  const at = (i:number) => ({ x:start.x+stride*(i%n-(n-1)/2), z:start.z+stride*(Math.floor(i/n)-(n-1)/2) })
  const clear = (p:Point) => {
    for (const q of site.solids) {
      if (distance(p,q) >= r+q.radius+.025) continue
      if (!door || !h || q.low) return false
      const x = (p.x-h.x)*h.dz-(p.z-h.z)*h.dx, z = (p.x-h.x)*h.dx+(p.z-h.z)*h.dz
      // Keep his shoulders in the opening once his toes reach the sill.
      if (z < .76 || Math.abs(x) > .22+Math.max(0,z-.94)*.7) return false
    }
    return world.clear?.(p.x,p.z,r) ?? true
  }
  const line = (p:Point,q:Point) => {
    const steps = Math.ceil(distance(p,q)/.1)
    let y = world.ground(p.x,p.z)
    for (let j=1;j<=steps;j++) {
      const b = blend(p,q,j/steps), floor = world.ground(b.x,b.z)
      if (Math.abs(floor-y)>.07 || !clear(b)) return false
      y = floor
    }
    return true
  }

  if (!clear(end)) return
  const points:Point[] = [start]
  if (!line(start,end)) {
    const queue = [centre], prev = new Int32Array(n*n).fill(-1)
    prev[centre] = centre
    let last = -1
    for (let j=0;j<queue.length;j++) {
      if (!(j%16)) yield
      const i = queue[j], p = at(i)
      if (distance(p,end)<1.4 && line(p,end)) { last=i; break }
      if (Math.min(i%n,Math.floor(i/n),n-1-i%n,n-1-Math.floor(i/n))===0) continue
      for (const k of [i+1,i-1,i+n,i-n,i+n+1,i+n-1,i-n-1,i-n+1]) {
        if (prev[k]>=0) continue
        const q = at(k)
        if (distance(q,start)+distance(q,end)>distance(start,end)+17 || !clear(q) || !line(p,q)) continue
        prev[k] = i
        queue.push(k)
      }
    }
    if (last<0) return
    const back = [end]
    while (last!==centre) { back.push(at(last)); last=prev[last] }
    while (back.length) {
      const k = back.findIndex(q=>line(points.at(-1)!,q))
      if (k<0) return
      points.push(back[k])
      back.splice(k)
      yield
    }
  } else points.push(end)

  // Round each bend only as far as we still clear both sides of it.
  const curve:Point[] = [start]
  for (let j=1;j<points.length-1;j++) {
    const a = points[j-1], b = points[j], c = points[j+1]
    let bend = [b]
    for (const f of [.44,.23,.1]) {
      const p = blend(b,a,f), q = blend(b,c,f)
      const trial = Array.from({length:13},(_,k)=>{
        const t = k/12
        return blend(blend(p,b,t),blend(b,q,t),t)
      })
      if (trial.every(clear)) { bend=trial; break }
    }
    curve.push(...bend)
  }
  curve.push(end)
  function path(route:Point[],to:number) {
    const lengths = route.map((p,i)=>i ? distance(route[i-1],p) : 0)
    const length = lengths.reduce((a,b)=>a+b,0)
    const n = Math.ceil(length/.075)+1, ds = length/(n-1)
    const p:CreaturePath = { length,n,ds,x:new Float64Array(n),z:new Float64Array(n),
      hx:new Float64Array(n),hz:new Float64Array(n),u:new Float64Array(n) }
    let j=1, from=0
    for (let i=0;i<n;i++) {
      while (j<route.length-1 && from+lengths[j]<i*ds) from += lengths[j++]
      const q = blend(route[j-1],route[j],(i*ds-from)/lengths[j])
      p.x[i]=q.x; p.z[i]=q.z
    }
    for (let i=0;i<n;i++) {
      const a = Math.max(0,i-4), b = Math.min(n-1,i+4)
      const dx=p.x[b]-p.x[a], dz=p.z[b]-p.z[a], d=Math.hypot(dx,dz)
      p.hx[i]=dx/d; p.hz[i]=dz/d
    }
    const gait=member.spec.species.walk
    return legOn(p,gait,1,gait.speed,to)
  }
  // Candidates do not change the plan. Only the chosen walk gets a stop.
  const stop = trail.group.stops.length
  return [path(curve,stop),path(curve.reverse(),0)] as const
}

export function shelfPosition(h:NonNullable<BigfootHomeSite['hollow']>) {
  return {x:h.x+.84*h.dx, z:h.z+.84*h.dz, dx:-h.dx, dz:-h.dz}
}
