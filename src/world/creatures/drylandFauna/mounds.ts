import * as T from 'three/webgpu'
import { joint, type Ground } from '../worldFauna/sculpt'
import type { FaunaBatch } from '../worldFauna/batch'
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

// Build all three banks as one draw. Each mouth is recessed on the pad side
// of its ledge. The outer skirt follows the sampled sand, including on a grade.
export function buildMounds(top: T.Group, batch: FaunaBatch, site: DrylandPlan, ground: Ground) {
  const root = joint(top, 'Burrow town',site.x,site.floor,site.z)
  root.userData.scenery = true // ground, not an animal: it stands in no shade of its own
  function bank(sides: number) {
    const pos: number[] = [], uv: number[] = [], colors: number[] = [], indices: number[] = []
    const p = { x: 0, z: 0 }
    const rings = [
      [0,.02,0x301c1c], [.1,.046,0x41231e], [.129,.15,0x713b27],
      [.16,.17,0xd28a56], [.34,MOUND_HEIGHT,0xbc744a], [.49,.098,0xa55738], [.7,-.025,0x93462c],
    ]
    for (const [u,v] of mounds) {
      locate(site,u,v,p)
      const floor = ground(p.x,p.z)
      let previousCount = 0
      for (let j=0;j<rings.length;j++) {
        const [radius,h,shade] = rings[j]
        if (sides === 6 && (j === 1 || j === 5)) continue
        const tint = new T.Color(shade)
        const row = pos.length/3
        const n = j ? sides : 1
        for (let i=0;i<n;i++) {
          const a = 2*Math.PI*i/n
          const r = radius*(1+.06*Math.sin(3*a+u)+.05*Math.cos(5*a+v))
          locate(site,u+r*Math.cos(a),v-.232+r*Math.sin(a)+radius*.23,p)
          const blend = j < 5 ? 0 : j === 5 ? .46 : 1
          const y = floor+h+blend*(ground(p.x,p.z)-floor)
          pos.push(p.x-site.x,y-site.floor,p.z-site.z)
          uv.push(p.x-site.x,p.z-site.z)
          const grain = 1+.085*Math.sin(7*a+j+u)
          colors.push(tint.r*grain,tint.g*grain,tint.b*grain)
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
  batch.add(root,false,[bank(22),bank(12),bank(6)])
  return root
}
