import { softenParticle } from '../../../../fx/softDepth'
import * as T from 'three/webgpu'
import { retire } from '../../../../core/retire'
import { applyCurve } from '../../../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../../../water/acrossSurface'
import type { SwimDraw } from '../../iceFauna/smallLife/draw'
import { moss, lane, type Archer } from './motion'
import { SCHOOL, type Pool } from './pool'
import { mix, ramp } from './skin'

const { max, min, sin, cos, PI, exp } = Math
const V = T.Vector3

/** Two streams of vertices, one on each side of the surface. They share
 * one material. The rings and drops reuse the same storage every frame. */
function ribbons(material: T.MeshBasicNodeMaterial, side: 'above' | 'below', capacity: number, sides: number) {
  const g = new T.BufferGeometry(), mesh = new T.Mesh(g,material)
  mesh.name = side === 'above' ? 'Archerfish water and flowers' : 'Mossy lily roots'
  mesh.frustumCulled = mesh.visible = false
  mesh.renderOrder = side === 'above' ? 2 : -1
  registerAcrossWater(mesh,side)
  const position = new T.BufferAttribute(new Float32Array(capacity*sides*3),3).setUsage(T.StreamDrawUsage)
  const color = new T.BufferAttribute(new Float32Array(capacity*sides*4),4).setUsage(T.StreamDrawUsage)
  const index = new T.BufferAttribute(new Uint16Array(capacity*sides*6),1).setUsage(T.StreamDrawUsage)
  g.setAttribute('position',position)
  g.setAttribute('color',color)
  g.setIndex(index)
  g.setDrawRange(0,3)
  for (let n=0; n<capacity*sides; n+=2*sides) for (let i=0; i<sides; i++) {
    const j = n+(i+1)%sides, k = n+i, at = n*3+i*6
    index.setXYZ(at,k,j,k+sides)
    index.setXYZ(at+3,k+sides,j,j+sides)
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
    for (let i=0; i<sides; i++) {
      const c = cos(i*2*PI/sides), s = sin(i*2*PI/sides)
      const x = c*across.x+s*up.x, y = c*across.y+s*up.y, z = c*across.z+s*up.z
      const f = light*(.76+.22*y-.15*x+.13*z)
      position.setXYZ(n+i,p.x+x*r,p.y+y*r,p.z+z*r)
      position.setXYZ(n+i+sides,q.x+x*end,q.y+y*end,q.z+z*end)
      color.setXYZW(n+i,red*f,green*f,blue*f,alpha)
      color.setXYZW(n+i+sides,red*f,green*f,blue*f,alpha)
    }
    n += sides*2
  }
  // Carry a smooth ring along the whole root. Each adjacent span shares
  // the same edge and the same shading at the bend, including at the rim.
  const here = new V(), prev = new V(), next = new V()
  function vine(steps: number, path: (v: T.Vector3, u: number) => number, light: number, mossy: boolean) {
    for (let k=0; k<=steps; k++) {
      const u = k/steps
      const radius = path(here,u)
      path(prev,max(0,u-.001))
      path(next,min(1,u+.001))
      axis.subVectors(next,prev).normalize()
      if (!k) across.set(0,0,1)
      up.crossVectors(axis,across).normalize()
      across.crossVectors(up,axis)
      for (let j=0; j<sides; j++) {
        const angle = j*2*PI/sides, c = cos(angle), s = sin(angle)
        const x = c*across.x+s*up.x, y = c*across.y+s*up.y, z = c*across.z+s*up.z
        const grain = .056*sin(5*angle+13*u)+.027*cos(3*angle-23*u)
        const r = radius*(1+grain)
        const green = mossy ? ramp(y+.28*cos(u*25+angle),-.3,.75) : .52
        const f = light*(.54+.32*y-.15*x+.096*z+grain)*(.56+.44*ramp(here.y,-1.65,-.46))
        const at = n+j
        position.setXYZ(at,here.x+r*x,here.y+r*y,here.z+r*z)
        color.setXYZW(at,(.195+.059*green)*f,(.088+.323*green)*f,(.042+.031*green)*f,1)
        if (k && k<steps) {
          position.copyAt(at+sides,position,at)
          color.copyAt(at+sides,color,at)
        }
      }
      n += (k && k<steps) ? 2*sides : sides
    }
  }
  function end() {
    g.setDrawRange(0,n*3)
    position.needsUpdate = color.needsUpdate = true
    n = 0
  }
  return { mesh,strip,vine,end,dispose() {
    unregisterAcrossWater(mesh)
    mesh.removeFromParent()
    retire(mesh)
    g.dispose()
  } }
}

export function waterPlay(parent: T.Group, bed: (x: number,z: number) => number) {
  const material = new T.MeshBasicNodeMaterial({vertexColors:true,side:T.DoubleSide,transparent:true,depthWrite:false})
  material.name = 'Mire droplets'
  softenParticle(material, .025)
  material.forceSinglePass = true
  applyCurve(material)
  // 4 roots with 40 spans and 2 tendrils of 7 spans apiece, plus the flower stalk.
  const air = ribbons(material,'above',544,6), roots = ribbons(material,'below',2*(4*(40+2*7)+16),14)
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
    // The two shoots above the water fork from one stalk rooted in the bed.
    roots.vine(16,(v,u) => {
      v.set(1.46-.16*sin(PI*u),mix(p.foot-p.water-.12,.01,u),-1.18+.08*sin(2*PI*u))
      return .017+.025*(1-u)**3+.003*sin(9*u)
    },light,false)
    for (let row=0; row<4; row++) {
      // Rise from the mud outside the feeding run, bend along the actual
      // path of the shrimp's feet, then curl down to a single fine end.
      const left = -1.56-.245*sin(1.8*row), right = 1.32+.21*cos(2*row)
      const z0 = lane(left,row)
      const mud = min(-1.08,bed(p.x+left*p.dx-z0*p.dz,p.z+left*p.dz+z0*p.dx)-p.water-.13)
      roots.vine(40,(v,u) => {
        const rise = min(1,u/.3), down = (1-rise)**2.6
        const x = u < .3 ? mix(left,-.96,rise*(.35+.65*rise)) : mix(-.96,right,(u-.3)/.7)
        const y = mix(moss(x,row),mud,down)-.16*ramp(x,.94,right)
        v.set(x,y,lane(x,row)+.084*(1-rise)*sin(PI*rise))
        const feeding = .013+.0027*sin(x*13+row)+.0018*cos(21*x)
        return (feeding+down*(.024+.006*sin(31*u)))*(1-ramp(x,.92,right))
      },light,true)
      for (const side of [-1,1]) {
        const stem = .55*side+.19*sin(row*4+side)
        const y = moss(stem,row), z = lane(stem,row)
        roots.vine(7,(v,u) => {
          v.set(stem+u*(.08+.076*sin(PI*u)),y+.018*sin(PI*u)-.087*u*u,z+side*.086*u)
          return .0046*(1-u**1.4)
        },light,true)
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
