import * as T from 'three/webgpu'
import { nearestImage } from '../../../../shared/wrap'
import { composeTiltedMatrix } from '../astraFloraPhysics'
import type { Vec3Like } from '../sampler'
import type { SpringFlora } from '../springFlora'
import { attachLobe, bladeMatrix, lobeProfile } from './lobeContact'
import type { LobeSite } from './lobeSites'
import { rainCatcher, ripplePad, type LobeKind } from './lobes'

export function lobeGrove(scene: T.Scene, sites: LobeSite[], size: number, material: T.Material, springs?: SpringFlora) {
  const meshes: T.InstancedMesh[] = []
  function batch(name: string, geometry: T.BufferGeometry, capacity: number) {
    const mesh = new T.InstancedMesh(geometry, material, capacity)
    mesh.name = name
    mesh.instanceMatrix.setUsage(T.StreamDrawUsage)
    mesh.receiveShadow = true
    mesh.frustumCulled = false
    mesh.visible = false
    mesh.count = 0
    scene.add(mesh)
    meshes.push(mesh)
    return mesh
  }
  function group(kind: LobeKind, grow: typeof rainCatcher) {
    const members = sites.filter(p => p.kind === kind)
    if (!members.length) return []
    const variants = [...new Set(members.map(p => p.variant ?? 0))]
    const shared: T.InstancedMesh[] = []
    const shapes = new Map<number, ReturnType<typeof lobeProfile>>()
    function shape(pitch = 0) {
      let profile = shapes.get(pitch)
      if (!profile) {
        profile = lobeProfile(shared[0].geometry, pitch)
        shapes.set(pitch, profile)
      }
      return profile
    }
    return variants.flatMap(variant => {
      const plants = members.filter(p => (p.variant ?? 0) === variant)
      const tiers = ([0, 1, 2] as const).map(level => {
        const { trunk, blade, forks } = grow(level, variant)
        const name = 'Mire ' + kind + ' ' + level
        const n = members.length * forks.length
        // Only the branches differ. All trees share one draw of cups per
        // level, with the same short stretch of vein lit on selected cups.
        if (!shared[level]) {
          const lamp = Float32Array.from({ length: n }, (_, j) => {
            const i = j % forks.length
            return i % 3 === 0 ? .32 + (i * .71 % .4) : -1
          })
          blade.setAttribute('veinCentre', new T.InstancedBufferAttribute(lamp, 1))
          shared[level] = batch(name + ' lobes', blade, n)
        } else blade.dispose()
        trunk.setAttribute('veinCentre', new T.InstancedBufferAttribute(new Float32Array(plants.length), 1))
        const cups = shared[level]
        return {
          cost: (trunk.index!.count + cups.geometry.index!.count * forks.length) / 3,
          base: batch(name + ' base', trunk, plants.length), cups, forks,
        }
      })
      return plants.map(p => ({
        p, tiers, x: p.x, z: p.z, d: 0, level: -1,
        leaves: tiers[0].forks.map(fork => attachLobe(p, fork, shape(fork.pitch), springs)),
      }))
    })
  }
  const items = [...group('ripple', ripplePad), ...group('catcher', rainCatcher)]
  const visible: typeof items = []
  const m = new T.Matrix4(), warm = batch('Mire rain cups warm-up', meshes[0].geometry, 1)
  const pos = new T.Vector3()
  return {
    items,
    precompile(camera: T.Camera) {
      camera.getWorldDirection(pos).multiplyScalar(4).add(camera.position)
      warm.setMatrixAt(0, m.makeScale(.001, .001, .001).setPosition(pos))
      warm.instanceMatrix.needsUpdate = true
      warm.count = 1
      return warm
    },
    update(eye: Vec3Like, hero: number, mid: number, far: number, budget: number) {
      visible.length = 0
      for (const mesh of meshes) if (mesh !== warm) mesh.count = 0
      for (const item of items) {
        const { p } = item
        item.x = nearestImage(p.x, eye.x, size)
        item.z = nearestImage(p.z, eye.z, size)
        item.d = (item.x - eye.x) ** 2 + (item.z - eye.z) ** 2 + (p.y - eye.y) ** 2
        if (item.d <= far * far) visible.push(item)
        else item.level = -1
      }
      visible.sort((a, b) => a.d - b.d)
      let used = 0
      // Keep space for every outline before spending on close leaves.
      let reserved = 0
      for (const item of visible) reserved += item.tiers[2].cost
      for (const item of visible) {
        const { p, x, z, d, tiers } = item
        reserved -= tiers[2].cost
        const nearLimit = hero * (item.level === 0 ? 1.07 : 1)
        const midLimit = mid * (item.level === 1 ? 1.07 : 1)
        let level = d < nearLimit ** 2 ? 0 : d < midLimit ** 2 ? 1 : 2
        while (level < 2 && used + reserved + tiers[level].cost > budget) level++
        item.level = level
        const { base, cups, cost } = tiers[level]
        used += cost
        base.setMatrixAt(base.count++, composeTiltedMatrix(m, x, p.y, z, p.yaw, p.scale, p.scale, p.scale))
        for (const leaf of item.leaves) cups.setMatrixAt(cups.count++, bladeMatrix(m, leaf, x, p.y, z))
      }
      for (const mesh of meshes) {
        if (mesh === warm) continue
        mesh.visible = mesh.count > 0
        if (mesh.visible) mesh.instanceMatrix.needsUpdate = true
      }
      return used
    },
    dispose() {
      for (const mesh of meshes) {
        mesh.removeFromParent()
        mesh.dispose()
        if (mesh !== warm) mesh.geometry.dispose()
      }
      material.dispose()
    },
  }
}
