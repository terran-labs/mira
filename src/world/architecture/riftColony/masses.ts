import { ARES_PALETTE } from '../aresRailhead'
import type { ArchMaterialRole, SpaceBasePlan } from '../grammar'
import { buildSpaceBaseGeometry, type BaseDetail } from '../meshBuilder'

export type ColonyLook = 'glass' | 'canyon' | 'spokes'
type Point = [number, number, number]
type Builder = Parameters<BaseDetail>[0]
type Role = ArchMaterialRole
type Ground = (x: number, z: number) => number
const tau = 2 * Math.PI
const storey = 3.2

export const landmarks: Record<ColonyLook, Point> = {
  glass: [-29, 149, -36], canyon: [0, 144, 38], spokes: [0, 151, 0],
}

const spin = (angle: number, x: number, z: number): [number, number] =>
  [Math.cos(angle) * x + Math.sin(angle) * z, Math.cos(angle) * z - Math.sin(angle) * x]

function point(x: number, z: number, angle: number) {
  return (u: number, y: number, v: number): Point => {
    const [a, b] = spin(angle, u, v)
    return [x + a, y, z + b]
  }
}

function buildingKit(m: Builder, ground: Ground) {
  function block(role: Role, x: number, y: number, z: number, width: number, height: number, depth: number, angle = 0) {
    const p = point(x, z, angle)
    const w = width / 2, d = depth / 2
    const ring = (h: number) => [p(-w,h,-d), p(-w,h,d), p(w,h,d), p(w,h,-d)]
    const a = ring(y), b = ring(y + height)
    m.addQuad(role, b[0], b[1], b[2], b[3])
    m.addQuad(role, a[3], a[2], a[1], a[0])
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4
      m.addQuad(role, a[i], a[j], b[j], b[i])
    }
  }

  // Each group has its own terrace. The foot goes below the lowest corner.
  function terrace(x: number, z: number, w: number, d: number, angle: number, lift = 0) {
    const samples = [ground(x,z)]
    for (const u of [-w/2, w/2]) for (const v of [-d/2, d/2]) {
      const [i,j] = spin(angle,u,v)
      samples.push(ground(x+i,z+j))
    }
    const bottom = Math.min(...samples) - 3
    const y = Math.round(Math.min(Math.max(...samples), ground(x,z)+5)) + 1 + lift
    block('accent',x,bottom,z,w,y-bottom,d,angle)
    return y
  }

  function homes(x: number, y: number, z: number, w: number, d: number, floors: number, angle = 0) {
    const p = point(x,z,angle)
    block('shell',x,y,z,w,storey*floors,d,angle)
    for (let i = 0; i < floors; i++) {
      const h = y + i*storey + 0.8
      for (const side of [-1,1]) {
        const v = (d/2+0.04)*side
        m.addQuad('trim',p(-w*0.45,h,v),p(w*0.45,h,v),p(w*0.45,h+1.65,v),p(-w*0.45,h+1.65,v))
        const u = (w/2+0.04)*side
        m.addQuad('trim',p(u,h,-d*0.4),p(u,h,d*0.4),p(u,h+1.65,d*0.4),p(u,h+1.65,-d*0.4))
      }
      if (i % 3 === 1) block('shell',x,h-0.75,z,w+1.4,0.4,d+1.4,angle)
    }
  }

  function canopy(x: number, y: number, z: number, radius: number, rise: number) {
    const n = 28, levels = 6
    const at = (i: number, j: number): Point => {
      const a = (i + (j%2)*0.5) * tau/n, t = j*tau/(4*levels)
      const r = radius*Math.cos(t)
      return [x + r*Math.cos(a), y + rise*Math.sin(t), z + r*Math.sin(a)]
    }
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < levels; j++) {
        const a = at(i,j), b = at(i+1,j), c = at(i,j+1), d = at(i+1,j+1)
        m.addTri('glass',a,c,b)
        if (j < levels-1) m.addTri('glass',b,c,d)
        m.addBeam('shell',a,b,0.24)
        m.addBeam('shell',a,c,0.24)
        if (j < levels-1) m.addBeam('shell',b,c,0.18)
      }
      const foot = at(i,0)
      if (Math.abs(foot[0]) > 9.6 && Math.abs(foot[2]) > 9.6) {
        m.addCylinder('shell',foot[0],ground(foot[0],foot[2])-1,foot[2],0.8,0.6,y-ground(foot[0],foot[2])+1,6)
      }
    }
    m.addTorusRing('shell',x,y,z,radius,0.65,48,5)
  }

  function court(x: number, y: number, z: number, r: number) {
    m.addCylinder('foliage',x,y,z,r,r,0.6,12)
    for (let i = 0; i < 7; i++) {
      const [u,v] = spin(i*tau/7,0,r*0.57)
      m.addCylinder('foliage',x+u,y+0.55,z+v,r*0.34,r*0.15,2+i%3,7)
    }
  }

  return { block, terrace, homes, canopy, court, m, ground }
}

type Kit = ReturnType<typeof buildingKit>

function glassCity({ block, homes, canopy, court, terrace, m, ground }: Kit) {
  // The big hall straddles a pair of open avenues. Smaller gardens share
  // the eastern and western housing courts, on their own ground levels.
  canopy(0, 16, 0, 38, 23)
  for (const side of [-1,1]) {
    const y = terrace(side*56,39,39,39,0)
    canopy(side*56,y+3,39,19,12)
    court(side*56,y,39,15)
    for (const sign of [-1,1]) {
      const x = side*18, z = sign*18
      court(x,terrace(x,z,16,16,0),z,7.6)
    }
    for (let i = 0; i < 4; i++) {
      const x = side*(16+i*13), z = 70 + 5*(i%2)
      homes(x,terrace(x,z,13,15,0),z,12,14,2+((i+1)%3))
    }
  }
  for (const [x,z,floors,w] of [[-29,-36,45,29],[20,-48,31,21],[56,-34,18,24],[-63,-22,15,20],
    [-55,-64,10,23],[39,-72,8,19],[-21,-76,12,19]]) {
    let y = terrace(x,z,w+2,24,0), depth = 22
    for (let i = 0; i < floors; i += 6) {
      const count = Math.min(floors-i,6), width = w-i*0.38
      homes(x,y,z,width,depth,count)
      y += count*storey
      block('shell',x,y-0.4,z,width+2.2,0.7,depth+2)
      depth -= 1.8
    }
    block('trim',x,y,z,w*0.38,2.8,depth*0.7)
  }
  for (const s of [-1,1]) {
    block('deck',s*43,16,-31,36,3,5,s*0.24)
    for (const x of [49,63,77]) {
      const y = ground(s*x,0)-2
      m.addBeam('shell',[s*x,y,-9],[s*x,16,-9],0.8)
      m.addBeam('shell',[s*x,y,9],[s*x,16,9],0.8)
      block('shell',s*x,16,0,13,1.4,19)
    }
  }
}

function canyonCity({ m, block, terrace, homes, canopy, court, ground }: Kit, cliffAngle: number) {
  // The gate faces the exit from the landing canyon. Each half is a stack
  // of homes. The high bridge spans the two stacks above an open road.
  const [,top,z] = landmarks.canyon
  for (const side of [-1,1]) {
    const x = 21*side
    const y = terrace(x,z,22,26,0)
    homes(x,y,z,20,24,Math.round((top-14-y)/storey))
    block('shell',x,top-17,z,19,17,21)
    homes(x,top-15,z,20,22,4)
    block('deck',side*24,top,z,7,5,12)
  }
  homes(0,top-20,z,62,18,4)
  block('deck',0,top-21,z,64,1.5,20)
  block('shell',0,26,z,34,3,8)
  // Trace the foot of the real wall. Each row steps down towards town.
  for (let i = -5; i <= 5; i++) {
    const a = cliffAngle + i*0.137
    let r = 80
    while (r < 149 && ground(...spin(a,0,r)) < 21) r += 2
    if (r >= 149) continue
    for (let j = 0; j < 4; j++) {
      const radius = r - 5 - j*12
      const [x,z] = spin(a,0,radius)
      if (Math.abs(x)<10 || Math.abs(x)<33 && Math.abs(z-38)<21) continue
      const w = Math.max(8,0.135*radius)
      const y = terrace(x,z,w,12,a,Math.max(0,3-j)*3)
      homes(x,y,z,w-0.4,11.7,3+(3-j)*3+Math.abs(i)%3,a)
      const p = point(x,z,a)
      for (let k = 0; k < 12; k++) {
        const [u,h,v] = p(w/2-1,y-k*0.24,-6-k*0.35)
        block('deck',u,h-0.24,v,2,0.24,0.36,a)
      }
    }
  }
  for (const s of [-1,1]) {
    for (let i = 0; i < 5; i++) {
      const x = s*(46+13*(i%3)), z = 58+15*Math.floor(i/3)
      homes(x,terrace(x,z,13,15,0),z,12,14,2+i)
    }
    const x = s*35
    for (let j = 0; j < 3; j++) {
      const z = -22-j*17
      homes(x,terrace(x,z,23,17,0),z,21,16,5+j*2)
    }
    for (const i of [-1,1]) {
      const x = s*18,z = i*16
      court(x,terrace(x,z,14,12,0),z,5)
    }
  }
  for (const [z,h] of [[-29,17],[-54,25]]) {
    block('shell',0,h,z,58,3.2,8)
    block('trim',0,h+1,z,58,1.6,8.2)
  }
  canopy(0,16,0,26,15)
}

function spokeTown({m, terrace, homes, canopy, court, block, ground}: Kit) {
  const [,height] = landmarks.spokes
  for (let i = 0; i < 8; i++) {
    const angle = (i+0.5)*tau/8
    for (const [radius,count,floors] of [[40,1,7],[55,2,5],[70,3,3],[85,4,1]]) {
      for (let j = 0; j < count; j++) {
        const a = angle + (j-(count-1)/2)*11/radius
        const [x,z] = spin(a,0,radius)
        const y = terrace(x,z,10.6,14,a)
        if (count === 2 && j === i%2) { court(x,y,z,5); continue }
        const n = floors + (i+j)%2
        homes(x,y,z,10,13,n,a)
        const p = point(x,z,a)
        for (let k = 0; k < 8; k++) {
          const q = (s: number, v: number) => p(5.2*Math.cos(s*tau/16), y+n*storey+3.4*Math.sin(s*tau/16),v)
          m.addQuad('shell',q(k,-6.6),q(k,6.6),q(k+1,6.6),q(k+1,-6.6))
          for (const v of [-6.6,6.6]) m.addTri('deck',p(0,y+n*storey,v),q(k,v),q(k+1,v))
        }
        if (radius === 85) block('accent',x,y-1,z,10.7,2.7,14.3,a)
      }
    }
    const [x,z] = spin(angle,0,27)
    m.addBeam('shell',[x,ground(x,z)-1,z],[0,52,0],1.6)
    const [u,v] = spin(angle,0,62)
    m.addCylinder('shell',u,ground(u,v)-1,v,1.25,0.85,26-ground(u,v),8)
  }
  m.addTorusRing('deck',0,25,0,62,2.2,80,6)
  canopy(0,16,0,29,16)
  // Split the foot over the crossroads so a driver can pass under the mast.
  m.addCylinder('shell',0,38,0,5,1.3,height-38,16)
  for (const [y,r,tilt] of [[64,23,0.28],[94,17,-0.48],[136,11,0.67]]) {
    const ring = (i: number): Point => {
      const a = i*tau/48
      return [r*Math.sin(a),y+tilt*r*Math.sin(a),r*Math.cos(a)]
    }
    for (let i = 0; i < 48; i++) {
      m.addBeam('shell',ring(i),ring(i+1),1.6)
      if (i%12 === 0) m.addBeam('deck',[0,y-7,0],ring(i),1)
    }
  }
}

function outskirts({m,block,ground,terrace,homes}: Kit, look: ColonyLook) {
  for (let i = 0; i < 16; i++) {
    const a = (i+0.5)*tau/16
    const [x,z] = spin(a,0,116 + i%3*12)
    if (Math.abs(x)<32 && z<0 && look === 'canyon') continue
    if (ground(x,z) > 13 || ground(x,z) < -28) continue
    if (i%3 === 0) {
      for (let j = -1; j <= 1; j++) {
        const [u,v] = spin(a, j*12, 0)
        const y = terrace(x+u,z+v,11,11,a)
        m.addCylinder('shell',x+u,y,z+v,5,5,12,12)
        m.addCylinder('deck',x+u,y+12,z+v,5,3.5,1.5,12)
      }
    } else if (i%3 === 1) {
      for (let j = 0; j < 4; j++) {
        const [u,v] = spin(a,(j-1.5)*11,0)
        homes(x+u,terrace(x+u,z+v,11,16,a),z+v,10,15,1+j%2,a)
      }
    } else {
      for (let row = 0; row < 6; row++) for (let col = -2; col <= 2; col++) {
        const [u,v] = spin(a,11*col,row*8)
        const y = ground(x+u,z+v)
        if (Math.abs(y-ground(x,z))>5) continue
        block('deck',x+u,y-0.5,z+v,1,3,1)
        block('trim',x+u,y+2.5,z+v,10.6,0.55,5.6,a)
      }
    }
  }
  const ways = look === 'spokes' ? 8 : 4
  for (let i = 0; i < ways; i++) {
    const a = i*tau/ways
    const to = (r: number, w: number): Point => {
      const [x,z] = spin(a,w,r)
      return [x,ground(x,z)+0.22,z]
    }
    const reach = i === 0 ? 204 : 112
    for (let r = 0; r < reach; r += 4) {
      if (to(r,0)[1] > 16) break
      for (let u = -8; u < 8; u += 4) m.addQuad('deck',to(r,u),to(r+4,u),to(r+4,u+4),to(r,u+4))
      if (r%16 === 0 && r >= 96) for (const sign of [-1,1]) {
        const [x,y,z] = to(r,sign*9.5)
        m.addCylinder('trim',x,y-0.5,z,0.35,0.22,4,6)
        m.addCylinder('shell',x,y+3.5,z,0.6,0.6,0.8,6)
      }
    }
  }
}

/** The study uses local coordinates with the road from the canyon on +Z. */
export function colonyStudy(look: ColonyLook, ground: Ground, cliffAngle = Math.PI) {
  const plan: SpaceBasePlan = {
    archetype: 'ares-railhead', title: look, subtitle: '', seed: 1409, primitives: [],
    palette: { ...ARES_PALETTE, shell: '#edeae4', deck: '#918c88', trim: '#383a40', accent: '#ad8871', foliage: '#778079' },
    footprintRadius: 208, scaleVehiclePose: { x: 0, y: 0, z: 67, yaw: 0 },
  }
  return buildSpaceBaseGeometry(plan, 2, false, ground, m => {
    const kit = buildingKit(m,ground)
    if (look === 'glass') glassCity(kit)
    if (look === 'canyon') canyonCity(kit,cliffAngle)
    if (look === 'spokes') spokeTown(kit)
    outskirts(kit,look)
  })
}
