import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { float, vec3 } from 'three/tsl'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { joint, randomStream, type Coat } from '../../src/world/creatures/worldFauna/sculpt'
import { basaltTortoise, cinderMoth, volcanicMaterials } from '../../src/world/creatures/volcanicFauna/models'
import { seamLight, seamPaint } from '../../src/world/creatures/volcanicFauna/models/parts'
import { pillowBasalt, PLATE_U } from '../../src/world/creatures/volcanicFauna/models/pillowBasalt'
import { buildStages, countVertexBuffers, shaderScopeErrors } from '../lib/shaderScope'
import { sumOf } from '../lib/shaderSum'

// Read the two spine seams from the finished mesh. Two plates share a
// sample along a seam, three meet at each rib. Sum the interpolated light
// by arc length so an extra sample cannot make the seam appear brighter.
function spineLight(shell: THREE.BufferGeometry, side: number) {
  const { position, uv } = shell.attributes
  const rim = new Map<string,{ p: THREE.Vector3, width: number, plates: number }>()
  for (let i=0;i<position.count;i++) {
    if (uv.getX(i) !== PLATE_U) continue
    const p = new THREE.Vector3().fromBufferAttribute(position,i)
    const up = p.y-.504-.092*(p.x/.84)**5
    if (Math.abs(Math.atan2(side*p.z/.63,up/.543)-.408) > .06) continue
    const key = p.toArray().join()
    const sample = rim.get(key)
    if (sample) sample.plates++
    else rim.set(key,{p,width:uv.getY(i),plates:1})
  }
  const line = [...rim.values()].sort((a,b)=>a.p.x-b.p.x)
  const sections: number[] = []
  let light = 0, length = 0
  for (let i=1;i<line.length;i++) {
    const a = line[i-1], b = line[i], span = a.p.distanceTo(b.p)
    length += span
    light += span*(a.width+b.width)*.5
    if (b.plates >= 3 || i === line.length-1) {
      sections.push(light/length)
      length = light = 0
    }
  }
  return sections
}

describe('lava tortoise shell crack AA and emissive pre-filtering (#1318)', () => {
  it('keeps the light per metre between each pair of ribs as the model changes', () => {
    for (const variant of [0,1,2]) {
      const shells: THREE.BufferGeometry[] = []
      const batch = { add: (_: unknown, _gloss: boolean, levels: THREE.BufferGeometry[]) => shells.push(...levels) }
      pillowBasalt({ batch } as unknown as Coat, new THREE.Group(), variant)
      for (const side of [-1,1]) {
        const [near,...others] = shells.map(shell=>spineLight(shell,side))
        expect(near).toHaveLength(10)
        expect(Math.max(...near)).toBeGreaterThan(0)
        for (const other of others) {
          expect(other).toHaveLength(near.length)
          near.forEach((light,i)=>expect(Math.abs(other[i]-light)).toBeLessThanOrEqual(.1*light))
        }
      }
      for (const shell of new Set(shells)) shell.dispose()
    }
  })

  it('lights both neighbouring pixels when a hot seam falls between their centres', () => {
    const shells: THREE.BufferGeometry[] = []
    const batch = { add: (_: unknown, _gloss: boolean, levels: THREE.BufferGeometry[]) => shells.push(...levels) }
    pillowBasalt({ batch } as unknown as Coat, new THREE.Group(), 0)
    expect(shells).toHaveLength(3)
    for (const shell of shells) {
      const { color, uv, position } = shell.attributes
      // Take the actual painted rim. At a shallow angle one pixel easily
      // spans the entire hot band. At the old dark lip the paint gives zero.
      const hot = Array.from({length: color.count}, (_,i)=>i).filter(i=>color.getX(i)-color.getZ(i)>.88)
      expect(hot.length).toBeGreaterThan(0)
      const joints = new Map<string,number>()
      for (const i of hot) {
        const u = uv.getX(i), width = uv.getY(i)
        expect(u).toBeCloseTo(PLATE_U)
        expect(width).toBeGreaterThan(0)
        // A subpixel pan can switch the sample from one bank to the other.
        const id = [position.getX(i),position.getY(i),position.getZ(i)].join()
        if (joints.has(id)) expect(width).toEqual(joints.get(id))
        joints.set(id,width)
        for (const pixel of [.015, .03]) {
          const light = seamLight(float(0),float(pixel))
          const at = (d: number) => sumOf(light,new Map([['uv',[u+d,width]]]))[0]
          expect(at(pixel*.5)).toBeGreaterThan(0)
          // Integrated light across one bank must survive widening.
          let area = 0
          for (let j=0;j<24;j++) area += at((j+.5)*pixel/8)*pixel/8
          expect(area/width).toBeCloseTo(1,2)
        }
      }
      expect(joints.size).toBeLessThan(hot.length)
      shell.dispose()
    }
  })

  it('keeps the close paint and the moth lanterns intact', () => {
    const at = (u: number,pixel: number) =>
      sumOf(seamLight(float(.74),float(pixel)),new Map([['uv',[u,.3]]]))[0]
    expect(at(PLATE_U,.005)).toBeCloseTo(.74)
    expect(at(.25,.03)).toBeCloseTo(.74)
    // The moth's comb is sculpted in millimetres. Even a short shaft
    // passes through this positive U range before its tip.
    expect(at(100,.03)).toBeCloseTo(.74)
  })

  // By day the painted lip was hit by one pixel and missed by the next (#2119).
  it('gives a distant pixel on a seam one colour, whether it hits the painted lip or not', () => {
    const hot = [.92,.2,.02], cold = [.04,.034,.037], width = .005
    const at = (paint: number[],pixel: number,d: number) =>
      sumOf(seamPaint(vec3(...paint as [number,number,number]),float(pixel)),new Map([['uv',[PLATE_U+d,width]]]))
    for (const pixel of [.02,.03]) for (const d of [0,pixel*.5]) {
      const hit = at(hot,pixel,d), missed = at(cold,pixel,d)
      hit.forEach((v,i)=>expect(v).toBeCloseTo(missed[i],2))
      expect(missed[0]).toBeGreaterThan(2*cold[0])
    }
    expect(at(hot,.004,0)).toEqual(hot)
    expect(at(cold,.03,.3)[0]).toBeCloseTo(cold[0],3)
  })

  it('compiles the coat in WGSL and GLSL', () => {
    const palette = volcanicMaterials(false)
    const geom = new THREE.BoxGeometry(1, 1, 1)
    const count = geom.attributes.position.count
    const colors = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) { colors[i * 3] = 0.9; colors[i * 3 + 1] = 0.3; colors[i * 3 + 2] = 0.05 }
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    const mesh = new THREE.Mesh(geom, palette.fur)
    try {
      const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl')).toEqual([])

      const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
    } finally {
      geom.dispose()
      palette.dispose()
    }
  })

  it('keeps Zero-MRT TAAU temporal accumulation on basalt tortoises while preserving #1307 for cinder moths', () => {
    const top = new THREE.Group()
    const batch = new FaunaBatch()
    const palette = volcanicMaterials(false)
    const coat: Coat = { mobile: false, batch, palette, random: randomStream(1318) }
    const tortoiseRoot = joint(top, 'Basalt tortoise 1')
    const mothRoot = joint(top, 'Cinder moth 1')
    basaltTortoise(coat, tortoiseRoot, 0)
    cinderMoth(coat, mothRoot, 0)
    batch.build(top, palette.fur, palette.polished, false)
    try {
      const tortoiseMeshes = top.children.filter(
        (m): m is THREE.SkinnedMesh => m instanceof THREE.SkinnedMesh && m.name.startsWith('Basalt tortoise 1,'),
      )
      const mothMeshes = top.children.filter(
        (m): m is THREE.SkinnedMesh => m instanceof THREE.SkinnedMesh && m.name.startsWith('Cinder moth 1,'),
      )
      expect(tortoiseMeshes.length).toBeGreaterThan(0)
      expect(mothMeshes.length).toBeGreaterThan(0)
      expect(countVertexBuffers(tortoiseMeshes[0]).count).toBeLessThanOrEqual(8)
      const { fragment } = buildStages(tortoiseMeshes[0], THREE.WGSLNodeBuilder)
      const locations = Array.from(fragment.matchAll(/@location\(\s*(\d+)\s*\)/g), m=>Number(m[1]))
      expect(Math.max(...locations)).toBeLessThan(16)
      expect(new Set(tortoiseMeshes.map(m => m.userData.articulatedFauna))).toEqual(new Set([false]))
      expect(new Set(mothMeshes.map(m => m.userData.articulatedFauna))).toEqual(new Set([true]))
    } finally {
      batch.dispose()
      palette.dispose()
    }
  })
})
