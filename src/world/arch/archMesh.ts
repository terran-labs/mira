/**
 * World arch (#993): the monolith as drawn objects.
 *
 * `buildArch` wraps a look from `archShapes.ts` in three meshes (near, middle and far, one shown
 * at a time), all on the one material from `archMaterial.ts`. One draw for the stone, its sign,
 * its plate and its floor plates together, plus its shadow draws. Nothing fills the opening: the
 * returned `aperture` says where the clear air is, for the part that draws the far world there.
 *
 * The group's origin is the centre of the opening and its axes are the arch's (right, up, n), so
 * `seat` puts it straight onto an `ArchSite` pose. Colliders and plates are returned in the same
 * frame; `monumentColliderDesc` (terrain/MonumentSystem.ts) turns a collider into a Rapier one.
 *
 * Built once, off screen: warm the material with the renderer's compile before the arch is shown
 * (all three meshes share one vertex layout, so one program serves them). After that the lit
 * glyph, the plates' pulse, the detail level and the world's weathering are uniforms and
 * visibility flags only.
 */
import * as THREE from 'three/webgpu'
import { markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import type { MonumentCollider } from '../terrain/monumentShapes'
import type { ArchLook, ArchStepPlate } from './contract'
import { type ArchMaterial, createArchMaterial } from './archMaterial'
import { archLight, archWeathering } from './params'
import { type ArchAperture, type ArchLodMesh, type ArchWorld, buildArchShape } from './archShapes'

export type { ArchAperture, ArchWorld }

/** Camera distances, metres, past which the middle and the far detail level are shown. */
export const ARCH_LOD_DISTANCES: readonly [number, number] = [170, 520]
/** A level is kept until the camera has crossed its boundary by this share, so it never flickers. */
const LOD_HYSTERESIS = 0.08
/** How long a floor plate's pulse lasts, seconds. */
const PULSE_SECONDS = 1.1

export interface BuiltArch {
  /** Add this to the scene. Origin at the centre of the opening; +z is the front. */
  readonly group: THREE.Group
  /**
   * The object the arch bends with the planet about (its `rigidCurveRoot`). Anything drawn in the
   * opening should be a child of it, or name it with `setCurveOwner` (curve.ts), so the far view
   * and the stone round it bend as one piece and never part along the hole's edge.
   */
  readonly curveOwner: THREE.Object3D
  /** LOD0 near, LOD1, LOD2. Exactly one is visible. */
  readonly lods: readonly [THREE.Mesh, THREE.Mesh, THREE.Mesh]
  readonly triangles: readonly [number, number, number]
  /** Legs, lintel, plinth, ramps and causeway, in the group's frame. None stands in the opening. */
  readonly colliders: readonly MonumentCollider[]
  readonly plates: readonly [ArchStepPlate, ArchStepPlate]
  readonly aperture: ArchAperture
  /** Top of the stone above the opening's centre, metres. */
  readonly top: number
  /** How many steps the footing stands on below its deck (`ArchShape.terraces`). */
  readonly terraces: number
  readonly material: ArchMaterial
  /** Put the arch at a site: the opening's centre and its yaw about +y (0 faces +z). */
  seat(x: number, y: number, z: number, yaw: number): void
  /** Show the detail level for a camera this far from the opening, metres. */
  selectLod(distance: number): void
  /**
   * Light glyph `index` of the sign. `blend` 0..1 carries the light across from the glyph lit
   * before; 1 (the default) lights it outright. Uniforms only.
   */
  setDestinationIndex(index: number, blend?: number): void
  /** One pulse of the floor plate that steps back (-1) or forward (1). */
  pulsePlate(dir: -1 | 1): void
  /** Each frame: the plates' pulses die away and the seams breathe. */
  update(dt: number): void
  dispose(): void
}

function geometryOf(lod: ArchLodMesh): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(lod.position, 3))
  geometry.setAttribute('normal', new THREE.BufferAttribute(lod.normal, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(lod.color, 3))
  geometry.setAttribute('surf', new THREE.BufferAttribute(lod.surf, 3))
  geometry.setAttribute('mark', new THREE.BufferAttribute(lod.mark, 1))
  geometry.setAttribute('bed', new THREE.BufferAttribute(lod.bed, 1))
  geometry.setIndex(new THREE.BufferAttribute(lod.index, 1))
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  return geometry
}

/**
 * Build a look of the arch for a world. `material` lets a caller that rebuilds the arch (a new
 * look, a new site) keep the program it already compiled.
 */
export function buildArch(look: ArchLook, world: ArchWorld, shared?: ArchMaterial): BuiltArch {
  const ownsMaterial = !shared
  const material = shared ?? createArchMaterial(world.look)
  material.setWorldLook(world.look)
  const shape = buildArchShape(look, world)
  // Where this look's rain runs off: a uniform, like everything else that differs between looks.
  material.uniforms.ledges.value.set(...shape.ledges)
  material.uniforms.wetSite.value = world.wet ? 1 : 0
  const group = new THREE.Group()
  group.name = 'world-arch'
  group.userData.rigidCurveRoot = true
  const lods = shape.lods.map((lod, level) => {
    const mesh = new THREE.Mesh(geometryOf(lod), material.material)
    mesh.name = `world-arch-lod${level}`
    // The far level is a few pixels tall: its shadow is not worth a draw in every cascade.
    mesh.castShadow = level < 2
    mesh.receiveShadow = true
    mesh.visible = level === 0
    group.add(mesh)
    return mesh
  }) as unknown as [THREE.Mesh, THREE.Mesh, THREE.Mesh]

  let level = 0
  let litBefore = 0, litNow = 0
  let clock = 0
  const pulse = [0, 0]
  const uniforms = material.uniforms

  const seat = (x: number, y: number, z: number, yaw: number): void => {
    group.position.set(x, y, z)
    group.rotation.set(0, yaw, 0)
    freezeMatrix(group)
    for (const mesh of lods) freezeMatrix(mesh)
    group.updateMatrixWorld(true)
    markStaticCurveTree(group)
  }

  const selectLod = (distance: number): void => {
    if (!Number.isFinite(distance)) return
    let next = level
    const [mid, far] = ARCH_LOD_DISTANCES
    const up = 1 + LOD_HYSTERESIS, down = 1 - LOD_HYSTERESIS
    if (level === 0 && distance > mid * up) next = distance > far * up ? 2 : 1
    else if (level === 1) next = distance < mid * down ? 0 : distance > far * up ? 2 : 1
    else if (level === 2 && distance < far * down) next = distance < mid * down ? 0 : 1
    if (next === level) return
    level = next
    lods.forEach((mesh, i) => { mesh.visible = i === level })
  }

  const setDestinationIndex = (index: number, blend = 1): void => {
    const i = Math.max(0, Math.min(shape.glyphCount - 1, Math.round(Number.isFinite(index) ? index : 0)))
    if (i !== litNow) { litBefore = litNow; litNow = i }
    uniforms.destination.value.set(litBefore, litNow, Math.max(0, Math.min(1, Number.isFinite(blend) ? blend : 1)))
  }

  const pulsePlate = (dir: -1 | 1): void => { pulse[dir < 0 ? 0 : 1] = 1 }

  const update = (dt: number): void => {
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0
    clock += step
    for (let i = 0; i < 2; i++) pulse[i] = Math.max(0, pulse[i] - step / PULSE_SECONDS)
    // Ease out: bright at once, then a long tail.
    uniforms.pulse.value.set(pulse[0] * pulse[0], pulse[1] * pulse[1])
    uniforms.weathering.value = archWeathering.value
    uniforms.glow.value.x = archLight.value * (Math.sin(clock * 0.7) * 0.1 + 0.9)
  }

  const dispose = (): void => {
    group.removeFromParent()
    for (const mesh of lods) mesh.geometry.dispose()
    if (ownsMaterial) material.material.dispose()
  }

  return {
    group, curveOwner: group, lods, triangles: shape.triangles, colliders: shape.colliders, plates: shape.plates,
    aperture: shape.aperture, top: shape.top, terraces: shape.terraces, material,
    seat, selectLod, setDestinationIndex, pulsePlate, update, dispose,
  }
}
