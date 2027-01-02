import * as THREE from 'three/webgpu'
import { attribute, texture, uniform, vec3 } from 'three/tsl'
import { nearestImage } from '../../../shared/wrap'
import { activeVehicles } from '../../vehicles/Vehicle'
import type { Rey } from '../../vehicles/rey/Rey'
import { REY_SCULPT_SOLE_Y, REY_SCULPT_SOLE_Z } from '../../vehicles/rey/sculptForms'
import type { GlacialResidentsHandle } from '../creatures/glacialFauna'
import { keepsake } from '../creatures/keepsakes'
import type { CreaturePose } from '../creatures/pose'
import { applyCurve } from '../curve'
import { contactShadowFade } from '../sky/glacialOrbit'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { CAST, paintCamp, SIDE, SPAN, SPOT } from './contactMap'
import type { Ground } from './fire/hearth'
import { snowGrid, type SnowSurface } from './fire/warmth'

// The moving tail of the mesh holds the family, then the wheels of nearby visitors.
const capacity = 96
const smooth = THREE.MathUtils.smoothstep

/** The shade and the sheet it is drawn from, which every camp paints over. A family made again after a brush stroke keeps both (keepsakes.ts). */
function shadePaint() {
  const bytes = new Uint8Array(SIDE * SIDE)
  const map = new THREE.DataTexture(bytes, SIDE, SIDE, THREE.RedFormat, THREE.UnsignedByteType)
  map.minFilter = map.magFilter = THREE.LinearFilter
  const fire = uniform(0), fade = uniform(1)
  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true, depthWrite: false, fog: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  })
  applyCurve(material)
  const mask = texture(map).r
  const contact = mask.sub(CAST).max(0).mul(.46 / (1 - CAST))
  // Neutral absorption, including on very dark snow. A painted blue shows through at night.
  material.colorNode = vec3(0)
  material.opacityNode = contact.add(mask.mul(.78).sub(contact).mul(fire)).mul(attribute('contactWeight', 'float')).mul(fade)
  return { bytes, map, fire, fade, material, dispose() { material.dispose(); map.dispose() } }
}

export function createContactShadows(ground: Ground, surface: SnowSurface | undefined,
  family: GlacialResidentsHandle, scene: THREE.Scene, size: number) {
  const { hearth, approach: a } = family.plans.gathering!
  const { g, p, vertices, pitch, height, followSnow } = snowGrid(ground, SPAN / 2, surface, capacity * 9)
  const uv = g.getAttribute('uv')
  const weight = new THREE.BufferAttribute(new Float32Array(p.count).fill(1), 1)
  g.setAttribute('contactWeight', weight)
  const paint = keepsake('camp shade', shadePaint), { bytes, map, fire, fade, material } = paint
  const mesh = new THREE.Mesh(g, material)
  mesh.name = 'Camp contact shadows'
  registerAcrossWater(mesh, 'above')

  // Keep the sheet sparse. Only submit cells that can sample ink, even in a close shot.
  const grid = g.index!
  const indices = new THREE.BufferAttribute(new Uint16Array(grid.count + capacity * 24), 1)
  g.setIndex(indices)
  for (let i = 0; i < vertices; i++) uv.setXY(i, .5 + p.getX(i) / SPAN, .5 + p.getZ(i) / SPAN)
  for (let i = vertices; i < p.count; i++) {
    const j = (i - vertices) % 9
    uv.setXY(i, (.5 + j % 3 * (SPOT - 1) / 2) / SIDE, (.5 + Math.floor(j / 3) * (SPOT - 1) / 2) / SIDE)
    g.getAttribute('normal').setXYZ(i, 0, 1, 0)
  }
  let fixed = 0
  /** `painted`: the sheet these shapes make, when it was painted beforehand (`paintCampSteps`). */
  function rebuild(geometry: readonly THREE.BufferGeometry[], painted?: Uint8Array) {
    if (painted) bytes.set(painted)
    else paintCamp(bytes, geometry, ground)
    map.needsUpdate = true
    fixed = 0
    // How much ink lies above and to the left of each corner of the sheet: any rectangle of it is known from four of them.
    const ink = new Uint32Array((SIDE + 1) ** 2)
    for (let j = 0; j < SIDE; j++) for (let k = 0, row = 0; k < SIDE; k++) {
      row += bytes[j * SIDE + k] ? 1 : 0
      ink[(j + 1) * (SIDE + 1) + k + 1] = ink[j * (SIDE + 1) + k + 1] + row
    }
    const pad = Math.ceil(Math.SQRT1_2 * pitch * SIDE / SPAN + 1)
    for (let i = 0; i < grid.count; i += 6) {
      const b = grid.getX(i + 1), c = grid.getX(i + 2)
      const x = Math.floor((uv.getX(b) + uv.getX(c)) * .5 * SIDE)
      const z = Math.floor((uv.getY(b) + uv.getY(c)) * .5 * SIDE)
      if ((x - SIDE / 2) ** 2 + (z - SIDE / 2) ** 2 > (SIDE / 2) ** 2) continue
      const left = Math.max(0, x - pad), right = Math.min(SIDE, x + pad + 1)
      const top = Math.max(0, z - pad) * (SIDE + 1), bottom = Math.min(SIDE, z + pad + 1) * (SIDE + 1)
      if (ink[bottom + right] - ink[top + right] - ink[bottom + left] + ink[top + left]) {
        for (let n = 0; n < 6; n++) indices.setX(fixed++, grid.getX(i + n))
      }
    }
    let offset = fixed
    for (let i = vertices; i < p.count; i += 9) {
      for (const j of [i, i + 1, i + 3, i + 4]) {
        indices.array.set([j, j + 3, j + 1, j + 3, j + 4, j + 1], offset)
        offset += 6
      }
    }
    indices.needsUpdate = true
    g.setDrawRange(0, fixed)
  }

  let used = 0
  function disc(x: number, y: number, z: number, hx: number, hz: number, length: number, width: number, strength = 1) {
    if (used >= capacity) return
    const dx = nearestImage(x, hearth.x, size) - hearth.x, dz = nearestImage(z, hearth.z, size) - hearth.z
    const r = Math.hypot(dx, dz)
    if (r >= 12) return
    const u = dx * a.z - dz * a.x, v = dx * a.x + dz * a.z
    const gap = y - hearth.y - (surface ? height(dx, dz) : height(u, v))
    const dark = strength * (1 - smooth(Math.abs(gap), .04, Math.max(.22, width))) * (1 - smooth(r, 10, 12))
    if (!(dark > 0)) return
    const bias = fire.value * .22 * width * (1 - smooth(r, 2, 8)) / Math.max(.5, r)
    const first = vertices + 9 * used++
    for (let j = 0; j < 9; j++) {
      const along = (j % 3 - 1) * length, across = (Math.floor(j / 3) - 1) * width
      const wx = dx * (1 + bias) + hx * along - hz * across
      const wz = dz * (1 + bias) + hz * along + hx * across
      const lx = wx * a.z - wz * a.x, lz = wx * a.x + wz * a.z
      p.setXYZ(first + j, lx, (surface ? height(wx, wz) : height(lx, lz)) + .007, lz)
      weight.setX(first + j, dark)
    }
  }
  function feet(pose: CreaturePose, scale: number) {
    for (const f of pose.feet) {
      disc(f.x + .12 * scale * f.hx, f.y, f.z + .12 * scale * f.hz, f.hx, f.hz, .47 * scale, .31 * scale)
    }
  }
  const at = new THREE.Vector3(), forward = new THREE.Vector3()
  function update(x: number, z: number, distance: number, night: number, warmth: number) {
    const alpha = contactShadowFade(distance)
    fade.value = alpha
    mesh.visible = alpha > 0
    if (!mesh.visible) return
    fire.value = night * Math.min(1, warmth / 2.5)
    followSnow(x, z)
    used = 0
    family.visitYetiFeet?.(feet)
    for (const vehicle of activeVehicles) {
      const o = vehicle.object
      if (o.parent !== scene || !o.visible || vehicle.zorb.active || o.userData.materializing) continue
      if ((o.position.x - x) ** 2 + (o.position.z - z) ** 2 > 16 ** 2) continue
      if (vehicle.kind === 'rey') {
        const rey = vehicle as Rey
        if (rey.isHoverboarding) continue
        for (let i = 0; i < 2; i++) {
          const { ankle } = i ? rey.rig.rightLeg : rey.rig.leftLeg
          ankle.localToWorld(at.set(0, REY_SCULPT_SOLE_Y, REY_SCULPT_SOLE_Z))
          forward.set(0, 0, -1).transformDirection(ankle.matrixWorld)
          disc(at.x, at.y, at.z, forward.x, forward.z, .33, .21)
        }
        continue
      }
      forward.set(0, 0, -1).applyQuaternion(o.quaternion)
      const wheels = vehicle.getWaterWheels()
      if (!wheels.length) {
        const radius = Math.min(1.4, vehicle.hullPlanRadius())
        if (radius > 0) disc(o.position.x, o.position.y - vehicle.restHeight(), o.position.z,
          forward.x, forward.z, radius, radius * .7, .45)
      }
      for (const w of wheels) {
        at.set(w.x, w.y, w.z).applyQuaternion(o.quaternion).add(o.position)
        disc(at.x, at.y - w.radius, at.z, forward.x, forward.z, (w.length ?? w.radius) * .6 + .22, w.width * .65 + .15)
      }
    }
    if (used) {
      // A culled mesh can go many frames without the renderer consuming its ranges.
      if (p.updateRanges.at(-1)?.start === vertices * 3) p.updateRanges.pop()
      weight.clearUpdateRanges()
      p.addUpdateRange(vertices * 3, used * 27)
      weight.addUpdateRange(vertices, used * 9)
      p.needsUpdate = weight.needsUpdate = true
    }
    g.setDrawRange(0, fixed + used * 24)
  }
  return {
    mesh, rebuild, update, map,
    dispose() {
      unregisterAcrossWater(mesh)
      mesh.removeFromParent()
      g.dispose()
      paint.dispose()
    },
  }
}
