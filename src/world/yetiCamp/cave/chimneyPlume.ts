/**
 * Natural rock convection chimney updraft smoke & rising embers (#1272).
 *
 * One lightweight procedural draw call (zero textures, zero extra fragment samplers, zero lights):
 *  - Inside the cavern: warm golden embers & soft smoke wisps spiral naturally up the convective
 *    draft straight through the jagged rock ceiling shaft toward the sky and aurora.
 *  - Outside on the snowy Glacial ridge above the cave: a cozy warm amber glow veil hovers inside
 *    the rocky vent throat while curling hearth smoke rises +14..28 m into the cold Glacial sky,
 *    serving as a natural living landmark visible from afar and from `?planet=ice&meet=yeti`.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, attribute, cameraWorldMatrix, cos, float, mix, modelWorldMatrixInverse,
  positionGeometry, positionLocal, sin, smoothstep, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl'
import { fastNoise3 } from '../../../core/shaderF16'
import { applyFireBlend } from '../../../vehicles/effects/sprites'
import { applyCurve } from '../../curve'
import { rng } from '../../terrain/noise'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'

const KIND_SHAFT_SMOKE = 0
const KIND_RIDGE_PLUME = 1
const KIND_EMBER = 2
const KIND_THROAT_GLOW = 3

export interface ChimneyPlumeHandle {
  mesh: THREE.Mesh
  update(seconds: number, night: number): void
  dispose(): void
}

export function createChimneyPlume(
  seed: number,
  shaftHeight: number,
  chimneyRadius: number,
  mobile: boolean,
): ChimneyPlumeHandle {
  const xyz: number[] = []
  const st: number[] = []
  const traits: number[] = []
  const indices: number[] = []

  const addQuad = (
    x: number, y: number, z: number,
    kind: number, phase: number, size: number, speed: number,
  ) => {
    const start = xyz.length / 3
    for (const v of [0, 1]) {
      for (const u of [-1, 1]) {
        xyz.push(x, y, z)
        st.push(u, v)
        traits.push(kind, phase, size, speed)
      }
    }
    indices.push(start, start + 1, start + 2, start + 2, start + 1, start + 3)
  }

  const rand = rng(seed ^ 0x1272c)

  // 1. Interior convective draft smoke rising from hearth up through the natural rock shaft.
  const shaftCount = mobile ? 7 : 11
  for (let i = 0; i < shaftCount; i++) {
    const a = i * 2.399 + rand() * 0.4
    const r = 0.25 + rand() * Math.min(1.1, chimneyRadius * 0.35)
    addQuad(Math.cos(a) * r, 1.4, Math.sin(a) * r, KIND_SHAFT_SMOKE, i / shaftCount + rand() * 0.08, 0.78 + rand() * 0.45, 0.14 + rand() * 0.05)
  }

  // 2. Exterior curling Glacial ridge smoke plume rising +26 m above the natural rock vent!
  const ridgeCount = mobile ? 9 : 14
  for (let i = 0; i < ridgeCount; i++) {
    const a = i * 2.399 + rand() * 0.5
    const r = chimneyRadius * (.4 + rand() * .34)
    addQuad(Math.cos(a) * r, shaftHeight - 1.2, Math.sin(a) * r, KIND_RIDGE_PLUME, i / ridgeCount + rand() * 0.06, 0.85 + rand() * 0.55, 0.11 + rand() * 0.04)
  }

  // 3. Drifting warm embers spiraling straight up the rock convection chimney shaft!
  const emberCount = mobile ? 14 : 24
  for (let i = 0; i < emberCount; i++) {
    const a = i * 2.399 + rand() * 0.8
    const r = 0.18 + rand() * Math.min(1.3, chimneyRadius * 0.38)
    addQuad(Math.cos(a) * r, 1.2, Math.sin(a) * r, KIND_EMBER, rand(), 0.7 + rand() * 0.7, 0.16 + rand() * 0.09)
  }

  // 4. Warm convective amber hearth glow hovering softly inside the exterior rocky vent throat.
  const glowCount = mobile ? 3 : 5
  for (let i = 0; i < glowCount; i++) {
    const a = (i * Math.PI * 2) / glowCount
    addQuad(Math.cos(a) * chimneyRadius * .92, shaftHeight - 1.4 + i * .3, Math.sin(a) * chimneyRadius * .92, KIND_THROAT_GLOW, i / glowCount, 0.9 + rand() * 0.25, 0.65 + rand() * 0.2)
  }

  // Layer soft discs in the same batch to catch pale daylight between wisps.
  for (let i = 0; i < 12; i++) {
    const f = (i + .5) / 12
    addQuad(0, 2 + f * (shaftHeight - 3), 0, 4, f, chimneyRadius * (1.4 - f * .55), 0)
  }
  const geo = new THREE.BufferGeometry()
  geo.name = 'Yeti chimney convection plume'
  geo.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(st, 2))
  geo.setAttribute('plume', new THREE.Float32BufferAttribute(traits, 4))
  geo.setIndex(indices)
  // Encompass the entire interior shaft + tall exterior ridge smoke column for frustum culling.
  const totalTop = shaftHeight + 42
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, totalTop * 0.5, 0), totalTop * 0.65 + 10)

  const material = new THREE.MeshBasicNodeMaterial({
    name: 'Yeti chimney convection smoke',
    side: THREE.DoubleSide,
    forceSinglePass: true,
  })
  applyFireBlend(material)
  applyCurve(material)

  const clock = uniform(0)
  const nightU = uniform(0)
  const shaftH = uniform(Math.max(10, shaftHeight))
  const ventR = uniform(Math.max(2.0, chimneyRadius))
  const data = attribute('plume', 'vec4')
  const kind = data.x, phase = data.y, size = data.z, speed = data.w
  const age = clock.mul(speed).add(phase).fract().toVarying()
  const swirl = clock.mul(1.25).add(phase.mul(6.28318)).toVarying()
  const u = uv().x, v = uv().y
  const view = modelWorldMatrixInverse.mul(cameraWorldMatrix)

  material.positionNode = Fn(() => {
    const at = positionGeometry.toVar()
    const radius = float(1).toVar()
    If(kind.lessThan(0.5), () => {
      // Interior convective shaft smoke rising smoothly straight up the rocky flue.
      const lift = age.mul(shaftH.sub(1.0))
      const wobble = float(1).sub(age).mul(.95)
      at.addAssign(vec3(sin(swirl).mul(wobble), lift, cos(swirl.mul(0.85)).mul(wobble)))
      radius.assign(size.mul(age.mul(0.92).add(0.42)))
    }).ElseIf(kind.lessThan(1.5), () => {
      // Tall exterior ridge smoke plume rising +26 m above the snowy ridge and curling downwind.
      const lift = age.mul(36.0)
      const driftX = age.mul(age).mul(9.5).add(sin(swirl.mul(0.7)).mul(age).mul(1.8))
      const driftZ = age.mul(age).mul(4.2).add(cos(swirl.mul(0.6)).mul(age).mul(1.6))
      at.addAssign(vec3(driftX, lift, driftZ))
      radius.assign(size.mul(age.mul(4.3).add(1.3)))
    }).ElseIf(kind.lessThan(2.5), () => {
      // Spiraling warm glowing embers rising through the rock chimney draft to the open sky!
      const lift = age.mul(shaftH.add(5.0))
      const spiralR = float(0.45).add(age.mul(0.75))
      at.addAssign(vec3(sin(swirl.mul(2.1)).mul(spiralR), lift, cos(swirl.mul(1.9)).mul(spiralR)))
      radius.assign(size.mul(0.055).add(0.032))
    }).Else(() => {
      // Soft convective firelight mist inside the rocky exterior chimney mouth.
      const bob = sin(swirl).mul(0.35)
      at.addAssign(vec3(0, bob, 0))
      radius.assign(kind.greaterThan(3.5).select(size, ventR.mul(size).mul(.48)))
    })
    const bill = view.mul(vec4(u, v.mul(2).sub(1), 0, 0)).xyz.mul(radius)
    at.addAssign(bill)
    return at
  })()

  const out = Fn(() => {
    const rgba = vec4(0).toVar()
    const q = vec2(u, v.mul(2).sub(1))
    const r2 = q.dot(q)
    const radialLin = float(1).sub(smoothstep(0.0, 0.94, r2))
    const radial = radialLin.mul(radialLin)
    If(kind.greaterThan(3.5), () => {
      const beam = radial.mul(float(1).sub(nightU)).mul(.042)
      rgba.assign(vec4(vec3(.64, .85, 1).mul(beam), beam.mul(.15)))
    }).ElseIf(kind.greaterThan(2.5), () => {
      // Warm amber glow breathing gently out of the rocky chimney mouth (stronger at dusk/night).
      const pulse = sin(swirl.mul(1.7)).mul(0.14).add(0.86)
      const boost = mix(float(.05), float(.12), nightU)
      const glow = radial.mul(pulse).mul(boost)
      rgba.assign(vec4(vec3(1.55, 0.62, 0.14).mul(glow), glow.mul(0.18)))
    }).ElseIf(kind.greaterThan(1.5), () => {
      // Bright glowing drifting ember flecks rising up the chimney draft.
      const fleck = float(1).sub(r2).clamp()
      const alive = smoothstep(0.0, 0.08, age).mul(float(1).sub(smoothstep(0.68, 1.0, age)))
      const twinkle = sin(swirl.mul(3.4)).mul(0.22).add(0.78)
      const rad = vec3(3.1, 1.25, 0.16).mul(fleck.mul(fleck)).mul(alive).mul(twinkle)
      rgba.assign(vec4(rad, 0))
    }).Else(() => {
      // Soft wispy billowing smoke (warm hearth-lit lower in the shaft, cool moonlit/daylit above the ridge).
      const isRidge = kind.greaterThan(0.5)
      const n1 = fastNoise3(positionLocal.mul(0.72).sub(vec3(0, clock.mul(0.52), phase.mul(11))))
      const n2 = fastNoise3(positionLocal.mul(1.65).add(vec3(phase.mul(7), clock.mul(0.35), 0)))
      const wisp = smoothstep(-0.18, 0.56, n1.mul(0.72).add(n2.mul(0.28)))
      const life = smoothstep(0.0, 0.16, age).mul(float(1).sub(smoothstep(0.54, 1.0, age)))
      const density = isRidge.select(float(0.43), float(0.12))
      const alpha = radial.mul(wisp).mul(life).mul(density)
      const daySmoke = vec3(0.51, 0.57, 0.62)
      const nightSmoke = vec3(0.24, 0.22, 0.28)
      const warmUnder = vec3(0.95, 0.48, 0.18).mul(float(1).sub(smoothstep(0.0, 0.48, age))).mul(isRidge.select(float(0.36), float(0.65)))
      const col = mix(daySmoke, nightSmoke, nightU).add(warmUnder)
      rgba.assign(vec4(col.mul(alpha), alpha))
    })
    return rgba
  })().toVar()

  material.colorNode = out.xyz
  material.opacityNode = out.w

  const mesh = new THREE.Mesh(geo, material)
  mesh.name = 'Yeti chimney convection plume'
  mesh.frustumCulled = true
  registerAcrossWater(mesh, 'above')

  return {
    mesh,
    update(seconds: number, night: number) {
      clock.value = seconds % 4096
      nightU.value = night
    },
    dispose() {
      unregisterAcrossWater(mesh)
      mesh.removeFromParent()
      geo.dispose()
      material.dispose()
    },
  }
}
