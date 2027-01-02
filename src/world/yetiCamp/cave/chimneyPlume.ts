/** The draft carries smoke and embers from the hearth through the natural vent in one draw. */
import * as THREE from 'three/webgpu'
import {
  Fn, If, attribute, cameraWorldMatrix, cos, float, mix, modelWorldMatrixInverse,
  positionGeometry, positionLocal, sin, smoothstep, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl'
import { fastNoise3 } from '../../../core/shaderF16'
import { keepsake } from '../../creatures/keepsakes'
import { applyFireBlend } from '../../../vehicles/effects/sprites'
import { applyCurve } from '../../curve'
import { rng } from '../../terrain/noise'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'

const KIND_SHAFT_SMOKE = 0
const KIND_RIDGE_PLUME = 1
const KIND_EMBER = 2
const KIND_DAYLIGHT = 3

export interface ChimneyPlumeHandle {
  mesh: THREE.Mesh
  update(seconds: number, night: number, inside?: boolean, fade?: number): void
  dispose(): void
}

/** The smoke itself, for a flue of any height. A family made again after a brush stroke keeps it (keepsakes.ts). */
function plumePaint() {
  const material = new THREE.MeshBasicNodeMaterial({
    name: 'Yeti chimney convection smoke',
    side: THREE.DoubleSide,
    forceSinglePass: true,
  })
  applyFireBlend(material)
  applyCurve(material)

  const clock = uniform(0)
  const nightU = uniform(0)
  const fadeU = uniform(1)
  const shaftH = uniform(10), shafts = uniform(11)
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
      const wobble = float(1).sub(age).mul(.6)
      at.addAssign(vec3(sin(swirl).mul(wobble), lift, cos(swirl.mul(0.85)).mul(wobble)))
      // Stretch along the flue in world space. Looking straight up
      // foreshortens the column instead of enlarging it over the sky.
      const stretch = shaftH.div(shafts).mul(1.26).min(lift.add(.8))
      at.y.addAssign(v.mul(2).sub(1).mul(stretch))
      radius.assign(size.mul(age.mul(1.35).add(.78)))
    }).ElseIf(kind.lessThan(1.5), () => {
      // Tall exterior ridge smoke plume rising +26 m above the snowy ridge and curling downwind.
      const lift = age.mul(31)
      const driftX = age.mul(age).mul(11).add(sin(swirl.mul(0.7)).mul(age).mul(.9))
      const driftZ = age.mul(age).mul(4.2).add(cos(swirl.mul(0.6)).mul(age).mul(.72))
      at.addAssign(vec3(driftX, lift, driftZ))
      radius.assign(size.mul(age.mul(3.9).add(2.2)))
    }).ElseIf(kind.lessThan(2.5), () => {
      // Spiraling warm glowing embers rising through the rock chimney draft to the open sky!
      const lift = age.mul(shaftH.add(5.0))
      const spiralR = float(0.45).add(age.mul(0.75))
      at.addAssign(vec3(sin(swirl.mul(2.1)).mul(spiralR), lift, cos(swirl.mul(1.9)).mul(spiralR)))
      radius.assign(size.mul(0.055).add(0.032))
    }).Else(() => {
      radius.assign(size)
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
    If(kind.greaterThan(2.5), () => {
      const beam = radial.mul(float(1).sub(nightU)).mul(.042)
      rgba.assign(vec4(vec3(.64, .85, 1).mul(beam), beam.mul(.15)))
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
      const density = isRidge.select(mix(float(.35), float(.19), nightU), float(.135))
      const alpha = radial.mul(wisp.mul(.72).add(.28)).mul(life).mul(density)
      const daySmoke = vec3(.79, .82, .86)
      const nightSmoke = vec3(0.24, 0.22, 0.28)
      const warmUnder = vec3(0.95, 0.48, 0.18).mul(float(1).sub(smoothstep(0.0, 0.48, age))).mul(isRidge.select(float(.47), float(.65)))
      const col = mix(daySmoke, nightSmoke, nightU).add(warmUnder)
      rgba.assign(vec4(col.mul(alpha), alpha))
    })
    return rgba
  })().toVar()

  material.colorNode = out.xyz.mul(fadeU)
  material.opacityNode = out.w.mul(fadeU)
  return { material, clock, nightU, fadeU, shaftH, shafts, dispose() { material.dispose() } }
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
    // A shared rise speed keeps adjacent wisps together over a full day.
    addQuad(Math.cos(a) * r, 1.4, Math.sin(a) * r, KIND_SHAFT_SMOKE,
      (i + rand() * .18) / shaftCount, .8 + rand() * .25 + rand() * .1, .12)
  }

  // 2. Exterior curling Glacial ridge smoke plume rising +26 m above the natural rock vent!
  const ridgeCount = mobile ? 22 : 32
  for (let i = 0; i < ridgeCount; i++) {
    const a = i * 2.399 + rand() * 0.5
    const r = rand() * .6
    addQuad(Math.cos(a) * r, shaftHeight + .5, Math.sin(a) * r, KIND_RIDGE_PLUME, i / ridgeCount, .9 + rand() * .26, .094)
  }

  // 3. Drifting warm embers spiraling straight up the rock convection chimney shaft!
  const emberCount = mobile ? 14 : 24
  for (let i = 0; i < emberCount; i++) {
    const a = i * 2.399 + rand() * 0.8
    const r = 0.18 + rand() * Math.min(1.3, chimneyRadius * 0.38)
    addQuad(Math.cos(a) * r, 1.2, Math.sin(a) * r, KIND_EMBER, rand(), 0.7 + rand() * 0.7, 0.16 + rand() * 0.09)
  }

  // Layer soft discs in the same batch to catch pale daylight between wisps.
  for (let i = 0; i < 12; i++) {
    const f = (i + .5) / 12
    addQuad(0, 2 + f * (shaftHeight - 3), 0, KIND_DAYLIGHT, f, chimneyRadius * (1.4 - f * .55), 0)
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

  const paint = keepsake('chimney smoke', plumePaint), { material, clock, nightU, fadeU, shaftH, shafts } = paint
  shaftH.value = Math.max(10, shaftHeight)
  shafts.value = shaftCount

  const mesh = new THREE.Mesh(geo, material)
  mesh.name = 'Yeti chimney convection plume'
  mesh.frustumCulled = true
  registerAcrossWater(mesh, 'above')

  return {
    mesh,
    update(seconds: number, night: number, inside = true, fade = 1) {
      geo.setDrawRange(inside ? 0 : shaftCount * 6, inside ? indices.length : ridgeCount * 6)
      clock.value = seconds % 4096
      nightU.value = night
      fadeU.value = THREE.MathUtils.clamp(fade, 0, 1)
    },
    dispose() {
      unregisterAcrossWater(mesh)
      mesh.removeFromParent()
      geo.dispose()
      paint.dispose()
    },
  }
}
