import { afterEach, describe, expect, it, vi } from 'vitest'
import { BoxGeometry, BufferAttribute, CustomBlending, DoubleSide, GLSLNodeBuilder, Group, InstancedMesh, type InterleavedBufferAttribute, type Line2NodeMaterial, type Material, Matrix4, Mesh, MeshBasicNodeMaterial, MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, OneFactor, SphereGeometry, WGSLNodeBuilder } from 'three/webgpu'
import { vec4 } from 'three/tsl'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { LineSegments2 } from 'three/addons/lines/webgpu/LineSegments2.js'
import { params } from '../../shared/params'
import { DEPTH_ORDER, FADE_ORDER, HALO_ORDER, HALO_WIDTH, RIDE_FADE_NONE, RideVehicleLook, RideVisibilityPreference, WIRE_ORDER, WIRE_WIDTH, applyInlineRideFade, featureEdges, markRideInterior, rideCentreClear, rideEdgeClear, rideVehicleVisibility, rideVisibilityMix } from '../../src/vehicles/effects/rideVisibility'
import { rideAuthoredMaterials } from '../../src/vehicles/effects/arrivalLook'
import { GLARE_ORDER } from '../../src/vehicles/effects/headlampOptics'
import { HoverBody } from '../../src/vehicles/hover/HoverBody'
import { LOWWING_SPEC } from '../../src/vehicles/hover/lowwing'
import { MovingBatch } from '../../src/vehicles/jetgen/MovingBatch'
import { NextJet } from '../../src/vehicles/jetgen/NextJet'
import { SHIPPED_JET } from '../../src/vehicles/jetgen/shipped'
import { OmegaBody } from '../../src/vehicles/omega/omegaBody'
import { mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'
import { ExpeditionTank, SOLIDS } from '../../src/vehicles/tank/kit'
import { round7 } from '../../src/vehicles/tankDesigns/round7'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { orderFor, trackedAcrossWater } from '../../src/world/water/acrossSurface'

const id = rideVehicleVisibility.def.id

afterEach(() => {
  vi.unstubAllGlobals()
  params.set(id, 100)
  params.set(rideCentreClear.def.id, 0)
  params.set(rideEdgeClear.def.id, 0)
})

describe('ride vehicle visibility (issue 653)', () => {
  // The owner, 12 December 2026: first the solid surface fades, then below 50% a clean wireframe,
  // never the materialization scan. Bugs: a scan or X-ray look in ride view, a wire above 50%,
  // anything drawn at 0, an uneven fade.
  it('fades the solid evenly and brings in the wire only below 50%', () => {
    expect(rideVisibilityMix(100)).toEqual({ solid: 1, wire: 0 })
    for (let p = 100; p >= 0; p -= 5) {
      const { solid, wire } = rideVisibilityMix(p)
      expect(solid).toBeCloseTo(p / 100, 9)
      if (p >= 50 || p === 0) expect(wire, `wire at ${p}%`).toBe(0)
      else expect(wire, `wire at ${p}%`).toBeGreaterThan(0)
    }
    expect(Object.keys(rideVisibilityMix(25))).toEqual(['solid', 'wire'])
    expect(rideVehicleVisibility.def.betaDefault).toBeUndefined()
    // Production keeps the frame-wide look until the owner signs off.
    expect(rideCentreClear.def.default).toBe(0)
    expect(rideEdgeClear.def.default).toBe(0)
  })

  // Bug: a wire drawn along every triangle (noise) or along the seams of a smooth surface.
  it('draws only feature edges and boundaries', () => {
    const box = featureEdges(new BoxGeometry())
    expect(box?.count).toBe(24)
    expect(featureEdges(new SphereGeometry(1, 32, 16))).toBeNull()
  })

  it('remembers each vehicle across swaps and a fresh preference instance', () => {
    const entries = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
    })
    const prefs = new RideVisibilityPreference()
    prefs.select('buggy')
    expect(rideVehicleVisibility.value).toBe(100)
    params.set(id, 25)
    prefs.select('jet')
    expect(rideVehicleVisibility.value).toBe(100)
    params.set(id, 75)
    prefs.select('buggy')
    expect(rideVehicleVisibility.value).toBe(25)
    prefs.dispose()
    const reloaded = new RideVisibilityPreference()
    reloaded.select('jet')
    expect(rideVehicleVisibility.value).toBe(75)
    reloaded.dispose()
  })

  it('keeps deployed gear and its independent copy in the parked wire without the transform handle', () => {
    const material = new MeshBasicNodeMaterial()
    const handle = new Mesh(new BoxGeometry(), material)
    handle.position.x = -2
    const gear = new Group().add(handle)
    const batch = new MovingBatch(gear, [handle], 'gear')
    const copy = handle.clone() // Shares geometry and starts hidden, but can draw independently.
    copy.position.x = 2
    gear.add(copy)
    gear.visible = false
    const object = new Group().add(gear)
    const look = new RideVehicleLook()
    const wire = () => object.children.find((o): o is LineSegments2 => o instanceof LineSegments2)!
    try {
      look.select({ object, colors: { accent: 0xffffff, body: 0 } })
      look.drawParked(() => {
        expect(wire().visible).toBe(true)
        expect(handle.children.some(o => o.userData.arrivalGhost)).toBe(false)
      })
      const geometry = wire().geometry

      gear.visible = copy.visible = true
      look.apply(25)
      expect(wire().geometry).toBe(geometry)
      expect(wire().visible).toBe(true)
      expect(handle.visible).toBe(false)
      expect(handle.material).toBe(material)
      expect(handle.children.some(o => o.userData.arrivalGhost)).toBe(false)
      // The batch is on the left, the copy on the right. A hidden handle adds a collapsed slice at zero.
      const starts = geometry.attributes.instanceStart as InterleavedBufferAttribute
      const xs = Array.from({ length: starts.count }, (_, i) => starts.getX(i))
      expect(xs.some(x => x < 0)).toBe(true)
      expect(xs.some(x => x > 0)).toBe(true)
      expect(xs).not.toContain(0)
    } finally {
      look.dispose()
      batch.dispose()
      handle.geometry.dispose()
      material.dispose()
    }
  })

  it('fades, wires and restores without a scan look, and leaves remote and pre-hidden parts alone', () => {
    const material = new MeshBasicNodeMaterial()
    const geometry = new BoxGeometry()
    const source = new InstancedMesh(geometry, material, 2)
    source.setMatrixAt(1, new Matrix4().makeTranslation(3, 0, 0))
    const remote = new Mesh(geometry, material)
    const hidden = new Mesh(geometry, material)
    hidden.visible = false
    const object = new Group().add(source, hidden)
    const look = new RideVehicleLook()
    const colors = { accent: 0x9bcaff, body: 0x112231 }
    look.select({ object, colors })
    // The vehicle's whole wire: one geometry drawn twice (halo, line), on the vehicle itself.
    const wires = () => object.children.filter((o): o is LineSegments2 => o instanceof LineSegments2)
    const scans = () => source.children.filter(o => o.userData.arrival)
    const depth = () => source.children.find(o => (o as Mesh).material && ((o as Mesh).material as MeshBasicNodeMaterial).colorWrite === false) as Mesh | undefined

    look.apply(75)
    expect(source.material).not.toBe(material)
    expect(source.material.transparent).toBe(true)
    expect(remote.material).toBe(material)
    expect(material.transparent).toBe(false)
    expect(hidden.visible).toBe(false)
    expect(rideAuthoredMaterials.get(source)).toBe(material)
    expect(scans()).toHaveLength(0)
    // Two draws for the whole vehicle, however many parts and instances it has.
    expect(wires()).toHaveLength(2)
    expect(wires()[0].geometry).toBe(wires()[1].geometry)
    expect(wires().every(w => !w.visible)).toBe(true)
    // Bug: the far side showing through. A depth-only copy draws just before the faded surface.
    expect(depth()?.visible).toBe(true)
    expect((depth()!.material as MeshBasicNodeMaterial).depthWrite).toBe(true)
    expect(depth()!.renderOrder).toBe(DEPTH_ORDER)
    expect(source.renderOrder).toBe(FADE_ORDER)

    look.apply(50)
    expect(source.layers.mask).not.toBe(0)
    expect(wires().every(w => !w.visible)).toBe(true)
    expect(depth()?.visible).toBe(true)

    look.apply(25)
    expect(wires().every(w => w.visible)).toBe(true)
    // Below 50% (wireframe mode), the depth pre-pass turns off so invisible hulls write no depth.
    expect(depth()?.visible).toBe(false)
    // wireLines live under target.object and are sorted by WaterEffects.sortVehicleAcross once, never double-registered.
    for (const w of wires()) expect(trackedAcrossWater().has(w)).toBe(false)
    const { instanceStart, instanceEnd } = wires()[0].geometry.attributes
    const { data } = instanceStart as InterleavedBufferAttribute
    expect((instanceEnd as InterleavedBufferAttribute).data).toBe(data)
    const ends = data.array as Float32Array
    const width = featureEdges(geometry)!.count * 3 // xyz per endpoint
    const box = (i: number) => ends.subarray(i * width, (i + 1) * width)
    const uploaded = ends.slice()
    const version = data.version
    data.clearUpdateRanges() // Simulate acknowledging only the initial upload.
    const translated = (x: number) => uploaded.subarray(0, width).map((v, i) => i % 3 === 0 ? v + x : v)
    expect(box(1)).toEqual(translated(3))

    // A skipped draw must not strand the first box at its old position when the second changes.
    const checkPending = () => {
      expect(box(0)).toEqual(translated(-2))
      const replay = uploaded.slice()
      for (const { start, count } of data.updateRanges) replay.set(ends.subarray(start, start + count), start)
      expect(data.version).toBeGreaterThan(version)
      expect(replay).toEqual(ends)
    }
    source.setMatrixAt(0, new Matrix4().makeTranslation(-2, 0, 0))
    look.apply(25)
    expect(box(0)).toEqual(translated(-2))
    source.count = 1
    look.apply(25)
    expect(box(1)).toEqual(new Float32Array(width))
    checkPending()

    source.count = 2
    source.setMatrixAt(1, new Matrix4().makeTranslation(5, 0, 0))
    look.apply(25)
    expect(box(1)).toEqual(translated(5))
    checkPending()
    expect(scans()).toHaveLength(0)

    // Bug: fittings other systems draw on the vehicle (its physical headlamps) left solid in a faded
    // view. They read the solid share the look publishes, and it is gone once the look is off.
    expect(object.userData.rideSolid).toBeCloseTo(.25, 9)
    look.apply(0)
    expect(source.layers.mask).toBe(0)
    expect(wires().every(w => !w.visible)).toBe(true)
    expect(depth()?.visible).toBe(false)

    look.restore()
    expect(object.userData.rideSolid).toBeUndefined()
    expect(source.material).toBe(material)
    expect(source.renderOrder).toBe(0)
    expect(source.layers.mask).toBe(1)
    expect(hidden.visible).toBe(false)

    // Full visibility with the vignette off draws the vehicle as authored; with it on, it fades.
    look.apply(100)
    expect(source.material).toBe(material)
    params.set(rideCentreClear.def.id, 60)
    look.apply(100)
    expect(source.material).not.toBe(material)
    params.set(rideCentreClear.def.id, 0)
    look.apply(100)
    expect(source.material).toBe(material)

    look.apply(25)
    look.select({ object: new Group().add(remote), colors })
    expect(source.material).toBe(material)
    expect(source.children).toHaveLength(0)
    expect(object.children.some(o => o instanceof LineSegments2)).toBe(false)
    expect(remote.material).toBe(material)
    look.dispose()
    geometry.dispose()
    material.dispose()
  })

  it('preserves wireLines geometry when only a mesh material swaps during refresh (#408)', () => {
    const matA = new MeshBasicNodeMaterial({ color: 0x336699 })
    const matB = new MeshBasicNodeMaterial({ color: 0x996633 })
    const geometry = new BoxGeometry()
    const body = new Mesh(geometry, matA)
    const object = new Group().add(body)
    const look = new RideVehicleLook()
    look.select({ object, colors: { accent: 0x9bcaff, body: 0x112231 } })
    try {
      const initial = [...look.precompileMeshes()].filter((o): o is LineSegments2 => o instanceof LineSegments2)
      expect(initial).toHaveLength(2)
      const wireGeom = initial[0].geometry
      let disposed = 0
      wireGeom.addEventListener('dispose', () => { disposed++ })

      // Showroom tier preview swaps material without changing geometry or instance count.
      body.material = matB
      const afterSwap = [...look.precompileMeshes()].filter((o): o is LineSegments2 => o instanceof LineSegments2)
      expect(afterSwap).toEqual(initial)
      expect(afterSwap[0].geometry).toBe(wireGeom)
      expect(afterSwap[1].geometry).toBe(wireGeom)
      expect(disposed).toBe(0)

      // Restoring the original material also preserves wireLines geometry.
      body.material = matA
      const afterRestore = [...look.precompileMeshes()].filter((o): o is LineSegments2 => o instanceof LineSegments2)
      expect(afterRestore[0].geometry).toBe(wireGeom)
      expect(disposed).toBe(0)
    } finally {
      look.dispose()
      geometry.dispose()
      matA.dispose()
      matB.dispose()
    }
  })

  // Bug: the cabin's seats and dash drawn as wire ("ultra clean" is the owner's phrase).
  it('draws no wire on the cabin, a separate part or a merged surface', () => {
    const shell = new MeshBasicNodeMaterial(), seat = new MeshBasicNodeMaterial()
    const body = new Mesh(new BoxGeometry(), shell), cabin = new Mesh(new BoxGeometry(), seat)
    const object = new Group().add(body, cabin)
    markRideInterior(object, m => m === seat)
    expect(cabin.userData.rideInterior).toBe(true)
    const look = new RideVehicleLook()
    look.select({ object, colors: { accent: 0xffffff, body: 0 } })
    look.apply(25)
    const line = object.children.find((o): o is LineSegments2 => o instanceof LineSegments2)!
    // Only the shell's 12 box edges: the cabin box adds none.
    expect((line.geometry.attributes.instanceStart as unknown as { count: number }).count).toBe(12)
    // Bug: from the seat the cabin's depth hid the shell's outline. A cabin part writes no depth.
    const depthOf = (m: Mesh) => m.children.find(o => (o as Mesh).material && ((o as Mesh).material as MeshBasicNodeMaterial).colorWrite === false) as Mesh | undefined
    expect(depthOf(body)).toBeDefined()
    expect(depthOf(cabin)).toBeUndefined()
    look.dispose()
    // A merged body: its cabin surface (surfaceId 1) draws no edges.
    const merged = new BoxGeometry().toNonIndexed()
    const ids = new Float32Array(merged.attributes.position.count)
    for (let i = 0; i < ids.length; i++) ids[i] = i < ids.length / 2 ? 0 : 1
    merged.setAttribute('surfaceId', new BufferAttribute(ids, 1))
    const full = featureEdges(merged.clone())!.count
    merged.userData.rideInteriorSurfaces = new Set([1])
    expect(featureEdges(merged)!.count).toBeLessThan(full)
    // ...and its depth copy discards the cabin surface.
    const mergedMesh = new Mesh(merged, new MeshBasicNodeMaterial())
    const look2 = new RideVehicleLook()
    look2.select({ object: new Group().add(mergedMesh), colors: { accent: 0xffffff, body: 0 } })
    look2.apply(50)
    const mergedDepth = depthOf(mergedMesh)!.material as MeshBasicNodeMaterial
    expect(mergedDepth.alphaTest).toBe(.5)
    expect(mergedDepth.opacityNode).toBeTruthy()
    look2.dispose()
  })

  // Bug: a part that writes its own output (the jet's thruster plumes) staying solid.
  it('fades a material that writes its own output', () => {
    const plume = new MeshBasicNodeMaterial({ transparent: true })
    // Premultiplied, as the jet's plumes: the colour is added whatever the alpha, so it must be scaled too.
    plume.blending = CustomBlending; plume.blendSrc = OneFactor
    plume.outputNode = vec4(1, 1, 1, 1)
    const mesh = new Mesh(new BoxGeometry(), plume)
    const look = new RideVehicleLook()
    look.select({ object: new Group().add(mesh), colors: { accent: 0xffffff, body: 0 } })
    look.apply(50)
    const fade = mesh.material as MeshBasicNodeMaterial
    expect(fade).not.toBe(plume)
    expect(fade.outputNode).not.toBe(plume.outputNode)
    look.dispose()
  })

  // Bug: Line2NodeMaterial already divides viewport by screenDPR, so multiplying linewidth by dpr
  // doubled widths on 2x screens and tripled them on 3x phones.
  it('passes CSS-pixel wireframe widths directly without multiplying by devicePixelRatio', () => {
    vi.stubGlobal('window', { devicePixelRatio: 3 })
    const body = new Mesh(new BoxGeometry(), new MeshBasicNodeMaterial())
    const object = new Group().add(body)
    const look = new RideVehicleLook()
    look.select({ object, colors: { accent: 0x38f5a0, body: 0x15191e } })
    look.apply(25)
    const lines = object.children.filter((o): o is LineSegments2 => o instanceof LineSegments2)
    expect(lines).toHaveLength(2)
    const [halo, core] = lines
    expect((halo.material as Line2NodeMaterial).linewidth).toBe(HALO_WIDTH)
    expect((core.material as Line2NodeMaterial).linewidth).toBe(WIRE_WIDTH)
    look.dispose()
  })

  // Bug: DEPTH_ORDER = -1.5 drew before transparent world FX (spray, wakes, underwater bubbles/motes/fauna,
  // headlight cones, headlamp glare, trails, markers) and punched a hull-shaped hole through them.
  it('orders ride depth and fade after transparent world FX, stays under water when shifted, and gates depth by peak visibility', () => {
    // Strictly after all world transparent FX (including headlamp glare 6, ItMarker 10, HillMarker 10..12).
    expect(DEPTH_ORDER).toBeGreaterThan(GLARE_ORDER)
    expect(DEPTH_ORDER).toBeGreaterThan(12)
    expect(FADE_ORDER).toBeGreaterThan(DEPTH_ORDER)
    expect(HALO_ORDER).toBeGreaterThan(FADE_ORDER)
    expect(WIRE_ORDER).toBeGreaterThan(HALO_ORDER)
    // Shifted across the water surface, the whole ride band stays strictly below WATER_RENDER_ORDER (-2)
    // and strictly above shifted transparent FX (max 12).
    expect(orderFor(WIRE_ORDER, true)).toBeLessThan(WATER_RENDER_ORDER)
    expect(orderFor(DEPTH_ORDER, true)).toBeGreaterThan(orderFor(12, true))

    const opaque = new Mesh(new BoxGeometry(), new MeshBasicNodeMaterial())
    const canopy = new Mesh(new BoxGeometry(), new MeshBasicNodeMaterial({ transparent: true, opacity: 0.2 }))
    canopy.renderOrder = 2
    const object = new Group().add(opaque, canopy)
    const look = new RideVehicleLook()
    look.select({ object, colors: { accent: 0x9bcaff, body: 0x112231 } })
    const depth = () => opaque.children.find(o => (o as Mesh).material && ((o as Mesh).material as MeshBasicNodeMaterial).colorWrite === false) as Mesh | undefined

    // Beta's 70/10 vignette at 100% keeps peakSolid = 0.9 >= 0.5: depth active at DEPTH_ORDER, opaque hull at FADE_ORDER, canopy untouched.
    params.set(rideCentreClear.def.id, 70)
    params.set(rideEdgeClear.def.id, 10)
    look.apply(100)
    expect(depth()?.visible).toBe(true)
    expect(depth()?.renderOrder).toBe(DEPTH_ORDER)
    expect(opaque.renderOrder).toBe(FADE_ORDER)
    expect(canopy.renderOrder).toBe(2)

    // Wireframe visibility (3%) and 100/100 fully-clear vignette turn depth off completely.
    look.apply(3)
    expect(depth()?.visible).toBe(false)
    expect(opaque.renderOrder).toBe(FADE_ORDER)
    params.set(rideCentreClear.def.id, 100)
    params.set(rideEdgeClear.def.id, 100)
    look.apply(100)
    expect(depth()?.visible).toBe(false)

    // Restore returns original renderOrder cleanly.
    look.restore()
    expect(opaque.renderOrder).toBe(0)
    expect(canopy.renderOrder).toBe(2)
    expect(depth()?.visible).toBe(false)
    look.dispose()
  })

  // Bug: unmarked cockpit tubs on Hovercraft, Jet, Omega and Tank wrote depth and wire, hiding their own shell outlines.
  it('marks cockpit interiors on Hovercraft, Jet, Omega and Tank consistently', () => {
    const markedSurfaceNames = (root: Group): Set<string> => {
      const names = new Set<string>()
      root.traverse(o => {
        if (!(o instanceof Mesh)) return
        const ids = o.geometry.userData.rideInteriorSurfaces as Set<number> | undefined
        const sources = mergedSurfaces.get(o.material as Material)
        if (!ids || !sources) return
        for (const id of ids) if (sources[id]) names.add(sources[id].name || String(id))
      })
      return names
    }
    const hasInteriorGeometry = (root: Group): boolean => {
      let found = false
      root.traverse(o => {
        if (o instanceof Mesh && ((o.geometry.userData.rideInteriorSurfaces as Set<number> | undefined)?.size || o.userData.rideInterior)) found = true
      })
      return found
    }

    // Hovercraft (both fresh build and cached build paths).
    const hoverA = new HoverBody(LOWWING_SPEC, 0, true)
    const hoverB = new HoverBody(LOWWING_SPEC, 0, true)
    expect(hasInteriorGeometry(hoverA.object)).toBe(true)
    expect(hasInteriorGeometry(hoverB.object)).toBe(true)
    hoverA.dispose()
    hoverB.dispose()

    // Jet (both unoptimized and optimized / cached paths).
    const jetA = new NextJet(SHIPPED_JET, 0.5)
    expect(hasInteriorGeometry(jetA.object)).toBe(true)
    jetA.optimize()
    expect(hasInteriorGeometry(jetA.object)).toBe(true)
    const jetB = new NextJet(SHIPPED_JET, 0.5)
    jetB.optimize()
    expect(hasInteriorGeometry(jetB.object)).toBe(true)
    jetA.dispose()
    jetB.dispose()

    // Omega: interior cabin, seats, dash screen and steering wheel marked; exterior trim kept out.
    const omega = new OmegaBody()
    const omegaMarked = markedSurfaceNames(omega.object)
    expect(omegaMarked.has('cabin')).toBe(true)
    expect(omegaMarked.has('seat')).toBe(true)
    expect(omegaMarked.has('lamp')).toBe(true)
    expect(omegaMarked.has('trim')).toBe(false)
    let steerMarked = false
    omega.object.traverse(o => {
      if (o instanceof Mesh && o.parent?.name === 'omega-steering-wheel' && o.userData.rideInterior) steerMarked = true
    })
    expect(steerMarked).toBe(true)
    omega.dispose()

    // Tank: near hull marks 'trim' (cabin liner, floor, bulkheads, seats and dash).
    const design = round7[0]
    const tank = new ExpeditionTank(design.hull(), design.color, design.accent)
    let tankTrimMarked = false
    const trimIndex = SOLIDS.indexOf('trim')
    tank.object.traverse(o => {
      if (o instanceof Mesh && o.name === 'Hull and cabin') {
        const ids = o.geometry.userData.rideInteriorSurfaces as Set<number> | undefined
        if (ids?.has(trimIndex) && ids.size === 1) tankTrimMarked = true
      }
    })
    expect(tankTrimMarked).toBe(true)
    tank.dispose()
  })

  it('uses lightweight shared ride-depth materials and matches source shadow flags on warm copies (#151)', () => {
    const pbrA = new MeshPhysicalNodeMaterial({ color: 0x336699, clearcoat: 1 })
    const pbrB = new MeshStandardNodeMaterial({ color: 0x993333, roughness: 0.4 })
    const geoA = new BoxGeometry().toNonIndexed()
    const geoB = new BoxGeometry().toNonIndexed()
    const idsA = new Float32Array(geoA.attributes.position.count).fill(0)
    const idsB = new Float32Array(geoB.attributes.position.count).fill(2)
    geoA.setAttribute('surfaceId', new BufferAttribute(idsA, 1))
    geoB.setAttribute('surfaceId', new BufferAttribute(idsB, 1))
    geoA.userData.rideInteriorSurfaces = new Set([1])
    geoB.userData.rideInteriorSurfaces = new Set([2, 4])

    const meshA = new Mesh(geoA, pbrA)
    const meshB = new Mesh(geoB, pbrB)
    const meshPlain = new Mesh(new BoxGeometry(), pbrB)
    meshA.castShadow = true; meshA.receiveShadow = true
    meshB.castShadow = false; meshB.receiveShadow = true
    meshPlain.castShadow = true; meshPlain.receiveShadow = false
    const object = new Group().add(meshA, meshB, meshPlain)
    const look = new RideVehicleLook()
    look.select({ object, colors: { accent: 0x9bcaff, body: 0x112231 } })
    try {
      const precompiled = [...look.precompileMeshes()]
      const depthOf = (m: Mesh) => m.children.find(o => (o as Mesh).material && ((o as Mesh).material as Material).colorWrite === false) as Mesh
      const warmOf = (m: Mesh) => m.children.find(o => (o as Mesh).material && ((o as Mesh).material as Material).colorWrite !== false) as Mesh

      // Non-inline fade warm copies stay out of CSM shadow passes; live apply() matches by
      // temporarily disabling source shadows and restore() puts original flags back (#151).
      expect(warmOf(meshA).castShadow).toBe(false)
      expect(warmOf(meshA).receiveShadow).toBe(false)
      expect(warmOf(meshB).castShadow).toBe(false)
      expect(warmOf(meshB).receiveShadow).toBe(false)
      expect(warmOf(meshPlain).castShadow).toBe(false)
      expect(warmOf(meshPlain).receiveShadow).toBe(false)
      look.apply(60)
      expect(meshA.castShadow).toBe(false)
      expect(meshA.receiveShadow).toBe(false)
      expect(meshB.receiveShadow).toBe(false)
      expect(meshPlain.castShadow).toBe(false)
      look.restore()
      expect(meshA.castShadow).toBe(true)
      expect(meshA.receiveShadow).toBe(true)
      expect(meshB.castShadow).toBe(false)
      expect(meshB.receiveShadow).toBe(true)
      expect(meshPlain.castShadow).toBe(true)
      expect(meshPlain.receiveShadow).toBe(false)
      expect(precompiled.length).toBeGreaterThan(0)

      // Different PBR materials and interior sets share lightweight MeshBasicNodeMaterial ride-depth shaders.
      const depthA = depthOf(meshA)
      const depthB = depthOf(meshB)
      const depthPlain = depthOf(meshPlain)
      expect(depthA.material).toBeInstanceOf(MeshBasicNodeMaterial)
      expect(depthA.material).toBe(depthB.material)
      expect((depthA.material as Material).name).toBe('ride-depth-interior')
      expect(depthA.userData.rideInteriorMask).toBe(1 << 1)
      expect(depthB.userData.rideInteriorMask).toBe((1 << 2) | (1 << 4))
      expect(depthPlain.material).toBeInstanceOf(MeshBasicNodeMaterial)
      expect((depthPlain.material as Material).name).toBe('ride-depth')

      for (const [lang, Builder] of [['wgsl', WGSLNodeBuilder], ['glsl', GLSLNodeBuilder]] as const) {
        for (const d of [depthA, depthPlain]) {
          const st = buildStages(d, Builder)
          expect(shaderScopeErrors(st.vertex, st.fragment, lang), `${(d.material as Material).name} (${lang})`).toEqual([])
        }
      }
      // Verify ride-depth WGSL is genuinely lightweight (not a cloned 70 KB PBR shader).
      const plainWgsl = buildStages(depthPlain, WGSLNodeBuilder)
      expect(plainWgsl.fragment.length).toBeLessThan(8_000)

      // DoubleSide gets its own cached depth material.
      const dsMat = new MeshStandardNodeMaterial({ side: DoubleSide })
      const dsMesh = new Mesh(new BoxGeometry(), dsMat)
      object.add(dsMesh)
      look.apply(75)
      expect(depthOf(dsMesh).material).not.toBe(depthPlain.material)
      expect((depthOf(dsMesh).material as Material).side).toBe(DoubleSide)
      dsMesh.geometry.dispose()
      dsMat.dispose()
    } finally {
      look.dispose()
      geoA.dispose()
      geoB.dispose()
      meshPlain.geometry.dispose()
      pbrA.dispose()
      pbrB.dispose()
    }
  })

  it('reuses rideFadeInline transparent materials without cloning and isolates per-object fade across vehicles (#151)', () => {
    const sharedMat = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false })
    sharedMat.forceSinglePass = true
    sharedMat.outputNode = vec4(1, 0.5, 0.25, 0.8)
    applyInlineRideFade(sharedMat, 'premultiplied')
    expect(sharedMat.userData.rideFadeInline).toBe(true)

    let disposed = 0
    sharedMat.addEventListener('dispose', () => { disposed++ })

    const localMesh = new Mesh(new BoxGeometry(), sharedMat)
    const remoteMesh = new Mesh(new BoxGeometry(), sharedMat)
    const localRoot = new Group().add(localMesh)
    const look = new RideVehicleLook()
    look.select({ object: localRoot, colors: { accent: 0x9bcaff, body: 0x112231 } })
    try {
      params.set(rideCentreClear.def.id, 70)
      params.set(rideEdgeClear.def.id, 10)
      look.apply(60)
      // Same shared material instance (zero Ride-fade clone pipeline).
      expect(localMesh.material).toBe(sharedMat)
      expect(remoteMesh.material).toBe(sharedMat)
      // Local mesh gets the active fade state; remote mesh stays untouched (reads RIDE_FADE_NONE).
      expect(localMesh.userData.rideFade).toMatchObject({ x: 0.6, y: 0.7, z: 0.1 })
      expect(remoteMesh.userData.rideFade).toBeUndefined()
      expect(RIDE_FADE_NONE).toMatchObject({ x: 1, y: 0, z: 0 })

      for (const [lang, Builder] of [['wgsl', WGSLNodeBuilder], ['glsl', GLSLNodeBuilder]] as const) {
        const st = buildStages(localMesh, Builder)
        expect(shaderScopeErrors(st.vertex, st.fragment, lang), `rideFadeInline (${lang})`).toEqual([])
      }

      look.restore()
      expect(localMesh.userData.rideFade).toBeUndefined()
      // Switching targets or disposing RideVehicleLook must never dispose the shared authored material.
      look.select(undefined)
      look.dispose()
      expect(disposed).toBe(0)
    } finally {
      localMesh.geometry.dispose()
      remoteMesh.geometry.dispose()
      sharedMat.dispose()
    }
  })

  it('uses lightweight shared ride-fade shaders and unified curved Line2NodeMaterial across vehicles (#151)', () => {
    const pbrA = new MeshPhysicalNodeMaterial({ color: 0x336699, clearcoat: 1 })
    const pbrB = new MeshStandardNodeMaterial({ color: 0x993333, roughness: 0.4 })
    const pbrC = new MeshStandardNodeMaterial({ color: 0x228844, roughness: 0.6 })
    const dsMat = new MeshStandardNodeMaterial({ color: 0xaa8822, side: DoubleSide })

    const palGeoA = new BoxGeometry().toNonIndexed()
    const palGeoB = new BoxGeometry().toNonIndexed()
    palGeoA.setAttribute('surfaceId', new BufferAttribute(new Float32Array(palGeoA.attributes.position.count).fill(0), 1))
    palGeoB.setAttribute('surfaceId', new BufferAttribute(new Float32Array(palGeoB.attributes.position.count).fill(1), 1))

    const palMeshA = new Mesh(palGeoA, pbrA)
    const palMeshB = new Mesh(palGeoB, pbrB)
    const solidMeshA = new Mesh(new BoxGeometry(), pbrB)
    const solidMeshB = new InstancedMesh(new BoxGeometry(), pbrC, 2)
    const dsMesh = new Mesh(new BoxGeometry(), dsMat)
    const root1 = new Group().add(palMeshA, palMeshB, solidMeshA, solidMeshB, dsMesh)

    const palGeo2 = new BoxGeometry().toNonIndexed()
    palGeo2.setAttribute('surfaceId', new BufferAttribute(new Float32Array(palGeo2.attributes.position.count).fill(0), 1))
    const palMesh2 = new Mesh(palGeo2, pbrA)
    const solidMesh2 = new Mesh(new BoxGeometry(), pbrC)
    const root2 = new Group().add(palMesh2, solidMesh2)

    const look1 = new RideVehicleLook()
    const look2 = new RideVehicleLook()
    look1.select({ object: root1, colors: { accent: 0x9bcaff, body: 0x112231 } })
    look2.select({ object: root2, colors: { accent: 0xffaa44, body: 0x221111 } })
    try {
      look1.apply(60)
      look2.apply(60)

      // Palette meshes share one lightweight MeshBasicNodeMaterial; solid opaque meshes share another.
      expect(palMeshA.material).toBeInstanceOf(MeshBasicNodeMaterial)
      expect(palMeshA.material).toBe(palMeshB.material)
      expect((palMeshA.material as Material).name).toBe('ride-fade-palette')
      expect(solidMeshA.material).toBeInstanceOf(MeshBasicNodeMaterial)
      expect(solidMeshA.material).toBe(solidMeshB.material)
      expect((solidMeshA.material as Material).name).toBe('ride-fade-solid')
      expect(dsMesh.material).toBeInstanceOf(MeshBasicNodeMaterial)
      expect(dsMesh.material).not.toBe(solidMeshA.material)
      expect((dsMesh.material as Material).side).toBe(DoubleSide)

      // Wire/halo Line2NodeMaterial apply planet curve immediately so world-warmed and parked-warmed match.
      const wires1 = root1.children.filter((o): o is LineSegments2 => o instanceof LineSegments2)
      const wires2 = root2.children.filter((o): o is LineSegments2 => o instanceof LineSegments2)
      expect(wires1).toHaveLength(2)
      expect(wires2).toHaveLength(2)
      for (const w of [...wires1, ...wires2]) {
        expect((w.material as Material & { curved?: boolean }).curved).toBe(true)
        expect((w.material as Material & { fog?: boolean }).fog).toBe(false)
      }

      // Separate RideVehicleLook instances emit byte-for-byte identical compact WGSL and valid GLSL.
      const pal1Wgsl = buildStages(palMeshA, WGSLNodeBuilder)
      const pal2Wgsl = buildStages(palMesh2, WGSLNodeBuilder)
      const sol1Wgsl = buildStages(solidMeshA, WGSLNodeBuilder)
      const sol2Wgsl = buildStages(solidMesh2, WGSLNodeBuilder)
      const instWgsl = buildStages(solidMeshB, WGSLNodeBuilder)
      expect(pal1Wgsl.vertex).toBe(pal2Wgsl.vertex)
      expect(pal1Wgsl.fragment).toBe(pal2Wgsl.fragment)
      expect(sol1Wgsl.vertex).toBe(sol2Wgsl.vertex)
      expect(sol1Wgsl.fragment).toBe(sol2Wgsl.fragment)
      expect(pal1Wgsl.fragment.length).toBeLessThan(12_000)
      expect(sol1Wgsl.fragment.length).toBeLessThan(10_000)
      for (const [label, st] of [['ride-fade-palette', pal1Wgsl], ['ride-fade-solid', sol1Wgsl], ['ride-fade-inst', instWgsl]] as const) {
        expect(shaderScopeErrors(st.vertex, st.fragment, 'wgsl'), `${label} (wgsl)`).toEqual([])
      }
      for (const [label, m] of [['ride-fade-palette', palMeshA], ['ride-fade-solid', solidMeshA], ['ride-fade-inst', solidMeshB]] as const) {
        const st = buildStages(m, GLSLNodeBuilder)
        expect(shaderScopeErrors(st.vertex, st.fragment, 'glsl'), `${label} (glsl)`).toEqual([])
      }

      // Disposing look1 disposes each shared fade material exactly once and leaves originals untouched.
      const palFade = palMeshA.material as Material
      const solFade = solidMeshA.material as Material
      let palDisposes = 0, solDisposes = 0, origDisposes = 0
      palFade.addEventListener('dispose', () => { palDisposes++ })
      solFade.addEventListener('dispose', () => { solDisposes++ })
      pbrA.addEventListener('dispose', () => { origDisposes++ })
      look1.dispose()
      expect(palDisposes).toBe(1)
      expect(solDisposes).toBe(1)
      expect(origDisposes).toBe(0)
    } finally {
      look1.dispose()
      look2.dispose()
      palGeoA.dispose(); palGeoB.dispose(); palGeo2.dispose()
      solidMeshA.geometry.dispose(); solidMeshB.geometry.dispose(); solidMesh2.geometry.dispose(); dsMesh.geometry.dispose()
      pbrA.dispose(); pbrB.dispose(); pbrC.dispose(); dsMat.dispose()
    }
  })
})
