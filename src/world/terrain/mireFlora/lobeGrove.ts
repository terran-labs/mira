import * as T from 'three/webgpu'
import { nearestImage } from '../../../../shared/wrap'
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

/**
 * The Ripple Pads and Rain Catchers. A plant is one trunk and several cups, each in a mesh of its
 * own, and `field` holds one level for the whole plant, so the two change shape together.
 *
 * A plant's size for its level is its own scale: what shows in a change of shape is a leaf, and
 * a leaf of either kind is about 4 m at its widest, close to the crown (4.2 m) the reaches are stated for.
 * Measured by the whole tree, a Rain Catcher kept its near shape to 100 m and never reached its far one.
 */
export function lobeGrove(scene: T.Scene, sites: LobeSite[], size: number, material: T.Material,
  { field, masked }: { field: LodField; masked: boolean }, springs?: SpringFlora) {
  const meshes: LodLevelMesh[] = []
  // `seat` is one instance's own three numbers. On a trunk they are the ground under it, y = x X + y Z + z.
  // On a cup the first is where along its midrib a stretch of vein is lit at night.
  const trunks: (LodLevelMesh & { seat: T.InstancedBufferAttribute })[] = []
  function batch(name: string, geometry: T.BufferGeometry, capacity: number) {
    const level = lodLevelMesh(geometry, material, capacity, name, { tinted: false, masked })
    scene.add(level.mesh)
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
    return variants.flatMap(variant => {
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
          const lamp = new Float32Array(3 * n)
          for (let j = 0; j < n; j++) {
            const i = j % forks.length
            lamp[3 * j] = i % 3 === 0 ? .32 + (i * .71 % .4) : -1
          }
          blade.setAttribute('seat', new T.InstancedBufferAttribute(lamp, 3))
          cups[level] = batch(name + ' lobes', blade, n)
        } else blade.dispose()
        const seat = new T.InstancedBufferAttribute(new Float32Array(3 * plants.length), 3)
        seat.setUsage(T.StreamDrawUsage)
        trunk.setAttribute('seat', seat)
        const wood = { ...batch(name + ' base', trunk, plants.length), seat }
        trunks.push(wood)
        return wood
      })
      return plants.map(p => ({
        p, base, cups, bounds, size: p.scale, x: p.x, z: p.z, d: 0,
        leaves: forks.map(fork => attachLobe(p, fork, shape(fork.pitch), springs)),
      }))
    })
  }
  const items = [...group('ripple', ripplePad), ...group('catcher', rainCatcher)].map((item, index) => ({ ...item, index }))
  const visible: typeof items = []
  const m = new T.Matrix4(), foot = new T.Matrix4(), sphere = new T.Sphere()
  const warm = new T.InstancedMesh(meshes[0].mesh.geometry, material, 1)
  warm.name = 'Mire rain cups warm-up'
  warm.visible = warm.frustumCulled = false
  warm.receiveShadow = true
  warm.instanceMatrix.setUsage(T.StreamDrawUsage)
  scene.add(warm)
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
        // The last stretch before the end of the reach draws the whole plant into its foot.
        const left = lodEdge(distance, far)
        foot.makeScale(left, left, left).setPosition(x * (1 - left), p.y * (1 - left), z * (1 - left))
        // Whichever level the trunk goes to, it takes that mesh's next slot. Leave its ground there.
        const { y, dx, dz } = p.bed ?? { y: p.y, dx: 0, dz: 0 }
        for (const { mesh, seat } of item.base) seat.setXYZ(mesh.count, dx, dz, y - dx * x - dz * z)
        placeLod(item.base, field, index, m.premultiply(foot), null)
        for (const leaf of item.leaves) placeLod(item.cups, field, index, bladeMatrix(m, leaf, x, p.y, z).premultiply(foot), null)
      }
      for (const level of meshes) uploadLod(level)
      for (const { mesh, seat } of trunks) seat.needsUpdate = mesh.visible
    },
    dispose() {
      warm.removeFromParent()
      warm.dispose()
      for (const { mesh } of meshes) {
        mesh.removeFromParent()
        mesh.dispose()
        mesh.geometry.dispose()
      }
      material.dispose()
    },
  }
}
