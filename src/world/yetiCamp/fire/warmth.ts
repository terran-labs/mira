import * as THREE from 'three/webgpu'
import { attribute, diffuseColor, float, materialEmissive, normalWorld, positionWorld, uniform, vec3 } from 'three/tsl'
import { lampsAsPainted } from '../../../vehicles/effects/lampDarkGround'
import { applyFireBlend } from '../../../vehicles/effects/sprites'
import { keepsake } from '../../creatures/keepsakes'
import { applyCurve } from '../../curve'
import type { WorldFaunaContext } from '../../creatures/worldFauna'
import { perlin, smoothstep } from '../../terrain/noise'
import { snowIndentFireRake } from '../../terrain/snowIndents'
import type { Ground } from './hearth'

const reach = 6

export type SnowSurface = NonNullable<WorldFaunaContext['drawnGround']> & {
  hearth: { x: number; y: number; z: number }
  approach: { x: number; z: number }
  cell: number
}

/** Firelight and occlusion use the same clipmap lattice and update only when the snow changes. */
export function snowGrid(ground: Ground, radius: number, surface?: SnowSurface, extraVertices = 0) {
  // Subdivide the finest clipmap cells on their own diagonal. A radial mesh
  // bridges crests even when every vertex lies exactly on the snow.
  const cell = surface?.cell ?? .5
  const pitch = cell / 2 ** Math.max(0, Math.round(Math.log2(cell / .5)))
  const count = 2 * (Math.ceil(radius / pitch) + 1)
  const g = new THREE.PlaneGeometry(count * pitch, count * pitch, count, count)
  g.rotateX(-Math.PI / 2)
  const vertices = (count + 1) ** 2
  if (extraVertices) {
    for (const key of ['position', 'normal', 'uv']) {
      const source = g.getAttribute(key)
      const array = new Float32Array((vertices + extraVertices) * source.itemSize)
      array.set(source.array)
      g.setAttribute(key, new THREE.BufferAttribute(array, source.itemSize))
    }
  }
  const p = g.getAttribute('position') as THREE.BufferAttribute
  const a = surface?.approach ?? { x: 0, z: 1 }
  const offset = (v: number) => (Math.round(v / pitch) - count / 2) * pitch - v
  const ox = offset(surface?.hearth.x ?? 0), oz = offset(surface?.hearth.z ?? 0)
  const dx = (i: number) => ox + (i % (count + 1)) * pitch
  const dz = (i: number) => oz + Math.floor(i / (count + 1)) * pitch
  for (let i = 0; i < vertices; i++) {
    // Rotate the world grid back into the camp's local coordinates.
    const x = dx(i) * a.z - dz(i) * a.x, z = dx(i) * a.x + dz(i) * a.z
    p.setXYZ(i, x, surface ? 0 : ground(x, z) + .003, z)
  }
  g.computeBoundingSphere()
  const patch = { spacing: 0, relief: 0, morph: 0 }
  function followSnow(x: number, z: number) {
    if (!surface) return
    if (!surface.patchAt(x, z, count * pitch / 2 + pitch, patch)) return
    // Keep the light below toes up close. Only the moving strip needs
    // extra clearance because its diagonals slide off the fixed lattice.
    const lift = .003 + .033 * patch.morph
    for (let i = 0; i < vertices; i++) {
      p.setY(i, surface.heightAt(x + dx(i), z + dz(i)) - surface.hearth.y + lift)
    }
    p.clearUpdateRanges()
    p.addUpdateRange(0, vertices * 3)
    p.needsUpdate = true
    g.computeBoundingSphere()
  }
  // Interpolate moving contacts on these same triangles without querying the terrain again.
  function height(dx: number, dz: number) {
    const u = THREE.MathUtils.clamp((dx - ox) / pitch, 0, count - .0001)
    const v = THREE.MathUtils.clamp((dz - oz) / pitch, 0, count - .0001)
    const x = Math.floor(u), z = Math.floor(v), fx = u - x, fz = v - z
    const i = z * (count + 1) + x
    const b = p.getY(i + 1), c = p.getY(i + count + 1)
    return fx + fz <= 1 ? p.getY(i) * (1 - fx - fz) + b * fx + c * fz
      : p.getY(i + count + 2) * (fx + fz - 1) + b * (1 - fz) + c * (1 - fx)
  }
  return { g, p, followSnow, height, vertices, pitch }
}

/** Broken lobes of light escape between the stones. */
export function snowPool(
  ground: Ground, seed: number, light: THREE.Node<'vec3'>, surface?: SnowSurface,
  fireSource?: THREE.Node<'vec3'>, worldSize = 0, place = 'camp',
) {
  const { g, followSnow } = snowGrid(ground, reach, surface)
  const p = g.getAttribute('position'), spill = []
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i)
    const r = Math.hypot(x, z), angle = Math.atan2(z, x)
    const gap = Math.sin(12 * angle + Math.sin(3 * angle) + seed % 9)
    const edge = 1 - smoothstep(2, reach, r)
    const scatter = .8 + .12 * gap + .18 * perlin(x, z, seed)
    const shade = (1 - smoothstep(.78, 1.57, r)) * .71
    spill.push(.36 * edge * scatter / (.84 + r * r), shade)
  }
  g.setAttribute('spill', new THREE.Float32BufferAttribute(spill, 2))
  // The lamp keeps its own light and source, so one of them says whose light this is.
  const m = keepsake(`${place} hearth on snow`, () => {
    const made = new THREE.MeshBasicNodeMaterial({ name: 'Hearth reflected in snow', polygonOffset: true, polygonOffsetFactor: -1 })
    applyFireBlend(made)
    applyCurve(made)
    const pool = attribute('spill', 'vec2')
    const rake = fireSource ? snowIndentFireRake(fireSource, worldSize) : null
    made.colorNode = rake ? light.mul(pool.x).mul(rake) : light.mul(pool.x)
    made.opacityNode = pool.y
    return made
  }, light)
  // A paired cave pool replaces the plane with a merged buffer geometry.
  const mesh = new THREE.Mesh<THREE.BufferGeometry, typeof m>(g, m)
  // Light the snow before blending the residents' soft contact shadows.
  mesh.renderOrder = -1
  return { mesh, followSnow }
}

/** The light itself, and every material lit by it: a copy each, made once for as long as the family keeps its things (keepsakes.ts). */
function newLamp(worldSize: number, secondX: number) {
  const source = uniform(new THREE.Vector3())
  const tint = uniform(new THREE.Vector3())
  const span = uniform(worldSize > 0 ? worldSize : 1)
  const delta = source.sub(positionWorld)
  const near = worldSize > 0 ? delta.xz.sub(delta.xz.div(span).round().mul(span)) : delta.xz
  // The indoor fires straddle the lane. Shade from the nearer one so
  // coats in the second circle use the same falloff and the same graph.
  const offset = uniform(new THREE.Vector3())
  const first = vec3(near.x, delta.y, near.y)
  const other = first.add(offset)
  const toLight = secondX ? other.dot(other).lessThan(first.dot(first)).select(other, first) : first
  const d2 = toLight.dot(toLight)
  const facing = normalWorld.dot(toLight).div(d2.max(.01).sqrt()).mul(.8).add(.2).clamp()
  const spills = new Map<number, THREE.Node<'vec3'>>()
  function spill(radius: number): THREE.Node<'vec3'> {
    let light = spills.get(radius)
    if (!light) {
      const fade = float(1).sub(d2.div(radius * radius)).clamp()
      const direct = facing.div(d2.add(.9))
      // In the hall the lanterns and pale snow fill the shadow side of
      // coats at the doors. Keep this bounce inside the same light radius.
      const amount = fade.mul(secondX ? direct.add(facing.mul(.035).add(.032)) : direct)
      spills.set(radius, light = diffuseColor.rgb.mul(tint).mul(amount))
    }
    return light
  }
  const copies = new Map<THREE.MeshStandardNodeMaterial, THREE.MeshStandardNodeMaterial>()
  return { source, offset, tint, spill, copies, dispose() { for (const copy of copies.values()) copy.dispose(); copies.clear() } }
}

/** Illuminate only the hearth and its chosen neighbours. No scene lights or shadow passes.
 * The fauna skin is already in world space, including the animal's copy at the map seam. `place`: whose fire it is, so the
 * camp's and the cave's keep a lamp each. */
export function fireLight(root: THREE.Group, worldSize: number, place = 'camp', secondX = 0) {
  const lamp = keepsake(`${place} hearth light`, () => newLamp(worldSize, secondX), `${worldSize}/${secondX}`), { source, tint, spill, copies } = lamp
  const warmth = spill(reach)

  // One private copy per material, including the copies on the off-screen warm-up meshes.
  // Keep the original outside this group untouched, even if another family borrows it.
  const restore = new Map<THREE.Mesh, () => void>()
  const heard = new Set<THREE.Material>(), gone = new WeakSet<THREE.Material>()
  const disposed = (event: { target: THREE.Material }) => { gone.add(event.target) }
  function warmed(m: THREE.Material, light: THREE.Node<'vec3'>) {
    if (!(m instanceof THREE.MeshStandardNodeMaterial) || m.transparent) return m
    if (!heard.has(m)) {
      heard.add(m)
      m.addEventListener('dispose', disposed)
    }
    let copy = copies.get(m)
    if (!copy) {
      copy = m.clone()
      // NodeMaterial.copy omits per-instance methods such as the coat's matte environment.
      copy.setupEnvironment = m.setupEnvironment
      copy.setupLightingModel = m.setupLightingModel
      // Cloning drops the headlight flag. Only the animals carry it, never the stones.
      if ('lampsAsPainted' in m && m.lampsAsPainted === true) lampsAsPainted(copy)
      applyCurve(copy)
      // Three hashes emissiveNode as part of the program key. Keep the existing
      // graph and avoid changing the cache key of the unlit original.
      const original = (m.emissiveNode ?? materialEmissive) as THREE.Node<'vec3'>
      copy.emissiveNode = vec3(original).add(light)
      copies.set(m, copy)
    }
    return copy
  }
  function warm(group: THREE.Object3D, radius = reach) {
    const light = spill(radius)
    group.traverse(mesh => {
      if (!(mesh instanceof THREE.Mesh) || restore.has(mesh) || mesh.parent === root) return
      const original = mesh.material as THREE.Material | THREE.Material[]
      const materials = Array.isArray(original) ? original : [original]
      const lit = materials.map(m => warmed(m, light))
      if (!lit.some((m, i) => m !== materials[i])) return
      const replacement = Array.isArray(original) ? lit : lit[0]
      mesh.material = replacement
      const forget = () => { restore.delete(mesh); mesh.removeEventListener('dispose', forget) }
      mesh.addEventListener('dispose', forget)
      restore.set(mesh, () => {
        if (mesh.material === replacement && !materials.some(m => gone.has(m))) mesh.material = original
        mesh.removeEventListener('dispose', forget)
      })
    })
  }

  return {
    root, warm, warmth, tint, source,
    update(height: number, strength: number, green: number, blue: number) {
      source.value.set(0, height, 0).applyMatrix4(root.matrixWorld)
      if (secondX) lamp.offset.value.set(secondX, height, 0).applyMatrix4(root.matrixWorld).sub(source.value)
      for (let obj: THREE.Object3D | null = root; obj; obj = obj.parent) {
        if (!obj.visible) { strength = 0; break }
      }
      tint.value.set(strength, green * strength, blue * strength)
    },
    dispose() {
      tint.value.setScalar(0)
      for (const undo of restore.values()) undo()
      restore.clear()
      for (const original of heard) original.removeEventListener('dispose', disposed)
      heard.clear()
      lamp.dispose()
    },
  }
}
