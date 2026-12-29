import { gardenAlder } from './alder'
import { housingLots } from './housingLots'
import { Color } from 'three/webgpu'
import { MARS_COLORS } from '../../terrain/marsRegolith'
import type { ColonyGeometry, Spill } from './paint'
import { ARES_PALETTE } from '../aresRailhead'
import type { ArchMaterialRole as Role, SpaceBasePlan } from '../grammar'
import { buildSpaceBaseGeometry, type BaseDetail } from '../meshBuilder'
import { colonyRoads, gardenRoad, roadY, spiralRoad, type Ground, type Point } from './roads'

export type ColonyLook = 'glass' | 'canyon' | 'spokes' | 'mix'
export type Detail = 'near' | 'middle' | 'far'
type Builder = Parameters<BaseDetail>[0]
const tau = 2 * Math.PI
const storey = 3.2
const sand = '#'+new Color(MARS_COLORS.basaltSand).lerp(new Color(MARS_COLORS.dustMantle),0.41).getHexString()

export const landmarks: Record<ColonyLook, Point> = {
  glass: [-34,104,-58], canyon: [0,98,38], spokes: [0,151,0], mix: [0,71,0],
}

const spin = (angle: number, x: number, z: number): [number, number] =>
  [Math.cos(angle) * x + Math.sin(angle) * z, Math.cos(angle) * z - Math.sin(angle) * x]

function point(x: number, z: number, angle: number) {
  return (u: number, y: number, v: number): Point => {
    const [a, b] = spin(angle, u, v)
    return [x + a, y, z + b]
  }
}

function buildingKit(m: Builder, ground: Ground, detail: Detail, spill: Spill[]) {
  const near = detail === 'near', far = detail === 'far'
  const lots = housingLots()
  const sides = near ? 24 : far ? 10 : 16
  function block(role: Role, x: number, y: number, z: number, width: number, height: number, depth: number, angle = 0) {
    const p = point(x, z, angle)
    const w = width / 2, d = depth / 2
    const ring = (h: number) => [p(-w,h,-d), p(-w,h,d), p(w,h,d), p(w,h,-d)]
    const a = ring(y), b = ring(y + height)
    m.addQuad(role, b[0], b[1], b[2], b[3])
    m.addQuad(role, a[3], a[2], a[1], a[0])
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4
      m.addQuad(role, a[i], a[j], b[j], b[i], true)
    }
  }

  // Each group has its own terrace. The foot goes below the lowest corner.
  function terrace(x: number, z: number, w: number, d: number, angle: number, lift = 0) {
    lots.reserve(x,z,w,d,angle)
    const samples = [ground(x,z)]
    for (const u of [-w/2, w/2]) for (const v of [-d/2, d/2]) {
      const [i,j] = spin(angle,u,v)
      samples.push(ground(x+i,z+j))
    }
    const bottom = Math.min(...samples) - 3
    const y = Math.round(Math.min(Math.max(...samples), ground(x,z)+5)) + 1 + lift
    // Recess the footing and run the lee slope into the unmodified terrain.
    block('deck',x,bottom,z,w-0.16,y-bottom,d-0.16,angle)
    if (near) block('accent',x,y-0.4,z,w,0.4,d,angle)
    const p = point(x,z,angle)
    const segments = near ? 20 : 8
    function drift(i: number) {
      const a = (i+0.5)*tau/segments
      const c = Math.cos(a), s = Math.sin(a)
      const scale = 1/Math.max(Math.abs(c),Math.abs(s))
      const u = (w/2-0.42)*c*scale, v = (d/2-0.42)*s*scale
      const lee = 0.5+0.32*Math.sin(a*2+x)+0.18*Math.cos(a*5+z)
      const spread = Math.min(1.1+lee*3,Math.max(0.4,Math.abs(x)-w/2-9.6))
      const [i0,,j0] = p(u,0,v)
      const [i1,,j1] = p(u+c*spread,0,v+s*spread)
      const top = Math.min(y-0.06,ground(i0,j0)+0.48+lee*1.95)
      return { crest: p(u,top,v), toe: [i1,ground(i1,j1)-0.32,j1] as Point }
    }
    let last = drift(segments-1)
    for (let i=0;i<segments;i++) {
      const next = drift(i)
      m.addQuad('soil',last.crest,next.crest,next.toe,last.toe)
      last = next
    }
    return y
  }

  // The pressure shell turns at the corners. Straight wall bays stop at
  // each opening so the sill, lintel and jambs have real depth at street level.
  function homes(x: number, y: number, z: number, w: number, d: number, floors: number, angle = 0, streetRoof?: number) {
    const key = Math.abs(Math.round(x*17+z*23+y*31))
    const street = streetRoof!==undefined
    const style = street ? streetRoof : angle===0 && z>50 ? (Math.floor((x+150)/14)+Math.floor(z/20)+(x<0?1:0))%3 : (key ^ (key>>3))%3
    const wall = style===1 ? 'accent' : 'shell'
    const h = floors*storey, p = point(x,z,angle)
    const radius = Math.min(3.1,w*0.21,d*0.21)
    const roll = Math.min(radius*0.57,0.8)
    const n = near ? w<11 ? 2 : 4 : far || w<11 ? 1 : 2
    const profile = (height: number, inset: number) => {
      const ring: Point[] = []
      for (let k=0;k<4;k++) {
        const u = (k===0 || k===3 ? 1 : -1)*(w/2-radius)
        const v = (k<2 ? 1 : -1)*(d/2-radius)
        for (let j=0;j<=n;j++) {
          const a = (k+j/n)*tau/4
          ring.push(p(u+(radius-inset)*Math.cos(a),height,v+(radius-inset)*Math.sin(a)))
        }
      }
      return ring
    }
    const base = profile(y,0), rim = profile(y+h-roll,0)
    const lip = near ? profile(y+h-roll*0.29,roll*0.29) : rim
    const roof = profile(y+h,roll)
    const center = p(0,y+h,0)
    for (let i=0;i<base.length;i++) {
      const j = (i+1)%base.length
      if (!near || i%(n+1)!==n) m.addQuad(wall,base[i],rim[i],rim[j],base[j],true)
      if (near) m.addQuad(wall,rim[i],lip[i],lip[j],rim[j])
      m.addQuad('shell',lip[i],roof[i],roof[j],lip[j])
      m.addTri('shell',center,roof[j],roof[i])
    }

    // Put the pressure door on the long face nearest a street.
    const [lx,lz] = spin(-angle,-x,-z)
    const front = street || (angle===0 && z>50) ? 0 : Math.abs(lx)>Math.abs(lz) ? lx>0 ? 1 : 3 : lz>0 ? 0 : 2
    for (let side=0;side<4;side++) {
      const half = (side%2 ? d : w)/2-radius
      const edge = (side%2 ? w : d)/2
      const along = (u: number, v: number, offset=0): Point => {
        const [a,b] = spin(side*tau/4,u,edge+offset)
        return p(a,y+v,b)
      }
      function panel(role: Role, a: number, b: number, low: number, high: number, depth=0, solid=false) {
        if (b<=a || high<=low) return
        m.addQuad(role,along(a,low,depth),along(b,low,depth),along(b,high,depth),along(a,high,depth),solid)
      }
      if (near && y<12) {
        panel('soil',-half,half,0,0.12,0.01)
        for (const u of [-half+0.04,half-0.07]) panel('deck',u,u+0.026,0.12,h-roll,0.015)
      }
      const face = (side-front+4)%4
      const entry = face===0 && y<12 && w>=9 && d>=9
      const garden = style===2 && face===0 && floors>1
      for (let floor=0;floor<floors;floor++) {
        const row = (key+side*7+floor*13)%17
        const bottom = floor*storey, top = Math.min(bottom+storey,h-roll)
        if (!near && (street || w<11) && face===2) continue
        const door = entry && floor===0
        const blind = !door && !garden && ((row===1 && floor>0) || (face===2 && row%3!==1))
        if (near && face===0 && floor>0) panel('deck',-half,half,bottom+0.01,bottom+0.048,0.01)
        if (blind) {
          if (near) panel(wall,-half,half,bottom,top,0,true)
          continue
        }
        const width = door ? 1.65 : half*(garden ? 1.82 : style===1 ? 1.05 : 1.48)
        const a = door ? -width/2 : -width/2+(garden ? 0 : (row%3-1)*half*0.14)
        const b = a+width
        const low = bottom+(door ? 0.05 : garden ? 0.38 : 1.05)
        const high = Math.min(top-0.12,low+(door ? 2.24 : garden ? 2.23 : style===1 ? 1.22 : 0.88))
        const depth = near ? -0.33 : 0.065
        const lit = door || row%5!==1
        if (near) {
          panel(wall,-half,a,bottom,top,0,true)
          panel(wall,b,half,bottom,top,0,true)
          panel(wall,a,b,high,top,0,true)
          if (lit) spill.push([along(a,low),along(b,low),along(b,bottom),along(a,bottom)])
          else panel(wall,a,b,bottom,low,0,true)
          const corners = [[a,low],[b,low],[b,high],[a,high]]
          for (let j=0;j<4;j++) {
            const [u,v] = corners[j], [s,t] = corners[(j+1)%4]
            m.addQuad(j===0 ? 'accent' : 'trim',along(u,v),along(s,t),along(s,t,depth),along(u,v,depth))
          }
        }
        panel('trim',a,b,low,high,depth,near)
        if (door && near) {
          panel('accent',a+0.09,b-0.09,low+0.04,high-0.1,depth+0.05)
          panel('deck',-0.024,0.024,low+0.04,high-0.1,depth+0.08)
          panel('trim',-0.48,0.48,1.22,1.78,depth+0.09)
          panel('glow',-0.42,0.42,1.29,1.71,depth+0.1)
          panel('trim',1.1,1.55,0.84,1.6,0.035)
          panel('glow',1.16,1.49,1.36,1.49,0.048)
          for (const s of [-1,1]) {
            const u = s*1.02
            m.addBeam('accent',along(u,0.05,0.13),along(u,2.22,0.13),0.118)
          }
          const awning = along(0,high,0.65)
          const yaw = angle+side*tau/4
          block('trim',awning[0],awning[1],awning[2],3.1,0.15,1.48,yaw)
          block('accent',awning[0],y-0.16,awning[2],3.5,0.22,1.6,yaw)
          const [sx,,sz] = along(0,0,1.7)
          const steps = street ? 2 : Math.min(9,Math.ceil((y-ground(sx,sz))/0.24))
          for (let j=0;j<steps;j++) {
            const [u,h,v] = along(0,-0.24*(j+1),1.61+0.34*j)
            block('deck',u,h-0.08,v,2.1,0.28,0.37,yaw)
          }
          if (steps>2) {
            for (const sign of [-1,1]) {
              const hand = (j: number, h: number) => along(sign, h-j*0.24, 1.42+j*0.34)
              m.addBeam('trim',hand(0,0.95),hand(steps,0.95),0.062)
              for (const j of [0,steps]) m.addBeam('accent',hand(j,-0.09),hand(j,0.95),0.071)
            }
          }
          m.addBeam('glow',along(-1.1,high-0.05,1.24),along(1.1,high-0.05,1.24),0.068)
          for (const s of [-1,1]) m.addBeam('accent',along(1.34*s,1.55),along(1.34*s,high,1.31),0.075)
          continue
        }
        const count = near ? Math.min(5,Math.ceil(width/1.7)) : 1
        for (let j=0;j<count;j++) {
          const u = a+j*width/count, v = u+width/count
          if (lit && (j===0 || (row+j)%4!==1)) {
            panel(garden && j%2 ? 'foliage' : row%7===0 ? 'blossom' : 'glow',
              u+0.09,v-0.09,low+0.1,high-0.1,depth+0.025)
          }
        }
        if (garden && !far) panel('glass',a,b,low,high,depth+0.13)
      }
      if (!near || face!==0 || !entry) continue
      const u = half-0.2
      // A service ladder, paired pipes or a shaded balcony mark each type.
      if (style===0 && half>2.2) {
        const height = Math.min(h,10)
        for (const t of [u-0.52,u]) m.addBeam('trim',along(t,0.35,0.28),along(t,height,0.28),0.05)
        for (let t=0.5;t<height;t+=0.39) m.addBeam('accent',along(u-0.53,t,0.28),along(u,t,0.28),0.045)
      } else if (style===1) {
        for (const t of [-u,-u+0.33]) {
          m.addBeam('deck',along(t,0,0.2),along(t,h-0.84,0.2),0.13)
          m.addBeam('accent',along(t,h-0.84,0.2),along(t,h,-0.94),0.13)
        }
      } else if (floors>1) {
        const [u,v,t] = along(0,storey,0.68)
        block('shell',u,v-0.28,t,half*2,0.28,1.44,angle+side*tau/4)
        panel('glass',-half,half,storey,storey+1.02,1.36)
        m.addBeam('trim',along(-half,4.22,1.36),along(half,4.22,1.36),0.056)
      }
      if (street) continue
      if (style===1) {
        const [tx,ty,tz] = p(-w*0.21,y+h,-d*0.18)
        m.addCylinder('accent',tx,ty,tz,0.93,0.93,1.8,10)
        m.addCylinder('trim',tx,ty+1.8,tz,0.95,0.64,0.28,10)
      } else {
        block('accent',x,y+h,z,w*0.4,0.46,d*0.5,angle)
        block('trim',x,y+h+0.45,z,w*0.34,0.05,d*0.41,angle)
      }
    }
  }

  // The large beds use the biosphere's arching, folded fern fronds around
  // small orchards. Keep a closed crown silhouette even at the horizon.
  function court(x: number, y: number, z: number, r: number) {
    const orchard = r>5
    const ringSides = orchard ? sides : near ? 10 : 7
    m.addCylinder('trim',x,y,z,r,r,0.34,ringSides)
    m.addCylinder('foliage',x,y+0.34,z,r*0.95,r*0.91,0.18,ringSides)
    function crown(u: number, h: number, v: number, radius: number, phase: number) {
      const n = near && orchard ? 10 : far ? 4 : 6
      function normal([x,y,z]: Point): Point {
        const dx=x-u, dy=y-h, dz=z-v
        const length=Math.hypot(dx,dy,dz)
        return [dx/length,dy/length,dz/length]
      }
      function face(a: Point, b: Point, c: Point) {
        m.addTri('foliage',a,b,c,false,[normal(a),normal(b),normal(c)])
      }
      const bottom: Point = [u,h-radius*0.76,v]
      const top: Point = [u+radius*0.16,h+radius,v]
      const leaf = (j: number, lift: number): Point => {
        const a = phase+(j+lift*0.6)*tau/n
        const width = radius*(0.84+0.12*Math.sin(3*a+phase))
        return [u+width*Math.cos(a),h+radius*(lift+0.11*Math.sin(2*a)),v+width*Math.sin(a)]
      }
      for (let j=0;j<n;j++) {
        const a = leaf(j,-0.17), b = leaf(j+1,-0.17)
        const c = near ? leaf(j,0.46) : a, d = near ? leaf(j+1,0.46) : b
        face(bottom,a,b)
        if (near) {
          face(a,c,d)
          face(a,d,b)
        }
        face(top,d,c)
      }
    }
    const trees = orchard ? 6 : 3
    for (let i=0;i<trees;i++) {
      const a = i*tau/trees+x*0.27
      const [u,v] = spin(a,0,r*0.53)
      const tall = r===10 && Math.abs(x)===25 && i%3===0
      const height = tall ? 14+i*1.6 : Math.min(r,7)*(0.38+0.115*(i%4))
      const base: Point = [x+u,y+0.46,z+v]
      const fork: Point = [x+u,y+0.46+height*0.58,z+v]
      const size = tall ? 3.5 : Math.min(r*0.28,height*0.59)
      const alder = near && r===10 && Math.abs(x)===25
      if (alder) gardenAlder(m,base,Math.abs(x+z*7+3*i),height+size)
      else if (!far || tall) m.addBeam('soil',base,fork,tall ? 0.35 : orchard ? 0.2 : 0.09)
      const branches = alder ? 0 : orchard && near ? 4 : 1
      for (let j=0;j<branches;j++) {
        const [dx,dz] = spin(a+j*2.4,0,j===0 ? 0 : size*0.88)
        const end: Point = [x+u+dx,y+0.46+height-size*j*0.18,z+v+dz]
        if (!far || tall) m.addBeam('soil',fork,end,tall ? 0.21 : orchard ? 0.108 : 0.06)
        crown(...end,size*(j===0 ? 1 : 0.72),a+j)
      }
      if (orchard) m.addCylinder('glow',x+u,y+0.54,z+v,0.36,0.3,0.26,6)
      if (!near || !orchard) continue
      const [du,dv] = spin(a+0.45,0,r*0.65)
      for (let leaf=0;leaf<7;leaf++) {
        const frond = point(x+du,z+dv,a+leaf*2.399963)
        const length = 1.1+0.25*(leaf%4)
        const at = (t: number, side: number) =>
          frond(side*0.26*(1-t*0.85),y+0.54+Math.sin(t*2.65)*length*0.64-Math.abs(side)*0.09,t*length)
        for (let j=0;j<3;j++) {
          const t = j/3, s = (j+1)/3
          m.addQuad('foliage',at(t,0),at(t,-1),at(s,-1),at(s,0))
          m.addQuad('foliage',at(t,0),at(s,0),at(s,1),at(t,1))
        }
      }
    }
  }

  function canopy(x: number, y: number, z: number, radius: number, rise: number, street = false, sill?: number) {
    const n = radius>45 ? near ? 56 : 36 : near ? 32 : 20
    const levels = n/4
    const at = (i: number, j: number): Point => {
      const a = (i + (j%2)*0.5) * tau/n, t = j*tau/(4*levels)
      const r = radius*Math.cos(t)
      return [x + r*Math.cos(a), y + rise*Math.sin(t), z + r*Math.sin(a)]
    }
    const crown: Point = [x,y+rise,z]
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < levels; j++) {
        const a = at(i,j), b = at(i+1,j)
        const c = j+1 === levels ? crown : at(i+(j%2),j+1)
        const d = at(i+1,j+1)
        m.addTri('glass',a,c,b)
        if (j < levels-1) m.addTri('glass',j%2 ? a : b,at(i,j+1),d)
        m.addBeam('shell',a,b,radius>45 ? 0.24 : 0.145)
        if (j%2) m.addBeam('shell',a,d,0.21)
        else m.addBeam('shell',b,c,0.21)
        if (!far) m.addBeam('accent',a,at(i,j+1),0.14)
      }
      const a = at(i,0), b = at(i+1,0)
      const foot = (v: Point): Point => [v[0],sill ?? ground(v[0],v[2])-1,v[2]]
      if (street && [a,b].some(q => Math.min(Math.abs(q[0]),Math.abs(q[2])) < 10.5)) continue
      m.addQuad('glass',foot(a),a,b,foot(b))
      m.addBeam('shell',foot(a),a,0.54)
      m.addBeam(i%3 ? 'glow' : 'blossom',a,b,0.26)
    }
    m.addTorusRing('shell',x,y,z,radius,0.64,n,5)
    m.addCylinder('accent',x,y+rise-0.5,z,radius*0.11,radius*0.09,0.94,sides)
    m.addTorusRing('glow',x,y+rise+0.2,z,radius*0.103,0.25,sides,4)
  }
  return { block, terrace, homes, canopy, court, m, ground, near, far, sides, spill, lots }
}

type Kit = ReturnType<typeof buildingKit>

// The canyon hides the central skyline on public Rift. The roof garden
// cantilevers over the side street into the sight line through the pass.
function ridgeGarden({homes,terrace,court,canopy,m,sides}: Kit, look: ColonyLook) {
  const x = 72, z = -6
  const y = terrace(x,-19,16,15,0)
  const roof = y+20*storey
  homes(x,y,-19,15.6,14,20)
  for (const side of [-1,1]) {
    m.addBeam('accent',[x+side*6,roof-24,-14],[x+side*6,roof-1,z+5],1.2)
  }
  m.addCylinder('shell',x,roof-3,z,8,12,3,sides)
  m.addTorusRing('glow',x,roof,z,11.8,0.62,sides,6)
  if (look==='glass') {
    court(x,roof,z,10)
    canopy(x,roof+4,z,11.5,11,false,roof)
  } else if (look==='canyon') {
    for (const side of [-1,1]) {
      homes(x+side*6,roof,z,8,12,4)
      court(x+side*6,roof+4*storey,z,3.4)
    }
    homes(x,roof+3*storey,z,8,8,1)
    canopy(x,roof+4*storey+2,z,8,4,false,roof+4*storey)
  } else {
    court(x,roof,z,8)
    canopy(x,roof+4,z,10,6,false,roof)
    m.addCylinder('shell',x,roof+9,z,1.4,0.3,14,sides)
    m.addTorusRing('glow',x,roof+14,z,5,0.55,sides,5)
    m.addTorusRing('blossom',x,roof+19,z,3.5,0.46,sides,5)
  }
}

function orchardBeds({homes,terrace,court}: Pick<Kit,'homes'|'terrace'|'court'>, sign: number) {
  for (const side of [-1,1]) {
    const x = side*25, z = sign*25
    const level = terrace(x,z,26,26,0)
    homes(x,level,z,23,22,3)
    court(x,level+3*storey,z,10)
    court(side*17,terrace(side*17,sign*43,12,11,0),sign*43,5)
  }
}

function glassCity({block,homes,canopy,court,terrace,m,sides}: Kit, garden: boolean) {
  canopy(0,24,0,54,47,true)
  for (const sign of [-1,1]) {
    const y = terrace(sign*67,37,33,33,0)
    canopy(sign*67,y+5,37,16,10,false,y)
    court(sign*67,y,37,14)
    orchardBeds({homes,terrace,court},sign)
  }
  for (const [x,z,floors,w] of [[-34,-58,30,27],[29,-65,20,26],[67,-26,13,24],[-68,-25,10,23]]) {
    if (garden && x===67) continue
    let y = terrace(x,z,w+2,24,0)
    for (let i = 0; i < floors; i += 6) {
      const count = Math.min(floors-i,6), width = w-i*0.4, depth = 22-i*0.35
      homes(x,y,z,width,depth,count)
      y += count*storey
      block('accent',x,y-0.37,z,width+1.8,0.44,depth+1.8)
      court(x+width*0.29,y,z+depth*0.4,2)
      y += 0.07
    }
    m.addCylinder('trim',x,y,z,5,4,3,sides)
    m.addTorusRing('glow',x,y+2.6,z,4.4,0.36,sides,5)
    m.addCylinder('shell',x,y+2,z,0.62,0.3,10,8)
    m.addCylinder('blossom',x,y+12,z,0.45,0.45,1,8)
  }
}

function cliffHomes({ground,homes,terrace,court,block,near}: Pick<Kit,'ground'|'homes'|'terrace'|'court'|'block'|'near'>,
  cliffAngle: number, besideDome = false) {
  // Fan terraces out against the first rise of real rock. Leave room for the cross street.
  for (let i=-7; i<=7; i++) {
    const a = cliffAngle+i*0.117
    let r = 78
    while (r<149 && ground(...spin(a,0,r)) < 21) r+=2
    if (r>=149 && (besideDome || Math.abs(i)>4)) continue
    r = Math.min(124,r)
    for (let j=0;j<3;j++) {
      const radius = r-6-j*13
      const [x,z] = spin(a,0,radius)
      if (Math.abs(z)<18 || (z>0 && Math.abs(x)<19)) continue
      if (Math.abs(z-38)<22 && Math.abs(x)<36) continue
      if (besideDome && (radius<65 || z<0 || Math.abs(i)>5)) continue
      const w = radius*0.116
      const y = terrace(x,z,w,13,a,(2-j)*2)
      const floors = 3+(2-j)*4+Math.abs(i)%3
      homes(x,y,z,w-0.35,12.6,floors,a)
      const [u,v] = spin(a,0,radius-4.4)
      court(u,y+floors*storey,v,2.6)
      if (near && j===2) {
        const p = point(x,z,a)
        for (let k=0;k<12;k++) {
          const [u,h,v] = p(w/2-1,y-k*0.24,-6-k*0.35)
          block('deck',u,h-0.24,v,2,0.24,0.36,a)
        }
      }
    }
  }
}

function canyonCity({ m,block,terrace,homes,canopy,court,ground,near }: Kit, cliffAngle: number) {
  const [,top,z] = landmarks.canyon
  // Each bank leans in by a metre per terrace, bringing the two gardens together.
  for (const side of [-1,1]) {
    const low = terrace(25*side,z,24,28,0)
    const count = Math.round((top-low)/storey)
    const base = top-count*storey
    block('soil',25*side,low-3,z,23,base-low+3,27)
    for (let i=0; i<count; i+=5) {
      const x = side*(25-i*0.27), y = base+i*storey
      const floors = Math.min(5,count-i)
      homes(x,y,z,21-i*0.21,24-i*0.28,floors)
      const roof = y+floors*storey
      if (i >= 5) {
        const u = x-side*9
        block('accent',u,roof-0.7,z,10,0.7,16)
        court(u-side*2,roof,z,3.5)
      }
      if (i+5>=count) {
        court(x,top,z,6)
        canopy(x,top+3,z,7,4,false,top)
      }
    }
  }
  homes(0,top-14,z,30,15,3)
  block('glow',0,top-14.4,z,30,0.4,14)
  homes(0,30,z,35,8,1)
  cliffHomes({ground,homes,terrace,court,block,near},cliffAngle)
  for (const s of [-1,1]) {
    for (let i=0;i<5;i++) {
      const x = s*(46+13*(i%3)), z = 58+15*Math.floor(i/3)
      // Leave this bay to the cliff row where the wall flanks the approach.
      if (Math.abs(Math.atan2(x,z)-cliffAngle)<0.98) continue
      homes(x,terrace(x,z,13,15,0),z,12,14,2+i)
    }
    for (let j=0;j<3;j++) {
      const x = s*36,z = -25-j*16
      homes(x,terrace(x,z,22,16,0),z,21,15,5+j*2)
    }
  }
  for (const [z,h] of [[-29,23],[-54,30]]) {
    block('shell',0,h,z,58,3.2,8)
    block('trim',0,h+1,z,58,1.6,8.2)
    block('glow',0,h+0.4,z+4.2,58,0.25,0.3)
  }
  canopy(0,23,0,21,14,true)
}

function spokeTown({m,terrace,homes,canopy,court,block,far,sides}: Kit, garden: boolean) {
  const [,height] = landmarks.spokes
  for (let i = 0; i < 8; i++) {
    const angle = (i+0.5)*tau/8
    for (const [radius,count,floors] of [[55,2,5],[70,3,3],[85,4,1]]) {
      for (let j=0;j<count;j++) {
        const a = angle+(j-(count-1)/2)*11/radius
        const [x,z] = spin(a,0,radius)
        if (z>52 && Math.abs(x)<39) continue
        if (garden && Math.abs(x-72)<17 && Math.abs(z+19)<15) continue
        const y = terrace(x,z,10.6,14,a)
        if (count === 2 && j === i%2) { court(x,y,z,5); continue }
        const n = floors+(i+j)%2
        homes(x,y,z,10,13,n,a)
        const p = point(x,z,a), segments = far ? 4 : 8
        const q = (s: number,v: number) => p(5.2*Math.cos(s*Math.PI/segments),y+n*storey+3.4*Math.sin(s*Math.PI/segments),v)
        for (let k=0;k<segments;k++) {
          m.addQuad('shell',q(k,-6.6),q(k,6.6),q(k+1,6.6),q(k+1,-6.6))
          for (const v of [-6.6,6.6]) m.addTri('accent',p(0,y+n*storey,v),q(k,v),q(k+1,v))
        }
        if (radius === 85) block('soil',x,y-1,z,10.7,2.7,14.3,a)
      }
    }
    if (i%2 === 0) {
      const [x,z] = spin(angle+tau/16,0,18)
      m.addBeam('accent',[x,roadY,z],[x,22,z],1.2,true)
      m.addBeam('shell',[x,22,z],[0,36,0],1.3)
    }
  }
  canopy(0,22,0,15,11,true)
  m.addCylinder('shell',0,32,0,5,1.7,height-32,sides)
  const {climb,top} = spiralRoad()
  mastLights(m,sides,climb,top,height,0,0,32)
}

function mastLights(m: Builder, sides: number, climb: ReturnType<typeof spiralRoad>['climb'],
  top: ReturnType<typeof spiralRoad>['top'], height: number, u: number, v: number, start: number) {
  // Mark the spiral from below as well as from the driver's seat.
  for (let i=1;i<climb.points.length;i++) {
    const underside = ([x,y,z]: Readonly<Point>): Point => [x,y-1.21,z]
    m.addBeam('glow',underside(climb.points[i-1]),underside(climb.points[i]),0.32)
  }
  for (let i=start;i<climb.points.length;i+=9) {
    const [x,y,z] = climb.points[i]
    m.addBeam('accent',[u,y-13,v],[x,y-1.35,z],1)
    m.addBeam('glow',[u+(x-u)*0.64,y-5.8,v+(z-v)*0.64],[u+(x-u)*0.92,y-2.4,v+(z-v)*0.92],0.18)
  }
  m.addBeam('shell',[u,top.y-16,v],[top.x,top.y-2,top.z],1.8)
  m.addTorusRing('glow',u,height-2,v,2.2,0.6,sides,5)
  m.addCylinder('blossom',u,height,v,1.2,0.4,3,sides)
}

function gardenCity(kit: Kit, cliff: number, road: ReturnType<typeof gardenRoad>) {
  const { m, sides, terrace, canopy, court, homes, lots } = kit
  const { mast, climb, top } = road
  const { x, z, height } = mast
  const side = Math.sign(x)
  canopy(0,24,0,54,47,true)
  for (const sign of [-1,1]) orchardBeds(kit,sign)
  const low = terrace(side*67,37,33,33,0)
  canopy(side*67,low+5,37,16,10,false,low)
  court(side*67,low,37,14)
  cliffHomes(kit,cliff,true)
  // Stagger the rear roofs below the dome crown, clear of the carriageway.
  for (const [u,v,floors] of [[-33,-64,16],[-57,-47,11],[-74,-24,8]]) {
    const y = terrace(side*u,v,21,22,0)
    homes(side*u,y,v,20,21,floors)
    court(side*u,y+floors*storey,v,7)
  }
  lots.reserve(side*46,-70,88,22,0)
  const base = terrace(x,z,22,22,0)
  homes(x,base,z,21,21,4)
  const roof = base+4*storey
  m.addCylinder('shell',x,roof,z,5.5,1.7,height-roof,sides)
  for (const i of [2,12,17,21]) {
    const [u,y,v] = climb.points[i]
    const floor = kit.ground(u,v)-1
    m.addCylinder('trim',u,floor,v,2.1,1.35,y-1-floor,8)
  }
  mastLights(m,sides,climb,top,height,x,z,25)
  // The rim doubles as a beacon over the side avenue on the canyon approach.
  m.addTorusRing('glow',top.x,top.y-1,top.z,15.9,0.46,36,5)
}

function outskirts({m,block,ground,terrace,near,far,sides}: Kit, byRailhead: boolean, cliff?: number) {
  // The entrance and both side approaches stay open all the way into the desert.
  for (let i = 0; i < 16; i++) {
    const a = (i+0.5)*tau/16
    if (cliff !== undefined && Math.cos(a-cliff)>0.54) continue
    const [x,z] = spin(a,0,122+i%3*12)
    // The existing railhead and its panels occupy this quadrant.
    if (byRailhead && x>0 && z>0) continue
    if (Math.abs(x)<41 || Math.abs(z)<41 || ground(x,z)>13 || ground(x,z)<-28) continue
    if (i%3 === 0) {
      for (let j=-1;j<=1;j++) {
        const [u,v] = spin(a,j*12,0)
        const y = terrace(x+u,z+v,11,11,a)
        m.addCylinder('accent',x+u,y,z+v,5,5,12,sides)
        m.addCylinder('shell',x+u,y+12,z+v,5,3.5,1.5,sides)
        m.addTorusRing('trim',x+u,y+10,z+v,5,0.2,sides,4)
        m.addCylinder('glow',x+u,y+13.5,z+v,0.4,0.3,0.5,6)
      }
    } else if (i%3===2) {
      for (let row=0;row<6;row++) for (let col=-2;col<=2;col++) {
        const [u,v] = spin(a,11*col,row*8)
        const y = ground(x+u,z+v)
        if (Math.abs(y-ground(x,z))>5 || Math.abs(x+u)<18 || Math.abs(z+v)<18) continue
        if (!far) block('deck',x+u,y-0.5,z+v,1,3,1)
        block('trim',x+u,y+2.5,z+v,10.6,0.55,5.6,a)
        if (near) block('accent',x+u,y+3.06,z+v,0.09,0.02,5.6,a)
      }
    }
  }
}

// A raised walk follows the avenue. Each run shares an apron and sealed
// cross passages, but steps with the grade between airlocks.
function streetRows({m,near,far,homes,block,terrace,lots,ground}: Kit) {
  for (const side of [-1,1]) {
    for (const lane of [0,1]) {
      const x = side*(21+lane*15)
      let previous: number | undefined
      for (let i=0;i<(lane ? 3 : 4);i++) {
        const z = 63+12*i
        if (!lots.open(x,z,14,11.9,0)) { previous = undefined; continue }
        const level = terrace(x,z,13,11.9,0)
        const floors = 2+lane+(3-i)%3
        const style = (i+lane+(side>0?1:0))%3
        const angle = -side*Math.PI/2
        const roof = level+floors*storey
        homes(x,level,z,10.6,12.5,floors,angle,style)
        const edge = x-side*8.35
        const floor = Math.min(level-1,ground(edge,z-6),ground(edge,z+6))-1
        block('deck',edge,floor,z,4.6,level-0.48-floor,11.98)
        if (near) {
          block('accent',edge,level-0.53,z,4.59,0.08,11.86)
          block('glow',edge-side*2.14,level-0.44,z,0.09,0.06,10.8)
          for (const s of [-1,1]) {
            block('trim',x-side*6.85,level,z+s*1.34,1.5,2.4,0.17)
            block('glass',x-side*6.85,level+0.55,z+s*1.45,1.34,1.6,0.09)
          }
        }
        if (previous!==undefined) {
          const y = Math.max(previous,level)+0.38
          block('accent',x,y,z-6,4.2,2.9,2.3)
          if (!far) block('trim',x-side*2.11,y+1,z-6,0.12,1.15,1.6)
          block('glow',x-side*2.2,y+1.18,z-6,0.08,0.78,1.24)
        }
        previous = level
        if (style===0) {
          block('shell',x,roof-0.04,z,8,1.82,7.1)
          block('trim',x-side*4,roof+0.31,z,0.09,0.86,5.6)
          if (near) block('accent',x,roof+1.76,z,7,0.29,5.8)
        } else if (style===1) {
          const n = near ? 10 : 5
          const rim = (k: number, u: number): Point =>
            [x+u,roof+2.9*Math.sin(k*Math.PI/n),z+4.2*Math.cos(k*Math.PI/n)]
          for (let j=0;j<n;j++) {
            m.addQuad('shell',rim(j,-5.1),rim(j+1,-5.1),rim(j+1,5.1),rim(j,5.1))
            for(const u of [-5.1,5.1]) m.addTri('trim',[x+u,roof,z],rim(j,u),rim(j+1,u))
          }
        } else {
          const n = near ? 12 : 6
          m.addCylinder('trim',x,roof-0.06,z,4.5,4.5,0.46,n)
          const pane = (k: number, a: number): Point =>
            [x+4.5*Math.cos(a)*Math.sin(k*tau/n),roof+0.4+3.6*Math.sin(a),z+4.5*Math.cos(a)*Math.cos(k*tau/n)]
          for (let j=0;j<n;j++) {
            m.addQuad('glass',pane(j,0),pane(j+1,0),pane(j+1,0.78),pane(j,0.78))
            m.addTri('glass',pane(j,0.78),pane(j+1,0.78),[x,roof+4,z])
            if (near && j%2===0) {
              m.addBeam('shell',pane(j,0),pane(j,0.78),0.15)
              m.addBeam('shell',pane(j,0.78),[x,roof+4,z],0.15)
            }
          }
          m.addCylinder('blossom',x,roof+0.41,z,2.8,1.4,1.2,n)
        }
      }
    }
  }
}

function carts({m,ground,block}: Kit) {
  // Unoccupied utility carts parked on the sand outside the travel lane.
  for (const [x,z] of [[13,108],[-13,111],[14,119]]) {
    const y = ground(x,z)
    block('trim',x,y+0.36,z,1.9,0.32,3.4)
    block('shell',x,y+0.68,z,1.85,0.42,3.34)
    block('trim',x,y+1.1,z-0.56,1.63,0.78,1.7)
    block('accent',x,y+1.88,z-0.56,1.86,0.17,1.94)
    block('deck',x,y+1.1,z+0.98,1.54,0.06,1.18)
    for (const side of [-1,1]) {
      m.addBeam('shell',[x+side*0.8,y+1,z-1.49],[x+side*0.8,y+1.9,z-1.37],0.069)
      for (const axle of [-1.08,1.08]) {
        const center: Point = [x+side*1.11,y+0.47,z+axle]
        const wheel = (i: number, offset: number): Point => [
          center[0]+side*offset,center[1]+0.47*Math.sin(i*tau/10),center[2]+0.47*Math.cos(i*tau/10),
        ]
        for (let i=0;i<10;i++) {
          m.addQuad('trim',wheel(i,0),wheel(i,-0.4),wheel(i+1,-0.4),wheel(i+1,0))
          m.addTri('deck',center,wheel(i,0),wheel(i+1,0))
        }
      }
    }
  }
}

function lamps({m,ground,far,block,near,spill}: Kit, plan: SpaceBasePlan) {
  for (const p of plan.primitives) {
    if (p.kind !== 'ramp' || p.points[0][1] === roadY) continue
    for (let i=1;i<p.points.length;i++) {
      const [x,y,z] = p.points[i], r = Math.hypot(x,z)
      if (r<22) continue
      for (const side of [-1,1]) {
        const u = x+side*7.1*z/r, v = z-side*7.1*x/r
        const [a,b,c] = p.points[i-1]
        m.addBeam('glow',[u,y+0.05,v],[u+(a-x)*0.6,y+0.05+(b-y)*0.6,v+(c-z)*0.6],0.11)
      }
    }
    for (let i=2;i<p.points.length-2;i+=4) {
      const [x,y,z] = p.points[i], length = Math.hypot(x,z)
      if (length < 24) continue
      if (y-ground(x,z)>2) {
        const base = ground(x,z)-2
        m.addCylinder('accent',x,base,z,2.3,1.5,y-base-1,8)
      }
      for (const side of [-1,1]) {
        const u = x+side*8.8*z/length, v = z-side*8.8*x/length
        const start: Point = [u,Math.min(ground(u,v)-1,y-1),v]
        const tip: Point = [u,y+4.4,v]
        const over: Point = [u-side*z/length,y+4.75,v+side*x/length]
        m.addBeam('accent',start,tip,0.18)
        m.addBeam('trim',tip,over,0.34)
        m.addCylinder('glow',over[0],over[1]-0.48,over[2],0.34,0.38,0.43,8)
        if (!far) block('trim',u,y+0.25,v,0.6,1.5,0.6)
        if (near) {
          // Light fades down the angled face of each lamp pedestal.
          const foot = (d: number, h: number, w: number): Point =>
            [u+(w*x-side*d*z)/length,y+h,v+(w*z+side*d*x)/length]
          spill.push([foot(0.34,1.72,-0.31),foot(0.34,1.72,0.31),foot(0.88,0.14,0.62),foot(0.88,0.14,-0.62)])
        }
      }
    }
  }
}

/** Coordinates are local to the site, with +Z facing the canyon approach.
 * Build under cover. The caller supplies ground in that same coordinate frame. */
export function colonyStudy(look: ColonyLook, ground: Ground, cliffAngle = Math.PI,
  detail: Detail = 'middle', collider = false, byRailhead = false): ColonyGeometry {
  const garden = look==='mix' ? gardenRoad(Math.sin(cliffAngle)<0 ? 1 : -1) : undefined
  const plan: SpaceBasePlan = {
    archetype: 'ares-railhead', title: look, subtitle: '', seed: 1409, primitives: colonyRoads(ground,look === 'spokes',garden),
    palette: { ...ARES_PALETTE, shell: '#f3eee7', deck: '#74696a', trim: '#233846', accent: '#b3bcc3',
      soil: sand, foliage: '#477c48', glow: '#ffc57a', blossom: '#ffa875' },
    footprintRadius: 208, scaleVehiclePose: { x: 0, y: 0, z: 67, yaw: 0 },
  }
  const lod = detail === 'near' ? 1 : detail === 'middle' ? 2 : 3
  const spill: Spill[] = []
  let addedHomes = 0
  const built = buildSpaceBaseGeometry(plan,lod,collider,ground,m => {
    const kit = buildingKit(m,ground,detail,spill)
    if (look === 'glass') glassCity(kit,byRailhead)
    if (look === 'canyon') canyonCity(kit,cliffAngle)
    if (look === 'spokes') spokeTown(kit,byRailhead)
    if (garden) gardenCity(kit,cliffAngle,garden)
    else if (byRailhead) ridgeGarden(kit,look)
    outskirts(kit,byRailhead,garden || look === 'canyon' ? cliffAngle : undefined)
    streetRows(kit)
    kit.lots.infill(ground,garden || look==='glass' ? 61 : look==='spokes' ? 92 : 44, ({x,z,w,d,angle},floors) => {
      const y = kit.terrace(x,z,w,d,angle)
      kit.homes(x,y,z,w-0.3,d-0.4,floors,angle)
      addedHomes++
    })
    lamps(kit,plan)
    if (kit.near) carts(kit)
    for (const patch of spill) m.addQuad('accent',...patch,true)
  })
  return { ...built, spillQuads: spill.length, addedHomes }
}
