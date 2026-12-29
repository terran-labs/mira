import * as THREE from 'three/webgpu'
import {
  Fn, attribute, float, mix, positionWorld, sin, vec3,
} from 'three/tsl'
import { resolvedQualityProfile } from '../../../core/quality'
import { caveSurfaceMinimumAt } from '../../sky/terminatorNodes'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { applyCurve } from '../../curve'
import { freezeMatrix } from '../../staticMatrix'
import { stoneLook } from '../BenthicReef'
import { useAdaptiveRoughEnvironment } from '../vegBlend'
import { addCaveHeadlight } from './caveHeadlight'
import { buildFindGeometry, type CaveFind, type FindGeometryData } from './findGeometry'

export * from './findGeometry'

/** Calcite laminae catch the headlights. The only fill is the host rock's night floor. */
export function createCaveFindMaterial(): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.55, metalness: 0 })
  mat.name = 'cave-finds'
  mat.userData.ownNightMinimum = true
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'underwater'
  useAdaptiveRoughEnvironment(mat, 0.9)
  const col = attribute('color', 'vec3')
  const a = attribute('findAttr', 'vec4')
  const p = positionWorld
  const grain = stoneLook(p, { scale: 2.8, relief: 0.54, bedding: 0, silt: 0 })
  const ripple = sin(p.x.mul(9).add(p.z.mul(5))).add(sin(p.z.mul(14).sub(p.x.mul(3))))
  const layers = sin(p.y.mul(25).add(ripple).add(a.w)).mul(0.5).add(0.5)
  const wet = a.z.mul(layers.mul(0.28).add(0.72))
  mat.colorNode = skipInNormalsPrePass(col.mul(grain.gain).mul(layers.mul(0.12).add(0.93)).add(grain.anchor), vec3(0.5))
  mat.normalNode = grain.normal()
  mat.roughnessNode = skipInNormalsPrePass(mix(float(0.83), float(0.21), wet), float(1))
  // Preserve the wall's ambient gradient across the pale ribs and dark roots.
  const reflected = col.mul(layers.mul(1.3).add(3.3)).add(0.64)
    .mul(grain.gain.sub(1).mul(1.65).add(1).clamp(0.5, 1.55))
  mat.emissiveNode = skipInNormalsPrePass(Fn(() => {
    // Where the lamps are no lights in the scene, as on phones: the beam that lights the rock round it (#1513).
    const lamp = vec3(0).toVar()
    addCaveHeadlight(lamp, positionWorld)
    return caveSurfaceMinimumAt(positionWorld).mul(reflected).add(lamp)
  })(), vec3(0))
  applyCurve(mat)
  return mat
}

function meshOf(g: FindGeometryData, material: THREE.Material, name: string): THREE.Mesh {
  const geo = new THREE.BufferGeometry()
  geo.name = name
  geo.setAttribute('position', new THREE.BufferAttribute(g.positions, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(g.normals, 3))
  geo.setAttribute('color', new THREE.BufferAttribute(g.colors, 3))
  geo.setAttribute('findAttr', new THREE.BufferAttribute(g.attrs, 4))
  geo.setIndex(new THREE.BufferAttribute(g.indices, 1))
  geo.computeBoundingSphere()
  geo.computeBoundingBox()
  const mesh = new THREE.Mesh(geo, material)
  mesh.name = name
  mesh.castShadow = false
  mesh.receiveShadow = resolvedQualityProfile() !== 'mobile'
  mesh.updateMatrix()
  freezeMatrix(mesh)
  return mesh
}

/**
 * A cave's finds in the world, at one discrete level of detail chosen by the quality profile: LOD0
 * on desktop profiles, LOD1 on the mobile profile. The finds are built only with the cave's near
 * detail, so a level by distance from the cave's centre would draw the lighter one to a driver
 * standing beside a find in a large chamber (#724 frames: a geode with no points).
 */
export class CaveFindsObject extends THREE.Group {
  readonly levelMeshes: THREE.Mesh[] = []
  readonly triangles: number
  readonly level: 0 | 1
  constructor(finds: readonly CaveFind[], material: THREE.Material, wx: number, wz: number, visible: boolean) {
    super()
    this.name = 'cave-finds'
    this.level = resolvedQualityProfile() === 'mobile' ? 1 : 0
    const g = buildFindGeometry(finds, this.level)
    const mesh = meshOf(g, material, `cave-finds-lod${this.level}`)
    this.add(mesh)
    this.levelMeshes.push(mesh)
    this.triangles = g.triangles
    this.visible = visible
    this.position.set(wx, 0, wz)
    this.updateMatrix()
    this.updateMatrixWorld(true)
  }
  dispose(): void {
    for (const m of this.levelMeshes) m.geometry.dispose()
  }
}
