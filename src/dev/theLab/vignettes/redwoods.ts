/** Alpine's redwood grove (#1044) under weathered granite (#1033): old trunks, a fallen giant, and ferns to the knee. */
import * as THREE from 'three/webgpu'
import { float } from 'three/tsl'
import '../../../world/terrain/conifers/rawGeometry'
import { coniferAtlas } from '../../../world/terrain/conifers/coniferAtlas'
import { coniferMaterial } from '../../../world/terrain/conifers/coniferMaterial'
import { fernSurface, largeFern } from '../../../world/terrain/redwoods/largeFern'
import { redwoodLog } from '../../../world/terrain/redwoods/redwoodLog'
import { redwoodStump } from '../../../world/terrain/redwoods/redwoodStump'
import { redwoodTree } from '../../../world/terrain/redwoods/redwoodTree'
import { LEAF_TINT, useSubsurfaceLighting } from '../../../world/terrain/surfaceLook'
import type { VignetteSet } from './set'

const { smoothstep } = THREE.MathUtils
const ground = (x: number, z: number) => .35 * Math.sin(x * .13 + 1) * Math.cos(z * .11) + .09 * Math.sin(x * .55) * Math.sin(z * .47)
  + smoothstep(-z, 120, 470) * (165 + 60 * Math.sin(x * .0125 + 1.4) + 32 * Math.sin(x * .034 + 1) + 13 * Math.sin(x * .09 + z * .05))

/** Form, seed, x, z: a gap down the middle lets the granite through. */
const trees = [
  ['giant', 18, -9.4, -7], ['old', 5, 10.6, -10], ['giant', 21, -17, -25], ['old', 9, 19, -27], ['young', 3, -5.6, -30],
  ['old', 12, 11, -41], ['giant', 27, -26, -47], ['young', 7, 30, -46], ['old', 15, -12.5, -58], ['young', 11, 24, -66], ['old', 2, -38, -30], ['old', 4, 38, -26],
] as const

export default {
  planet: 'alpine',
  sun: { bearing: 118, height: 38 },
  eye: [1.9, 1.95, 13.5], look: [-.2, 6.6, -14], fov: 56,
  ground, fine: 26, exposure: 1.2, shadow: 44,
  furnish({ mobile, add, free }) {
    const atlas = coniferAtlas(), bark = coniferMaterial(atlas)
    const place = (geometry: THREE.BufferGeometry, material: THREE.Material, x: number, z: number, yaw: number, size = 1, sink = .1) => {
      const mesh = new THREE.Mesh(geometry, material)
      mesh.position.set(x, ground(x, z) - sink, z)
      mesh.rotation.y = yaw
      mesh.scale.setScalar(size)
      mesh.castShadow = mesh.receiveShadow = true
      add(mesh, () => geometry.dispose())
    }
    for (const [form, seed, x, z] of trees) place(redwoodTree(form, seed, z > -20 && !mobile ? 'hero' : 'mid'), bark, x, z, seed)
    place(redwoodLog(44, mobile ? 'mid' : 'hero'), bark, 5.6, -3.4, .42, .8, .35)
    place(redwoodStump(8, 'near'), bark, -4.2, -13.5, 1)
    const leaf = new THREE.MeshStandardNodeMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 1 })
    const { coverage, color } = fernSurface(float(3))
    leaf.colorNode = color
    leaf.opacityNode = coverage
    leaf.maskShadowNode = coverage.greaterThan(.5)
    leaf.alphaTest = .5
    leaf.alphaToCoverage = true
    useSubsurfaceLighting(leaf, float(1), LEAF_TINT, false)
    // A path stays open down the middle of the grove.
    const plants = new Map<string, THREE.BufferGeometry>()
    const fern = (seed: number, level: 'near' | 'mid') => {
      const key = `${seed} ${level}`, plant = plants.get(key) ?? largeFern(seed, level)
      plants.set(key, plant)
      return plant
    }
    for (let i = 0; i < 46; i++) {
      const side = i % 2 ? 1 : -1, along = 8.6 - i * .72
      const x = side * (1.9 + (i * 1.618) % 1 * 5.4 + Math.max(0, -along) * .07), z = along + Math.sin(i * 2.7)
      place(fern(100 + i % 7, i < 14 ? 'near' : 'mid'), leaf, x, z, i * 2.4, .78 + (i * .37) % .4, .04)
    }
    free(() => { bark.dispose(); leaf.dispose(); atlas.dispose() })
  },
} satisfies VignetteSet
