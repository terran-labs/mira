/**
 * Procedural swirling portal aperture + toroidal Fresnel rim mesh (#37).
 *
 * Design invariants:
 *  - 0 extra render passes, 0 extra sampled textures (#772), 0 DynamicDrawUsage, 0 binary assets.
 *  - 1 draw call per portal (2 per active A/B pair), 0 draw calls when no portals exist.
 *  - Unified scene fog/air enabled (`fog: true`, #743/#771).
 *  - Zero unnamed nested TSL loops (#775); pause-freeze safe (`uTime` advances only when dt > 0, #796).
 */
import * as THREE from 'three/webgpu'
import {
  abs, atan, attribute, cameraPosition, cos, dot, exp, float, max, mix, normalWorld, normalize,
  positionWorld, pow, sin, smoothstep, uniform, uv, vec3,
} from 'three/tsl'
import { PORTAL_RADIUS } from './portalMath'

type N = any

/** Amber (Portal A) and Cyan (Portal B) rim colours in linear sRGB. */
export const PORTAL_COLOR_A = new THREE.Color('#ff8c24')
export const PORTAL_COLOR_B = new THREE.Color('#1cd6ff')

/**
 * Build one merged static BufferGeometry containing:
 *  - the circular vortex disc (r = 0..PORTAL_RADIUS, attribute `aRing = 0`, uv in [-1..1]x[-1..1])
 *  - the 3D beveled toroidal Fresnel rim around the circumference (attribute `aRing = 1`)
 * so each active portal renders in a single draw call (2 draw calls per active pair).
 */
export function buildPortalGeometry(radius = PORTAL_RADIUS): THREE.BufferGeometry {
  const segs = 48
  const tubeSegs = 12
  const tubeR = 0.28
  const rimR = radius + tubeR * 0.45

  // Disc vertices: 1 centre + segs perimeter vertices.
  const discVerts = 1 + segs
  const discIndices = segs * 3
  // Torus vertices: (segs + 1) * (tubeSegs + 1).
  const torusVerts = (segs + 1) * (tubeSegs + 1)
  const torusIndices = segs * tubeSegs * 6

  const totalVerts = discVerts + torusVerts
  const positions = new Float32Array(totalVerts * 3)
  const normals = new Float32Array(totalVerts * 3)
  const uvs = new Float32Array(totalVerts * 2)
  const rings = new Float32Array(totalVerts)
  const indices = new Uint16Array(discIndices + torusIndices)

  // 1. Disc centre (index 0)
  positions[0] = 0; positions[1] = 0; positions[2] = 0
  normals[0] = 0; normals[1] = 0; normals[2] = 1
  uvs[0] = 0; uvs[1] = 0
  rings[0] = 0

  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2
    const c = Math.cos(a), s = Math.sin(a)
    const vi = 1 + i
    positions[vi * 3] = c * radius
    positions[vi * 3 + 1] = s * radius
    positions[vi * 3 + 2] = 0
    normals[vi * 3] = 0
    normals[vi * 3 + 1] = 0
    normals[vi * 3 + 2] = 1
    uvs[vi * 2] = c
    uvs[vi * 2 + 1] = s
    rings[vi] = 0

    const next = 1 + ((i + 1) % segs)
    indices[i * 3] = 0
    indices[i * 3 + 1] = vi
    indices[i * 3 + 2] = next
  }

  // 2. Toroidal rim around the disc edge
  const vBase = discVerts
  let ii = discIndices
  for (let i = 0; i <= segs; i++) {
    const u = (i / segs) * Math.PI * 2
    const cu = Math.cos(u), su = Math.sin(u)
    for (let j = 0; j <= tubeSegs; j++) {
      const v = (j / tubeSegs) * Math.PI * 2
      const cv = Math.cos(v), sv = Math.sin(v)
      const vi = vBase + i * (tubeSegs + 1) + j
      const rr = rimR + tubeR * cv
      positions[vi * 3] = rr * cu
      positions[vi * 3 + 1] = rr * su
      positions[vi * 3 + 2] = tubeR * sv * 1.15
      normals[vi * 3] = cu * cv
      normals[vi * 3 + 1] = su * cv
      normals[vi * 3 + 2] = sv
      // Pack torus angle (u) and tube angle (v) into UV for swirling plasma rim bands.
      uvs[vi * 2] = i / segs
      uvs[vi * 2 + 1] = j / tubeSegs
      rings[vi] = 1
    }
  }
  for (let i = 0; i < segs; i++) {
    for (let j = 0; j < tubeSegs; j++) {
      const a = vBase + i * (tubeSegs + 1) + j
      const b = vBase + (i + 1) * (tubeSegs + 1) + j
      const c = vBase + (i + 1) * (tubeSegs + 1) + (j + 1)
      const d = vBase + i * (tubeSegs + 1) + (j + 1)
      indices[ii++] = a; indices[ii++] = b; indices[ii++] = d
      indices[ii++] = b; indices[ii++] = c; indices[ii++] = d
    }
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geo.setAttribute('aRing', new THREE.BufferAttribute(rings, 1))
  geo.setIndex(new THREE.BufferAttribute(indices, 1))
  geo.computeBoundingSphere()
  return geo
}

export interface PortalMaterialRig {
  readonly material: THREE.MeshBasicNodeMaterial
  readonly uTime: { value: number }
  readonly uColor: { value: THREE.Color }
  readonly uDestTint: { value: THREE.Color }
  readonly uLinked: { value: number }
}

/**
 * Create a procedural TSL swirling portal material with zero sampled textures and zero nested loops.
 * Each slot (or active portal) binds its own uniforms while sharing the same compiled program cache.
 */
export function createPortalMaterial(slot: 0 | 1, uTime: N): PortalMaterialRig {
  const uColor = uniform((slot === 0 ? PORTAL_COLOR_A : PORTAL_COLOR_B).clone())
  const uDestTint = uniform(new THREE.Color(0.28, 0.56, 0.88))
  const uLinked = uniform(0.0)

  const aRing: N = attribute('aRing', 'float')
  const pUv: N = uv()
  const viewDir: N = normalize(cameraPosition.sub(positionWorld))
  const nDotV: N = abs(dot(normalize(normalWorld), viewDir)).clamp(0, 1)
  const fresnel: N = pow(float(1).sub(nDotV), float(2.1))

  // Polar vortex coordinates for the disc interior (uv in [-1..1]^2).
  const rSq: N = pUv.x.mul(pUv.x).add(pUv.y.mul(pUv.y))
  const r: N = rSq.max(1e-5).sqrt()
  const theta: N = atan(pUv.y, pUv.x)

  // Multi-arm logarithmic energy swirl driven by pause-safe uTime.
  const twist1: N = theta.mul(3.0).add(r.mul(7.5)).sub(uTime.mul(2.8))
  const twist2: N = theta.mul(-5.0).add(r.mul(11.0)).add(uTime.mul(2.1))
  const swirl1: N = sin(twist1).mul(0.5).add(0.5)
  const swirl2: N = cos(twist2).mul(0.5).add(0.5)
  const vortex: N = swirl1.mul(0.62).add(swirl2.mul(0.38))

  // Radial profiles: luminous core + destination-tinted mid-aperture + bright glowing rim corona.
  const edgeMask: N = float(1).sub(smoothstep(0.92, 1.0, r))
  const corona: N = smoothstep(0.58, 0.96, r)
  const coreGlow: N = exp(rSq.mul(-4.2))
  const activeMix: N = mix(float(0.35), float(1.0), uLinked)

  const deepCore: N = mix(uColor.mul(0.28), uDestTint.mul(1.15), uLinked)
  const midSwirl: N = mix(deepCore, uColor.mul(1.65), vortex.mul(0.52).add(corona.mul(0.65)))
  const discColor: N = midSwirl
    .add(vec3(1.0, 0.98, 0.95).mul(coreGlow.mul(0.45).mul(activeMix)))
    .add(uColor.mul(corona.mul(1.35)))
    .mul(activeMix.mul(0.55).add(0.45))

  const discAlpha: N = edgeMask.mul(mix(float(0.42), float(0.86), uLinked).add(corona.mul(0.18))).clamp(0, 0.96)

  // Toroidal Fresnel rim with traveling plasma filaments along u = pUv.x.
  const rimWave: N = sin(pUv.x.mul(Math.PI * 12).sub(uTime.mul(4.5)).add(pUv.y.mul(Math.PI * 4))).mul(0.5).add(0.5)
  const rimColor: N = uColor.mul(float(1.5).add(fresnel.mul(2.2)).add(rimWave.mul(0.85)))
    .add(vec3(1.0, 0.98, 0.94).mul(fresnel.mul(0.9).mul(rimWave.mul(0.5).add(0.5))))
  const rimAlpha: N = float(0.82).add(fresnel.mul(0.18))

  const isRim: N = smoothstep(0.4, 0.6, aRing)
  const finalRgb: N = mix(discColor, rimColor, isRim)
  const finalAlpha: N = mix(discAlpha, rimAlpha, isRim)

  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    fog: true,
  })
  material.colorNode = finalRgb
  material.opacityNode = finalAlpha
  material.name = slot === 0 ? 'portal-vortex-a' : 'portal-vortex-b'

  return { material, uTime, uColor, uDestTint, uLinked }
}
