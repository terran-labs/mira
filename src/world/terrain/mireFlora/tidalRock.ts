import { Box3, Ray, Triangle, Vector3, type Mesh } from 'three/webgpu'
import type { Circle } from './geckoSites'
import { v, type Floor, type Surface } from './tidalShapes'

export function shoreFrame(site: Circle) {
  const { dirX: dx, dirZ: dz } = site.tidal!
  const ground: Floor = (x,z) => site.ground(site.x-dz*x-dx*z,site.z+dx*x-dz*z)-site.y
  return { yaw: Math.atan2(-dx,-dz), ground }
}

/** Keep only nearby faces in hall coordinates. A moving foot needs the
 * slope of its own triangle, even across a ridge in the ceiling. */
export class Patch implements Surface {
  readonly point = v(0,0,0)
  readonly normal = v(0,0,0)
  readonly faces: Triangle[] = []
  private ray = new Ray()
  private hit = v(0,0,0)

  project(p: Vector3, n?: Vector3) {
    const {ray,hit,normal} = this
    ray.origin.copy(p).addScaledVector(normal,.65)
    ray.direction.copy(normal).negate()
    let nearest = 1.3
    for (const t of this.faces) {
      if (!ray.intersectTriangle(t.a,t.b,t.c,false,hit)) continue
      const d = ray.origin.distanceTo(hit)
      if (d>=nearest) continue
      nearest = d
      p.copy(hit)
      if (n && t.getNormal(n).dot(normal)<0) n.negate()
    }
    return nearest<1.3
  }

  /** Reject a perch at an edge or hole. Include the whole diagonal stride. */
  supportsFeet() {
    const p = this.hit.clone(), n = p.clone()
    for (let i=0;i<12;i++) {
      const a = i*Math.PI/6
      const axis = Math.abs(this.normal.y)>.8 ? v(1,0,0) : v(0,1,0)
      p.copy(axis).projectOnPlane(this.normal).setLength(.75).applyAxisAngle(this.normal,a).add(this.point)
      const centre = p.clone()
      if (!this.project(p,n) || n.dot(this.normal)<.76 || p.distanceTo(centre)>.24) return false
    }
    return true
  }
}

/** Trace against the same triangles that enter the renderer. The mesh can
 * be wrapped to another copy of the world so use its unwrapped origin.
 * Only four small patches survive the garden build. */
export function* attachments(site: Circle, rock: Mesh) {
  const cave = site.tidal!
  const requests: {ray:Ray; dest:Patch; best:number; radius:number}[] = []
  function ask(x:number,y:number,z:number,dir:Vector3,radius:number) {
    const dest = new Patch()
    requests.push({ray:new Ray(v(x,y,z),dir),dest,best:Infinity,radius})
    return dest
  }
  const left=v(-1,0,0), right=v(1,0,0), up=v(0,1,0)
  const perches = [ask(0,2.2,0,left,1.8),ask(1.25,2,-2,up,1.8),
    ask(0,3.7,-4,left,1.8),ask(-2.5,2,1.6,up,1.8)]
  const walls: Patch[] = [], roof: Patch[] = []
  for (let i=0;i<18;i++) {
    walls.push(ask(0,1.4+1.6*(1+Math.sin(2.39996323*i)),-8+i*.93,left,1.55))
    if (i%2) walls.push(ask(0,3.6+Math.sin(i),-8+i*.87,right,1.55))
  }
  for (const [x,z] of [[-4,-3],[4,-5],[2,4],[-3,5],[6,1]]) {
    for (let i=0;i<12;i++) roof.push(ask(x+.32*(i-6),2,z+.57*Math.sin(.58*i),up,.72))
  }
  const spring = ask(7,3.4,-9,v(0,0,-1),0)
  const {attributes:{position},index} = rock.geometry
  const a = v(0,0,0), b = a.clone(), c = a.clone(), hit = a.clone()
  const origin = v(cave.centreX-site.x,-site.y,cave.centreZ-site.z)
  const {dirX,dirZ} = cave
  function read(p: Vector3, i: number) {
    p.fromBufferAttribute(position,index ? index.getX(i) : i).add(origin)
    p.set(-dirZ*p.x+dirX*p.z,p.y,-dirX*p.x-dirZ*p.z)
  }
  // Bucket by longitudinal metre. A wall ray visits one bucket, a small
  // moss patch visits its own and the neighbouring buckets.
  const bins = Array.from({length:22},()=>[] as number[])
  const bounds = new Box3()
  const count = index?.count ?? position.count
  for (let i=0;i<count;i+=3) {
    if (!(i%1536)) yield
    read(a,i); read(b,i+1); read(c,i+2)
    bounds.makeEmpty().expandByPoint(a).expandByPoint(b).expandByPoint(c)
    if (bounds.max.y<0) continue
    const from=Math.max(0,Math.floor(bounds.min.z)+11), end=Math.min(21,Math.floor(bounds.max.z)+11)
    for (let k=from;k<=end;k++) bins[k].push(i)
    if (bounds.min.z<=-9 && bounds.min.x<=7 && bounds.max.x>=7 && bounds.min.y<=3.4 && bounds.max.y>=3.4) {
      trace(requests[requests.length-1])
    }
  }
  function trace(query: typeof requests[number]) {
    const {ray,dest} = query
    if (!ray.intersectTriangle(a,b,c,false,hit)) return
    const d = hit.distanceToSquared(ray.origin)
    if (d>=query.best) return
    query.best=d
    dest.point.copy(hit)
    Triangle.getNormal(a,b,c,dest.normal)
    if (dest.normal.dot(ray.direction)>0) dest.normal.negate()
  }
  for (const query of requests) {
    const {ray,dest,radius} = query
    if (!radius) continue
    for (const i of bins[Math.floor(ray.origin.z)+11]) {
      read(a,i); read(b,i+1); read(c,i+2)
      trace(query)
    }
    if (!Number.isFinite(query.best)) continue
    const {point} = dest
    const from=Math.floor(point.z-radius)+11, end=Math.floor(point.z+radius)+11
    for (let k=from;k<=end;k++) {
      for (const i of bins[k]) {
        read(a,i); read(b,i+1); read(c,i+2)
        bounds.makeEmpty().expandByPoint(a).expandByPoint(b).expandByPoint(c)
        if (k>from && bounds.min.z<k-11) continue
        if (bounds.distanceToPoint(point)<=radius) dest.faces.push(new Triangle(a.clone(),b.clone(),c.clone()))
      }
    }
    yield
  }
  const found = (s:Patch) => s.faces.length>0
  return {
    perches:perches.filter(s=>found(s) && s.supportsFeet()),
    walls:walls.filter(s=>found(s) && Math.abs(s.normal.y)<.8),
    roof:roof.filter(s=>found(s) && s.normal.y<-.35),
    source:spring.normal.z>.2 ? spring : undefined,
  }
}
export type Contacts = ReturnType<typeof attachments> extends Generator<unknown,infer T> ? T : never
