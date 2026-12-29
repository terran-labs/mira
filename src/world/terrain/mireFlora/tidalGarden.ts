import { type Vector3 } from 'three/webgpu'
import { rng } from '../noise'
import { bracket, Tissue, v, voice, type Floor } from './tidalShapes'
import type { Contacts, Patch } from './tidalRock'

const { sin, cos, PI } = Math
const gold = 2.39996323

/** A scalloped mat follows the local relief. Its rim curls back into
 * stone. Recess the centre under a dancer so pads still touch rock. */
function lichen(out:Tissue, rock:Patch, radius:number, seed:number, perch=false) {
  const {point,normal} = rock
  const u = Math.abs(normal.y)>.8 ? v(1,0,0) : v(0,1,0)
  u.projectOnPlane(normal).normalize()
  const w = u.clone().cross(normal)
  const small = radius<.7
  const n = small ? 4 : perch ? 10 : 6
  const p=point.clone()
  out.rings(small ? out.sample(10,7) : out.sample(perch ? 42 : 24,14),n+1,(j,a)=>{
    const f = 1-j/n
    const lobes = .12*sin(5*a+seed)+.07*cos(9*a)+.065*sin(3*a-seed)
    const r = radius*(.003+f*(1+lobes*f))
    p.copy(point).addScaledVector(u,r*cos(a)).addScaledVector(w,r*sin(a))
    const found = rock.project(p)
    const ridges = .5+.31*sin(16*f+3*a+seed)+.19*cos(12*a+seed)
    const h = perch && r<.74 ? .006 : .028+.073*ridges
    if (!found) p.lerp(point,.48)
    p.addScaledVector(normal,!j || !found ? -.14 : h)
    const colour = j===0 ? 0x172529 : small ? (j===1 ? 0x234552 : 0x4e989e)
      : perch ? (f>.52 ? 0x28675b : 0x749681) : (ridges>.61 ? 0x66934c : 0x356340)
    out.vertex(p,colour,(.22+.36*ridges)*(1-f*f)*(perch ? 1.45 : .84),voice.moss)
  })

  if (small) return
  // Each tendril has a velvet root underneath a thin luminous vein.
  // Stop at holes or abrupt folds instead of bridging empty space.
  for (let arm=0;arm<(perch ? 9 : 4);arm++) {
    const path:Vector3[] = []
    const n = out.sample(12,7)
    for (let k=0;k<=n;k++) {
      const t=k/n, r=perch ? .76+t*.57 : .05+t*.96
      const a=seed+arm*gold+.19*sin(5*t+arm)+.26*t
      const q=point.clone().addScaledVector(u,r*cos(a)).addScaledVector(w,r*sin(a))
      if (!rock.project(q) || (k && path[k-1].distanceTo(q)>.34)) break
      path.push(q)
    }
    if (path.length<3) continue
    for (const [j,q] of path.entries()) q.addScaledVector(normal,j===0 || j===path.length-1 ? -.13 : .064)
    out.stem(path,.028,0x61985b,0x8de7a2,.63,voice.moss,0,1,.22)
    for (const q of path) q.addScaledVector(normal,-.093)
    out.stem(path,.124,0x324c35,0x448652,.18,voice.moss,0,1,.31)
  }
}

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
  for (const [i,patch] of contacts.perches.entries()) {
    lichen(solid,patch,1.41,i*gold,true)
    yield
  }
  for (const [i,patch] of contacts.roof.entries()) {
    const {point,normal}=patch
    const random = rng((seed ^ 1581)+i*149)
    const top = point.clone().addScaledVector(normal,-.18)
    const height = Math.min(top.y-2.7,1.1+random()*2.85)
    if (height<.5) continue
    const heavy = i%12===0 || i%12===10
    lichen(solid,patch,heavy ? .54 : .32,i*gold)
    const path = Array.from({length:7},(_,j)=>top.clone().add(v(.078*sin(i+j*.55)*j/6,-height*j/6,.03*j/6)))
    glass.stem(path,heavy ? .044 : .019,0x9dbaaf,0x52b9e7,.94,voice.silk,.12,.54,.45)
    for (let j=solid.near ? 2 : 3;j<=6;j+=solid.near ? 2 : 3) {
      solid.pearl(path[j],j===6 ? .046 : .021, j%4 ? 0x33dcff : 0x609dff,2.4+random(),voice.silk,.12*j/6,1.46)
    }
    if (i%12===0) pipe(glass,top,-height*.84,i)
    if (i%12===10) {
      const bell = path[6]
      bracket(solid,bell,.44,.39,.47,voice.snap,true)
      for (let k=0;k<7;k++) {
        const p = bell.clone().add(v(.28*cos(k*gold),-.094,.28*sin(k*gold)))
        const q = p.clone().add(v(.1*sin(k),-.34-random()*.53,.07))
        glass.stem([p,p.clone().lerp(q,.48).add(v(.032,0,-.02)),q],.028,0xfb8156,0xffb273,.42,voice.silk,.18,.63,.54,.12)
        solid.pearl(q,.057,0xffce75,1.78,voice.silk,.18)
      }
    }
    yield
  }
  let organs = 0
  for (const [i,patch] of contacts.walls.entries()) {
    const random = rng((seed ^ 1581)+i*281)
    const {point,normal}=patch
    const p=point.clone().addScaledVector(normal,-.19)
    if (!contacts.perches.some(s=>s.point.distanceTo(point)<1.26)) {
      lichen(solid,patch,1.09,i*gold)
      if (i%3!==1) {
        const r=.54+.6*random()
        // Bury the back of the fan and grow a thick heel into the wall.
        const heel=point.clone().addScaledVector(normal,.14)
        heel.y-=.17
        solid.stem([p.clone().addScaledVector(normal,-.12),heel,heel.clone().addScaledVector(normal,.2)],
          .32,0x775337,0xb8603c,.15,voice.moss,0,1,.29)
        bracket(solid,p,r,.38,r*.81,voice.snap)
      }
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
