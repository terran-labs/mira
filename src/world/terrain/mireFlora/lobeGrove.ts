import * as T from 'three/webgpu'
import { nearestImage } from '../../../../shared/wrap'
import { LodRing } from '../../lod/lodRing'
import { lodLevelMesh, placeLod, uploadLod, type LodLevelMesh } from '../../lod/lodInstances'
import { lodEdge, type LodField } from '../../lod/lodTransitions'
import { composeTiltedMatrix } from '../astraFloraPhysics'
import type { Vec3Like } from '../sampler'
import type { SpringFlora } from '../springFlora'
import { attachLobe, bladeMatrix, lobeProfile } from './lobeContact'
import type { LobeSite } from './lobeSites'
import { rainCatcher, ripplePad, type Fork, type LobeKind } from './lobes'

const TIERS = [0, 1, 2] as const
/** How far a cup may swing out of the plant's resting outline, as a share of its size. */
const SWING = 1.15
/**
 * How high the ground's colour climbs a Rain Catcher, in climbs of the shared foot (0.25 m each): 1.25 m, about
 * the lowest third of the trunk below its boughs. A Ripple Pad is squat and near its ground in colour, and takes the usual one.
 */
const CATCHER_CLIMBS = 5

/** Everything the plant covers at rest, wood and cups together. */
function outline(trunk: T.BufferGeometry, blade: T.BufferGeometry, forks: readonly Fork[]) {
  const box = new T.Box3().setFromBufferAttribute(trunk.getAttribute('position') as T.BufferAttribute)
  const cup = new T.Box3().setFromBufferAttribute(blade.getAttribute('position') as T.BufferAttribute)
  const seat = new T.Matrix4(), turn = new T.Euler()
  for (const { x, y, z, yaw, pitch = 0, size } of forks) {
    seat.makeRotationFromEuler(turn.set(pitch, yaw, 0, 'YXZ')).scale(new T.Vector3(size, size, size)).setPosition(x, y, z)
    box.union(cup.clone().applyMatrix4(seat))
  }
  return box.getBoundingSphere(new T.Sphere())
}

/** Meshes stay with the grove's skin. Only the sites and their spring contacts
 * change when a stroke buries a root or undo brings it back. */
export function lobeBeds(sites: readonly LobeSite[], material: T.Material, masked: boolean, edgeMaterial?: () => T.Material) {
  const ring = new LodRing()
  const meshes: LodLevelMesh[] = []
  function batch(name: string, geometry: T.BufferGeometry, capacity: number) {
    const level = lodLevelMesh(geometry, material, capacity, name, { tinted: false, masked: masked && !edgeMaterial })
    if (edgeMaterial) ring.add(level, edgeMaterial, masked)
    meshes.push(level)
    return level
  }
  function group(kind: LobeKind, grow: typeof rainCatcher) {
    const members = sites.filter(p => p.kind === kind)
    if (!members.length) return []
    const variants = [...new Set(members.map(p => p.variant ?? 0))]
    const cups: LodLevelMesh[] = []
    const shapes = new Map<number, ReturnType<typeof lobeProfile>>()
    function shape(pitch = 0) {
      let profile = shapes.get(pitch)
      if (!profile) {
        profile = lobeProfile(cups[0].mesh.geometry, pitch)
        shapes.set(pitch, profile)
      }
      return profile
    }
    return variants.map(variant => {
      const plants = members.filter(p => (p.variant ?? 0) === variant)
      let forks: readonly Fork[] = [], bounds = new T.Sphere()
      const base = TIERS.map(level => {
        const grown = grow(level, variant), { trunk, blade } = grown
        const name = 'Mire ' + kind + ' ' + level
        if (level === 0) {
          forks = grown.forks
          bounds = outline(trunk, blade, forks)
        }
        // Only the branches differ. All trees share one draw of cups per
        // level, with the same short stretch of vein lit on selected cups.
        // A plant's cups are always placed together, so a slot keeps its fork.
        const n = members.length * forks.length
        if (!cups[level]) {
          const lamp = Float32Array.from({ length: n }, (_, j) => {
            const i = j % forks.length
            return i % 3 === 0 ? .32 + (i * .71 % .4) : -1
          })
          blade.setAttribute('veinCentre', new T.InstancedBufferAttribute(lamp, 1))
          cups[level] = batch(name + ' lobes', blade, n)
        } else blade.dispose()
        // Wood carries no vein, but one material asks both meshes for the number. A trunk's says over how many
        // climbs its foot gives the ground's colour way: the same on all, for a slot holds a different plant from frame to frame.
        const climbs = new Float32Array(plants.length).fill(kind === 'catcher' ? CATCHER_CLIMBS : 0)
        trunk.setAttribute('veinCentre', new T.InstancedBufferAttribute(climbs, 1))
        return batch(name + ' base', trunk, plants.length)
      })
      return { kind, variant, base, cups, bounds, forks, shape }
    })
  }
  const groups = [...group('ripple', ripplePad), ...group('catcher', rainCatcher)]
  const warm = new T.InstancedMesh(meshes[0].mesh.geometry, material, 1)
  warm.name = 'Mire rain cups warm-up'
  warm.visible = warm.frustumCulled = false
  warm.receiveShadow = true
  warm.instanceMatrix.setUsage(T.StreamDrawUsage)
  return {
    ring, meshes, groups, warm,
    free() {
      ring.clear()
      warm.removeFromParent()
      warm.dispose()
      for (const { mesh } of meshes) {
        mesh.removeFromParent()
        mesh.dispose()
        mesh.geometry.dispose()
      }
    },
  }
}

/** The trunk and all its cups use one level, chosen by the size of a leaf. */
export function lobeGrove(scene: T.Scene, sites: readonly LobeSite[], size: number, material: T.Material,
  { field, masked, edgeMaterial, beds }: {
    field: LodField; masked: boolean; edgeMaterial?: () => T.Material; beds?: ReturnType<typeof lobeBeds>
  }, springs?: SpringFlora) {
  const own = beds ?? lobeBeds(sites, material, masked, edgeMaterial)
  const { ring, meshes, groups, warm } = own
  for (const { mesh } of meshes) scene.add(mesh)
  scene.add(warm)
  const items = groups.flatMap(({ kind, variant, base, cups, bounds, forks, shape }) =>
    sites.filter(p => p.kind === kind && (p.variant ?? 0) === variant).map(p => ({
      p, base, cups, bounds, size: p.scale, x: p.x, z: p.z, d: 0,
      leaves: forks.map(fork => attachLobe(p, fork, shape(fork.pitch), springs)),
    }))).map((item, index) => ({ ...item, index }))
  const visible: typeof items = []
  const m = new T.Matrix4(), sphere = new T.Sphere()
  const pos = new T.Vector3()
  return {
    items,
    /** Each plant's level and hand-over, in the order of `items`. */
    field,
    precompile(camera: T.Camera) {
      camera.getWorldDirection(pos).multiplyScalar(4).add(camera.position)
      warm.setMatrixAt(0, m.makeScale(.001, .001, .001).setPosition(pos))
      warm.instanceMatrix.needsUpdate = true
      return warm
    },
    /** `far` is where the plants end, `zoom` the view's `lodViewFactor`. */
    update(dt: number, eye: Vec3Like, far: number, zoom = 1, frustum?: T.Frustum) {
      ring.start(scene)
      ring.reset()
      visible.length = 0
      for (const { mesh } of meshes) mesh.count = 0
      for (const item of items) {
        const { p } = item
        item.x = nearestImage(p.x, eye.x, size)
        item.z = nearestImage(p.z, eye.z, size)
        item.d = (item.x - eye.x) ** 2 + (item.z - eye.z) ** 2 + (p.y - eye.y) ** 2
        if (item.d < far * far) visible.push(item)
      }
      // Nearest first, so near cups hide far ones. Order only: no level depends on it.
      visible.sort((a, b) => a.d - b.d)
      const reaches = field.kind.reaches()
      field.begin()
      for (const item of visible) {
        const { p, x, z, index } = item, distance = Math.sqrt(item.d)
        composeTiltedMatrix(m, x, p.y, z, p.yaw, p.scale, p.scale, p.scale)
        sphere.copy(item.bounds).applyMatrix4(m).radius *= SWING
        if (frustum && !frustum.intersectsSphere(sphere)) continue
        field.step(index, distance * zoom / item.size, dt, reaches)
        const left = lodEdge(distance, far, index)
        placeLod(item.base, field, index, m, null, left)
        for (const leaf of item.leaves) placeLod(item.cups, field, index, bladeMatrix(m, leaf, x, p.y, z), null, left)
      }
      for (const level of meshes) uploadLod(level)
      ring.upload()
    },
    dispose() {
      if (!beds) return own.free()
      ring.hide()
      warm.removeFromParent()
      for (const { mesh } of meshes) {
        mesh.visible = false
        mesh.count = 0
        mesh.removeFromParent()
      }
    },
  }
}
