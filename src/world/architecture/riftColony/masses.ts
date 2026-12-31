import { drain, type SliceStep } from '../../../core/sliced'
import type { Plot } from './plots'
import type { Beacon } from '../../riftTraffic/skyline'
import { ribbonEdges } from '../roadRibbon'
import { orchard, type Planting } from './alder'
import { Color } from 'three/webgpu'
import { MARS_COLORS } from '../../terrain/marsRegolith'
import type { ColonyGeometry, Spill } from './paint'
import { ARES_PALETTE } from '../aresRailhead'
import type { ArchMaterialRole as Role, SpaceBasePlan } from '../grammar'
import { spaceBaseGeometrySteps, type SolidDetail } from '../meshBuilder'
import { colonyRoads, roadY, spiralRoad, type Ground, type Point } from './roads'

type Relay = Beacon & {low: number}
export type Detail = 'near' | 'middle' | 'far'
type Builder = Parameters<SolidDetail>[0]
const tau = 2 * Math.PI
const storey = 3.2
const sand = '#'+new Color(MARS_COLORS.basaltSand).lerp(new Color(MARS_COLORS.dustMantle),0.41).getHexString()

const spin = (angle: number, x: number, z: number): [number, number] =>
  [Math.cos(angle) * x + Math.sin(angle) * z, Math.cos(angle) * z - Math.sin(angle) * x]

function point(x: number, z: number, angle: number) {
  return (u: number, y: number, v: number): Point => {
    const [a, b] = spin(angle, u, v)
    return [x + a, y, z + b]
  }
}


function buildingKit(m: Builder, ground: Ground, detail: Detail, spill: Spill[], trees: Planting[]) {
  const near = detail==='near', far = detail==='far'
  const sides = near ? 24 : far ? 10 : 16
  function block(role: Role, x: number, y: number, z: number, w: number, h: number, d: number, yaw=0, solid=false) {
    m.addBox(role,x,y+h/2,z,w/2,h/2,d/2,yaw,solid)
  }

  function terrace({x,z,w,d,angle,low:lo,high:hi}: Plot) {
    const y = Math.ceil(hi*10)/10+0.56
    // The lower course flares out to the surveyed edge. At distance
    // the concrete reaches the sill in place of the separate cap.
    const p = point(x,z,angle)
    const ring = (at: number, inset: number) => {
      const u = w/2-inset, v = d/2-inset
      return [p(-u,at,-v),p(-u,at,v),p(u,at,v),p(u,at,-v)]
    }
    const foot = ring(lo-2,0), rim = ring(near ? y-0.34 : y,0.18)
    m.solid(()=>{
      m.addQuad('shell',foot[3],foot[2],foot[1],foot[0],true)
      m.addQuad('shell',rim[0],rim[1],rim[2],rim[3],true)
      for (let i=0;i<4;i++) {
        const j=(i+1)%4
        m.addQuad('shell',foot[i],foot[j],rim[j],rim[i],true)
      }
    })
    if (near) block('accent',x,y-0.34,z,w,0.34,d,angle,true)
    return y
  }

  // The pressure shell turns at the corners. Straight wall bays stop at
  // each opening so the sill, lintel and jambs have real depth at street level.
  function homes(x: number, y: number, z: number, w: number, d: number, floors: number, angle: number, style: number, street: boolean) {
    const key = Math.abs(Math.round(x*17+z*23+y*31))
    const wall = style===1 ? 'accent' : 'shell'
    const h = floors*storey, p = point(x,z,angle)
    const radius = Math.min(3.1,w*0.21,d*0.21)
    const roll = Math.min(radius*0.57,0.8)
    const n = near ? (street ? 4 : 2) : 1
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
      if (!near || i%(n+1)!==n) m.addQuad(wall,base[i],rim[i],rim[j],base[j])
      if (near) m.addQuad(wall,rim[i],lip[i],lip[j],rim[j])
      m.addQuad('shell',lip[i],roof[i],roof[j],lip[j])
      m.addTri('shell',center,roof[j],roof[i])
    }

    // One rounded convex hull per house closes the gaps around recessed
    // windows and doors. The wheel surface includes the flat part of the roof.
    if (m.buildCollider) m.solid(() => {
      for (let i=0;i<base.length;i++) {
        const j=(i+1)%base.length
        m.addFloorCollider(base[i],rim[i],rim[j])
        m.addFloorCollider(base[i],rim[j],base[j])
        m.addFloorCollider(center,roof[j],roof[i])
      }
    })
    for (let side=0;side<4;side++) {
      const half = (side%2 ? d : w)/2-radius
      const edge = (side%2 ? w : d)/2
      const along = (u: number, v: number, offset=0): Point => {
        const [a,b] = spin(side*tau/4,u,edge+offset)
        return p(a,y+v,b)
      }
      function panel(role: Role, a: number, b: number, low: number, high: number, depth=0) {
        if (b<=a || high<=low) return
        m.addQuad(role,along(a,low,depth),along(b,low,depth),along(b,high,depth),along(a,high,depth))
      }
      if (near && y<12) {
        panel('soil',-half,half,0,0.12,0.01)
        for (const u of [-half+0.04,half-0.07]) panel('deck',u,u+0.026,0.12,h-roll,0.015)
      }
      const entry = side===0 && floors<20
      const garden = style===2 && side===0 && floors>1
      for (let floor=0;floor<floors;floor++) {
        const row = (key+side*7+floor*13)%17
        const bottom = floor*storey, top = Math.min(bottom+storey,h-roll)
        if (!near && side%2===1 && floors<20 && (far || (!street && side===3))) continue
        const door = entry && floor===0
        const blind = !door && !garden && ((row===1 && floor>0) || (side===2 && row%7===0))
        if (near && side===0 && floor>0) panel('deck',-half,half,bottom+0.01,bottom+0.048,0.01)
        if (blind) {
          if (near) panel(wall,-half,half,bottom,top)
          continue
        }
        const width = door ? 1.65 : half*(garden ? 1.82 : style===1 ? 1.05 : 1.48)
        const a = door ? -width/2 : -width/2+(garden ? 0 : (row%3-1)*half*0.14)
        const b = a+width
        const low = bottom+(door ? 0.05 : garden ? 0.38 : 1.05)
        const high = Math.min(top-0.12,low+(door ? 2.24 : garden ? 2.23 : style===1 ? 1.22 : 0.88))
        const depth = near ? -0.33 : 0.065
        const lit = door || (side===2 ? row%3===0 : row%5!==1)
        if (near) {
          panel(wall,-half,a,bottom,top)
          panel(wall,b,half,bottom,top)
          panel(wall,a,b,high,top)
          if (lit) spill.push([along(a,low),along(b,low),along(b,bottom),along(a,bottom)])
          else panel(wall,a,b,bottom,low)
          const corners = [[a,low],[b,low],[b,high],[a,high]]
          for (let j=0;j<4;j++) {
            const [u,v] = corners[j], [s,t] = corners[(j+1)%4]
            m.addQuad(j===0 ? 'accent' : 'trim',along(u,v),along(s,t),along(s,t,depth),along(u,v,depth))
          }
        }
        panel('trim',a,b,low,high,depth)
        if (door && near) {
          panel('accent',a+0.09,b-0.09,low+0.04,high-0.1,depth+0.05)
          panel('deck',-0.024,0.024,low+0.04,high-0.1,depth+0.08)
          panel('trim',-0.48,0.48,1.22,1.78,depth+0.09)
          panel('glow',-0.42,0.42,1.29,1.71,depth+0.1)
          panel('trim',1.1,1.55,0.84,1.6,0.035)
          panel('glow',1.16,1.49,1.36,1.49,0.048)
          if (!street) {
            m.addBeam('glow',along(-1.2,2.32,0.14),along(1.2,2.32,0.14),0.13)
            continue
          }
          for (const s of [-1,1]) {
            const u = s*1.02
            m.addBeam('accent',along(u,0.05,0.13),along(u,2.22,0.13),0.118)
          }
          const awning = along(0,high,0.65)
          const yaw = angle+side*tau/4
          block('trim',awning[0],awning[1],awning[2],3.1,0.15,1.48,yaw)
          block('accent',awning[0],y-0.16,awning[2],3.5,0.22,1.6,yaw)
          const steps = 2
          for (let j=0;j<steps;j++) {
            const [u,h,v] = along(0,-0.24*(j+1),1.61+0.34*j)
            block('deck',u,h-0.08,v,2.1,0.28,0.37,yaw)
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
      if (!near || side!==0 || !entry || !street) continue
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
    }
  }

  function court(x: number, y: number, z: number, r: number) {
    m.addCylinder('trim',x,y,z,r,r,0.55,near?12:6,true)
    m.addCylinder('soil',x,y+0.55,z,r*0.94,r*0.94,0.1,near?12:6)
    const count = r>6 ? 4 : r>3 ? 2 : 1
    for (let i=0;i<count;i++) {
      const [u,v] = spin(i*tau/count+x,0,count>1 ? r*0.53 : 0)
      const height = Math.min(6.6,r*1.26)+i*0.31
      if (near) trees.push({x:x+u,y:y+0.62,z:z+v,height})
      else {
        const w = height*0.38
        m.addCylinder('foliage',x+u,y+height*0.27,z+v,w*0.55,w,height*0.46,5)
        m.addCylinder('foliage',x+u,y+height*0.73,z+v,w,0,height*0.37,5)
      }
    }
    if (near) m.addTorusRing('glow',x,y+0.58,z,r*0.97,0.11,12,3)
  }

  function canopy(x: number, y: number, z: number, radius: number, rise: number, street = false, sill?: number) {
    const n = radius<6 ? (near ? 12 : 8) : near ? 32 : 20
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
        m.addTri('glass',a,c,b,true)
        if (j < levels-1) m.addTri('glass',j%2 ? a : b,at(i,j+1),d,true)
        m.addBeam('shell',a,b,0.145)
        if (j%2) m.addBeam('shell',a,d,0.21)
        else m.addBeam('shell',b,c,0.21)
        if (!far) m.addBeam('accent',a,at(i,j+1),0.14)
      }
      const a = at(i,0), b = at(i+1,0)
      const foot = (v: Point): Point => [v[0],sill ?? ground(v[0],v[2])-1,v[2]]
      if (street && [a,b].some(q => Math.min(Math.abs(q[0]),Math.abs(q[2])) < 10.5)) continue
      m.addQuad('glass',foot(a),a,b,foot(b),true)
      m.addBeam('shell',foot(a),a,0.54)
      m.addBeam(i%3 ? 'glow' : 'blossom',a,b,0.26)
    }
    m.addTorusRing('shell',x,y,z,radius,0.64,n,5)
    m.addCylinder('accent',x,y+rise-0.5,z,radius*0.11,radius*0.09,0.94,sides)
    m.addTorusRing('glow',x,y+rise+0.2,z,radius*0.103,0.25,sides,4)
  }

  return { block, terrace, homes, canopy, court, m, ground, near, far, sides, spill }
}
type Kit = ReturnType<typeof buildingKit>

function ridgeGarden({homes,terrace,court,canopy,m,sides}: Kit, lot: Plot) {
  const x = lot.x, z = -6
  const y = terrace(lot)
  const roof = y+20*storey
  homes(x,y,lot.z,15.6,14,20,0,1,false)
  for (const side of [-1,1]) {
    m.addBeam('accent',[x+side*6,roof-24,-14],[x+side*6,roof-1,z+5],1.2,true)
  }
  m.addCylinder('shell',x,roof-3,z,8,12,3,sides,true)
  m.addTorusRing('glow',x,roof,z,11.8,0.62,sides,6)
  court(x,roof,z,8)
  canopy(x,roof+4,z,10,6,false,roof)
  m.addCylinder('shell',x,roof+9,z,1.4,0.3,14,sides)
  m.addTorusRing('glow',x,roof+14,z,5,0.55,sides,5)
  m.addTorusRing('blossom',x,roof+19,z,3.5,0.46,sides,5)
}

function hub({m,canopy,court,sides,ground}: Kit, height = 151) {
  for (let i=0;i<4;i++) {
    const [x,z] = spin((i+0.5)*tau/4,0,18)
    m.addBeam('accent',[x,ground(x,z)-3,z],[x,22,z],1.2,true)
    m.addBeam('shell',[x,22,z],[0,36,0],1.3,true)
    court(x,roadY,z,1.85)
  }
  canopy(0,22,0,15,11,true)
  m.addTorusRing('glow',0,22,0,15.3,0.32,32,5)
  m.addCylinder('shell',0,32,0,5,1.7,height-32,sides,true)
  const {climb,top} = spiralRoad()
  // A continuous light under the outside rail makes the full climb visible from the valley.
  const edges = ribbonEdges(climb.points,climb.halfWidth+0.07,false)
  const edge = (i:number): Point => {
    const [x,y,z] = edges.right[i]
    return [x,y+1.3,z]
  }
  for (let i=2;i<climb.points.length-2;i++) m.addBeam('glow',edge(i-1),edge(i),0.28)
  m.addTorusRing('glow',top.x,top.y-0.68,top.z,16,0.32,36,4)
  // Mark the spiral from below as well as from the driver's seat.
  for (let i=1;i<climb.points.length;i++) {
    const underside = ([x,y,z]: Readonly<Point>): Point => [x,y-1.21,z]
    m.addBeam('glow',underside(climb.points[i-1]),underside(climb.points[i]),0.32)
  }
  for (let i=32;i<climb.points.length;i+=9) {
    const [x,y,z] = climb.points[i]
    m.addBeam('accent',[0,y-13,0],[x,y-1.35,z],1)
    m.addBeam('glow',[x*0.64,y-5.8,z*0.64],[x*0.92,y-2.4,z*0.92],0.18)
  }
  m.addBeam('shell',[0,top.y-16,0],[top.x,top.y-2,top.z],1.8)
  m.addTorusRing('glow',0,height-2,0,2.2,0.6,sides,5)
  m.addCylinder('blossom',0,height,0,1.2,0.4,3,sides)
}

// A small family of tuning forks repeats the warm rings of the town hub.
function relay({m,ground,far}: Kit, {x,z,height,low}: Relay) {
  const n=far?8:12
  const y=ground(x,z)
  const bottom = Math.min(y-5,low-2)
  m.addCylinder('trim',x,bottom,z,4.6,3.4,y+2-bottom,n,true)
  for (const side of [-1,0,1]) {
    const h=height*(side<0 ? .67 : side>0 ? .81 : 1)
    const u=x+side*2.65
    m.addCylinder('shell',u,y+1,z,side ? .87 : 1.45,.52,h-5,n,true)
    m.addCylinder('trim',u,y+h-5,z,.66,1.05,1,n)
    m.addCylinder('glow',u,y+h-4,z,.91,.58,3,n)
    m.addCylinder('shell',u,y+h-1,z,.7,.12,1.6,n)
    if (!side) m.addTorusRing('glow',u,y+h-6,z,2.36,.22,n,4)
  }
}

function* neighbourhood(kit: Kit, plots: readonly Plot[]) {
  const {m,block,terrace,homes,court,canopy,near,far} = kit
  let last: { lot: Plot; y: number } | undefined
  for (const lot of plots) {
    yield
    const { x,z,w,d,angle,row,index,use } = lot
    if (use==='tower') { ridgeGarden(kit,lot); continue }
    const y = terrace(lot)
    const p = point(x,z,angle)
    if (use==='garden') { court(x,y,z,4.7); continue }
    if (use==='tanks') {
      m.addCylinder('accent',x,y,z,4,4,8,near?16:8,true)
      m.addCylinder('shell',x,y+8,z,4,2.8,1.4,near?16:8,true)
      m.addCylinder('glow',x,y+9.4,z,0.4,0.4,0.4,6)
      continue
    }
    if (use==='solar') {
      for (const v of [-2.7,2.7]) {
        const [u,,q] = p(0,0,v)
        block('trim',u,y,q,10,0.62,4.8,angle,true)
        if (near) for (const line of [-3,0,3]) {
          const [a,,b] = p(line,0,v)
          block('accent',a,y+0.62,b,0.08,0.04,4.8,angle)
        }
      }
      continue
    }
    const avenue = Math.abs(row)<=2
    const floors = avenue ? 2+(3-index)%3+(Math.abs(row)-1) :
      (row===56 ? 5 : row===70 ? 4 : row===84 ? 3 : 2) + index%2
    const style = (index+Math.abs(row))%3
    const roof = y+floors*storey
    homes(x,y,z,w-0.45,d-0.4,floors,angle,style,avenue)
    if (avenue && index===2 && row<0) {
      canopy(x,roof+0.32,z,4.4,3,false,roof)
      m.addCylinder('blossom',x,roof,z,2.1,1,1.1,8)
    } else if (avenue && index===1 && row>0) {
      block('shell',x,roof,z,8,1.86,7,angle,true)
      const [u,,v]=p(0,0,3.54)
      block('trim',u,roof+0.44,v,5.8,0.9,0.1,angle)
    } else {
      // Most roofs are pressure vaults. Both glazed ends catch the evening light.
      const n = near ? 8 : far ? 3 : 4
      const end = d/2-0.56
      const rim = (i:number,v:number) => p((w/2-0.6)*Math.cos(i*Math.PI/n),roof+3.1*Math.sin(i*Math.PI/n),v)
      m.solid(()=>{
        for (let i=0;i<n;i++) {
          m.addQuad(style===1 ? 'accent' : 'shell',rim(i,-end),rim(i+1,-end),rim(i+1,end),rim(i,end),true)
          m.addTri('trim',p(0,roof,end),rim(i,end),rim(i+1,end),true)
          m.addTri('trim',p(0,roof,-end),rim(i+1,-end),rim(i,-end),true)
          if (near && avenue) m.addBeam('accent',rim(i,end),rim(i+1,end),0.18)
        }
      })
      // Keep the panels on the vault facets, with the roof visible between strips.
      if (!far) {
        const span = n/2
        const panel = (j: number, v: number): Point => {
          const [a,b,c] = rim(j,v)
          return [a,b+0.07,c]
        }
        if (style!==1) {
          for (const i of [span-1,span]) for (const start of [-end+1,0.16]) {
            const stop = start+end-1.2
            m.addQuad('trim',panel(i,start),panel(i+1,start),panel(i+1,stop),panel(i,stop))
          }
        }
        if (near && style===1) {
          const [u,,v] = p(0,0,1.7)
          m.addCylinder('deck',u,roof+2.84,v,0.77,0.77,0.58,6)
          block('trim',u,roof+3.42,v,0.86,0.06,0.46,angle)
        }
      }
      if (index%3!==0) m.addBeam('glow',p(-2.7,roof+0.44,end+0.06),p(2.7,roof+0.44,end+0.06),0.13)
    }

    if (lot.apron && (near || avenue)) {
      const {x:u,z:v,d:apron,w:width,low} = lot.apron
      const base=Math.min(low-2,y-0.84)
      block('deck',u,base,v,width,y-base-0.47,apron,angle,true)
      if (near) block('accent',u,y-0.47,v,avenue?11.78:w-0.05,0.06,apron-0.1,angle)
      const lip=d/2+apron-0.4
      m.addBeam('glow',p(-3.5,y-0.38,lip),p(3.5,y-0.38,lip),0.085)
    }
    if (near && avenue) for (const side of [-1,1]) {
      const [a,,b] = p(side*1.34,0,d/2+0.47)
      block('trim',a,y,b,0.2,2.42,1.5,angle,true)
      const [i,,j] = p(side*1.45,0,d/2+0.47)
      block('glass',i,y+0.51,j,0.08,1.67,1.32,angle)
      m.addBeam('glow',p(side*1.35,y+0.06,d/2+1.28),p(side*1.35,y+2.31,d/2+1.28),0.063)
    }
    if (last && last.lot.row===row && last.lot.index===index-1) {
      const dx=x-last.lot.x,dz=z-last.lot.z
      const yaw=Math.atan2(-dz,dx), span=Math.hypot(dx,dz)-w+2.1
      const cx=x-dx/2, cz=z-dz/2, sill=Math.max(y,last.y)+0.32
      block('accent',cx,sill,cz,span,2.85,4.2,yaw,true)
      if (near) for (const sign of [-1,1]) {
        const [a,b]=spin(yaw,0,sign*2.12)
        block('glow',cx+a,sill+1.15,cz+b,span-0.8,0.58,0.09,yaw)
      }
    }
    last={lot,y}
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
        m.addCylinder('accent',x,base,z,2.3,1.5,y-base-1,8,true)
      }
      for (const side of [-1,1]) {
        const u = x+side*8.8*z/length, v = z-side*8.8*x/length
        const start: Point = [u,Math.min(ground(u,v)-1,y-1),v]
        const tip: Point = [u,y+4.4,v]
        const over: Point = [u-side*z/length,y+4.75,v+side*x/length]
        m.addBeam('accent',start,tip,0.18,true)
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


export function buildTown(ground: Ground, plots: readonly Plot[], detail: Detail, entryRun = 96, collider = false): ColonyGeometry {
  return drain(townGeometrySteps(ground,plots,detail,entryRun,collider))
}

export function* townGeometrySteps(
  ground: Ground, plots: readonly Plot[], detail: Detail, entryRun: number, collider: boolean,
  primitives = colonyRoads(ground,entryRun), beacon?: Relay,
): Generator<SliceStep, ColonyGeometry> {
  const plan: SpaceBasePlan = {
    archetype:'ares-railhead', title:'Spoke town', subtitle:'', seed:1409, primitives,
    palette: { ...ARES_PALETTE, shell:'#f3eee7', deck:'#74696a', trim:'#233846', accent:'#b3bcc3',
      soil:sand, foliage:'#477c48', glow:'#ffc57a', blossom:'#ffa875' },
    footprintRadius:Math.max(108,entryRun+9), scaleVehiclePose:{x:0,y:0,z:67,yaw:0},
  }
  const spill: Spill[] = [], trees: Planting[] = []
  const lod = detail==='near' ? 1 : detail==='middle' ? 2 : 3
  const built = yield* spaceBaseGeometrySteps(plan,lod,collider,ground,function* (m) {
    const kit = buildingKit(m,ground,detail,spill,trees)
    const ridge=beacon && (beacon.x!==0 || beacon.z!==0)
    hub(kit,ridge?undefined:beacon?.height)
    if (ridge) relay(kit,beacon)
    yield* neighbourhood(kit,plots)
    yield
    lamps(kit,plan)
    for (const patch of spill) m.addQuad('accent',...patch,true)
  })
  yield
  const garden = yield* orchard(trees)
  const triangleCount = built.triangleCount+(garden?.getIndex()?.count ?? 0)/3
  return { ...built, spillQuads:spill.length, triangleCount, garden }
}
