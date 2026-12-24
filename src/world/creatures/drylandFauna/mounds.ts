import * as T from 'three/webgpu'
import { joint, type Ground } from '../worldFauna/sculpt'
import type { FaunaBatch } from '../worldFauna/batch'
import type { TerrainData } from '../../terrain/generate'
import { paletteFor } from '../../terrain/palettes'
import { BADLANDS_PROVINCE_COLORS, badlandsProvinces } from '../../terrain/regionalGeology'
import { locate, MOUND_HEIGHT, mounds, type DrylandPlan } from './plan'

/** The ground with the banks' ledges on it: what a prairie dog on its mound is standing on. */
export function moundGround(site: DrylandPlan, ground: Ground): Ground {
  const p = { x: 0, z: 0 }
  const tops = mounds.map(([u,v]) => { locate(site,u,v,p); return { x: p.x, z: p.z } })
  return (x,z) => {
    let rise = 0
    for (const at of tops) rise = Math.max(rise, 1-T.MathUtils.smoothstep(Math.hypot(x-at.x,z-at.z),.25,.6))
    return ground(x,z)+MOUND_HEIGHT*rise
  }
}

/** The desert's own colour at a place, mixed the way the map mixes it (mapColours.ts). */
function sandAt(data: TerrainData, x: number, z: number, h: number): T.Color {
  const pal = paletteFor(data.settings.look), tint = new T.Color()
  const sand = new T.Color(pal.groundDark).lerp(tint.set(pal.groundLight), .3+.6*Math.max(0,Math.min(1,h/Math.max(1,data.layout.summitHeight))))
  const place = badlandsProvinces(x,z,data.size,{ painted: 1, alkali: 0, basalt: 0, hoodoo: 0 })
  sand.lerp(tint.set(BADLANDS_PROVINCE_COLORS.alkaliFlat), place.alkali*.8)
  sand.lerp(tint.set(BADLANDS_PROVINCE_COLORS.basaltDark), place.basalt*.45)
  return sand.lerp(tint.set(BADLANDS_PROVINCE_COLORS.hoodooOchre), place.hoodoo*.65)
}

// Each ring out from the mouth: radius, height, how much is freshly dug, damper soil. The last
// ones flare flat into the desert in its own colour, so the bank has no rim to see.
const RINGS = [
  [0,.02,3], [.1,.046,2.6], [.129,.15,1.6], [.16,.17,1], [.34,MOUND_HEIGHT,.8], [.5,.112,.62],
  [.68,.058,.36], [.9,.017,.1], [1.15,-.03,0],
]
/** Undoes the shared coat texture's average, which would leave the sand a third too dark. */
const COAT_GAIN = 1.47

// Build all three banks as one draw. Each mouth is recessed on the pad side
// of its ledge. The outer skirt follows the sampled sand, including on a grade.
export function buildMounds(top: T.Group, batch: FaunaBatch, site: DrylandPlan, data: TerrainData, ground: Ground) {
  const root = joint(top, 'Burrow town',site.x,site.floor,site.z)
  root.userData.scenery = true // ground, not an animal: it stands in no shade of its own
  function bank(sides: number) {
    const pos: number[] = [], uv: number[] = [], colors: number[] = [], indices: number[] = []
    const p = { x: 0, z: 0 }
    for (const [u,v] of mounds) {
      locate(site,u,v,p)
      const floor = ground(p.x,p.z), sand = sandAt(data,p.x,p.z,floor)
      let previousCount = 0
      for (let j=0;j<RINGS.length;j++) {
        const [radius,h,dug] = RINGS[j]
        if (sides < 20 && (j === 1 || j === 5)) continue
        const row = pos.length/3
        const n = j ? sides : 1
        for (let i=0;i<n;i++) {
          const a = 2*Math.PI*i/n
          const r = radius*(1+.06*Math.sin(3*a+u)+.05*Math.cos(5*a+v))
          locate(site,u+r*Math.cos(a),v-.232+r*Math.sin(a)+Math.min(radius,.7)*.23,p)
          const blend = T.MathUtils.smoothstep(radius,.34,.9)
          const y = floor+h+blend*(ground(p.x,p.z)-floor)
          pos.push(p.x-site.x,y-site.floor,p.z-site.z)
          // The coat's hairs run along u. Squeezed that way they are grit, not fur.
          uv.push(4.3*(p.x-site.x),1.7*(p.z-site.z))
          const grain = COAT_GAIN*(1+dug*.06*Math.sin(7*a+j+u))
          colors.push(sand.r*grain*.8**dug,sand.g*grain*.64**dug,sand.b*grain*.55**dug)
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
    g.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
    g.setAttribute('color',new T.Float32BufferAttribute(colors,3))
    g.setIndex(indices)
    g.computeVertexNormals()
    return g
  }
  batch.add(root,false,[bank(40),bank(26),bank(14)])
  return root
}
