import { Ray, Triangle, Vector3, type Mesh } from 'three/webgpu'
import { rng } from '../noise'
import type { Circle } from './geckoSites'
import { bracket, Tissue, v, voice, type Floor, type Surface } from './tidalShapes'

const { sin, cos, PI } = Math
const gold = 2.39996323
export function shoreFrame(site: Circle) {
  const { dirX: dx, dirZ: dz } = site.tidal!
  const ground: Floor = (x,z) => site.ground(site.x-dz*x-dx*z,site.z+dx*x-dz*z)-site.y
  return { yaw: Math.atan2(-dx,-dz), ground }
}

/** A single pass through the drawn cave. Cluster rays by longitudinal metre
 * so the silk, lichen, and sticky toes meet the same triangles the player sees.
 * Never keep the cave mesh alive after the close detail has been evicted. */
export function* attachments(site: Circle, rock: Mesh) {
  const cave = site.tidal!, yaw = shoreFrame(site).yaw
  const up = v(0,1,0)
  const requests = new Map<number, {ray: Ray; dest: Surface; best: number}[]>()
  function ask(x: number, y: number, z: number, side = 0) {
    const ray = new Ray(v(x,y,z),side ? v(side,0,0) : up)
    const bucket = Math.floor(z)
    const dest = { point:v(0,0,0), normal:v(0,0,0) }
    if (!requests.has(bucket)) requests.set(bucket,[])
    requests.get(bucket)!.push({ray,dest,best:Infinity})
    return dest
  }
  const perches = [ask(0,2.2,0,-1),ask(1.25,2,-2),ask(0,3.7,-4,-1),ask(-2.5,2,1.6)]
  const walls: Surface[] = [], roof: Surface[] = []
  for (let i=0;i<18;i++) {
    walls.push(ask(0,1.4+1.6*(1+sin(gold*i)),-8+i*.93,-1))
    if (i%2) walls.push(ask(0,3.6+sin(i),-8+i*.87,1))
  }
  for (const [x,z] of [[-4,-3],[4,-5],[2,4],[-3,5],[6,1]]) {
    for (let i=0;i<12;i++) roof.push(ask(x+.32*(i-6),2,z+.57*sin(.58*i)))
  }
  const { attributes:{position},index } = rock.geometry
  const a = v(0,0,0), b = a.clone(), c = a.clone(), hit = a.clone()
  const origin = v(cave.centreX-site.x,-site.y,cave.centreZ-site.z)
  function read(p: Vector3, i: number) {
    p.fromBufferAttribute(position,index ? index.getX(i) : i).add(origin).applyAxisAngle(up,-yaw)
  }
  for (let i=0,n=index?.count ?? position.count;i<n;i+=3) {
    if (!(i%1536)) yield
    read(a,i); read(b,i+1); read(c,i+2)
    if (Math.max(a.y,b.y,c.y)<1) continue
    const from=Math.max(-9,Math.floor(Math.min(a.z,b.z,c.z))), end=Math.min(9,Math.floor(Math.max(a.z,b.z,c.z)))
    for (let k=from;k<=end;k++) {
      const batch = requests.get(k)
      if (!batch) continue
      for (const query of batch) {
        const {ray,dest} = query
        if (!ray.intersectTriangle(a,b,c,false,hit)) continue
        const d = hit.distanceToSquared(ray.origin)
        if (d>=query.best) continue
        query.best = d
        dest.point.copy(hit)
        Triangle.getNormal(a,b,c,dest.normal)
        if (dest.normal.dot(ray.direction)>0) dest.normal.negate()
      }
    }
  }
  const found = (s: Surface) => s.normal.lengthSq()>.9
  return { perches:perches.filter(found), walls:walls.filter(found), roof:roof.filter(found) }
}

export type Contacts = ReturnType<typeof attachments> extends Generator<unknown,infer T> ? T : never

/** Coloured bands are separate tissues on one smooth taper. The base listens
 * to the belly singers and the opal-like cap picks up the short clicks. */
function pipe(out: Tissue, base: Vector3, height: number, angle: number) {
  const r = Math.abs(height)*.109
  out.rings(out.sample(16,9),8,(j,a) => {
    const u = [-.13,0,.19,.48,.75,.82,.95,1][j]
    const w = r*[1.1,1,.88,.73,.62,.51,.19,.004][j]*(1+.06*sin(5*a))
    const d = u*height*.17
    const col = j<2 ? 0xf68c33 : j<4 ? 0xe44c91 : j<6 ? 0x7bd1eb : 0xe9ffff
    out.vertex(v(base.x+d*cos(angle)+w*cos(a),base.y+height*u,
      base.z+d*sin(angle)+Math.sign(height)*w*sin(a)),col,
      [.01,.36,.45,.14,.25,.75,1.52,.93][j],j<3 ? voice.bass : j<5 ? voice.snap : voice.hat,0,.72)
  })
}

function* gardens(solid: Tissue, glass: Tissue, contacts: Contacts, ground: Floor, seed: number) {
  for (const [i,{point,normal}] of contacts.roof.entries()) {
    const random = rng((seed ^ 1581)+i*149)
    const top = point.clone().addScaledVector(normal,-.08)
    const height = Math.min(top.y-2.7,1.1+random()*2.85)
    if (height<.5) continue
    const path = Array.from({length:7},(_,j)=>top.clone().add(v(.078*sin(i+j*.55)*j/6,-height*j/6,.03*j/6)))
    glass.stem(path,.015,0x9dbaaf,0x52b9e7,.94,voice.silk,.12,.54,.45)
    for (let j=solid.near ? 2 : 3;j<=6;j+=solid.near ? 2 : 3) {
      solid.pearl(path[j],j===6 ? .046 : .021, j%4 ? 0x33dcff : 0x609dff,2.4+random(),voice.silk,.12*j/6,1.46)
    }
    if (i%12===0) pipe(glass,top,-height*.84,i)
    if (i%12===10) {
      const bell = path[6]
      bracket(solid,bell,.44,.39,.47,voice.snap,true)
      for (let k=0;k<7;k++) {
        const p = bell.clone().add(v(.29*cos(k*gold),-.21,.29*sin(k*gold)))
        const q = p.clone().add(v(.1*sin(k),-.34-random()*.53,.07))
        glass.stem([p,q],.028,0xfb8156,0xffb273,.42,voice.silk,.12,.63)
        solid.pearl(q,.057,0xffce75,1.78,voice.silk,.12)
      }
    }
    yield
  }
  let organs = 0
  for (const [i,{point,normal}] of contacts.walls.entries()) {
    const random = rng((seed ^ 1581)+i*281)
    const p = point.clone().addScaledVector(normal,-.09)
    const tangent = v(-normal.z,0,normal.x).normalize()
    if (i%3!==1) {
      const r=.46+.67*random()
      bracket(solid,p,r,.38,r*.81,voice.snap)
    }
    // Branch across the stone in the plane of each triangle. The thicker
    // velvet stays behind the vein and catches its light along the edge.
    const vertical = normal.clone().cross(tangent).normalize()
    const at = (x:number,y:number,d:number) => point.clone().addScaledVector(normal,d)
      .addScaledVector(vertical,y).addScaledVector(tangent,x)
    for (let arm=0;arm<3;arm++) {
      const angle = arm*2.09+i*gold
      const vine = []
      for (let j=0;j<9;j++) {
        const t = .133*j
        const a = angle+.23*sin(j*.74+i)+.14*t
        const q=at(t*cos(a),t*sin(a),.065)
        vine.push(q)
        if (j===3 || j===6) {
          const leaf=at(t*cos(a)+.14*sin(a),t*sin(a)-.14*cos(a),.08)
          solid.stem([q,leaf],.044,0x509633,0xbfff70,.56,voice.moss)
        }
      }
      solid.stem(vine,.042,0x4e9741,0x7dffbe,.91,voice.moss,0,1,.43)
      for (const q of vine) q.addScaledVector(normal,-.135)
      solid.stem(vine,.194,0x315832,0x70af3b,.29,voice.moss,0,1,.55)
    }
    // The rays interleave both walls. Count clusters on the left bank
    // only, so a missing or additional right bank ray cannot silence them.
    if (p.x<0 && organs++%7===1) {
      for (let j=0;j<7;j++) {
        const x=p.x*.68+random()*.49, z=p.z+(j-3)*.39
        pipe(glass,v(x,ground(x,z),z),.83+2.1*sin((j+.5)*PI/7),gold*j)
      }
    }
    yield
  }
}

function fan(out: Tissue, root: Vector3, scale: number) {
  function sprout(p: Vector3, angle: number, level: number, bend: number) {
    const length = (.23+level*.082)*scale
    const q = p.clone().add(v(sin(angle)*length,cos(angle)*length,.075*sin(3*angle)))
    out.stem([p,q],.022*(level+1)*scale,level>1 ? 0x842644 : 0xe65558,0xff9871,
      .26,voice.fan,bend,1,.68)
    if (!level) out.pearl(q,.036*scale,0xffffc6,.89,voice.fan,bend)
    else for (const s of [-1,1]) sprout(q,angle*.78+.54*s,level-1,bend+.019)
  }
  sprout(root,0,3,.02)
}

/** Search outward to where the sloping rock actually touches the tide. */
function* rim(out: Tissue, ground: Floor, sea: number) {
  for (let i=0;i<10;i++) {
    const x = -3+i*1.38
    let z=6
    while (z<18 && ground(x,z)>sea+.06) z+=.18
    if (z>=18 || Math.abs(x-3)<2.4) continue
    const base = v(x,ground(x,z)-.06,z)
    if (i%2) fan(out,base,.81+.28*sin(i))
    for (let k=0;k<16;k++) {
      const u=cos(gold*k), w=sin(gold*k)
      const p = base.clone().add(v(.19*u,0,.19*w))
      const q = p.clone().add(v(.19*u,.51+.22*u,.22*w))
      out.stem([p,p.clone().add(v(.12*u,.29,.14*w)),q],.053,0x316753,0x51d2b1,.24,voice.fan,.11)
      out.pearl(q,.049,0xf8e5c2,1.2,voice.fan,.11)
    }
    yield
  }
}

/** Small mats grow into the dry shelves and follow the terrain. Keep
 * the centre bare so the two lead dancers can cross toe to toe. */
function* carpets(out: Tissue, ground: Floor) {
  for (let k=0;k<21;k++) {
    const a=k*gold, r=3.4+.48*sin(7*a)+(k%3)*1.6
    if (cos(a)<-.53 || (sin(a)>.79 && r>6)) continue
    const p=v(r*sin(a),0,r*cos(a))
    for (let j=0;j<5;j++) {
      const path=[]
      for (let i=0;i<=9;i++) {
        const t=i*.117, angle=a+j*1.26+.24*sin(k+t*5)
        const x=p.x+1.29*t*sin(angle), z=p.z+.83*t*cos(angle)
        path.push(v(x,ground(x,z)+.038,z))
      }
      out.stem(path,.028,0x458c43,j%2 ? 0x7dffa3 : 0x93eb4d,.85,voice.moss,0,1,.57)
      for (const q of path) q.y-=.095
      out.stem(path,.147,0x215535,0x578435,.19,voice.moss,0,1,.59)
    }
    yield
  }
}

export function* garden(solid: Tissue, glass: Tissue, contacts: Contacts, ground: Floor, sea: number, seed: number) {
  yield* carpets(solid,ground)
  yield* gardens(solid,glass,contacts,ground,seed)
  yield* rim(solid,ground,sea)
}
