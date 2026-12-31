import * as T from 'three/webgpu'
import { attribute, mix, normalViewGeometry, positionGeometry, positionViewDirection, sin, uniform, uv, vec3 } from 'three/tsl'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { markStaticCurveTree } from '../curve'
import { retire } from '../../core/retire'
import { court, gem, manta, orbit, sentinels, spire } from './shapes'
import type { Flight } from './flight'

/** Build the TSL graph only after a lunar site has been found. */
export function sculpture(ground: (x: number, z: number) => number) {
  const root = new T.Group()
  root.name = 'moon-alien-base'
  root.userData.rigidCurveRoot = true
  const clock = uniform(0)
  const carapace = new T.MeshStandardNodeMaterial({ metalness: .68, roughness: .26 })
  const ink = attribute('ink', 'vec4')
  const facing = normalViewGeometry.dot(positionViewDirection).abs().clamp()
  const rim = facing.oneMinus().pow(2)
  const phase = positionGeometry.y.mul(.44).add(positionGeometry.x.mul(.17))
  const shift = sin(facing.mul(9).add(phase.mul(.43))).mul(.5).add(.5)
  const opal = mix(vec3(.24, .08, .63), vec3(.03, .67, .68), shift)
  const pulse = sin(clock.mul(1.6).add(phase)).mul(.19).add(.96)
  carapace.colorNode = ink.rgb.add(opal.mul(rim).mul(.36))
  carapace.emissiveNode = ink.rgb.mul(ink.w.mul(pulse).add(.11))
    .add(opal.mul(rim.mul(.92).add(.047)))

  const meshes: T.Mesh[] = []
  function add(g: T.BufferGeometry, name: string, parent = root, material: T.Material = carapace) {
    const m = new T.Mesh(g, material)
    m.name = 'alien-' + name
    m.receiveShadow = !material.transparent
    parent.add(m)
    meshes.push(m)
    if (material.transparent) registerAcrossWater(m, 'above')
    return m
  }
  const { solid, inlay, feet } = court(ground)
  add(solid, 'court').castShadow = true
  add(inlay, 'inlay')
  const sentry = sentinels(ground)
  const pylons = add(sentry.geometry, 'sentinels')
  const pool = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, color: 0x775dff })
  pool.opacityNode = uv().sub(.5).length().mul(2).oneMinus().clamp().pow(2).mul(.68)
  const discs = new T.PlaneGeometry(7, 7, 10, 10).rotateX(-Math.PI / 2)
  const reflections = new T.InstancedMesh(discs, pool, sentry.pools.length)
  reflections.name = 'alien-reflections'
  sentry.pools.forEach(({ x, y, z }, i) => {
    const plane = new T.Matrix4().makeTranslation(x, y + .06, z)
    plane.elements[1] = (ground(x + 2, z) - ground(x - 2, z)) / 4
    plane.elements[9] = (ground(x, z + 2) - ground(x, z - 2)) / 4
    reflections.setMatrixAt(i, plane)
  })
  registerAcrossWater(reflections, 'above')
  meshes.push(reflections)
  root.add(reflections)

  const core = add(spire(), 'opal')
  const rings = [add(orbit(11.8, true), 'latitude'), add(orbit(15.6, false), 'longitude')]
  const mother = add(manta(), 'manta')
  mother.castShadow = true
  const scout = new T.Group()
  root.add(scout)
  const pearl = add(gem(1.35), 'scout-pearl', scout)
  const gyros = [add(orbit(3.1, false), 'gyro-inner', scout), add(orbit(3.85, true), 'gyro-outer', scout)]
  const down = new T.Vector3(0, -1, 0), axis = new T.Vector3()
  const beams = [mother, scout].map((craft, i) => {
    const m = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: T.DoubleSide })
    m.forceSinglePass = true
    const strength = uniform(0)
    const fringe = sin(uv().y.mul(44).add(clock.mul(4))).abs().pow(2)
    m.colorNode = mix(vec3(.15, .34, 1), vec3(.27, 1.8, 1.5), uv().y)
    m.opacityNode = strength.mul(fringe.mul(.32).add(.68)).mul(uv().y.mul(.6).add(.4))
    const cone = add(new T.CylinderGeometry(i ? .16 : .41, 1, 1, 48, 1, true), 'scan', root, m)
    return { craft, cone, strength }
  })
  markStaticCurveTree(root)

  function animate(f: Flight, player: T.Vector3) {
    const t = clock.value = f.time
    core.position.y = 31 + .48 * Math.sin(t * .67)
    core.rotation.y = t * .34
    pearl.rotation.y = -t
    pylons.position.y = .28 * Math.sin(t)
    rings.forEach((m, i) => {
      const sign = i ? -1 : 1
      m.position.copy(core.position)
      m.rotation.set(.46 + .86 * i, sign * t * .17, .46 * sign, 'YXZ')
      gyros[i].rotation.set(1.12, sign * t * 1.1, sign * .91, 'YXZ')
    })
    beams.forEach(({ craft, cone, strength }, i) => {
      const focus = i === f.responding ? f.strength : 0
      const pos = f.craft[i]
      craft.position.copy(pos)
      const dx = player.x - pos.x, dz = player.z - pos.z
      craft.rotation.set(.06 * Math.sin(.4 * t) + focus * Math.atan2(dz, 18) * .42,
        .16 * Math.sin(.29 * t), .11 * Math.cos(.38 * t) - focus * Math.atan2(dx, 18) * .42)
      cone.visible = !i || focus > 0
      strength.value = (i ? 0 : .1) + focus * .32
      cone.position.set(0, i ? -.95 : -1.7, i ? 0 : -2).applyQuaternion(craft.quaternion).add(pos)
      axis.copy(player).sub(cone.position)
      axis.x += Math.sin(3 * t) * 2.3
      axis.y -= 1
      axis.multiplyScalar(focus).addScaledVector(down, (1 - focus) * (pos.y - ground(pos.x, pos.z)))
      cone.position.addScaledVector(axis, .5)
      cone.scale.set(4, axis.length(), 4)
      cone.quaternion.setFromUnitVectors(down, axis.normalize())
    })
  }

  function dispose() {
    root.removeFromParent()
    for (const m of meshes) {
      if (m.material !== carapace) {
        unregisterAcrossWater(m)
        const material = m.material as T.Material
        material.dispose()
      }
      m.geometry.dispose()
    }
    carapace.dispose()
    retire(root)
  }
  return { root, meshes, animate, dispose, solid, feet }
}
