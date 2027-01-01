/** The draft carries smoke and embers from the hearth through the natural vent in one draw. */
import { softenParticle } from '../../../fx/softDepth'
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
  update(seconds: number, night: number, inside?: boolean): void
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
  const shaftH = uniform(10), shafts = uniform(11)
  const data = attribute('plume', 'vec4')
  const kind = data.x, phase = data.y, size = data.z, speed = data.w
  const age = clock.mul(speed).add(phase).fract().toVarying()
  const swirl = clock.mul(1.25).add(phase.mul(6.28318)).toVarying()
  const u = uv().x, v = uv().y
  const view = modelWorldMatrixInverse.mul(cameraWorldMatrix)
  const rise = age.mul(age.mul(-7).add(38))
  const bend = age.mul(age)
  const draft = vec3(bend.mul(15), rise, bend.mul(-10))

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
      // The hot core rises fastest at the lip. As it cools, the wind
      // stretches it out. Neighbouring parcels turn together in the draft.
      const turn = phase.mul(12.56637).add(age.mul(5))
      const roll = age.mul(3.4).add(.16)
      const driftZ = cos(turn).mul(roll).add(sin(turn.mul(2)).mul(age))
      at.addAssign(draft.add(vec3(sin(turn).mul(roll), 0, driftZ)))
      radius.assign(size.mul(age.mul(5.6).add(1.85)))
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
    }).ElseIf(kind.greaterThan(.5), () => {
      // Carry the turbulent field up with the smoke. Warp the finer folds
      // with the same eddies that break up the silhouette.
      const p = positionLocal.sub(draft).sub(vec3(0, shaftH, 0))
        .mul(.39).add(vec3(phase.mul(3), age.mul(2), phase.mul(5)))
      const curl = fastNoise3(p)
      const fold = fastNoise3(p.mul(3.6).add(curl.mul(1.35)))
      const billow = curl.mul(.66).add(fold.mul(.34))
      const edge = smoothstep(.02, .98, r2.add(billow.mul(.55).mul(r2.oneMinus().clamp())))
      const veil = smoothstep(-.24, .39, billow).mul(.93).add(.07)
      const life = smoothstep(0, .055, age).mul(smoothstep(.38, 1, age).oneMinus())
      const alpha = edge.oneMinus().mul(veil).mul(life).mul(mix(.42, .31, nightU))
      const body = mix(vec3(.73, .77, .81), vec3(.15, .17, .22), nightU)
      const ember = smoothstep(0, .39, age).oneMinus().mul(nightU.mul(.45).add(.16))
      const rim = edge.mul(.38).add(fold.mul(.14)).max(0)
      const col = body.add(vec3(1, .45, .16).mul(ember)).add(vec3(.52, .71, 1).mul(rim))
      rgba.assign(vec4(col.mul(alpha), alpha))
    }).Else(() => {
      const n1 = fastNoise3(positionLocal.mul(0.72).sub(vec3(0, clock.mul(0.52), phase.mul(11))))
      const n2 = fastNoise3(positionLocal.mul(1.65).add(vec3(phase.mul(7), clock.mul(0.35), 0)))
      const wisp = smoothstep(-0.18, 0.56, n1.mul(0.72).add(n2.mul(0.28)))
      const life = smoothstep(0.0, 0.16, age).mul(float(1).sub(smoothstep(0.54, 1.0, age)))
      const alpha = radial.mul(wisp.mul(.72).add(.28)).mul(life).mul(.135)
      const daySmoke = vec3(.79, .82, .86)
      const nightSmoke = vec3(0.24, 0.22, 0.28)
      const warmUnder = vec3(0.95, 0.48, 0.18).mul(float(1).sub(smoothstep(0.0, 0.48, age))).mul(.65)
      const col = mix(daySmoke, nightSmoke, nightU).add(warmUnder)
      rgba.assign(vec4(col.mul(alpha), alpha))
    })
    return rgba
  })().toVar()

  material.colorNode = out.xyz
  material.opacityNode = out.w
  softenParticle(material, .45)
  return { material, clock, nightU, shaftH, shafts, dispose() { material.dispose() } }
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

  // A slower, wider mantle peels off the core. Stratify each layer to
  // avoid gaps. Both complete whole cycles over the 4096 second clock.
  const ridgeCount = mobile ? 22 : 32
  const mantleCount = Math.floor(ridgeCount / 3)
  const coreCount = ridgeCount - mantleCount
  for (let i = 0; i < ridgeCount; i++) {
    const mantle = i >= coreCount
    const phase = mantle ? (i - coreCount + .5) / mantleCount : i / coreCount
    const a = i * 2.399 + rand() * 0.5
    const r = rand() * (mantle ? .85 : .38)
    addQuad(Math.cos(a) * r, shaftHeight - .85, Math.sin(a) * r, KIND_RIDGE_PLUME,
      phase, (mantle ? 1.06 : .74) + rand() * .24, (mantle ? 208 : 272) / 4096)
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

  const paint = keepsake('chimney smoke', plumePaint), { material, clock, nightU, shaftH, shafts } = paint
  shaftH.value = Math.max(10, shaftHeight)
  shafts.value = shaftCount

  const mesh = new THREE.Mesh(geo, material)
  mesh.name = 'Yeti chimney convection plume'
  mesh.frustumCulled = true
  registerAcrossWater(mesh, 'above')

  return {
    mesh,
    update(seconds: number, night: number, inside = true) {
      geo.setDrawRange(inside ? 0 : shaftCount * 6, inside ? indices.length : ridgeCount * 6)
      clock.value = seconds % 4096
      nightU.value = night
    },
    dispose() {
      unregisterAcrossWater(mesh)
      mesh.removeFromParent()
      geo.dispose()
      paint.dispose()
    },
  }
}
