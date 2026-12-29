import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { float } from 'three/tsl'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { joint, randomStream, type Coat } from '../../src/world/creatures/worldFauna/sculpt'
import { basaltTortoise, cinderMoth, volcanicMaterials } from '../../src/world/creatures/volcanicFauna/models'
import { seamLight } from '../../src/world/creatures/volcanicFauna/models/parts'
import { pillowBasalt, PLATE_U } from '../../src/world/creatures/volcanicFauna/models/pillowBasalt'
import { buildStages, countVertexBuffers, shaderScopeErrors } from '../lib/shaderScope'
import { sumOf } from '../lib/shaderSum'

describe('lava tortoise shell crack AA and emissive pre-filtering (#1318)', () => {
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
