import * as T from 'three/webgpu'
import { attribute, mix, normalViewGeometry, positionGeometry, positionViewDirection, sin, uniform, uv, vec3 } from 'three/tsl'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { markStaticCurveTree } from '../curve'
import { retire } from '../../core/retire'
import { necklace, orbits } from './constellation'
import { bays } from './bays'
import { vessel } from './vessels'
import { court, gem, manta, orbit, spire } from './shapes'
import { LodField, lodViewFactor, registerLodKind } from '../lod/lodTransitions'
import { lodDitherKeep } from '../lod/lodFadeNode'
import { defineParam } from '../../../shared/params'
import type { Flight } from './flight'

const reach = defineParam({
  id: 'lod.lunarCourt', label: 'Alien court ornament distance, metres', group: 'Graphics', scope: 'client',
  default: 315, min: 120, max: 700, step: 5,
})
const kind = registerLodKind({
  id: 'moon.citadel', levels: ['court', 'harbour', 'skyline'], transition: 'dither', shadow: 'separate',
  reaches: () => [reach.value, reach.value * 2],
})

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
  const signals = bays.map(() => ({ beacon: uniform(0), reply: uniform(0) }))
  let emission = ink.w.max(0).mul(pulse)
  for (const [i, signal] of signals.entries()) {
    // The per-vertex channel is constant across each signalling facet.
    emission = emission.add(ink.w.equal(-1-i).select(signal.beacon.mul(8).add(.54), 0))
      .add(ink.w.equal(-4-i).select(signal.reply.mul(9).add(.75), 0))
  }
  carapace.emissiveNode = ink.rgb.mul(emission.add(.11))
    .add(opal.mul(rim.mul(.92).add(.047)))

  const field = new LodField(kind, 1)
  const distances = [0, 0]
  carapace.maskNode = lodDitherKeep(uniform(1).onObjectUpdate(({ object }) => object?.userData.lodFade ?? 1))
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
  const insets = add(inlay, 'inlay')
  const core = add(spire(), 'opal')
  core.scale.set(2.2, 2.58, 2.2)
  const rings = [add(orbit(18, true), 'latitude'), add(orbit(24, false), 'longitude')]
  const visitors = bays.map((_, i) => add(vessel(i), 'visitor-' + i))
  const mother = add(manta(), 'manta')
  mother.castShadow = true
  const scout = new T.Group()
  root.add(scout)
  const pearl = add(gem(1.35), 'scout-pearl', scout)
  const gyro = add(orbit(3.85, true), 'gyro', scout)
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
  const jewels = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false })
  // Analytic dispersion instead of sampling a second scene colour pass.
  const glint = sin(phase.add(facing.mul(11)).add(clock.mul(.86))).mul(.5).add(.5)
  const edge = facing.oneMinus().pow(3)
  jewels.colorNode = mix(ink.rgb, ink.brg, glint.mul(.48)).mul(ink.w.add(.65))
    .add(vec3(.48, .72, 1).mul(edge.mul(1.6).add(glint.pow(7).mul(.6))))
  const density = uniform(1).onObjectUpdate(({ object }) => object?.userData.lodFade ?? 1)
  jewels.opacityNode = ink.w.mul(.34).add(.24).add(edge.mul(.65)).clamp().mul(density)
  const arrays = orbits.map((o,i) => add(necklace(o), 'constellation-' + i, root, jewels))
  markStaticCurveTree(root)

  const fine = [insets, gyro, arrays[0]]
  const medium = [...rings, pearl, ...visitors, arrays[1], arrays[2]]
  // Keep the hull and manta as stable casters. Only ornament changes tier.
  function detail(dt: number, distance: number, fov: number, far: number) {
    field.begin()
    if (!root.visible) return
    distances[0] = reach.value * Math.min(1, far/1200)
    distances[1] = distances[0] * 2
    const level = field.step(0, Math.max(0, distance-72)*lodViewFactor(fov), dt, distances)
    const share = (last: number) => (level <= last ? field.mix[0] : 0) + (field.from[0] <= last ? 1-field.mix[0] : 0)
    for (const m of fine) m.visible = (m.userData.lodFade = share(0)) > 0
    for (const m of medium) m.visible = (m.userData.lodFade = share(1)) > 0
  }

  function animate(f: Flight, player: T.Vector3) {
    const t = clock.value = f.time
    core.position.y = 57 + .48 * Math.sin(t * .67)
    core.rotation.y = t * .34
    pearl.rotation.y = -t
    gyro.rotation.set(1.12, t * 1.1, .91, 'YXZ')
    rings.forEach((m, i) => {
      const sign = i ? -1 : 1
      m.position.copy(core.position)
      m.rotation.set(.46 + .86 * i, sign * t * .17, .46 * sign, 'YXZ')
    })
    arrays.forEach((m,i) => {
      const o = orbits[i]
      m.position.y = o.y + .56*o.size*Math.sin(t*.73+i*2)
      m.rotation.set(o.tilt, t*o.rate, .064*Math.sin(t*.32+i), 'ZXY')
      m.scale.setScalar(1+.032*Math.cos(t*.61+i))
    })
    visitors.forEach((ship, i) => {
      const v = f.visitors[i]
      signals[i].beacon.value = v.beacon
      signals[i].reply.value = v.reply
      ship.position.copy(v.position)
      ship.rotation.set(.1*v.reply, -bays[i].angle - Math.PI/2 + .48*v.lift, .15*v.lift, 'YXZ')
    })
    beams.forEach(({ craft, cone, strength }, i) => {
      const focus = i === f.responding ? f.strength : 0
      const pos = f.craft[i]
      craft.position.copy(pos)
      const dx = player.x - pos.x, dz = player.z - pos.z
      craft.rotation.set(.06 * Math.sin(.4 * t) + focus * Math.atan2(dz, 18) * .42,
        .16 * Math.sin(.29 * t), .11 * Math.cos(.38 * t) - focus * Math.atan2(dx, 18) * .42)
      cone.visible = !i || (pearl.visible && focus > 0)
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
        if (m.material !== jewels) (m.material as T.Material).dispose()
      }
      m.geometry.dispose()
    }
    jewels.dispose()
    carapace.dispose()
    retire(root)
  }
  return { root, meshes, animate, detail, dispose, solid, feet }
}
