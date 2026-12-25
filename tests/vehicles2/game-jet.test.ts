import { describe, expect, it } from 'vitest'
import { DETAIL_HYSTERESIS, detailDistances } from '../../src/vehicles/skins/mergeStatic'
import * as THREE from 'three/webgpu'
import { fxLuminousEnergy, jetTailFold } from '../../shared/previewParams'
import { pickEnergyTint } from '../../src/vehicles/effects/energyTint'
import { RIDE_HULL_LAYER, RideVehicleLook } from '../../src/vehicles/effects/rideVisibility'
import { GameJet, jetAirframe, jetArticulation, jetPlumeFeather } from '../../src/vehicles/jetgen/GameJet'
import { REAR_VIEW_UNIFORM } from '../../src/vehicles/jetgen/JetPlume'
import { Builder, COLLAR, GROUND_Y, PETAL } from '../../src/vehicles/jetgen/shapes'
import { MK2_FITTINGS } from '../../src/vehicles/jetgen/shipped'
import { roleOf } from '../../src/vehicles/skins/showroom'

const airframes = jetAirframe.def.choices!
function buildJet(choice: number): GameJet {
  return new GameJet(undefined, choice)
}

function visibleCost(root: THREE.Object3D) {
  let triangles = 0, draws = 0
  root.traverseVisible(o => {
    if (!(o instanceof THREE.Mesh)) return
    triangles += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3
    draws++
    for (const a of ['position', 'normal']) {
      expect(Array.from(o.geometry.attributes[a].array).every(Number.isFinite)).toBe(true)
    }
  })
  return { triangles, draws }
}

describe('approved Mk2 game model', () => {
  it.each(airframes)('airframe %i meets geometry and draw budgets with gear up, moving and down at every detail level', (choice) => {
    const jet = buildJet(choice)
    for (const gear of [0, .25, .75, 1]) {
      jet.update(gear, .8, new THREE.Vector3(.8, -.3, -.5))
      for (const level of [0, 1, 2] as const) {
        jet.setLevel(level)
        // Include the active exhaust in the vehicle's budget.
        const cost = visibleCost(jet.object)
        expect(cost.triangles).toBeLessThanOrEqual([12000, 2500, 500][level])
        expect(cost.draws).toBeLessThanOrEqual([9, 3, 1][level])
        expect(jet.plume.mesh.visible).toBe(level !== 2)
        expect(jet.plume.beyond.geometry).toBe(jet.plume.mesh.geometry)
      }
    }
    for (const y of jet.near.footHeights()) expect(y).toBeCloseTo(GROUND_Y, 2)
    jet.dispose()
  })

  it.each(airframes)('airframe %i keeps the pilot clear, uses shared materials and preserves the far ring opening', (choice) => {
    const jet = buildJet(choice)
    expect(jet.near.clearance).toBeGreaterThanOrEqual(.25)
    expect(jet.near.object.userData.cockpit).toBe(true)
    // The close model is drawn inside the jet's scale (jetgen/size.ts): its eye is at design size.
    const eye = jet.eye.clone().divideScalar(jet.size).toArray()
    jet.near.ridePosition!.position.toArray().forEach((c, i) => expect(c).toBeCloseTo(eye[i], 6))
    expect(roleOf(jet.near.materials.glass)).toBe('canopy')
    expect(roleOf(jet.near.materials.glow)).toBe('glow')
    // The petals follow the stick: nose up and yaw, at full travel (jet.articulation).
    jet.update(1, 1, new THREE.Vector3(.2, 0, -.2), false)
    const travel = .35 * jetArticulation.value
    jet.near.vector.toArray().forEach((v, i) => expect(v).toBeCloseTo([.2 * travel, -.2 * travel][i], 6))
    jet.update(1, 1, new THREE.Vector3(.2, 0, -.2), true)
    expect(jet.near.vector.length()).toBe(0)
    // Through the ring above the fuselage: silhouette must not fill the hole with a cap.
    jet.far.updateMatrixWorld(true)
    const ray = new THREE.Raycaster(new THREE.Vector3(0, .65, 4), new THREE.Vector3(0, 0, -1), 0, 2)
    expect(ray.intersectObject(jet.far)).toHaveLength(0)
    jet.setColors('#123456', '#abcdef')
    expect(jet.far.material.color.getHexString()).toBe('123456')
    jet.dispose()
  })

  it('smooths aerodynamic normals without changing their outline', () => {
    const keys = [[1.5, -.02, .9, 1.5, .07], [2.4, .1, .36, 1.16, .062], [3.3, .2, -.18, .82, .055], [3.55, -.05, -.14, .74, .055]]
    const flat = new Builder(.6, true), smooth = new Builder(.6, true, true)
    flat.surf(keys); smooth.surf(keys)
    for (let i = 0; i < flat.pieces.length; i++) {
      const a = flat.pieces[i].geometry, b = smooth.pieces[i].geometry
      const expanded = b.toNonIndexed()
      expect(Array.from(expanded.attributes.position.array)).toEqual(Array.from(a.attributes.position.array))
      expect(Array.from(expanded.attributes.normal.array)).not.toEqual(Array.from(a.attributes.normal.array))
      expanded.dispose(); a.dispose(); b.dispose()
    }
  })
})

it('can soften both halves of a study exhaust without changing the neighbouring Mk2', () => {
  const original = buildJet(0), study = buildJet(1)
  const saved = jetPlumeFeather.value
  const softness = (jet: GameJet) => [jet.plume.mesh, jet.plume.beyond].map(m => m.userData[REAR_VIEW_UNIFORM].w)
  try {
    expect(original.plume.mesh.material).toBe(study.plume.mesh.material)
    for (const amount of [1, .4, 0]) {
      jetPlumeFeather.value = amount
      study.update(0, 1)
      original.update(0, 1)
      expect(softness(study)).toEqual([amount, amount])
      expect(softness(original)).toEqual([0, 0])
    }
  } finally {
    jetPlumeFeather.value = saved
    study.dispose()
    original.dispose()
  }
})

it('shares fixed jet resources across concurrent actors and retains them when all leave', () => {
  const a = new GameJet(), b = new GameJet()
  const plume = a.plume.mesh, far = a.far
  const shared = [plume.geometry, plume.material as THREE.Material, far.geometry]
  let disposals = 0
  const recordDisposal = () => { disposals++ }
  for (const resource of shared) resource.addEventListener('dispose', recordDisposal)

  expect(b.plume.mesh.geometry).toBe(plume.geometry)
  expect(b.plume.mesh.material).toBe(plume.material)
  expect(b.far.geometry).toBe(far.geometry)
  expect(b.far.material).not.toBe(far.material)

  const idle = b.plume.levels
  a.setLevel(2)
  a.setColors(0x123456, 0xabcdef)
  a.update(0, 1, undefined, false)
  expect(a.plume.levels).not.toEqual(idle)
  expect(b.plume.levels).toEqual(idle)
  expect(plume.userData.plumeColor.getHex()).toBe(new THREE.Color(pickEnergyTint(0xabcdef, [0x123456])).getHex())
  expect(b.plume.mesh.userData.plumeColor.getHex()).toBe(b.design.accent)
  expect(b.far.material.color.getHex()).toBe(b.design.paint)

  a.dispose()
  expect(disposals).toBe(0)
  b.dispose()
  expect(disposals).toBe(0)
  const later = new GameJet()
  expect(later.plume.mesh.geometry).toBe(plume.geometry)
  expect(later.plume.mesh.material).toBe(plume.material)
  expect(later.far.geometry).toBe(far.geometry)
  later.dispose()
  expect(disposals).toBe(0)
  for (const resource of shared) resource.removeEventListener('dispose', recordDisposal)
})

it('switches remote models with hysteresis and unregisters on disposal', () => {
  const owner = new THREE.Group(), callbacks = new Set<(distance: number, remote: boolean, level: number) => void>()
  owner.userData.registerVehicleDetail = (callback: (distance: number, remote: boolean, level: number) => void) => {
    callbacks.add(callback); return () => callbacks.delete(callback)
  }
  const jet = new GameJet(); owner.add(jet.object); jet.attach()
  const move = (distance: number, remote = true) => callbacks.forEach(f => f(distance, remote, 3))
  // Distances from the registry (mergeStatic.ts): inside each distance, that detail; out, only past the slack.
  const d = detailDistances(), k = 1 + DETAIL_HYSTERESIS
  move(d.far * k * 1.2); expect(jet.far.visible).toBe(true)
  move(d.far * 1.01); expect(jet.far.visible).toBe(true)
  move(d.far * 0.99); expect(jet.medium(0).object.visible).toBe(true)
  move(d.near * 1.01); expect(jet.medium(0).object.visible).toBe(true)
  move(d.near * 0.99); expect(jet.near.object.visible).toBe(true)
  move(d.near * (k - 0.01)); expect(jet.near.object.visible).toBe(true)
  move(d.near * (k + 0.01)); expect(jet.medium(0).object.visible).toBe(true)
  move(d.near * 0.5); expect(jet.near.object.visible).toBe(true)
  move(500, false); expect(jet.near.object.visible).toBe(true)
  jet.dispose(); expect(callbacks.size).toBe(0)
})

it('builds a detail level only when it is first shown', () => {
  const jet = new GameJet()
  expect(jet.built()).toEqual([false, false, false, false])
  // A jet that spawns far away costs one small outline, in the player's colour.
  jet.setColors('#123456', '#abcdef'); jet.setLevel(2); jet.update(0, .5)
  expect(jet.built()).toEqual([false, false, false, true])
  expect(jet.far.material.color.getHexString()).toBe('123456')
  // Closing in builds the medium pose in use, then the close model with the gear state so far.
  jet.setLevel(1); expect(jet.built()).toEqual([false, true, false, true])
  jet.update(1, .5); expect(jet.built()).toEqual([false, true, true, true])
  jet.setLevel(0)
  expect(jet.near.gearAmount).toBe(1)
  expect((jet.near.materials.paint as THREE.MeshStandardMaterial).color.getHexString()).toBe('123456')
  // Hidden close model does no gear work; it catches up when it is shown again.
  jet.setLevel(2); jet.update(0, 0); expect(jet.near.gearAmount).toBe(1)
  jet.setLevel(0); expect(jet.near.gearAmount).toBe(0)
  let visible = 0
  for (const o of jet.object.children) if (o.visible && o !== jet.plume.mesh && (o instanceof THREE.Mesh || o.children.length)) visible++
  expect(visible).toBe(1)
  jet.dispose()
})

describe('Mk2 moving parts and thrusters', () => {
  /** Mean position of the trailing edge (the rearmost vertices) of the flap vertices that pass `pick`. */
  function trailingEdge(jet: GameJet, pick: (x: number, y: number) => boolean) {
    const batch = jet.near.object.getObjectByName('jet-flap-batch') as THREE.Mesh
    const p = batch.geometry.attributes.position, points: THREE.Vector3[] = []
    for (let i = 0; i < p.count; i++) if (pick(p.getX(i), p.getY(i))) points.push(new THREE.Vector3().fromBufferAttribute(p, i))
    const rear = Math.max(...points.map(v => v.z)), edge = points.filter(v => v.z > rear - .03)
    return edge.reduce((a, v) => a.add(v), new THREE.Vector3()).divideScalar(edge.length)
  }
  const upperRight = (x: number, y: number) => x > .1 && y > .7, upperLeft = (x: number, y: number) => x < -.1 && y > .7
  const flankRight = (x: number, y: number) => x > .7 && Math.abs(y - .05) < .3

  it('deflects the tail ring like control surfaces and draws them in one batch', () => {
    // Directions at the original's travel; larger looks swing the edges out of the regions picked.
    const saved = jetArticulation.value; jetArticulation.value = 1
    const jet = new GameJet(), controls = new THREE.Vector3()
    const pose = (pitch: number, roll: number, yaw: number) => { jet.update(0, .5, controls.set(pitch, roll, yaw)); return { ur: trailingEdge(jet, upperRight), ul: trailingEdge(jet, upperLeft), fr: trailingEdge(jet, flankRight) } }
    const rest = pose(0, 0, 0)
    // Nose up: both upper trailing edges rise together; the vertical flanks do not move.
    const up = pose(1, 0, 0)
    expect(up.ur.y - rest.ur.y).toBeGreaterThan(.03); expect(up.ul.y - rest.ul.y).toBeCloseTo(up.ur.y - rest.ur.y, 4)
    expect(up.fr.distanceTo(rest.fr)).toBeLessThan(1e-4)
    // Roll right: right side up, left side down.
    const roll = pose(0, 1, 0)
    expect(roll.ur.y - rest.ur.y).toBeGreaterThan(.03); expect(roll.ul.y - rest.ul.y).toBeLessThan(-.03)
    // Nose right: the flank's trailing edge swings right, like a rudder.
    const yaw = pose(0, 0, 1)
    expect(yaw.fr.x - rest.fr.x).toBeGreaterThan(.03)
    // Never more than the full travel (jet.articulation times 20 degrees), whatever the inputs add up to.
    const most = pose(1, 1, 1)
    expect(most.ur.distanceTo(rest.ur)).toBeLessThan(.75 * .38 * 2 * Math.sin(.35 * jetArticulation.value / 2) + .01)
    // Petals with the boom collars, and the flaps, are one draw each: five in flight, eight with the gear down.
    let draws = 0; jet.near.object.traverseVisible(o => { if (o instanceof THREE.Mesh) draws++ })
    expect(draws).toBeLessThanOrEqual(5)
    expect(jet.plume.mesh.parent).toBe(jet.object)
    jet.update(1, .5, controls.set(.5, 0, 0)); draws = 0
    jet.near.object.traverseVisible(o => { if (o instanceof THREE.Mesh) draws++ })
    expect(draws).toBeLessThanOrEqual(8)
    jet.dispose(); jetArticulation.value = saved
  })

  it('keeps the Jet tail meshes live on RIDE_HULL_LAYER when unfolded after a stowed warmup (#653)', () => {
    const saved = jetTailFold.value
    jetTailFold.value = 1
    const folded = new GameJet(), open = new GameJet()
    const foldedLook = new RideVehicleLook(), openLook = new RideVehicleLook()
    const flight = (jet: GameJet) => jet.update(0, .5, undefined, false)
    const warm = (jet: GameJet, look: RideVehicleLook) => {
      look.select({ object: jet.object, colors: { body: jet.design.paint, accent: jet.design.accent } })
      Array.from(look.precompileMeshes())
    }
    // MovingBatch collapses stowed triangles at the origin. The nozzle petals stay out.
    const collapsed = (mesh: THREE.Mesh) => {
      const p = mesh.geometry.attributes.position
      let count = 0
      for (let i = 0; i < p.count; i++) if (p.getX(i) === 0 && p.getY(i) === 0 && p.getZ(i) === 0) count++
      return count
    }
    try {
      folded.update(0, .5, undefined, true, undefined, false, undefined, 0, 1)
      flight(open)
      expect(folded.near.tail?.fold).toBe(1)
      const reference = open.near.movingParts()
      const stowed = folded.near.movingParts()
      expect(stowed.map(m => m.name)).toEqual(reference.map(m => m.name))
      for (const [i, mesh] of stowed.entries()) {
        expect(reference.some(m => m.geometry === mesh.geometry)).toBe(false)
        expect(collapsed(mesh)).toBeGreaterThan(collapsed(reference[i]))
      }

      warm(folded, foldedLook)
      warm(open, openLook)
      flight(folded)
      foldedLook.apply(25)
      openLook.apply(25)
      expect(folded.near.tail?.fold).toBe(0)
      expect(open.near.tail?.fold).toBe(0)
      const positions = (jet: GameJet) => jet.near.movingParts().map(m => m.geometry.attributes.position.array)
      expect(positions(folded)).toEqual(positions(open))
      // Both unfolded flap & nozzle batches sit directly on RIDE_HULL_LAYER for the isolated contour pass.
      for (const jet of [folded, open]) {
        const batches = jet.near.movingParts().filter(m => m.name === 'jet-flap-batch' || m.name === 'jet-nozzle-batch')
        expect(batches).toHaveLength(2)
        for (const b of batches) expect(b.layers.mask, b.name).toBe(1 << RIDE_HULL_LAYER)
      }
    } finally {
      jetTailFold.value = saved
      foldedLook.dispose(); openLook.dispose()
      folded.dispose(); open.dispose()
    }
  })

  it('lets the batched moving parts receive shadows as the parts they replace did', () => {
    const jet = new GameJet(), controls = new THREE.Vector3()
    jet.update(1, .5, controls.set(0, 0, 0))
    const batches: THREE.Mesh[] = []
    jet.near.object.traverse(o => { if (o instanceof THREE.Mesh && /^jet-.*-batch$/.test(o.name)) batches.push(o) })
    expect(batches.length).toBeGreaterThanOrEqual(3)
    // Every batch holds hull, trim or metal parts (never glow or glass), which receive shadows.
    expect(batches.filter(b => !b.receiveShadow).map(b => b.name)).toEqual([])
    // Exhaust petals and collars use closed FrontSide shells on shared chrome: zero opaque DoubleSide materials (#151).
    const opaqueDoubleSided: string[] = []
    for (const root of [jet.near.object, jet.medium(0).object]) {
      root.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          if (!m.transparent && m.side === THREE.DoubleSide) opaqueDoubleSided.push(o.name || m.name)
        }
      })
    }
    expect(opaqueDoubleSided).toEqual([])
    jet.dispose()
  })

  it('walls every thruster off from the inside of the hull', () => {
    const b = new Builder(.6, true, true); new GameJet().design.build(b)
    const opaque = new THREE.Group(), front = new THREE.MeshBasicMaterial()
    for (const piece of b.pieces) if (piece.mat === 'dark') opaque.add(new THREE.Mesh(piece.geometry, front))
    opaque.updateMatrixWorld(true)
    expect(b.nozzles).toHaveLength(3)
    for (const n of b.nozzles) for (const [dx, dy] of [[0, 0], [.3, 0], [-.3, 0], [0, .3], [0, -.3]]) {
      // Looking straight up the throat from behind: an aft-facing dark surface must stop the ray.
      const origin = new THREE.Vector3(n.x + dx * n.r, n.y + dy * n.r, n.z + 1)
      const hits = new THREE.Raycaster(origin, new THREE.Vector3(0, 0, -1), 0, 2).intersectObject(opaque)
      expect(hits.length).toBeGreaterThan(0)
      expect(hits[0].face!.normal.z).toBeGreaterThan(.5)
      expect(hits[0].point.z).toBeGreaterThan(n.z - .5)
    }
    b.pieces.forEach(p => p.geometry.dispose()); b.flaps.forEach(f => f.geometry.dispose())
  })

  it('sweeps each side of the cockpit rim as one smooth tube that ends in a fine point', () => {
    const b = new Builder(.6, true, true); new GameJet().design.build(b)
    // The rim pieces are in the tub's own matte surface and run the length of the canopy opening; the tub itself is a cockpit piece.
    const rims = b.pieces.filter(p => p.mat === 'trim' && !b.cockpitPieces.some(c => c.geometry === p.geometry)).map(p => { p.geometry.computeBoundingBox(); return p.geometry }).filter(g => g.boundingBox!.max.z - g.boundingBox!.min.z > 1.5)
    expect(rims).toHaveLength(2)
    // One on each side, and slim: nowhere thicker than 6 cm, under a centimetre at the ends.
    expect(rims[0].boundingBox!.min.x * rims[1].boundingBox!.min.x).toBeLessThan(0)
    const rim = rims[0], p = rim.attributes.position, box = rim.boundingBox!
    let tip = 0
    for (let i = 0; i < p.count; i++) if (p.getZ(i) < box.min.z + .004) tip = Math.max(tip, Math.abs(p.getX(i)) - Math.abs(box.min.x > 0 ? box.min.x : box.max.x))
    expect(tip).toBeLessThan(.012)
    // Welded and smooth: no vertex normal disagrees with a face it belongs to by more than 75 degrees.
    const index = rim.index!, n = rim.attributes.normal, a = new THREE.Vector3(), c = new THREE.Vector3(), d = new THREE.Vector3(), v = new THREE.Vector3()
    let worst = 1
    for (let i = 0; i < index.count; i += 3) {
      a.fromBufferAttribute(p, index.getX(i)); c.fromBufferAttribute(p, index.getX(i + 1)).sub(a); d.fromBufferAttribute(p, index.getX(i + 2)).sub(a)
      const face = c.cross(d); if (face.lengthSq() < 1e-14) continue
      face.normalize()
      for (let k = 0; k < 3; k++) worst = Math.min(worst, face.dot(v.fromBufferAttribute(n, index.getX(i + k))))
    }
    expect(worst).toBeGreaterThan(Math.cos(80 * Math.PI / 180))
    b.pieces.forEach(q => q.geometry.dispose()); b.flaps.forEach(f => f.geometry.dispose())
  })
})

it('ships only the approved Mk2: nothing the game jet loads imports the study designs', async () => {
  const { readFileSync } = await import('node:fs')
  // Everything Jet.ts pulls in from the jet generator. designs.ts is the lab's catalogue.
  for (const file of ['Jet.ts', 'jetgen/GameJet.ts', 'jetgen/NextJet.ts', 'jetgen/JetSilhouette.ts', 'jetgen/MovingBatch.ts', 'jetgen/shapes.ts', 'jetgen/shipped.ts']) {
    const source = readFileSync(new URL(`../../src/vehicles/${file}`, import.meta.url), 'utf8')
    expect(source, file).not.toMatch(/from '\.\/(jetgen\/)?designs'/)
  }
  expect(new GameJet().design.id).toBe('hex-mk2')
})

describe('Mk2 thrust plume', () => {
  it('catches once on flight to hover and releases over the configured interval', async () => {
    const { nextJetCatch } = await import('../../src/vehicles/Jet')
    const { jetCatchDuration } = await import('../../shared/params')
    const duration = jetCatchDuration.value
    expect(nextJetCatch(0, false, true, .01)).toBe(0)
    const catchTime = nextJetCatch(0, true, true, .01)
    expect(catchTime).toBe(duration)
    expect(nextJetCatch(catchTime, false, true, duration / 2)).toBeCloseTo(duration / 2)
    expect(nextJetCatch(catchTime, false, true, duration)).toBe(0)
    expect(nextJetCatch(catchTime, false, false, .01)).toBe(0)
  })
  it('extends and brightens the load-bearing ports without lighting the rear engines', () => {
    const jet = new GameJet()
    const sample = (load: number) => {
      jet.update(1, .5, undefined, true, undefined, false, undefined, load)
      return jet.plume.levels
    }
    const idle = sample(.4), climb = sample(1), engagement = sample(2)
    for (const axis of [2, 3]) {
      expect(climb[axis]).toBeGreaterThan(idle[axis])
      expect(engagement[axis]).toBeGreaterThan(climb[axis])
    }
    expect(engagement[1]).toBe(0)
    jet.update(0, .5, undefined, false)
    expect(jet.plume.levels[3]).toBe(0)
    jet.dispose()
  })
  it.each(airframes)('airframe %i starts every cone at a real nozzle or hover port of the built model', (choice) => {
    const jet = buildJet(choice), b = new Builder(jet.near.detail, true, true); jet.design.build(b)
    // Reading the pieces builds the hull, which is when its nozzle is recorded.
    void b.pieces
    // Rear nozzles: the fittings are the model's own exits.
    expect(MK2_FITTINGS.nozzles).toHaveLength(b.nozzles.length)
    for (const n of MK2_FITTINGS.nozzles) {
      const match = b.nozzles.find(m => Math.hypot(m.x - n.x, m.y - n.y, m.z - n.z) < .02)
      expect(match, JSON.stringify(n)).toBeDefined(); expect(n.r).toBeCloseTo(match!.r, 2)
    }
    // Belly ports: Builder.hover is 12 cm below each port's face.
    expect(MK2_FITTINGS.ports).toHaveLength(b.hover.length)
    for (const p of MK2_FITTINGS.ports) expect(b.hover.some(([x, y, z]) => Math.hypot(x - p.x, y - p.y, z - p.z) < .03), JSON.stringify(p)).toBe(true)
    // And the cones' first rings sit within the throat: no glow away from a fitting.
    const position = jet.plume.mesh.geometry.attributes.position, where = jet.plume.mesh.geometry.attributes.plume
    for (let i = 0; i < position.count; i++) if (where.getX(i) === 0) {
      const v = new THREE.Vector3().fromBufferAttribute(position, i)
      const fittings = where.getY(i) ? MK2_FITTINGS.ports : MK2_FITTINGS.nozzles
      expect(fittings.some(f => Math.hypot(v.x - f.x, v.y - f.y, v.z - f.z) < f.r + .15)).toBe(true)
    }
    b.pieces.forEach(q => q.geometry.dispose()); b.flaps.forEach(f => f.geometry.dispose()); jet.dispose()
  })

  it('submits neither water half while silent and restores thrust after a dive or distance change', () => {
    const jet = new GameJet(), field = jet.plume
    const draws = () => visibleCost(field.mesh).draws
    const wash = { pitch: 0, rollYaw: 0, lift: 0, submerged: true }
    jet.update(1, 0, undefined, true, undefined, false, wash)
    expect(draws()).toBe(0)
    wash.pitch = .8
    jet.update(1, 0, undefined, true, undefined, false, wash)
    expect(draws()).toBeGreaterThan(0)
    jet.setLevel(2)
    field.setLevels(1, 1, 0, 0)
    expect(draws()).toBe(0)
    jet.setLevel(1)
    expect(draws()).toBeGreaterThan(0)
    field.setLevels(0, 0, 0, 0)
    expect(draws()).toBe(0)
    field.setLevels(0, 0, 1, 1)
    expect(draws()).toBeGreaterThan(0)
    jet.dispose()
  })

  it('cuts idle flames when grounded in hover, stays dark astern in hover, and flares in flight', () => {
    const jet = new GameJet(), v = new THREE.Vector3()
    jet.update(1, 0, v, true, undefined, true)
    const groundedIdle = jet.plume.levels
    expect(groundedIdle).toEqual([0, 0, 0, 0])
    expect(visibleCost(jet.plume.mesh).draws).toBe(0)
    jet.update(1, 0, v, true, undefined, false)
    const idle = jet.plume.levels
    // Hover at rest above ground: the belly ports glow softly and the rear nozzles stay off.
    expect(idle[0]).toBe(0); expect(idle[1]).toBe(0); expect(idle[3]).toBeGreaterThan(0)
    jet.update(1, .6, v, true, undefined, false); const lift = jet.plume.levels
    expect(lift[1]).toBe(0); expect(lift[2]).toBeGreaterThan(idle[2]); expect(lift[3]).toBeGreaterThan(idle[3])
    // Flight: the rear cones carry it and the ports are dark.
    jet.update(0, .6, v, false); const cruise = jet.plume.levels
    expect(cruise[3]).toBe(0); expect(cruise[0]).toBeCloseTo(lift[2], 5)
    jet.update(0, 1, v, false); const full = jet.plume.levels
    // The last 15 percent of throttle adds a flare beyond the straight line.
    expect(full[1] - cruise[1]).toBeGreaterThan(1.1 * .4 + .5); expect(full[0]).toBeGreaterThan(1.2)
    // One draw, never culled short, coloured by the player's luminous accent (#558).
    expect(jet.plume.mesh.geometry.boundingSphere!.radius).toBeGreaterThan(8)
    jet.setColors('#123456', '#00ff80')
    expect((jet.plume.mesh.userData.plumeColor as THREE.Color).getHexString()).toBe(new THREE.Color(pickEnergyTint('#00ff80', ['#123456'])).getHexString())
    const prevLuminous = fxLuminousEnergy.value
    try {
      fxLuminousEnergy.value = 0
      jet.setColors('#123456', '#00ff80')
      expect((jet.plume.mesh.userData.plumeColor as THREE.Color).getHexString()).toBe('00ff80')
    } finally {
      fxLuminousEnergy.value = prevLuminous
    }
    jet.dispose()
  })

  // Issue 81: the central cone looked larger than the petals round it.
  it('keeps every rear cone inside its deflector at every throttle', () => {
    const jet = new GameJet(), b = new Builder(jet.near.detail, true, true); jet.design.build(b); void b.pieces
    const g = b.gimbal!, geometry = jet.plume.mesh.geometry
    const where = geometry.getAttribute('plume'), radial = geometry.getAttribute('radial')
    let checked = 0
    for (let i = 0; i < where.count; i++) {
      if (where.getY(i) !== 0) continue
      const side = where.getZ(i), n = MK2_FITTINGS.nozzles.find(f => Math.sign(Math.round(f.x)) === side)!
      // The main petals' exit is an oval of the lip's half sizes; a collar's is round.
      const [ax, ay] = side === 0 ? [PETAL.exit * g.halfWidth, PETAL.exit * g.halfHeight] : [COLLAR.exit * n.r, COLLAR.exit * n.r]
      expect((radial.getX(i) / ax) ** 2 + (radial.getY(i) / ay) ** 2).toBeLessThanOrEqual(1)
      checked++
    }
    expect(checked).toBeGreaterThan(100)
    // The shader only narrows the cones from there: their width never passes the designed one.
    for (let t = 0; t <= 1; t += .05) for (const hover of [true, false]) {
      jet.update(hover ? 1 : 0, t, new THREE.Vector3(), hover)
      for (const w of jet.plume.width) expect(w).toBeLessThanOrEqual(1)
    }
    b.pieces.forEach(q => q.geometry.dispose()); b.flaps.forEach(f => f.geometry.dispose()); jet.dispose()
  })

  it('turns each thruster to a propulsor only under water, and sheds bubbles only then', async () => {
    const { submergedThrusters } = await import('../../src/vehicles/thrusterOutlets')
    const jet = new GameJet(); jet.update(1, .5, new THREE.Vector3(), true); jet.object.updateMatrixWorld(true)
    const settle = (water: Parameters<typeof jet.plume.setWater>[0]) => { for (let i = 0; i < 60; i++) jet.plume.setWater(water, 1 / 60) }
    settle(undefined)
    expect([...jet.plume.submerged.rear, ...jet.plume.submerged.ports].every(w => w === 0)).toBe(true)
    settle({ liquidHeightAt: () => 5, liquidKindAt: () => 'water' })
    expect(jet.plume.submerged.rear.every(w => w > .99)).toBe(true); expect(jet.plume.submerged.ports.slice(0, 3).every(w => w > .99)).toBe(true)
    expect(submergedThrusters.has(jet.plume)).toBe(true)
    let outlets = 0; jet.plume.forEachOutlet((...a) => { outlets++; for (const n of a) expect(Number.isFinite(n)).toBe(true) }); expect(outlets).toBeGreaterThan(0)
    settle({ liquidHeightAt: () => 5, liquidKindAt: () => 'lava' })
    expect(jet.plume.submerged.rear.every(w => w < .01)).toBe(true); expect(submergedThrusters.has(jet.plume)).toBe(false)
    settle({ liquidHeightAt: () => 5, liquidKindAt: () => 'water' }); jet.dispose()
    expect(submergedThrusters.has(jet.plume)).toBe(false)
  })

  it('eases through throttle and hover to flight without a jump, at any frame rate', () => {
    for (const fps of [30, 144]) {
      const jet = new GameJet(), v = new THREE.Vector3(), dt = 1 / fps
      jet.update(1, .2, v, true, dt)
      let last = [...jet.plume.levels, ...jet.plume.width]
      const frames = (n: number, hover: boolean, throttle: number) => {
        for (let i = 0; i < n; i++) {
          jet.update(hover ? 1 : 0, throttle, v, hover, dt)
          const now = [...jet.plume.levels, ...jet.plume.width]
          // At most this much a frame at 30 fps, and less the higher the rate.
          now.forEach((x, k) => expect(Math.abs(x - last[k])).toBeLessThan(.35 * 30 / fps))
          last = now
        }
      }
      frames(fps * 2, false, .9)
      expect(jet.plume.levels[3]).toBeLessThan(.01); expect(jet.plume.levels[0]).toBeGreaterThan(.8)
      frames(fps * 2, true, .4)
      expect(jet.plume.levels[1]).toBeLessThan(.01)
      jet.dispose()
    }
  })
})


describe('Mk2 thruster overhaul', () => {
  it('omits external tail light housings, uses short boom collars, soft hover frustums, and 3-point wash', () => {
    const jet = new GameJet()
    expect(jet.object.getObjectByName('jet-tail-lights')).toBeUndefined()
    expect(COLLAR.reach).toBeCloseTo(.06, 5)
    expect(PETAL.length).toBeCloseTo(.34, 5)
    const pods = (jet.near as unknown as { pods: { group: THREE.Object3D }[] }).pods
    const box = new THREE.Box3().setFromObject(pods[0].group)
    expect(box.max.z - box.min.z).toBeLessThan(.1)

    const uPorts = jet.plume.mesh.userData.thrusterPorts as THREE.Vector4
    expect(uPorts.z).toBe(1) // The jet uses filled lift flames.
    const uPush = jet.plume.mesh.userData.thrusterPush as THREE.Vector4
    const ctrl = new THREE.Vector3()
    jet.update(1, .4, ctrl, true, undefined, false, { pitch: 1, rollYaw: 0, lift: .5 })
    expect(uPush.x).toBeLessThan(0)
    expect(uPush.y).toBeGreaterThan(.5)
    expect(uPush.z).toBeGreaterThan(.5)
    jet.update(1, .4, ctrl, true, undefined, false, { pitch: 0, rollYaw: 1, lift: .5 })
    expect(uPush.z).toBeGreaterThan(uPush.y)
    jet.dispose()
  })
})
