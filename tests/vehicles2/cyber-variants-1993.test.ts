import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as T from 'three/webgpu'
import { expect, it } from 'vitest'
import { countStats } from '../../src/dev/vehicleLab/logic'
import { Cyber, cyberBuildFor } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { CYBER_CONFIG, cyberSuspensionLift } from '../../src/vehicles/cyber/params'
import { cyberWheelLinkPoints } from '../../src/vehicles/cyber/cyberLinkages'
import { cyberSource } from '../../src/vehicles/cyber/cyberAsset'
import { parseMeshoptGlb } from '../../src/vehicles/skins/meshoptGlb'
import { LEVIATHAN_CARRY } from '../../src/vehicles/cyber/leviathanCarry'
import {
  BAJA_CREASE, BAJA_LIP, bajaPanelX, bajaRocker, CANTRAIL_WIDTH, cyberArches, deckEdge, doorSkinX,
  offroadNoseAt, OFFROAD_GLASS_END, OFFROAD_PEAK, OFFROAD_TAIL, sideGlassX,
} from '../../src/vehicles/cyber/shape'
import { belt, cowl, outer, roof } from '../../src/vehicles/cyber/variantPanels'
import { loadCyberShape } from '../../src/vehicles/cyber/stockBase'
import { lampPoseFor } from '../../src/vehicles/effects/lamps'
import { detailDistances, mergedSurfaces, type VehicleDetail } from '../../src/vehicles/skins/mergeStatic'
import { loadTrackPod } from '../../src/vehicles/trackPod'

const { knobby, tracks, leviathan } = CYBER_CONFIG

// Test the whole lining, including the foot of each pillar below the
// window. Use the narrower section at the fold into the steel.
function checkCabin(base: T.Object3D, config: number, skin?: CyberSkin, near?: T.Object3D) {
  const point = new T.Vector3()
  const gaps = [Infinity, Infinity]
  let count = 0
  function inside(v: T.Vector3) {
    const y = -v.z, z = v.y
    const limit = config === knobby ? bajaPanelX(y, z) : Math.min(doorSkinX(z), sideGlassX(y, z))
    const side = v.x < 0 ? 0 : 1
    gaps[side] = Math.min(gaps[side], limit - Math.abs(v.x))
    count++
  }
  base.updateMatrixWorld(true)
  for (const tag of ['Shared_Interior', 'Shared_Trim', 'Shared_Seats', 'Shared_DriverSeat', 'Shared_Screen']) {
    const root = base.getObjectByName(tag)
    expect(root, tag).toBeDefined()
    root!.traverse(mesh => {
      if (!(mesh instanceof T.Mesh)) return
      const pos = mesh.geometry.attributes.position
      for (let i = 0; i < pos.count; i++) inside(point.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld))
    })
  }
  if (skin && near) {
    const spec = cyberBuildFor(config)
    const drawing = (spec.is6x6 ? LEVIATHAN_CARRY.clone().invert() : new T.Matrix4())
      .multiply(new T.Matrix4().makeTranslation(0, spec.shape.ground, 0))
    // Include the separately fitted bench and floor after batching.
    const cabin = ['CyberInterior', 'CyberInteriorLight', 'CyberSeat', 'CyberDriverSeat', 'CyberScreen'].map(m => skin.mapGlbMaterial(m))
    near.traverseVisible(mesh => {
      if (!(mesh instanceof T.Mesh)) return
      const { position, surfaceId } = mesh.geometry.attributes
      const slots = mergedSurfaces.get(mesh.material)
      const transform = drawing.clone().multiply(mesh.matrixWorld)
      for (let i = 0; i < position.count; i++) {
        if (cabin.includes(slots?.[surfaceId.getX(i)] ?? mesh.material)) inside(point.fromBufferAttribute(position, i).applyMatrix4(transform))
      }
    })
    if (spec.is6x6) {
      // After roll-up, every plate is still stacked inside the cassette.
      // Only the panels themselves are meant to cross the rails when open.
      for (const t of [0, 0.18, 1]) {
        const parts = skin.solar.exportParts(t)
        if (t === 0.18) expect(parts.some(p => p.part === 'vault')).toBe(true)
        for (const { part, positions } of parts) {
          if (t === 1 && (part === 'frame' || part === 'cells')) continue
          for (let i = 0; i < positions.length; i += 3) inside(point.fromArray(positions, i).applyMatrix4(drawing))
        }
      }
      skin.solar.pose(0)
    }
  }
  console.info('Cyber inside door skins', config, count, gaps)
  for (const gap of gaps) {
    expect(Number.isFinite(gap)).toBe(true)
    expect(gap).toBeGreaterThan(0)
  }
}

it('keeps the decoded and fallback Standard cabins behind both side panels', async () => {
  const file = resolve(import.meta.dirname, '../../src/vehicles/cyber/meshes/cyber-base.glb')
  const { scene } = await parseMeshoptGlb(readFileSync(file))
  checkCabin(await cyberSource(scene), CYBER_CONFIG.standard)
  const [fallback] = await loadCyberShape(CYBER_CONFIG.standard)
  checkCabin(fallback, CYBER_CONFIG.standard)
})

// Use the installed linkage and actual belt vertices. A straight wheel at
// rest misses the inner shoulder and both raised ends of a rocking pod.
function checkFrontTravel(skin: CyberSkin, near: T.Object3D, spec: ReturnType<typeof cyberBuildFor>) {
  const { x, z } = spec.chassis.wheel
  const hub = new T.Vector3(x, spec.restHubY - cyberSuspensionLift.def.min!, -z * spec.wheels[1].axle)
  const frame = skin.currentLinkages!.activeFrame
  if (!spec.isTracks) {
    const lock = T.MathUtils.degToRad(spec.is6x6 ? 31 : 42)
    const axis = new T.Vector3(Math.cos(lock), 0, -Math.sin(lock))
    const { upperOut } = cyberWheelLinkPoints(frame, 1, hub, lock)
    expect(hub.clone().sub(new T.Vector3(...upperOut)).dot(axis)).toBeGreaterThan(spec.tyreHalfWidth)
    if (!spec.is6x6) {
      const reach = spec.baseRadius * Math.sin(lock) + spec.tyreHalfWidth * Math.cos(lock)
      expect(x - frame.wall).toBeGreaterThan(reach)
    }
    return
  }
  hub.y += spec.travel / 2
  const pod = skin.trackPod(1)!
  const point = new T.Vector3(), top = new T.Vector3()
  for (const pitch of [-0.45, 0.45]) {
    skin.setPodRock(1, pitch)
    skin.setWheel(1, hub, 0, 0)
    pod.root.updateMatrixWorld(true)
    top.y = -Infinity
    for (const belt of pod.belts) {
      const p = belt.geometry.attributes.position
      for (let i = 0; i < p.count; i++) {
        point.fromBufferAttribute(p, i).applyMatrix4(belt.matrixWorld)
        if (point.y > top.y) top.copy(point)
      }
    }
    expect(top.y).toBeGreaterThan(hub.y)
    const ray = new T.Raycaster(hub, top.clone().sub(hub).normalize(), 0, hub.distanceTo(top))
    expect(ray.intersectObject(near)).toHaveLength(0)
  }
}

// Cast through the empty openings so that a tire or pod cannot hide
// a gap. Look straight across and obliquely toward the cab.
function checkWheelWells(near: T.Object3D, skin: CyberSkin, config: number, ground: number) {
  const liner = skin.mapGlbMaterial('CyberLiner')
  const cladding = skin.mapGlbMaterial('CyberCladding')
  for (const { points } of cyberArches(config)) {
    for (const s of [-1, 1]) {
      for (const i of [1, 2, 3]) {
        const [z0, h0] = points[i], [z1, h1] = points[i + 1]
        for (const t of [0.1, 0.5, 0.9]) {
          const z = z0 + (z1 - z0) * t
          // The front pod extends beyond the tapered bumper.
          if (config === tracks && z < -2.546) continue
          for (const h of [0.55, h0 + (h1 - h0) * t - 0.02]) {
            for (const slope of [0, -Math.sign(z) * 0.6]) {
              const from = new T.Vector3(0.9 * s, h - ground, z)
              const dir = new T.Vector3(-s, 0, slope).normalize()
              const [hit] = new T.Raycaster(from, dir).intersectObject(near, true)
              const sample = JSON.stringify({ config, s, z, h, slope })
              expect(hit?.point.x * s, sample).toBeGreaterThan(0)
              const mesh = hit.object as T.Mesh<T.BufferGeometry, T.Material>
              const slots = mergedSurfaces.get(mesh.material)
              const surface = slots?.[mesh.geometry.attributes.surfaceId.getX(hit.face!.a)] ?? mesh.material
              expect(surface === liner || surface === cladding, sample + ' ' + surface.name).toBe(true)
            }
          }
        }
      }
    }
  }
}

function checkSolarLift(skin: CyberSkin, near: T.Object3D) {
  const parts = skin.solar.exportParts(0.27)
  const stack = new T.Box3(), lip = new T.Box3()
  for (const { part, positions } of parts) {
    if (part === 'frame') stack.union(new T.Box3().setFromArray(positions))
    if (part === 'cover') lip.union(new T.Box3().setFromArray(positions))
  }
  expect(stack.isEmpty() || lip.isEmpty()).toBe(false)
  expect(stack.min.z).toBeGreaterThan(lip.max.z)
  // Measure the inner skin of the tailgate below its light strip.
  const { y0, y1 } = skin.solar.cover
  const origin = stack.getCenter(new T.Vector3())
  origin.y = skin.solar.object.position.y + y1 - y0 - 0.2
  const ray = new T.Raycaster(origin, new T.Vector3(0, 0, 1))
  const [gate] = ray.intersectObject(near)
  expect(stack.max.z).toBeLessThan(gate.point.z)
  skin.solar.pose(0)
}

// Measure the mounted surfaces, including separate seats and panes. Check
// the entire side opening between the lower seal and the roof return.
function checkSideWindows(near: T.Object3D, carry: T.Matrix4, ground: number) {
  const toDrawing = carry.clone().invert().multiply(new T.Matrix4().makeTranslation(0, ground, 0))
  const point = new T.Vector3()
  const outside = new Set<string>()
  const sides = new Set<number>()
  let read = 0, inOpening = 0
  near.traverseVisible(mesh => {
    if (!(mesh instanceof T.Mesh)) return
    const { position, surfaceId } = mesh.geometry.attributes
    const surfaces = mergedSurfaces.get(mesh.material)
    const transform = toDrawing.clone().multiply(mesh.matrixWorld)
    for (let i = 0; i < position.count; i++) {
      point.fromBufferAttribute(position, i).applyMatrix4(transform)
      read++
      const y = -point.z, z = point.y
      const material = surfaces?.[surfaceId.getX(i)] ?? mesh.material
      const lining = material.name === 'cyber-interior-light'
      // Raised rack cleats must not interrupt the smooth bed rails.
      if (y < OFFROAD_GLASS_END - 0.04 && y > -OFFROAD_TAIL + 0.04 &&
          Math.abs(point.x) > deckEdge(y) - 0.08 && z > roof(y) + 0.001) {
        outside.add(material.name)
      }
      // Leave the sight line between the windshield seals clear.
      if (y > OFFROAD_PEAK + 0.06 && y < cowl - 0.06 && Math.abs(point.x) < outer(y) - 0.062 && z > roof(y) + 1e-5) {
        outside.add(material.name)
      }
      // Allow for the Float32 round trip at the exact window perimeter.
      if (!lining && (y < -0.90001 || y > 2.18 || z < belt(y) + 0.084 - 1e-5 || z > roof(y) - 0.062 + 1e-5)) continue
      if (material.name === 'cyber-glass') sides.add(Math.sign(point.x))
      inOpening++
      const gap = sideGlassX(y, z) - Math.abs(point.x)
      if (gap < (lining ? 0.013 : -1e-5)) outside.add(material.name)
    }
  })
  console.info('Cyber window clearance', { read, inOpening, outside: [...outside] })
  expect(sides).toEqual(new Set([-1, 1]))
  expect([...outside]).toEqual([])
}

it.each([knobby, tracks, leviathan])('keeps the cabin, lights and gear aligned on mounted Cyber %i', async config => {
  const spec = cyberBuildFor(config)
  const [base, delta, wheels] = await loadCyberShape(config)
  const skin = new CyberSkin(spec.wheels, spec.shape, config)
  let detail!: VehicleDetail
  skin.object.userData.registerVehicleDetail = (set: VehicleDetail) => {
    detail = set
    return () => {}
  }
  try {
    skin.attachGlbAssets(base, wheels ?? (await loadTrackPod()), delta)
    skin.setTyreScale(spec.tyreMul, 1)
    expect(skin.restHubY() - spec.shape.ground).toBeCloseTo(spec.restHubY, 5)
    const near = skin.object.getObjectByName('cyber-lod0')!
    near.updateWorldMatrix(true, true)
    checkCabin(base, config, skin, near)
    checkWheelWells(near, skin, config, spec.shape.ground)
    checkFrontTravel(skin, near, spec)
    if (config === leviathan) checkSolarLift(skin, near)
    function hit(x: number, y: number, end: number) {
      const ray = new T.Raycaster(new T.Vector3(x, y, 5 * end), new T.Vector3(0, 0, -end))
      const [contact] = ray.intersectObject(near, true)
      expect(contact).toBeDefined()
      return contact.point.z
    }
    const truck = { config } as Cyber
    const front = Cyber.prototype.noseLocal.call(truck, new T.Vector3())
    const rear = Cyber.prototype.towHitchLocal.call(truck, new T.Vector3())
    const face = new T.Raycaster(new T.Vector3(0, front.y, -5), new T.Vector3(0, 0, 1))
    const [nose] = face.intersectObject(near, true)
    expect(nose.point.z).toBeCloseTo(front.z, 3)
    // The grapple exits through flush steel, with no projecting plate.
    const panel = nose.object as T.Mesh<T.BufferGeometry, T.Material>
    const slot = panel.geometry.attributes.surfaceId.getX(nose.face!.a)
    expect(mergedSurfaces.get(panel.material)?.[slot]).toBe(skin.mapGlbMaterial('CyberSteel'))
    expect(hit(rear.x, rear.y, 1)).toBeCloseTo(rear.z, 3)
    const pose = lampPoseFor('cyber', config)
    expect(pose.restHeight).toBeCloseTo(spec.baseRest + pose.y, 5)
    expect(pose.x).toBe(0)
    const gap = hit(pose.x, pose.y, -1) - pose.z
    expect(gap).toBeGreaterThanOrEqual(0)
    expect(gap).toBeLessThan(0.015)
    expect(skin.mapGlbMaterial('CyberGlass').side).toBe(T.FrontSide)
    expect(base.getObjectByName('Shared_Thruster')).toBeUndefined()
    expect(spec.hasThrusters).toBe(false)

    // Sample the mounted metal on either side of the glass seam. Measuring
    // across the finished truck catches accidental widening by the 6x6 carry.
    const carry = config === leviathan ? LEVIATHAN_CARRY : new T.Matrix4()
    checkSideWindows(near, carry, spec.shape.ground)
    // A cave clears the collision peak only if the mounted lamp fits it too.
    const ridge = spec.shape.stations[spec.shape.cab[1]]
    const above = new T.Vector3(0, 4, ridge.z)
    const [cap] = new T.Raycaster(above, new T.Vector3(0, -1, 0)).intersectObject(near, true)
    expect(cap.point.y + spec.shape.ground).toBeCloseTo(ridge.top[1], 5)
    // The light ends in a steel return at each wing. Cast from ahead
    // to catch a missing end cap or an exposed strip of backing.
    for (const side of [-1, 1]) {
      for (const [x, role] of [[0, 'CyberHeadLamp'], [0.97, 'CyberHeadLamp'], [0.992, 'CyberSteel']] as const) {
        const origin = new T.Vector3(side * x, roof(offroadNoseAt(x)) - 0.027, -5).applyMatrix4(carry)
        origin.y -= spec.shape.ground
        if (role === 'CyberHeadLamp') expect(pose.barHalfWidth).toBeGreaterThan(Math.abs(origin.x))
        else expect(pose.barHalfWidth).toBeLessThan(Math.abs(origin.x))
        const [hit] = new T.Raycaster(origin, new T.Vector3(0, 0, 1)).intersectObject(near, true)
        const mesh = hit.object as T.Mesh<T.BufferGeometry, T.Material>
        const id = mesh.geometry.attributes.surfaceId?.getX(hit.face!.a)
        expect(mergedSurfaces.get(mesh.material)?.[id] ?? mesh.material).toBe(skin.mapGlbMaterial(role))
      }
    }
    if (config === knobby) {
      for (const s of [-1, 1]) {
        const section = (y: number, z: number) => {
          const from = new T.Vector3(s * 2, z - spec.shape.ground, -y)
          const [hit] = new T.Raycaster(from, new T.Vector3(-s, 0, 0)).intersectObject(near, true)
          return hit.point.x * s
        }
        // The widest fold is level even as the window sill drops.
        for (const y of [-0.8, -0.42, 0.76, 1.1]) {
          const shoulder = BAJA_CREASE, foot = bajaRocker(y) + 0.024
          const widest = section(y, shoulder)
          expect(widest).toBeGreaterThan(section(y, shoulder + 0.012))
          expect(widest).toBeGreaterThan(section(y, shoulder - 0.012))
          for (const z of [belt(y) + 0.028, belt(y) - 0.028, shoulder + 0.01]) {
            expect(section(y, z)).toBeCloseTo(sideGlassX(y, z), 5)
          }
          expect(section(y, foot)).toBeCloseTo(bajaPanelX(y, foot), 5)
          expect(section(y, foot)).toBeLessThan(widest)
          expect(widest).toBeLessThan(BAJA_LIP)
        }
        for (const wheel of spec.wheels.filter(w => w.side === s)) {
          const crown = section(wheel.axle * spec.chassis.wheel.z, 1.046)
          expect(crown).toBeGreaterThan(spec.chassis.wheel.x + spec.tyreHalfWidth)
          expect(crown).toBeCloseTo(BAJA_LIP, 5)
        }
        // The arch turns into the end cap at the width of the nose.
        expect(section(2.53, 0.63)).toBeCloseTo(section(2.55, 0.72), 2)
      }
    }
    for (const y of [OFFROAD_PEAK - 0.2, OFFROAD_GLASS_END + 0.04, OFFROAD_GLASS_END - 0.04, -OFFROAD_TAIL + 0.25]) {
      for (const s of [-1, 1]) {
        const edge = new T.Vector3(s * deckEdge(y), 4, -y).applyMatrix4(carry)
        const steelAt = (inset: number) => {
          const from = edge.clone().setX(edge.x - s * inset)
          const [hit] = new T.Raycaster(from, new T.Vector3(0, -1, 0)).intersectObject(near, true)
          const mesh = hit.object as T.Mesh<T.BufferGeometry, T.Material>
          const id = mesh.geometry.attributes.surfaceId?.getX(hit.face!.a)
          return mergedSurfaces.get(mesh.material)?.[id] === skin.mapGlbMaterial('CyberSteel')
        }
        expect(steelAt(0.001)).toBe(true)
        expect(steelAt(CANTRAIL_WIDTH - 0.001)).toBe(true)
        expect(steelAt(CANTRAIL_WIDTH + 0.001)).toBe(false)
      }
    }

    // Both ends and the centre stop must brighten independently of the
    // full-width strip, including when the headlights are already on.
    const stop = skin.mapGlbMaterial('CyberTailLamp')
    const running = skin.mapGlbMaterial('CyberRunningLamp')
    const apertures = [new T.Box3(), new T.Box3(), new T.Box3()]
    const blade = new T.Box3()
    near.traverseVisible(mesh => {
      if (!(mesh instanceof T.Mesh)) return
      const slots = mergedSurfaces.get(mesh.material)
      if (!slots) return
      expect(slots.includes(skin.mapGlbMaterial('CyberAmberLamp'))).toBe(false)
      if (!slots.includes(stop) && !slots.includes(running)) return
      if (slots.includes(stop)) expect(slots).toContain(running)
      const { position, surfaceId } = mesh.geometry.attributes
      const v = new T.Vector3()
      for (let i = 0; i < position.count; i++) {
        const material = slots[surfaceId.getX(i)]
        if (material !== stop && material !== running) continue
        v.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld)
        // The running and stop lenses belong on the tailgate only.
        expect(v.z).toBeGreaterThan(rear.z)
        if (material === stop) apertures[Math.abs(v.x) < 0.5 ? 1 : v.x < 0 ? 0 : 2].expandByPoint(v)
        else if (Math.abs(v.x) < 0.85 * carry.elements[0]) blade.expandByPoint(v)
      }
    })
    expect(blade.isEmpty()).toBe(false)
    expect(apertures[1].isEmpty()).toBe(false)
    for (const corner of [apertures[0], apertures[2]]) {
      expect(corner.max.y - corner.min.y).toBeGreaterThan(blade.max.y - blade.min.y)
    }
    for (const night of [false, true]) {
      skin.setLights(false, night, Number(night))
      const off = stop.emissive.r, strip = running.emissive.r
      skin.setLights(true, night, Number(night))
      expect(stop.emissive.r).toBeGreaterThan(Math.max(off, strip))
      expect(running.emissive.r).toBeLessThanOrEqual(strip)
    }

    // Exercise the actual distance switches, including the array at full span.
    const distances = detailDistances()
    for (const open of config === leviathan ? [false, true, false] : [false]) {
      if (config === leviathan) {
        for (let i = 0; i < 32; i++) skin.setSolar(open, 0.5)
        expect(skin.solarFold).toBe(open ? 1 : 0)
      }
      for (const [level, distance, triangles, draws] of [
        [0, 0, 35000, 10],
        [1, distances.near * 2, 2500, 3],
        [2, distances.far * 2, 500, 1],
      ]) {
        detail(distance, true, 3)
        const model = skin.object.getObjectByName('cyber-lod' + level)!
        expect(model.visible).toBe(true)
        const stats = countStats(skin.object)
        console.info(
          `Cyber ${config} LOD${level} solar ${skin.solarFold}, draws ${stats.drawCalls}, triangles ${stats.triangles}`
        )
        expect(stats.triangles).toBeGreaterThan(0)
        expect(stats.triangles).toBeLessThanOrEqual(triangles)
        expect(stats.drawCalls).toBeLessThanOrEqual(draws)
        if (config !== leviathan) continue
        const bounds = new T.Box3(),
          point = new T.Vector3()
        model.traverseVisible(m => {
          if (!(m instanceof T.Mesh)) return
          const p = m.geometry.attributes.position
          const end = Math.min(m.geometry.drawRange.count, p.count)
          for (let i = 0; i < end; i++) bounds.expandByPoint(point.fromBufferAttribute(p, i))
        })
        expect(bounds.max.z > skin.solar.cover.z1 + 1).toBe(open)
        expect(bounds.max.x > skin.solar.cover.half1 * 2).toBe(open)
      }
    }
  } finally {
    skin.dispose()
  }
})
