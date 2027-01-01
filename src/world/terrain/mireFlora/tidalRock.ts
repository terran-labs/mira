import { Box3, Ray, Triangle, Vector3, type Mesh } from 'three/webgpu'
import type { Circle } from './geckoSites'
import { v, type Floor, type Surface } from './tidalShapes'

export function shoreFrame(site: Circle) {
  const { dirX: dx, dirZ: dz } = site.tidal!
  const ground: Floor = (x, z) => site.ground(site.x - dz * x - dx * z, site.z + dx * x - dz * z) - site.y
  return { yaw: Math.atan2(-dx, -dz), ground }
}

/** Keep only nearby faces in hall coordinates. A moving foot needs the
 * slope of its own triangle, even across a ridge in the ceiling. */
export class Patch implements Surface {
  readonly point = v(0, 0, 0)
  readonly normal = v(0, 0, 0)
  readonly faces: Triangle[] = []
  private ray = new Ray()
  private hit = v(0, 0, 0)

  project(p: Vector3, n?: Vector3) {
    const { ray, hit, normal } = this
    ray.origin.copy(p).addScaledVector(normal, 0.65)
    ray.direction.copy(normal).negate()
    let nearest = 1.3
    for (const t of this.faces) {
      if (!ray.intersectTriangle(t.a, t.b, t.c, false, hit)) continue
      const d = ray.origin.distanceTo(hit)
      if (d >= nearest) continue
      nearest = d
      p.copy(hit)
      if (n && t.getNormal(n).dot(normal) < 0) n.negate()
    }
    return nearest < 1.3
  }

  /** Reject a perch at an edge or hole. Include the whole diagonal stride. */
  supportsFeet() {
    const p = this.hit.clone(), n = p.clone()
    for (let i = 0; i < 12; i++) {
      const a = i * Math.PI / 6
      const axis = Math.abs(this.normal.y) > 0.8 ? v(1, 0, 0) : v(0, 1, 0)
      p.copy(axis).projectOnPlane(this.normal).setLength(0.75).applyAxisAngle(this.normal, a).add(this.point)
      const centre = p.clone()
      if (!this.project(p, n) || n.dot(this.normal) < 0.76 || p.distanceTo(centre) > 0.24) return false
    }
    return true
  }
}

// Copy only the inward faces around the dance hall into the existing local
// translucent batch. A small inward offset prevents fighting the rock depth.
export function* wallLight(site: Circle, rock: Mesh, glass: import('./tidalShapes').Tissue) {
  const {index,attributes:{position,normal,cavernData}}=rock.geometry
  const {dirX,dirZ,centreX,centreZ}=site.tidal!
  const a=v(0,0,0), b=a.clone(), c=a.clone()
  function point(p:Vector3,i:number) {
    const j=index ? index.getX(i) : i
    if (cavernData && cavernData.getX(j)>.05) return false
    const x=position.getX(j)+centreX-site.x+.025*normal.getX(j)
    const z=position.getZ(j)+centreZ-site.z+.025*normal.getZ(j)
    p.set(-dirZ*x+dirX*z,position.getY(j)-site.y+.025*normal.getY(j),-dirX*x-dirZ*z)
    return p.y>-.95 && p.y<10 && p.z<18 && p.z> -23 && Math.abs(p.x)<23
  }
  for(let i=0;i<(index?.count ?? position.count);i+=3){
    if (i%3072===0) yield
    if (point(a,i) && point(b,i+1) && point(c,i+2)) glass.wall(a,b,c)
  }
}

const BIN_MIN_Z = -24
const BIN_COUNT = 52 // z from -24 to +27

/** Trace against the same triangles that enter the renderer across the main
 * vault, all four asymmetric alcoves, the waterfall spout, and the wide coastal mouth. */
export function* attachments(site: Circle, rock: Mesh) {
  const cave = site.tidal!
  const requests: { ray: Ray; dest: Patch; best: number; radius: number }[] = []
  function ask(x: number, y: number, z: number, dir: Vector3, radius: number) {
    const dest = new Patch()
    requests.push({ ray: new Ray(v(x, y, z), dir.clone().normalize()), dest, best: Infinity, radius })
    return dest
  }
  const left = v(-1, 0, 0), right = v(1, 0, 0), up = v(0, 1, 0), back = v(0, 0, -1)
  const perches = [
    ask(0, 2.2, 0, left, 1.8),
    ask(1.25, 2, -2, up, 1.8),
    ask(0, 3.7, -4, left, 1.8),
    ask(-2.5, 2, 1.6, up, 1.8),
  ]
  const walls: Patch[] = [], roof: Patch[] = [], mouthRoof: Patch[] = []
  for (let i = 0; i < 20; i++) {
    walls.push(ask(0, 1.5 + 1.7 * (1 + Math.sin(2.39996323 * i)), -10 + i * 1.05, left, 1.55))
    if (i % 2) walls.push(ask(0, 3.5 + Math.sin(i), -10 + i * 1.02, right, 1.55))
  }
  // Extra side-wall traces inside the Waterfall Grotto, Totem Shrine, and Crystal Lounge alcoves.
  walls.push(
    ask(-10, 2.8, -9, left, 1.55),
    ask(-11, 3.6, -7, left, 1.55),
    ask(11, 2.6, 1.5, right, 1.55),
    ask(11, 3.4, -1.5, right, 1.55),
    ask(8.5, 2.8, -9.5, right, 1.55),
  )
  // Roof traces spread organically across the main hall and all four asymmetric alcoves.
  const roofClusters: readonly [number, number][] = [
    [-4.5, -3.5], [4.5, -5.0], [2.5, 4.2], [-3.2, 5.2], [6.5, 1.2],
    [-10.5, -8.2], // Waterfall Grotto ceiling
    [11.8, 1.2],   // Totem Shrine ceiling
    [9.2, -9.8],   // Crystal Lounge ceiling
    [-9.8, 6.8],   // Tidewater Cove ceiling
  ]
  for (const [cx, cz] of roofClusters) {
    for (let i = 0; i < 8; i++) {
      roof.push(ask(cx + 0.42 * (i - 3.5), 2, cz + 0.65 * Math.sin(0.72 * i), up, 0.72))
    }
  }
  roof.push(ask(0, 2, -5.84, up, 0.72))

  // Coastal mouth brow traces for welcoming hanging bioluminescent vines & sea lanterns.
  for (let i = 0; i < 9; i++) {
    const mx = -9.6 + i * 2.4
    mouthRoof.push(ask(mx, 2.2, 13.5 + 0.9 * Math.cos(i * 0.7), up, 0.65))
  }

  // Primary high interior waterfall cliff spout in the Waterfall Grotto alcove (-x, -z)
  // plus secondary back-wall spring seep (+x, -z).
  const waterfallSource = ask(-10.2, 5.6, -7.8, v(-0.42, 0.08, -0.9), 0)
  const spring = ask(7, 3.4, -9, back, 0)

  const { attributes: { position }, index } = rock.geometry
  const a = v(0, 0, 0), b = a.clone(), c = a.clone(), hit = a.clone()
  const origin = v(cave.centreX - site.x, -site.y, cave.centreZ - site.z)
  const { dirX, dirZ } = cave
  function read(p: Vector3, i: number) {
    p.fromBufferAttribute(position, index ? index.getX(i) : i).add(origin)
    p.set(-dirZ * p.x + dirX * p.z, p.y, -dirX * p.x - dirZ * p.z)
  }
  const bins = Array.from({ length: BIN_COUNT }, () => [] as number[])
  const bounds = new Box3()
  const count = index?.count ?? position.count
  const binIndex = (z: number) => Math.max(0, Math.min(BIN_COUNT - 1, Math.floor(z) - BIN_MIN_Z))

  function trace(query: typeof requests[number]) {
    const { ray, dest } = query
    if (!ray.intersectTriangle(a, b, c, false, hit)) return
    const d = hit.distanceToSquared(ray.origin)
    if (d >= query.best) return
    query.best = d
    dest.point.copy(hit)
    Triangle.getNormal(a, b, c, dest.normal)
    if (dest.normal.dot(ray.direction) > 0) dest.normal.negate()
  }

  const fallReq = requests[requests.length - 2]
  const springReq = requests[requests.length - 1]
  for (let i = 0; i < count; i += 3) {
    if (!(i % 1536)) yield
    read(a, i); read(b, i + 1); read(c, i + 2)
    bounds.makeEmpty().expandByPoint(a).expandByPoint(b).expandByPoint(c)
    if (bounds.max.y < -0.5) continue
    const from = binIndex(bounds.min.z), end = binIndex(bounds.max.z)
    for (let k = from; k <= end; k++) bins[k].push(i)
    if (bounds.min.z <= -9 && bounds.min.x <= 7 && bounds.max.x >= 7 && bounds.min.y <= 3.4 && bounds.max.y >= 3.4) {
      trace(springReq)
    }
    if (bounds.min.z <= -7.8 && bounds.max.x <= -7 && bounds.max.y >= 4.0) {
      trace(fallReq)
    }
  }
  for (const query of requests) {
    const { ray, dest, radius } = query
    if (!radius) continue
    const b0 = binIndex(ray.origin.z)
    const b1 = Math.min(BIN_COUNT - 1, b0 + (Math.abs(ray.direction.z) > 0.2 ? 12 : 0))
    const bStart = Math.max(0, b0 - (Math.abs(ray.direction.z) > 0.2 ? 12 : 0))
    for (let bk = bStart; bk <= b1; bk++) {
      for (const i of bins[bk]) {
        read(a, i); read(b, i + 1); read(c, i + 2)
        trace(query)
      }
    }
    if (!Number.isFinite(query.best)) continue
    const { point } = dest
    const from = binIndex(point.z - radius), end = binIndex(point.z + radius)
    for (let k = from; k <= end; k++) {
      for (const i of bins[k]) {
        read(a, i); read(b, i + 1); read(c, i + 2)
        bounds.makeEmpty().expandByPoint(a).expandByPoint(b).expandByPoint(c)
        if (k > from && bounds.min.z < k + BIN_MIN_Z) continue
        if (bounds.distanceToPoint(point) <= radius) dest.faces.push(new Triangle(a.clone(), b.clone(), c.clone()))
      }
    }
    yield
  }
  const found = (s: Patch) => s.faces.length > 0
  return {
    perches: perches.filter(s => found(s) && s.supportsFeet()),
    walls: walls.filter(s => found(s) && Math.abs(s.normal.y) < 0.8),
    roof: roof.filter(s => found(s) && s.normal.y < -0.35),
    mouthRoof: mouthRoof.filter(s => found(s) && s.normal.y < -0.25),
    source: spring.normal.z > 0.2 ? spring : undefined,
    waterfall: waterfallSource.normal.lengthSq() > 0.1 && waterfallSource.point.y > 2.2 ? waterfallSource : undefined,
  }
}
export type Contacts = ReturnType<typeof attachments> extends Generator<unknown, infer T> ? T : never

/** Return light to the stone itself across the main hall and all four alcoves. */
export function* bounce(site: Circle, mesh: Mesh, contacts: Contacts) {
  const { position, cavernData } = mesh.geometry.attributes
  if (!cavernData) return
  const { centreX, centreZ, dirX, dirZ } = site.tidal!
  const p = v(0, 0, 0)
  const lamps = [...contacts.walls, ...contacts.roof.filter((_, i) => i % 3 === 0)]
  const accents: Surface[] = [...contacts.perches]
  if (contacts.source) accents.push(contacts.source)
  if (contacts.waterfall) accents.push(contacts.waterfall)
  const indices: number[] = [], amounts: number[] = []
  for (let i = 0; i < position.count; i++) {
    if (i % 256 === 0) yield
    if (cavernData.getX(i) > 0.05 || cavernData.getZ(i) !== 0) continue
    const x = position.getX(i) + centreX - site.x, z = position.getZ(i) + centreZ - site.z
    p.set(-dirZ * x + dirX * z, position.getY(i) - site.y, -dirX * x - dirZ * z)
    if (p.y < -0.4 || p.z > 24 || p.z < -24 || Math.abs(p.x) > 25) continue
    let power = 0
    for (const lamp of lamps) power = Math.max(power, 0.088 * (1 - lamp.point.distanceToSquared(p) / 28))
    for (const accent of accents) power = Math.max(power, 0.20 * (1 - accent.point.distanceToSquared(p) / 22))
    if (power <= 0) continue
    indices.push(i)
    amounts.push(-power * (0.78 + 0.12 * Math.sin(3 * p.y + p.x) + 0.1 * Math.cos(p.x - 1.8 * p.z)))
  }
  return (active: boolean) => {
    for (let k = 0; k < indices.length; k++) cavernData.setZ(indices[k], active ? amounts[k] : 0)
    cavernData.needsUpdate = true
  }
}
