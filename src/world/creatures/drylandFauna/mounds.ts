/**
 * The banks of the prairie dog town: earth thrown up round three burrows.
 *
 * A bank is ground, not an animal. It is drawn with the terrain's own colour, grain and small bumps, worked out at
 * every pixel (`openGround`), so the clouds in the sand run on through it. Towards the mouth the earth is freshly dug:
 * a little darker and redder, never paler. On Mars it is the other way round: dark sand and wind ripples lie on top
 * there, and the digging brings up the paler dust from under them. The outer third has no edge: it is thrown out in
 * clods and crumbs, with more and more of the sand between them. Those gaps are cut out, not see-through, so the banks
 * stay one solid draw.
 */
import * as T from 'three/webgpu'
import { attribute, cameraViewMatrix, color, float, mix, normalView, positionGeometry, positionView, renderGroup, smoothstep, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { terrainCavityAO } from '../../../../shared/previewParams'
import { fastNoise3 } from '../../../core/shaderF16'
import { applyCurve } from '../../curve'
import { outdoorMinimum } from '../../terrain/alpineCliffs/surface'
import { cachedCavity, sampleCavity } from '../../terrain/cavity'
import type { TerrainData } from '../../terrain/generate'
import { LOOK_MARS } from '../../terrain/marsRegolith'
import type { TerrainMaterial } from '../../terrain/material'
import { paletteFor } from '../../terrain/palettes'
import { useAdaptiveRoughEnvironment } from '../../terrain/vegBlend'
import { joint, type Ground } from '../worldFauna/sculpt'
import { locate, MOUND_HEIGHT, mounds, type DrylandPlan } from './plan'

type N = any // TSL's arithmetic nodes are dynamically typed.

/** Each ring out from the mouth: radius and height, metres. The ledge between the fourth and the fifth is level: animals stand on it. */
const RINGS = [
  [0,.02], [.1,.046], [.129,.145], [.16,MOUND_HEIGHT], [.34,MOUND_HEIGHT], [.39,.118], [.44,.072], [.5,.036], [.56,.014], [.62,.003],
] as const
/** Where the mouth ends and the level ledge begins, and where that ends. */
const LEDGE = RINGS[3][0], BROW = RINGS[4][0]
const RIM = RINGS[RINGS.length-1][0]
/** From here out a bank comes apart. */
const CRUMBLES_FROM = .41

const wobble = (a: number, u: number, v: number) => 1+.06*Math.sin(3*a+u)+.05*Math.cos(5*a+v)
/** The mouth opens on the pad's side of the ledge, so the rings are not about one middle. */
const middle = (radius: number) => -.27+.23*Math.min(radius,.7)

/** The ledge is level. Further out the bank follows the ground, on a slope too. */
const follows = (radius: number) => T.MathUtils.smoothstep(radius,BROW,.56)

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
 * stands at the edge of it, and its shade would tip into the hole and sink into the ledge on the other side. For the
 * same reason it falls off gently past the brow, as far as a shade reaches: the collar's own flank would tip it outward.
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
      const gentle = r <= .5 ? MOUND_HEIGHT-.3*Math.max(0,r-BROW) : -Infinity
      top = Math.max(top,at.floor+Math.max(heightOf(Math.max(r,LEDGE)),gentle)+follows(r)*(bare-at.floor))
    }
    return top
  }
}

/** The desert's ground with fresh earth in it. Without the terrain's material (labs, tests) the sand is the palette's. */
function earth(terrain: TerrainMaterial | undefined, sand: T.Color, look: number): T.MeshStandardNodeMaterial {
  const material = new T.MeshStandardNodeMaterial({ name: 'Burrow bank', roughness: .9, metalness: 0 })
  useAdaptiveRoughEnvironment(material)
  // x: how freshly dug, y: volcanic share of the ground, z: how level the ground is, w: how deep in the mouth, and below 0 how far gone at the rim.
  const kind: N = attribute('aEarth','vec4'), deep: N = kind.w.max(0)
  const mars = look === LOOK_MARS
  // How much of the sky's light the land lets in here, and how deep in a hollow it lies. The dark sand gathers in hollows,
  // so a bank without this shows its rim. Only where the land itself is drawn with it (terrain.cavityAO).
  const shaded: N = uniform(0).setGroup(renderGroup).onRenderUpdate(() => Number(terrainCavityAO.value > .5))
  const hollow: N = mars ? mix(vec2(1,0),attribute('aHollow','vec2'),shaded).toVar() : null
  const ground = terrain?.openGround(kind.z,kind.y,look,hollow?.y)
  const clods: N = fastNoise3(positionGeometry.mul(19)).toVar()
  // Crumbs a centimetre or two across go before they are smaller than a pixel.
  const crumbs: N = fastNoise3(positionGeometry.mul(61)).mul(float(1).sub(smoothstep(3,9,positionView.z.negate()))).toVar()
  const dug: N = kind.x.add(kind.x.mul(float(1).sub(kind.x)).mul(clods).mul(.9)).clamp(0,1).toVar()
  const grain: N = clods.mul(.1).add(crumbs.mul(.13)).add(1)
  const fresh: N = vec3(.72,.6,.53).mul(grain)
  const bare: N = vec3(ground?.col ?? sand).toVar(), tint: N = mix(vec3(1),fresh,dug).toVar()
  // Mars's dust from under the sand. It is gone before the bank comes apart, so the crumbs are the sand's own.
  const dust: N = mars ? mix(bare,vec3(color(sand)).mul(grain),dug.mul(.8)).toVar() : null
  material.colorNode = (dust ?? bare.mul(tint)).mul(float(1).sub(deep.mul(.8)))
  material.roughnessNode = mix(ground?.roughness ?? float(.9),float(.96),dug)
  if (ground) material.normalNode = ground.normal(normalView)
  // Little of the sky reaches the bottom of the burrow, by day or by night.
  const open: N = float(1).sub(deep.mul(.88))
  material.aoNode = hollow ? open.mul(hollow.x) : open
  // The least light open ground has at night: what the level ground round it gets, darkened as its earth is. Asked for
  // its own colour and slope, a bank would be filled up just because it is darker or turned away, and stand out pale.
  // Paler dust asks for its own colour: paler ground is given a little more everywhere (#1035).
  const up: N = cameraViewMatrix.mul(vec4(0,1,0,0)).xyz.normalize()
  const least: N = dust ? outdoorMinimum(up,dust).floor : outdoorMinimum(up,bare).floor.mul(tint)
  material.emissiveNode = least.mul(float(1).sub(deep))
  // So the night's light follows the ground's rule here, and the sky light adds no second minimum (#1156).
  material.userData.ownNightMinimum = true
  // Clods lie thick at first and thin out to single crumbs. Nothing is left at the last ring.
  material.maskNode = clods.mul(.62).add(crumbs.mul(.38)).mul(.62).add(.5).greaterThan(kind.w.negate().mul(1.12).sub(.06))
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
  const land = data.settings.look === LOOK_MARS ? cachedCavity(data) : null
  const shade = land && { ...land, cavity: land.ao }
  function bank(sides: number) {
    const pos: number[] = [], kind: number[] = [], grounds: number[] = [], hollows: number[] = [], indices: number[] = []
    const p = { x: 0, z: 0 }
    for (const [u,v] of mounds) {
      locate(site,u,v,p)
      const cx = p.x, cz = p.z, floor = ground(cx,cz)
      const ix = Math.round((cx+data.size/2)/data.cell), iz = Math.round((cz+data.size/2)/data.cell)
      const rock = data.volcanic[iz*data.resolution+ix] ?? 0
      let previousCount = 0
      for (const [j,[radius,h]] of RINGS.entries()) {
        if (sides < 20 && (j === 1 || j === 5 || j === 7)) continue
        const row = pos.length/3, n = j ? sides : 1
        const dug = 1-T.MathUtils.smoothstep(radius,.14,.5)
        const deep = 1-T.MathUtils.smoothstep(radius,.1,LEDGE)-T.MathUtils.clamp((radius-CRUMBLES_FROM)/(RIM-CRUMBLES_FROM),0,1)
        for (let i=0;i<n;i++) {
          const a = 2*Math.PI*i/n, r = radius*wobble(a,u,v)
          locate(site,u+r*Math.cos(a),v+middle(radius)+r*Math.sin(a),p)
          const y = floor+h+follows(radius)*(ground(p.x,p.z)-floor)
          up.set(ground(p.x-.5,p.z)-ground(p.x+.5,p.z),1,ground(p.x,p.z-.5)-ground(p.x,p.z+.5)).normalize()
          pos.push(p.x-site.x,y-site.floor,p.z-site.z)
          kind.push(dug,rock,up.y,deep)
          if (land && shade) hollows.push(sampleCavity(shade,data.size,data.cell,p.x,p.z),sampleCavity(land,data.size,data.cell,p.x,p.z))
          grounds.push(up.x,up.y,up.z,T.MathUtils.smoothstep(radius,BROW,.54))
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
    if (land) g.setAttribute('aHollow',new T.Float32BufferAttribute(hollows,2))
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
  const material = earth(look,new T.Color(pal.groundDark).lerp(new T.Color(pal.groundLight),.5),data.settings.look)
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
