import * as T from 'three/webgpu'
import type { CastMember } from '../../world/creatures/cast'
import { goldenTroutGeometry, goldenTroutRig } from '../../world/creatures/goldenTrout/model'
import { troutAt } from '../../world/creatures/goldenTrout/motion'
import { troutPigment } from '../../world/creatures/goldenTrout/pigment'
import { swimmerMaterial } from '../../world/creatures/iceFauna/smallLife/draw'
import { archerfish } from '../../world/creatures/mireFauna/waterLife/archerfish'
import { glowShrimp } from '../../world/creatures/mireFauna/waterLife/glowShrimp'
import { lilySwim } from '../../world/creatures/mireFauna/waterLife/motion'

// The school shares one drawing in play. Give each species one skeleton
// here so the stand can follow its bones and hide the other swimmers.
export function standSwimmers(id: string, scene: T.Group, camera: T.Camera, now: () => number): CastMember | undefined {
  if (id !== 'golden-trout' && id !== 'mire-water-life') return
  const dispose: (() => void)[] = []
  const levels = [0, 1, 2] as const
  function mount(name: string, root: T.Group, bones: T.Bone[], shapes: T.BufferGeometry[][], materials: T.MeshStandardNodeMaterial[]) {
    root.name = name
    scene.add(root)
    root.updateMatrixWorld(true)
    const skeleton = new T.Skeleton(bones)
    const meshes = materials.map((material, i) => {
      const mesh = new T.SkinnedMesh(shapes[0][i], material)
      mesh.name = i ? name + ' glass' : name
      mesh.bind(skeleton)
      mesh.frustumCulled = false
      if (material.transparent) mesh.userData.waterSortExempt = 'Laboratory stand without a water surface'
      scene.add(mesh)
      return mesh
    })
    dispose.push(() => {
      scene.remove(root, ...meshes)
      skeleton.dispose()
      for (const shape of shapes.flat()) shape.dispose()
      for (const m of materials) { m.map?.dispose(); m.dispose() }
    })
    return () => {
      const d = camera.position.distanceTo(root.position)
      const level = root.userData.level = d < 4 ? 0 : d < 16 ? 1 : 2
      meshes.forEach((mesh, i) => { mesh.geometry = shapes[level][i] })
    }
  }
  const drop = () => dispose.forEach(fn => fn())
  // A level lane at the origin, with no cars or visitors on the water.
  const lane = { x: 0, z: 0, dx: 1, dz: 0 }
  if (id === 'golden-trout') {
    const rig = goldenTroutRig(), { root } = rig
    const pool = { ...lane, y: 0, runs: [{ ...lane, length: .44 }] }
    // The instanced rig has groups for joints. Follow each at its origin.
    const bones = rig.bones.map(joint => { const bone = new T.Bone(); joint.add(bone); return bone })
    const material = new T.MeshStandardNodeMaterial({ map: troutPigment(), vertexColors: true, metalness: .09, roughness: .35 })
    const detail = mount('Golden trout', root, bones, levels.map(l => [goldenTroutGeometry(rig, l)]), [material])
    return { dispose: drop, round: () => pool, update() {
      const p = troutAt(pool, 0, now(), 1, [], 2048, () => 0)!
      root.position.set(p.x, p.y, p.z)
      root.rotation.set(0, p.yaw, -p.pitch, 'YZX')
      rig.pose(p.beat, p.breath, p.fold, p.bend, p.roll)
      detail()
    } }
  }
  const swim = lilySwim(0), pool = { ...lane, water: 0, floor: -2, foot: -2, size: 2048, phase: 0 }
  const pose = [glowShrimp, archerfish].map((form, i) => {
    const rig = form(), shapes = levels.map(l => form(l).parts)
    const materials = shapes[0].map((_, part) => {
      const material = swimmerMaterial(i ? 'cod' : 'angel', part > 0)
      material.maskNode = null // The stand switches detail without a crossfade.
      return material
    })
    const detail = mount(i ? 'Archerfish' : 'Glow shrimp', rig.root, rig.bones, shapes, materials)
    const a = i ? swim.fish[1] : swim.shrimp[0]
    return () => {
      rig.root.position.set(a.x, a.y, a.z)
      rig.root.rotation.set(a.roll, a.yaw, a.pitch, 'YZX')
      rig.root.scale.setScalar(a.length / (i ? 30 : 15))
      rig.pose(a.phase, a.turn, a.act)
      detail()
    }
  })
  return { dispose: drop, round: () => pool, update() {
    swim.sample(pool, now(), [], false)
    for (const move of pose) move()
  } }
}
