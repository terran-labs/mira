/**
 * The banks of the prairie dog town: earth thrown up round three burrows.
 *
 * A bank is ground, not an animal. Its outer 40 percent is the desert itself: the terrain's own colour and
 * roughness at that spot (`groundSurface`, as the roots of the ground cover read them) under the terrain's own
 * normal, so it is lit like the sand beside it and no line shows where the two meet. Only the earth round the
 * mouth is freshly dug: darker, and falling off softly. Its grain is noise in metres through the solid, so it
 * cannot stretch down into the hole.
 */
import * as T from 'three/webgpu'
import { attribute, Fn, float, mix, modelWorldMatrix, normalView, positionGeometry, positionView, smoothstep, varying, vec3, vec4 } from 'three/tsl'
import { fastNoise3 } from '../../../core/shaderF16'
import { applyCurve } from '../../curve'
import { outdoorMinimum } from '../../terrain/alpineCliffs/surface'
import type { TerrainData } from '../../terrain/generate'
import type { TerrainMaterial } from '../../terrain/material'
import { paletteFor } from '../../terrain/palettes'
import { useRoughEnvironment } from '../../terrain/vegBlend'
import { joint, type Ground } from '../worldFauna/sculpt'
import { locate, MOUND_HEIGHT, mounds, type DrylandPlan } from './plan'

type N = any // TSL's arithmetic nodes are dynamically typed.

/** Each ring out from the mouth: radius and height, metres. The ledge between the fifth and the sixth is level: animals stand on it. */
const RINGS = [
  [0,.02], [.1,.046], [.129,.145], [.16,MOUND_HEIGHT], [.34,MOUND_HEIGHT], [.5,.112], [.68,.058], [.9,.017], [1.15,-.03],
] as const
/** Where the mouth ends and the level ledge begins. */
const LEDGE = RINGS[3][0]
const RIM = RINGS[RINGS.length-1][0]
/** From here out a bank is the ground. */
const GROUND_FROM = .6*RIM

const wobble = (a: number, u: number, v: number) => 1+.06*Math.sin(3*a+u)+.05*Math.cos(5*a+v)
/** The mouth opens on the pad's side of the ledge, so the rings are not about one middle. */
const middle = (radius: number) => -.27+.23*Math.min(radius,.7)

/** The ledge is level. Further out the bank follows the ground, on a slope too. */
const follows = (radius: number) => T.MathUtils.smoothstep(radius,.34,.9)

/** Which ring of the bank at (u, v) runs through the place (du, dv) from it. */
function ringThrough(u: number, v: number, du: number, dv: number): number {
  let r = Math.hypot(du,dv)
  // The rings' middles move less than a quarter as fast as they widen, so this closes in on it.
  for (let i=0;i<8;i++) { const z = dv-middle(r); r = Math.hypot(du,z)/wobble(Math.atan2(z,du),u,v) }
  return r
}

/** Height of a ring over the ground, metres. */
function heightOf(r: number): number {
  for (let j=1;j<RINGS.length;j++) if (r<=RINGS[j][0]) {
    const [r0,h0] = RINGS[j-1], [r1,h1] = RINGS[j]
    return h0+(h1-h0)*(r-r0)/(r1-r0)
  }
  return -Infinity
}

/**
 * The ground with the banks on it, for the shade under the animals that stand there. It has no mouth: the lookout
 * stands at the edge of it, and its shade would tip into the hole and sink into the ledge on the other side.
 */
export function moundGround(site: DrylandPlan, ground: Ground): Ground {
  const p = { x: 0, z: 0 }
  const tops = mounds.map(([u,v]) => { locate(site,u,v,p); return { u, v, x: p.x, z: p.z, floor: ground(p.x,p.z) } })
  return (x,z) => {
    const bare = ground(x,z)
    let top = bare
    for (const at of tops) {
      const dx = x-at.x, dz = z-at.z
      if (dx*dx+dz*dz > (1.5*RIM)**2) continue
      const r = ringThrough(at.u,at.v,dx*site.dz-dz*site.dx,dx*site.dx+dz*site.dz)
      top = Math.max(top,at.floor+heightOf(Math.max(r,LEDGE))+follows(r)*(bare-at.floor))
    }
    return top
  }
}

/** The desert's ground with fresh earth in it. Without the terrain's material (labs, tests) the sand is the palette's. */
function earth(look: TerrainMaterial | undefined, sand: T.Color): T.MeshStandardNodeMaterial {
  const material = new T.MeshStandardNodeMaterial({ name: 'Burrow bank', roughness: .9, metalness: 0 })
  useRoughEnvironment(material)
  // x: how freshly dug, y: volcanic share of the ground, z: how level the ground is, w: how deep in the mouth.
  const kind: N = attribute('aEarth','vec4')
  const ground: N = varying(Fn(() => {
    const at = modelWorldMatrix.mul(vec4(positionGeometry,1)).xyz.toVar()
    const here = look?.groundSurface(at,kind.z,kind.y,{ alpine: false, snow: false, lava: false })
    return vec4(vec3(here?.col ?? sand),here?.roughness ?? float(.9))
  })(),'vBankGround')
  const soil: N = Fn(() => {
    const clods: N = fastNoise3(positionGeometry.mul(19)).toVar()
    // Crumbs a centimetre or two across go before they are smaller than a pixel.
    const crumbs: N = fastNoise3(positionGeometry.mul(61)).mul(float(1).sub(smoothstep(3,9,positionView.z.negate())))
    const dug: N = kind.x.add(kind.x.mul(float(1).sub(kind.x)).mul(clods).mul(.9)).clamp(0,1).toVar()
    const fresh: N = vec3(.66,.6,.56).mul(clods.mul(.1).add(crumbs.mul(.13)).add(1))
    return vec4(ground.xyz.mul(mix(vec3(1),fresh,dug)).mul(float(1).sub(kind.w.mul(.62))),mix(ground.w,float(.96),dug))
  })()
  material.colorNode = soil.xyz
  material.roughnessNode = soil.w
  // The least light open ground has at night: the terrain's own.
  material.emissiveNode = outdoorMinimum(normalView).floor
  applyCurve(material)
  return material
}

export interface Banks {
  root: T.Group
  /** One mesh for each distance. All three banks are one draw. */
  meshes: readonly T.Mesh[]
  dispose(): void
}

/** Build all three banks. The outer skirt follows the sampled sand, including on a grade. */
export function buildMounds(top: T.Group, site: DrylandPlan, data: TerrainData, ground: Ground, look?: TerrainMaterial): Banks {
  const root = joint(top,'Burrow town',site.x,site.floor,site.z)
  const up = new T.Vector3(), bent = new T.Vector3()
  function bank(sides: number) {
    const pos: number[] = [], kind: number[] = [], grounds: number[] = [], indices: number[] = []
    const p = { x: 0, z: 0 }
    for (const [u,v] of mounds) {
      locate(site,u,v,p)
      const cx = p.x, cz = p.z, floor = ground(cx,cz)
      const ix = Math.round((cx+data.size/2)/data.cell), iz = Math.round((cz+data.size/2)/data.cell)
      const rock = data.volcanic[iz*data.resolution+ix] ?? 0
      let previousCount = 0
      for (const [j,[radius,h]] of RINGS.entries()) {
        if (sides < 20 && (j === 1 || j === 5)) continue
        const row = pos.length/3, n = j ? sides : 1
        const dug = 1-T.MathUtils.smoothstep(radius,.12,.6), deep = 1-T.MathUtils.smoothstep(radius,.1,.16)
        for (let i=0;i<n;i++) {
          const a = 2*Math.PI*i/n, r = radius*wobble(a,u,v)
          locate(site,u+r*Math.cos(a),v+middle(radius)+r*Math.sin(a),p)
          const y = floor+h+follows(radius)*(ground(p.x,p.z)-floor)
          up.set(ground(p.x-.5,p.z)-ground(p.x+.5,p.z),1,ground(p.x,p.z-.5)-ground(p.x,p.z+.5)).normalize()
          pos.push(p.x-site.x,y-site.floor,p.z-site.z)
          kind.push(dug,rock,up.y,deep)
          grounds.push(up.x,up.y,up.z,T.MathUtils.smoothstep(radius,.3,GROUND_FROM))
          if (!j) continue
          const b = row+i, c = row+(i+1)%n
          if (previousCount === 1) indices.push(row-1,c,b)
          else indices.push(b-n,c-n,b,c-n,c,b)
        }
        previousCount = n
      }
    }
    const g = new T.BufferGeometry()
    g.setAttribute('position',new T.Float32BufferAttribute(pos,3))
    g.setAttribute('aEarth',new T.Float32BufferAttribute(kind,4))
    g.setIndex(indices)
    g.computeVertexNormals()
    // A bank that faces its own way at the rim is lit unlike the sand there, however well its colour fits.
    const normal = g.attributes.normal
    for (let i=0;i<normal.count;i++) {
      up.fromArray(grounds,4*i)
      bent.fromBufferAttribute(normal,i).lerp(up,grounds[4*i+3]).normalize()
      normal.setXYZ(i,bent.x,bent.y,bent.z)
    }
    return g
  }
  const pal = paletteFor(data.settings.look)
  const material = earth(look,new T.Color(pal.groundDark).lerp(new T.Color(pal.groundLight),.5))
  const meshes = [40,26,14].map((sides,level) => {
    const mesh = new T.Mesh(bank(sides),material)
    mesh.name = 'Burrow town, '+['near','middle','far'][level]
    // It takes shadows as the ground does, and casts none: a low bank would only shade its own rim.
    mesh.receiveShadow = true
    mesh.frustumCulled = false
    mesh.visible = false
    root.add(mesh)
    return mesh
  })
  return { root, meshes, dispose() { for (const mesh of meshes) mesh.geometry.dispose(); material.dispose() } }
}
