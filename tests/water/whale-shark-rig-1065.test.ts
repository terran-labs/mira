import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { whaleSharkBuild } from '../../shared/whaleSharkParams'
import { validateShaderMesh } from '../lib/shaderScope'
import { WhaleSharks } from '../../src/world/water/whaleSharks/WhaleSharks'
import { emptyPlan } from '../../src/world/water/whaleSharks/plan'
import { sharkRig } from '../../src/world/water/whaleSharks/rig'
import { buildSharkGeometry } from '../../src/world/water/whaleSharks/shape'
import { InstanceSkin } from '../../src/world/creatures/instanceSkin'

describe('whale shark skeleton', () => {
  it('poses a real clock between frames and a paused shark stays still', () => {
    const rig = sharkRig()
    const skin = new InstanceSkin(rig.root, rig.bones, 1)
    const g = buildSharkGeometry(0, 2)
    const mesh = new T.SkinnedMesh(g)
    mesh.bind(skin.skeleton, new T.Matrix4())
    const p = g.attributes.position
    const tail = Array.from({ length: p.count }, (_, i) => i).find(i => p.getZ(i) < -.5)!
    const tip = (elapsed: number, speed: number) => {
      const phase = 2 * Math.PI * .14 * (1_800_000_000 + elapsed)
      rig.pose(phase, speed, 1, 0, 0, 0, 0, 0, 0)
      skin.write(0)
      return mesh.applyBoneTransform(tail, new T.Vector3().fromBufferAttribute(p, tail))
    }
    const a = tip(0, .8), b = tip(1 / 60, .801)
    expect(a.distanceTo(b)).toBeGreaterThan(1e-6)
    expect(a.distanceTo(b)).toBeLessThan(.01)
    expect(tip(0, .8)).toEqual(a)
    g.dispose()
    ;(mesh.material as T.Material).dispose()
    skin.dispose()
  })

  it('keeps the skin facing out when the jaw opens and the fins bank', () => {
    const rig = sharkRig()
    const skin = new InstanceSkin(rig.root, rig.bones, 1)
    const a = new T.Vector3(), b = new T.Vector3(), normal = new T.Vector3(), face = new T.Vector3()
    const basis = new T.Matrix3(), offset = new T.Matrix4(), blended = new T.Matrix3()
    for (const build of [0, 1, 2]) for (const level of [0, 1, 2]) {
      const g = buildSharkGeometry(level, build)
      const mesh = new T.SkinnedMesh(g)
      mesh.bind(skin.skeleton, new T.Matrix4())
      const { position, normal: normals, skinWeight, skinIndex } = g.attributes
      const points = Array.from({ length: position.count }, () => new T.Vector3())
      const directions = points.map(() => new T.Vector3())
      const tri = g.index!.array
      for (let i = 0; i < 24; i++) {
        const phase = i * Math.PI / 12
        rig.pose(phase, .65, 1, .18, 0, 1, 0, 0, 0)
        skin.write(0)
        let least = Infinity, worst = 0
        for (let k = 0; k < points.length; k++) {
          mesh.applyBoneTransform(k, points[k].fromBufferAttribute(position, k))
          blended.elements.fill(0)
          for (let j = 0; j < 4; j++) {
            const slot = skinIndex.getComponent(k, j)
            const w = skinWeight.getComponent(k, j)
            basis.setFromMatrix4(offset.fromArray(skin.skeleton.boneMatrices!, slot * 16))
            for (let t = 0; t < 9; t++) blended.elements[t] += w * basis.elements[t]
          }
          directions[k].fromBufferAttribute(normals, k).applyMatrix3(blended).normalize()
        }
        for (let k = 0; k < tri.length; k += 3) {
          const x = tri[k], y = tri[k + 1], z = tri[k + 2]
          face.crossVectors(a.subVectors(points[y], points[x]), b.subVectors(points[z], points[x])).normalize()
          normal.copy(directions[x]).add(directions[y]).add(directions[z]).normalize()
          const dot = face.dot(normal)
          if (dot < least) worst = k
          least = Math.min(least, dot)
        }
        const uv = g.attributes.sharkSurf
        const corners = [0, 1, 2].map(k => [uv.getX(tri[worst + k]), uv.getY(tri[worst + k])])
        expect(least, JSON.stringify({ build, level, i, corners })).toBeGreaterThan(0)
      }
      g.dispose()
      ;(mesh.material as T.Material).dispose()
    }
    skin.dispose()
  })

  it('opens the lower jaw without dragging the roof down into a tooth', () => {
    const rig = sharkRig()
    const skin = new InstanceSkin(rig.root, rig.bones, 1)
    const g = buildSharkGeometry(0, 2)
    const mesh = new T.SkinnedMesh(g)
    mesh.bind(skin.skeleton, new T.Matrix4())
    const { position, sharkSurf } = g.attributes
    const rim = Array.from({ length: position.count }, (_, i) => i)
      .filter(i => sharkSurf.getW(i) < -.9 && position.getZ(i) > .47)
    const upper = rim.filter(i => Math.abs(sharkSurf.getY(i)) < .18)
    const lower = rim.filter(i => Math.abs(sharkSurf.getY(i)) > .42)
    const sample = (feeding: number) => {
      rig.pose(4.45, .8, 1, 0, 0, feeding, 0, 0, 0)
      skin.write(0)
      return (i: number) => mesh.applyBoneTransform(i, new T.Vector3().fromBufferAttribute(position, i)).y
    }
    expect(upper.length).toBeGreaterThan(2)
    expect(lower.length).toBeGreaterThan(0)
    const closed = rim.map(sample(0)), open = rim.map(sample(1))
    const movement = (i: number) => closed[rim.indexOf(i)] - open[rim.indexOf(i)]
    expect(Math.min(...lower.map(movement))).toBeGreaterThan(.005)
    expect(Math.max(...upper.map(i => Math.abs(movement(i))))).toBeLessThan(.001)
    g.dispose()
    ;(mesh.material as T.Material).dispose()
    skin.dispose()
  })

  it('loads a fractional saved build and changes proportions only when a different shape is selected', () => {
    const saved = whaleSharkBuild.value
    const choose = (value: number) => params.set(whaleSharkBuild.def.id, value)
    let sharks: WhaleSharks | undefined
    try {
      choose(1.7)
      sharks = new WhaleSharks(new T.Scene(), {
        plan: () => emptyPlan({ seed: 1, size: 2048, sea: 0 }),
        roomTime: () => 0, eye: out => out.set(0, 0, 0), people: () => [], towed: () => false, game: {},
      }, null, true)
      sharks.shapeJob.now()
      const skin = sharks.meshes[0].geometry.getAttribute('position') as T.BufferAttribute
      // The pectoral span stays the same. Measure only the head.
      const width = () => {
        let half = 0
        for (let i = 0; i < skin.count; i++) {
          if (skin.getZ(i) > .3) half = Math.max(half, Math.abs(skin.getX(i)))
        }
        return half * 2
      }
      const broad = width(), version = skin.version
      choose(1.9)
      sharks.update(1 / 60)
      expect(skin.version).toBe(version)
      choose(.8)
      sharks.update(1 / 60)
      expect(width()).toBeLessThan(broad)
      const slim = skin.version
      sharks.update(1 / 60)
      expect(skin.version).toBe(slim)
      choose(2)
      sharks.update(1 / 60)
      expect(width()).toBe(broad)
    } finally {
      sharks?.dispose()
      choose(saved)
    }
  })

  it('draws on WebGPU and WebGL 2 with the same inputs before and after covered entry', () => {
    const sharks = new WhaleSharks(new T.Scene(), {
      plan: () => emptyPlan({ seed: 1, size: 2048, sea: 0 }),
      roomTime: () => 0, eye: out => out.set(0, 0, 0), people: () => [], towed: () => false, game: {},
    }, null, true)
    try {
      const mesh = sharks.meshes[0]
      const layout = Object.keys(mesh.geometry.attributes)
      expect(sharks.shapeJob.done).toBe(false)
      sharks.shapeJob.now()
      sharks.stage([{ x: 0, y: 0, z: 0, yaw: 0, tail: 0, length: 14, spotSeed: 1, glowSeed: 2 }])
      expect(Object.keys(mesh.geometry.attributes)).toEqual(layout)
      expect(validateShaderMesh(mesh)).toEqual([])
      expect(validateShaderMesh(mesh, { backends: ['wgsl'], features: ['shader-f16'] })).toEqual([])
    } finally { sharks.dispose() }
  })
})
