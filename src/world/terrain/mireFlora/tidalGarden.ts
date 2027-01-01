import type { Vector3 } from 'three/webgpu'
import { rng } from '../noise'
import { bracket, Tissue, v, voice, type Floor, type Surface } from './tidalShapes'
import type { Contacts, Patch } from './tidalRock'

const { sin, cos, PI } = Math
const gold = 2.39996323

/** Soft bosses at the silk roots and branching lichen across the rock.
 * Keep the irregular bedding visible beneath the dancer's feet. */
function lichen(out:Tissue, rock:Patch, radius:number, seed:number, perch=false) {
  const {point,normal} = rock
  const u = Math.abs(normal.y)>.8 ? v(1,0,0) : v(0,1,0)
  u.projectOnPlane(normal).normalize()
  const w = u.clone().cross(normal)
  if (radius<.7) {
    out.pearl(point.clone().addScaledVector(normal,-.092),radius*.52,0x49837b,.25,voice.moss,0,.84)
    return
  }
  for (let arm=0;arm<(perch ? 7 : 3);arm++) {
    const path:Vector3[] = []
    const n = out.sample(10,6)
    for (let k=0;k<=n;k++) {
      const t=k/n, r=perch ? .81+t*.52 : .05+t*.91
      const a=seed+arm*gold+.19*sin(5*t+arm)+.26*t
      const q=point.clone().addScaledVector(u,r*cos(a)).addScaledVector(w,r*sin(a))
      if (!rock.project(q) || (k && path[k-1].distanceTo(q)>.34)) break
      path.push(q)
    }
    if (path.length<3) continue
    for (const [j,q] of path.entries()) q.addScaledVector(normal,j===0 || j===path.length-1 ? -.13 : .024)
    out.stem(path,.027,0x7ca64c,0xa2ef7a,.83,voice.moss,0,1,.17)
    for (let i=2;i<path.length-1;i+=2) {
      const p=path[i]
      const leaf=p.clone().addScaledVector(w,.085*sin(i+arm)).addScaledVector(u,.12*cos(i-arm))
      if (rock.project(leaf) && p.distanceTo(leaf)<.2) {
        leaf.addScaledVector(normal,.023)
        const mid=p.clone().lerp(leaf,.48).addScaledVector(normal,.048)
        out.stem([p,mid,leaf],.037,0x41612f,0x95e560,.47,voice.moss)
      }
    }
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

/** Flowstone clings to the slope beneath a bracket. Turn its top and
 * tapered foot back into the wall, even where it overhangs the floor. */
function rib(out:Tissue, patch:Patch, r:number, seed:number) {
  const {point,normal}=patch
  const across=v(normal.z,0,-normal.x).normalize()
  const rise=normal.clone().cross(across)
  const steps=out.sample(13,8)
  const p=point.clone()
  out.rings(out.sample(16,9),steps+1,(j,a)=>{
    const t=j/steps, bed=sin(24*t+seed+.38*cos(a*3))
    const width=r*(.22+.57*t+.087*bed)
    const fold=cos(4*a+seed+t)+.42*sin(7*a-t*3)
    const h=(t-1)*(1.16+.16*sin(seed))+.14+.064*fold
    p.copy(point).addScaledVector(across,width*cos(a)+.16*sin(5*t+seed)*(1-t))
      .addScaledVector(rise,h)
    const seated=patch.project(p)
    const depth=(.11+.19*t+.046*bed+.022*fold)*sin(a)
    if (!seated) p.lerp(point,.66)
    p.addScaledVector(normal,!seated || !j || j===steps ? -.18 : depth-.068)
    const moss=sin(a*3+seed+t)+sin(5*t+fold)>.91
    const tint=moss ? 0x638143 : bed>.47 ? 0x94a088 : bed<-.41 ? 0x394d45 : 0x56665b
    out.vertex(p,tint,.083+.046*bed+.032*fold,voice.moss)
  })
}

/** A wall climber needs the whole vertical strip. A growth above its
 * head can otherwise descend in front of every planted foot. */
export function climbingLane(p:Vector3, perches:readonly Surface[]) {
  return perches.some(s=>Math.abs(s.normal.y)<.8 && s.point.x*p.x>0 && Math.abs(s.point.z-p.z)<1.64)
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
    const p=point.clone().addScaledVector(normal,-.26)
    if (!contacts.perches.some(s=>s.point.distanceTo(point)<1.39)) {
      lichen(solid,patch,1.09,i*gold)
      if (i%3!==1 && point.y<3.8 && !climbingLane(point,contacts.perches)) {
        const r=.54+.6*random()
        rib(solid,patch,r,i*gold)
        bracket(solid,p,r,.38,r*.81,voice.snap)
      }
    }
    // The rays interleave both walls. Count clusters on the left bank
    // only, so a missing or additional right bank ray cannot silence them.
    if (p.x<0 && organs++%5===1) {
      for (let j=0;j<7;j++) {
        const a=Math.atan2(p.z,-p.x)+(j-3)*.036, r=14.6+random()*.42
        const x=-r*cos(a), z=r*sin(a)
        pipe(glass,v(x,Math.max(ground(x,z),-.42),z),.88+2.15*sin((j+.5)*PI/7),gold*j)
      }
    }
    yield
  }
}

/** Forks share both a point and its sway with their parent. A fan opens
 * across the shore view, with each generation curling back into the flow. */
function fan(out:Tissue, root:Vector3, scale:number, seed:number) {
  const bearing = 1.22+.63*sin(seed*4)
  function sprout(p:Vector3, angle:number, level:number, bend:number, phase:number) {
    const length = (.23+level*.083)*scale
    const path = [p]
    const n=out.sample(5,3)
    const drift = bend+.021*scale
    for (let i=1;i<=n;i++) {
      const t=i/n, a=angle+.48*sin(phase+2*t)-.44*t*angle
      const b=bearing+.51*sin(phase+2.5*t)
      path.push(path[i-1].clone().addScaledVector(v(sin(a)*cos(b),cos(a),sin(a)*sin(b)),length/n))
    }
    out.stem(path,(.018+.019*level)*scale,level>1 ? 0x8d2744 : 0xed5463,level ? 0xed684e : 0xffac73,
      level ? .32 : .95,voice.fan,drift,1,level ? .68 : .036,bend)
    if (level) for (const s of [-1,1]) {
      sprout(path[n],angle*.7+s*(.59+.13*sin(phase)),level-1,drift,phase*1.6+s)
    }
  }
  sprout(root,.12*cos(seed),3,0,seed)
}

/** A fleshy foot sinks into the intertidal rock. The outer lashes curl
 * away from shorter, pearly inner folds. Only the dry tips use glass. */
function anemone(out:Tissue, glass:Tissue, base:Vector3, sea:number, seed:number) {
  const warm = seed%2===0
  const count=out.sample(14,9), steps=out.sample(9,6)
  out.pearl(base,.23,0x376c62,.16,voice.fan,0,.87)
  for (let k=0;k<count;k++) {
    const a=gold*k+seed, outer=k%3!==0
    const h=(outer ? .59 : .74)+.16*sin(2*a+seed)
    const first=base.y+.064
    const tint=warm ? 0xff9971 : 0x54ebc6
    const tip=warm ? 0xffd48d : 0x8edfff
    function frond(tissue:Tissue,start:number,end:number) {
      tissue.rings(out.sample(7,4),end-start+1,(j,b)=>{
        const t=(j+start)/steps
        const reach=(outer ? .15 : .06)+(.31+.08*cos(4*a))*t*t*(outer ? 1 : .5)
        const turn=a+.47*sin(3.6*t+seed)+.32*t
        const curl=.082*sin(5*t+a)*t
        const r=(.053-.037*t+.007*cos(t*7)+.008*t**5)*(1-.90*t**18)
        const x=reach*cos(turn)-curl*sin(a), z=reach*sin(turn)+curl*cos(a)
        const y=first+h*t+.18*t*(1-t)-.054*t**5+.025*sin(6*t+a)*t
        const p=v(base.x+x+r*cos(b),y-.42*r*t*cos(b-turn),base.z+z+r*sin(b))
        tissue.vertex(p,t<.32 ? 0x28756e : t<.78 ? tint : tip,
          .08+.34*t+.71*t**5,voice.fan,.13*t*t,.92-.34*t**3)
      })
    }
    const joint=Math.ceil(.5*steps)
    if (first+h*joint/steps>sea+.12) {
      frond(out,0,joint)
      frond(glass,joint,steps)
    } else frond(out,0,steps)
  }
}

/** Intertidal coral fans and anemones framing the Tidewater Cove & incoming ocean shoreline
 * (keeping the wide dry beach driving promenade completely clear). */
function* rim(out:Tissue,glass:Tissue,ground:Floor,sea:number) {
  const spots: readonly [number, number][] = [
    [-12.8, 4.2], [-13.4, 7.6], [-11.8, 10.6], [-9.4, 12.8], [-12.2, -1.2],
    [-13.8, -5.8], [-12.2, -11.4], [11.8, -12.6], [14.6, -7.2], [15.4, -2.4],
    [15.8, 3.8], [13.2, 8.8],
  ]
  for (const [i, [x, z]] of spots.entries()) {
    const base = v(x, ground(x, z) - 0.055, z)
    if (i % 2) fan(out, base, 1.06 + 0.14 * sin(i), i)
    anemone(out, glass, base, sea, i)
    yield
  }
}

/** Small mats grow into the dry shelves and follow the terrain. Keep
 * the centre bare so the two lead dancers can cross toe to toe. */
function* carpets(out: Tissue, ground: Floor) {
  for (let k=0;k<21;k++) {
    const a=k*gold, r=3.5+.16*sin(7*a)+(k%3)*.95
    if (cos(a)<-.53 || (sin(a)>.79 && r>6)) continue
    const p=v(r*sin(a),0,r*cos(a))
    for (let j=0;j<5;j++) {
      const path=[]
      const n=out.sample(8,5)
      for (let i=0;i<=n;i++) {
        const t=i*1.053/n, angle=a+j*1.26+.24*sin(k+t*5)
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
  yield* rim(solid,glass,ground,sea)
}
