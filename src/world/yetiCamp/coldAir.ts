import { softenParticle } from '../../fx/softDepth'
import * as THREE from 'three/webgpu'
import {
  Fn, If, attribute, cameraPosition, cameraWorldMatrix, float, modelWorldMatrixInverse,
  positionGeometry, smoothstep, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl'
import { fireNoise } from '../../vehicles/effects/sprites'
import { hotExposureNode } from '../../vehicles/skins/hotExposure'
import { coldAirGain } from '../coldAir'
import type { CelebrationCycle } from '../creatures/celebrations'
import { keepsake } from '../creatures/keepsakes'
import { applyCurve } from '../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { FESTIVE_CAMP_LAYOUT } from './celebration'
import type { Ground } from './fire/hearth'

/** Four centres in camp space. Draw only the prefix whose buildings are present. */
/** The glow in the cold air. A family made again after a brush stroke keeps it (keepsakes.ts). */
function airPaint() {
  const material = new THREE.MeshBasicNodeMaterial({
    name: 'Cold air', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  })
  applyCurve(material)
  const strength = uniform(0), clock = uniform(0)
  const data = attribute('source', 'vec4')
  const radius = data.x, outward = data.zw
  const fire = outward.dot(outward).lessThan(.5)
  const eye = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz.sub(positionGeometry)
  const distance = eye.length().max(.001)
  const facing = eye.xz.dot(outward).div(distance)
  const visible = fire.select(float(1), smoothstep(.04, .56, facing))
    .mul(smoothstep(.55, 1.5, distance.div(radius)))
  const gain = visible.mul(strength).mul(hotExposureNode()).toVarying()
  const offset = modelWorldMatrixInverse.mul(cameraWorldMatrix).mul(vec4(uv().mul(radius), 0, 0)).xyz
  const above = data.y.add(offset.y).sub(offset.xz.dot(attribute('slope', 'vec2'))).toVarying()
  // A side view must not paint the rear wall through a doorway.
  const front = offset.xz.dot(outward).toVarying()
  material.positionNode = positionGeometry.add(offset.mul(visible.greaterThan(0).select(1, 0)))
  material.colorNode = vec3(1, .5, .19)
  material.opacityNode = Fn(() => {
    const d = uv().length().toVar()
    const light = float(0).toVar()
    If(d.lessThan(1).and(above.greaterThan(0)), () => {
      const feather = float(1).sub(smoothstep(.25, 1, d))
      If(fire, () => {
        const p = uv().mul(radius)
        const mist: THREE.Node<'float'> = fireNoise(vec2(p.x.mul(.75), p.y.mul(.93).sub(clock)))
        const metres = vec2(p.x, p.y.mul(p.y.greaterThan(0).select(.86, 1.25))).length()
        light.assign(mist.mul(.42).add(.79).mul(.04).div(metres.add(.42)))
      }).Else(() => {
        light.assign(float(.018).div(d.add(.12)).mul(smoothstep(-.22, .04, front)))
      })
      light.mulAssign(feather.mul(gain).mul(smoothstep(0, .45, above)))
    })
    return light
  })()
  softenParticle(material, .48)
  return { material, strength, clock, dispose() { material.dispose() } }
}

export function createCampAir(ground: Ground) {
  const positions: number[] = [], traits: number[] = [], slopes: number[] = [], coords: number[] = [], indices: number[] = []
  function source(x: number, z: number, height: number, radius: number, yaw?: number) {
    const start = positions.length / 3
    const y = ground(x, z) + height
    // Fade into the local snow plane without a depth texture, including on touch devices.
    const dx = ground(x + .5, z) - ground(x - .5, z)
    const dz = ground(x, z + .5) - ground(x, z - .5)
    for (const v of [-1, 1]) for (const u of [-1, 1]) {
      positions.push(x, y, z)
      coords.push(u, v)
      traits.push(radius, height, yaw === undefined ? 0 : Math.sin(yaw), yaw === undefined ? 0 : Math.cos(yaw))
      slopes.push(dx, dz)
    }
    indices.push(start, start + 1, start + 2, start + 2, start + 1, start + 3)
  }
  source(0, 0, .94, 3.65)
  const { leftTent, rightTent, presentHut } = FESTIVE_CAMP_LAYOUT
  for (const { x, z, doorYaw, radius, height } of [leftTent, rightTent]) {
    const reach = radius + .24
    source(x + reach * Math.sin(doorYaw), z + reach * Math.cos(doorYaw), height * .24, 1.45, doorYaw)
  }
  const { x, z, angle, halfD, height } = presentHut
  source(x + halfD * Math.sin(angle), z + halfD * Math.cos(angle), height * .43, 1.85, angle)

  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(coords, 2))
  g.setAttribute('source', new THREE.Float32BufferAttribute(traits, 4))
  g.setAttribute('slope', new THREE.Float32BufferAttribute(slopes, 2))
  g.setIndex(indices)
  g.computeBoundingSphere()
  g.boundingSphere!.radius += 4

  const paint = keepsake('cold air', airPaint), { material, strength, clock } = paint

  const mesh = new THREE.Mesh(g, material)
  mesh.name = 'Cold air at the hearth'
  mesh.renderOrder = 5
  registerAcrossWater(mesh, 'above')
  return {
    mesh,
    update(seconds: number, night: number, distance: number, cycle: CelebrationCycle | null) {
      strength.value = night * coldAirGain() * (1 - THREE.MathUtils.smoothstep(distance, 60, 95))
      mesh.visible = strength.value > 0
      if (!mesh.visible) return
      clock.value = (seconds % 4096) * .24
      g.setDrawRange(0, !cycle ? 6 : cycle.campProps.presents ? 24 : 18)
    },
    dispose() {
      unregisterAcrossWater(mesh)
      mesh.removeFromParent()
      g.dispose()
      paint.dispose()
    },
  }
}
