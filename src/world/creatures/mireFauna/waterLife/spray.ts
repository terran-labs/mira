import * as T from 'three/webgpu'
import { retire } from '../../../../core/retire'
import { applyCurve } from '../../../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../../../water/acrossSurface'
import type { SwimDraw } from '../../iceFauna/smallLife/draw'
import { moss, lane, type Archer } from './motion'
import { SCHOOL, type Pool } from './pool'
import { mix, ramp } from './skin'

const { max, min, sin, cos, PI, exp } = Math
const SIDES = 6
const V = T.Vector3

/** Two streams of vertices, one on each side of the surface. They share
 * one material. The rings and drops reuse the same storage every frame. */
function ribbons(material: T.MeshBasicNodeMaterial, side: 'above' | 'below', capacity: number) {
  const g = new T.BufferGeometry(), mesh = new T.Mesh(g,material)
  mesh.name = side === 'above' ? 'Archerfish water and flowers' : 'Mossy lily roots'
  mesh.frustumCulled = mesh.visible = false
  mesh.renderOrder = side === 'above' ? 2 : -1
  registerAcrossWater(mesh,side)
  const position = new T.BufferAttribute(new Float32Array(capacity*SIDES*3),3).setUsage(T.StreamDrawUsage)
  const color = new T.BufferAttribute(new Float32Array(capacity*SIDES*4),4).setUsage(T.StreamDrawUsage)
  const index = new T.BufferAttribute(new Uint16Array(capacity*SIDES*6),1).setUsage(T.StreamDrawUsage)
  g.setAttribute('position',position)
  g.setAttribute('color',color)
  g.setIndex(index)
  g.setDrawRange(0,3)
  for (let n=0; n<capacity*SIDES; n+=2*SIDES) for (let i=0; i<SIDES; i++) {
    const j = n+(i+1)%SIDES, k = n+i, at = n*3+i*6
    index.setXYZ(at,k,j,k+SIDES)
    index.setXYZ(at+3,k+SIDES,j,j+SIDES)
  }
  let n = 0
  const axis = new V(), across = new V(), up = new V()
  function strip(p: T.Vector3, q: T.Vector3, r: number, end: number, rgb: number, alpha: number, light: number) {
    axis.subVectors(q,p)
    if (axis.lengthSq() < 1e-10) return
    axis.normalize()
    if (Math.abs(axis.y) > .97) across.set(1,0,0)
    else across.set(axis.z,0,-axis.x).normalize()
    up.crossVectors(axis,across).normalize()
    across.crossVectors(up,axis)
    const red = (rgb>>16)/255, green = ((rgb>>8)&255)/255, blue = (rgb&255)/255
    for (let i=0; i<SIDES; i++) {
      const c = cos(i*2*PI/SIDES), s = sin(i*2*PI/SIDES)
      const x = c*across.x+s*up.x, y = c*across.y+s*up.y, z = c*across.z+s*up.z
      const f = light*(.76+.22*y-.15*x+.13*z)
      position.setXYZ(n+i,p.x+x*r,p.y+y*r,p.z+z*r)
      position.setXYZ(n+i+SIDES,q.x+x*end,q.y+y*end,q.z+z*end)
      color.setXYZW(n+i,red*f,green*f,blue*f,alpha)
      color.setXYZW(n+i+SIDES,red*f,green*f,blue*f,alpha)
    }
    n += SIDES*2
  }
  function end() {
    g.setDrawRange(0,n*3)
    position.needsUpdate = color.needsUpdate = true
    n = 0
  }
  return { mesh,strip,end,dispose() {
    unregisterAcrossWater(mesh)
    mesh.removeFromParent()
    retire(mesh)
    g.dispose()
  } }
}

export function waterPlay(parent: T.Group, bed: (x: number,z: number) => number) {
  const material = new T.MeshBasicNodeMaterial({vertexColors:true,side:T.DoubleSide,transparent:true,depthWrite:false})
  material.name = 'Mire droplets'
  material.forceSinglePass = true
  applyCurve(material)
  const air = ribbons(material,'above',544), roots = ribbons(material,'below',416)
  const meshes = [roots.mesh,air.mesh]
  parent.add(...meshes)
  const a = new V(), b = new V(), mouth = new V(), tip = new V(), start = new V()
  const stream = air.strip
  const water = 0x94e6ff
  let light = 1
  function ring(x: number, z: number, t: number) {
    if (t <= 0 || t >= .9) return
    const r = .012+.17*t, w = .006*(1-t)
    a.set(x+r,.012,z)
    for (let i=1; i<=20; i++) {
      const u = i*PI/10
      b.set(x+r*cos(u),.012,z+r*sin(u))
      stream(a,b,w,w,water,.67*(1-t),light)
      a.copy(b)
    }
  }

  function spray(p: Pool, fish: Archer, i: number, draw: SwimDraw, base: T.Vector3) {
    const t = fish.time
    if (t < 0 || t > 2.5) return
    const dx = fish.toX-p.x, dz = fish.toZ-p.z
    let x = p.dx*dx+p.dz*dz, z = p.dx*dz-p.dz*dx
    let height = fish.blossom ? .55 : .44
    if (fish.bonnet) {
      // The high arc passes over the guest and settles beyond the bonnet.
      // A dry bank catches the last drops without a water ring.
      x = SCHOOL+(x-SCHOOL)*1.67
      z *= 1.67
      height = max(0,bed(p.x+p.dx*x-p.dz*z,p.z+p.dz*x+p.dx*z)-p.water)
      if (!height) ring(x,z,t-1.35)
    }
    draw.point(i,1,mouth.set(9.06,.52,0)).sub(base)
    start.set(p.dx*mouth.x+p.dz*mouth.z,mouth.y,p.dx*mouth.z-p.dz*mouth.x)
    const flight = fish.bonnet ? 1.35 : .61
    const width = fish.bonnet ? .009 : .006
    // A drop leaves the lip at its own instant. The first two thirds of
    // the stream still cling together, the fine end separates in flight.
    const from = max(0,(t-.63)/flight), to = min(1,t/flight)
    if (from >= to) return
    function point(out: T.Vector3, u: number) {
      return out.set(mix(start.x,x,u),mix(start.y,height,u)+4*(fish.bonnet ? 3.9 : .43)*u*(1-u),
        mix(start.z,z,u))
    }
    for (let j=0; j<18; j++) {
      const lo = max(from,j/27), hi = min(to,(j+1)/27)
      if (hi > lo) stream(point(a,lo),point(b,hi),width,width,water,.78,1.42*light)
    }
    for (let j=0; j<11; j++) {
      const u = 2/3 + (j+(t*18)%1)/33, lo = max(from,u-.011), hi = min(to,u+.009)
      if (hi <= lo) continue
      const mid = (lo+hi)*.5
      stream(point(a,lo),point(b,mid),.0004,width*1.28,water,.88,1.7*light)
      stream(point(a,mid),point(b,hi),width*1.28,.0004,water,.88,1.7*light)
    }
  }

  function flower(blossom: boolean, t: number) {
    // Water accumulates for half a second. The tip sheds one heavy drop,
    // then springs back with a short, damped overshoot.
    const release = max(0,t-1.18)
    const nod = .088*ramp(t,.60,1.18)*exp(-4.4*release)*cos(12*release)
    const z = blossom ? -.58 : .58, height = (blossom ? .55 : .44)-nod
    a.set(1.46,.002,-1.18)
    for (let j=1; j<=12; j++) {
      const u = j/12
      b.set(1.46+.37*u*u,mix(.002,height,u)+(.40+z*.12)*sin(PI*u),mix(-1.18,z,u))
      stream(a,b,.016-.008*u,.015-.008*u,0x376b21,.98,light)
      a.copy(b)
    }
    tip.copy(a)
    for (let i=0; i<(blossom ? 9 : 1); i++) {
      const phi = 2*PI*i/9, x = blossom ? .103*cos(phi) : .23, side = blossom ? .103*sin(phi) : .07
      const colour = blossom ? (i%2 ? 0xf64978 : 0xff809b) : 0x58ad35
      const r = blossom ? .037 : .051
      a.copy(tip)
      for (let j=1; j<=5; j++) {
        const f = j/5, rise = blossom ? -.091*f+.165*f*f : .056*sin(PI*f)-.087*f
        b.set(tip.x+x*f,height+rise-f*nod,tip.z+side*f)
        stream(a,b,r*sin(PI*(f-.2)),r*sin(PI*f),colour,.98,light*(.65+f*.59))
        a.copy(b)
      }
    }
    if (blossom) stream(tip,b.copy(tip).addScalar(.026),.042,.016,0xffae22,1,light)
    const drop = t-1.18
    if (drop > 0 && drop < .32) {
      a.set(tip.x,(height-.018)*(1-(drop/.32)**2),z)
      stream(a,b.set(tip.x,a.y+.036,z),.012,.001,water,.9,1.6*light)
    }
    ring(tip.x,z,t-1.5)
  }

  function plant(p: Pool) {
    roots.strip(a.set(1.46,p.foot-p.water-.08,-1.18),b.set(1.46,.01,-1.18),.029,.017,0x34501a,1,light)
    for (let row=0; row<4; row++) {
      const anchor = lane(-1,row)
      a.set(-.36,-.03,anchor*.63)
      for (let j=1; j<=6; j++) {
        const u = j/6
        b.set(-.36-.64*sin(u*1.48),mix(-.03,moss(-1,row),u),anchor*(.63+.37*u))
        roots.strip(a,b,.012,.013,0x334d19,1,light)
        a.copy(b)
      }
      for (let j=0; j<=20; j++) {
        const x = -1+j*.1, y = moss(x,row), z = lane(x,row)
        b.set(x,y,z)
        roots.strip(a,b,.014,.016,0x304713,1,light)
        a.copy(b)
        b.set(x+.046*cos(6*j),y+.018+.01*cos(j*7),z+.027*sin(j*9+row))
        roots.strip(a,b,.017,.004,0x6c922a,.87,light*(.75+.25*cos(j*3+row)))
      }
    }
    roots.end()
  }

  let pad: Pool | undefined, lastLight = -1
  function update(p: Pool, fish: Archer[], draw: SwimDraw, base: T.Vector3, night: number) {
    light = .83-.74*night
    for (const mesh of meshes) {
      mesh.position.copy(base)
      mesh.rotation.y = -Math.atan2(p.dz,p.dx)
      mesh.visible = true
    }
    if (pad !== p || Math.abs(lastLight-light) > .025) {
      plant(p)
      pad = p
      lastLight = light
    }
    let petal = -10, leaf = -10
    for (let i=0; i<fish.length; i++) {
      const f = fish[i]
      spray(p,f,i,draw,base)
      if (!f.bonnet && f.time >= 0 && f.time < 3) {
        if (f.blossom) petal = f.time
        else leaf = f.time
      }
    }
    flower(true,petal)
    flower(false,leaf)
    air.end()
  }
  return {meshes,update,dispose() { air.dispose(); roots.dispose(); material.dispose() }}
}
