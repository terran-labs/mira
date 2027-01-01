import { afterEach, describe, expect, it, vi } from 'vitest'
import { BoxGeometry, GLSLNodeBuilder, Group, InstancedMesh, type Material, Matrix4, Mesh, MeshBasicNodeMaterial, MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, PerspectiveCamera, PlaneGeometry, WGSLNodeBuilder } from 'three/webgpu'
import { float, uv, vec3, vec4 } from 'three/tsl'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { params } from '../../shared/params'
import { ChaseCamera, camMode, type CameraVehicle } from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { RideHullOverlayPass, buildRideOverlayCompositeNode } from '../../src/fx/post/rideHullOverlay'
import {
  RIDE_FADE_NONE,
  RIDE_HULL_LAYER,
  RIDE_VIGNETTE_FEATHER,
  RIDE_VIGNETTE_INNER_DEFAULT,
  RIDE_VIGNETTE_OUTER_DEFAULT,
  RideVehicleLook,
  RideVisibilityPreference,
  applyInlineRideFade,
  resetRideOverlayState,
  rideCentreClear,
  rideEdgeClear,
  rideOverlayState,
  rideVehicleVisibility,
  rideVignetteClear,
  rideVignetteOpacity,
  rideVignetteSize,
  rideVisibilityMix,
} from '../../src/vehicles/effects/rideVisibility'
import { HoverBody } from '../../src/vehicles/hover/HoverBody'
import { LOWWING_SPEC } from '../../src/vehicles/hover/lowwing'
import { MovingBatch } from '../../src/vehicles/jetgen/MovingBatch'
import { NextJet } from '../../src/vehicles/jetgen/NextJet'
import { SHIPPED_JET } from '../../src/vehicles/jetgen/shipped'
import { OmegaBody } from '../../src/vehicles/omega/omegaBody'
import { GeckoDriver } from '../../src/vehicles/drivers/GeckoDriver'
import { ReyRig } from '../../src/vehicles/rey/ReyRig'
import { mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'
import { ExpeditionTank, SOLIDS } from '../../src/vehicles/tank/kit'
import { round7 } from '../../src/vehicles/tankDesigns/round7'

const id = rideVehicleVisibility.def.id

afterEach(() => {
  vi.unstubAllGlobals()
  params.set(id, rideVehicleVisibility.def.default)
  params.set(camMode.def.id, 0)
  params.set(rideCentreClear.def.id, rideCentreClear.def.default)
  params.set(rideEdgeClear.def.id, rideEdgeClear.def.default)
  params.set(rideVignetteSize.def.id, rideVignetteSize.def.default)
  resetRideOverlayState()
})

describe('ride vehicle visibility and isolated outer contour (#653)', () => {
  it('keeps the road clear and the rim visible, with a continuous fade from native paint (#1452)', () => {
    const opacity = (percent: number) => {
      const { solid } = rideVisibilityMix(percent)
      const { centre, edge } = rideVignetteClear(percent)
      return [solid * (1 - centre), solid * (1 - edge)]
    }
    const [centre, edge] = opacity(80)
    expect(centre).toBeGreaterThanOrEqual(0.04)
    expect(centre).toBeLessThanOrEqual(0.10)
    expect(edge).toBeGreaterThanOrEqual(0.80)
    expect(edge).toBeLessThanOrEqual(0.88)
    expect(opacity(0)).toEqual([0, 0])
    expect(opacity(100)).toEqual([1, 1])
    expect(Math.min(...opacity(99))).toBeGreaterThan(0.98)
    expect(rideVignetteClear(80, 25, 75)).toEqual({ centre: 0.25, edge: 0.75 })
  })

  it('doubles the central clear vignette radius to ~2x with smooth feathering and propagates camera.rideVignetteSize to hull and inline fade (#1689)', () => {
    const inner = rideVignetteSize.def.default / 100
    expect(inner).toBeCloseTo(RIDE_VIGNETTE_INNER_DEFAULT, 6)
    expect(inner).toBeGreaterThanOrEqual(0.6)
    expect(RIDE_VIGNETTE_OUTER_DEFAULT).toBeCloseTo(inner + RIDE_VIGNETTE_FEATHER, 6)

    const { solid } = rideVisibilityMix(80)
    const { centre, edge } = rideVignetteClear(80)

    // Entire expanded central window (up to inner = 0.66) stays cleared at centreClear,
    // doubling the prior 0.33 radius sightline while feathering smoothly out to outer = 1.32.
    const atCentre = rideVignetteOpacity(0, solid, centre, edge, inner)
    const atOldEdge = rideVignetteOpacity(0.58, solid, centre, edge, inner)
    const atInner = rideVignetteOpacity(inner, solid, centre, edge, inner)
    const atMidFeather = rideVignetteOpacity(inner + RIDE_VIGNETTE_FEATHER * 0.5, solid, centre, edge, inner)
    const atOuter = rideVignetteOpacity(RIDE_VIGNETTE_OUTER_DEFAULT, solid, centre, edge, inner)
    expect(atOldEdge).toBeCloseTo(atCentre, 6)
    expect(atInner).toBeCloseTo(atCentre, 6)
    expect(atMidFeather).toBeGreaterThan(atInner + 0.2)
    expect(atMidFeather).toBeLessThan(atOuter - 0.2)
    expect(atOuter).toBeCloseTo(solid * (1 - edge), 6)

    // Monotonic, smooth feathering across the entire radial span with no hard step jump.
    let prev = atCentre
    for (let i = 1; i <= 140; i++) {
      const r = i * 0.01
      const cur = rideVignetteOpacity(r, solid, centre, edge, inner)
      expect(cur).toBeGreaterThanOrEqual(prev - 1e-12)
      expect(cur - prev).toBeLessThan(0.03)
      prev = cur
    }

    // Live parameter propagates to both RIDE_HULL_LAYER overlay state and inline transparent rideFade.w.
    const hull = new Mesh(new BoxGeometry(), new MeshStandardNodeMaterial({ color: 0x336699 }))
    const glassMat = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false })
    applyInlineRideFade(glassMat, 'alpha')
    const glass = new Mesh(new BoxGeometry(), glassMat)
    const root = new Group().add(hull, glass)
    const look = new RideVehicleLook()
    look.select({ object: root, colors: { accent: 0x49e6ff, body: 0x112231 } })
    try {
      params.set(rideVignetteSize.def.id, 66)
      look.apply(80)
      expect(rideOverlayState.vignetteInner).toBeCloseTo(0.66, 6)
      expect((glass.userData.rideFade as { w: number }).w).toBeCloseTo(0.66, 6)

      params.set(rideVignetteSize.def.id, 50)
      look.apply(80)
      expect(rideOverlayState.vignetteInner).toBeCloseTo(0.5, 6)
      expect((glass.userData.rideFade as { w: number }).w).toBeCloseTo(0.5, 6)
    } finally {
      look.dispose()
      hull.geometry.dispose()
      ;(hull.material as Material).dispose()
      glass.geometry.dispose()
      glassMat.dispose()
    }
  })

  it('is solid at 100%, gone at 0% and only ever fades in between', () => {
    expect(rideVisibilityMix(100)).toEqual({ solid: 1, contour: 0 })
    expect(rideVisibilityMix(0)).toEqual({ solid: 0, contour: 0 })
    // Lamp blobs are drawn until the hull is under 0.995 solid: the first step off 100% must hide them.
    expect(rideVisibilityMix(99).solid).toBeLessThan(0.995)
    let prevSolid = 1
    for (let p = 100; p >= 0; p -= 1) {
      const { solid, contour } = rideVisibilityMix(p)
      expect(solid, `monotonic solid at ${p}%`).toBeLessThanOrEqual(prevSolid + 1e-12)
      expect(contour, `contour at ${p}%`).toBeGreaterThanOrEqual(0)
      prevSolid = solid
    }
    // At 100% nothing is cleared, whatever the two clear settings say.
    expect(rideVignetteClear(100, 70, 10)).toEqual({ centre: 0, edge: 0 })
  })

  it('restores 100% native opaque PBR with shadows at 100% even when rideCentreClear is 70', () => {
    const pbr = new MeshPhysicalNodeMaterial({ color: 0x336699, clearcoat: 1 })
    const hull = new Mesh(new BoxGeometry(), pbr)
    hull.castShadow = true
    hull.receiveShadow = true
    const object = new Group().add(hull)
    const look = new RideVehicleLook()
    look.select({ object, colors: { accent: 0x49e6ff, body: 0x112231 } })
    try {
      params.set(rideCentreClear.def.id, 70)
      params.set(rideEdgeClear.def.id, 10)

      // Enter fade first, then return to 100%: must restore unconditionally!
      look.apply(50)
      expect(rideOverlayState.active).toBe(true)
      expect(hull.layers.mask).toBe(1 << RIDE_HULL_LAYER)
      expect(hull.castShadow).toBe(false)
      expect(hull.receiveShadow).toBe(true)
      expect(hull.material).toBe(pbr)
      expect(object.userData.rideSolid).toBeCloseTo(rideVisibilityMix(50).solid, 6)

      look.apply(100)
      expect(rideOverlayState.active).toBe(false)
      expect(hull.layers.mask).toBe(1)
      expect(hull.castShadow).toBe(true)
      expect(hull.receiveShadow).toBe(true)
      expect(hull.material).toBe(pbr)
      expect(object.userData.rideSolid).toBeUndefined()
    } finally {
      look.dispose()
      hull.geometry.dispose()
      pbr.dispose()
    }
  })

  it('hides physical headlamps at < 99.5% and suppresses rideInterior meshes at < 100%', () => {
    const hullMat = new MeshStandardNodeMaterial({ color: 0x335577 })
    const seatMat = new MeshStandardNodeMaterial({ color: 0x222222 })
    const hull = new Mesh(new BoxGeometry(), hullMat)
    const seat = new Mesh(new BoxGeometry(), seatMat)
    seat.userData.rideInterior = true
    const object = new Group().add(hull, seat)
    const look = new RideVehicleLook()
    look.select({ object, colors: { accent: 0x88ccff, body: 0x223344 } })
    try {
      look.apply(99)
      expect(object.userData.rideSolid).toBeLessThan(0.995)
      expect(hull.layers.mask).toBe(1 << RIDE_HULL_LAYER)
      expect(seat.layers.mask).toBe(0)

      look.apply(20)
      expect(rideOverlayState.active).toBe(true)
      expect(hull.layers.mask).toBe(1 << RIDE_HULL_LAYER)
      expect(seat.layers.mask).toBe(0)

      look.apply(0)
      expect(rideOverlayState.active).toBe(false)
      expect(hull.layers.mask).toBe(0)
      expect(seat.layers.mask).toBe(0)
      expect(object.userData.rideSolid).toBe(0)

      look.apply(100)
      expect(rideOverlayState.active).toBe(false)
      expect(hull.layers.mask).toBe(1)
      expect(seat.layers.mask).toBe(1)
      expect(object.userData.rideSolid).toBeUndefined()
    } finally {
      look.dispose()
      hull.geometry.dispose()
      seat.geometry.dispose()
      hullMat.dispose()
      seatMat.dispose()
    }
  })

  it('shares ride visibility globally across all vehicles and persists across reload (#679)', () => {
    const entries = new Map<string, string>([
      // Legacy per-vehicle entries must not pin players back to 100% or cause per-vehicle resets.
      ['mira.camera.rideVehicleVisibility.buggy', '100'],
      ['mira.camera.rideVehicleVisibility.omega', '100'],
    ])
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
    })
    params.set(id, rideVehicleVisibility.def.default)
    const prefs = new RideVisibilityPreference()
    prefs.select('buggy')
    expect(rideVehicleVisibility.value).toBe(rideVehicleVisibility.def.default)

    params.set(id, 40)
    for (const kind of ['omega', 'cyber', 'hovercraft', 'jet', 'rey', 'buggy']) {
      prefs.select(kind)
      expect(rideVehicleVisibility.value, `preserved across swap to ${kind}`).toBe(40)
    }
    expect(entries.get('mira.camera.rideVehicleVisibility')).toBe('40')
    prefs.dispose()

    // Simulate a fresh page load starting from the default.
    params.set(id, rideVehicleVisibility.def.default)
    const reloaded = new RideVisibilityPreference()
    expect(rideVehicleVisibility.value).toBe(40)
    reloaded.select('omega')
    expect(rideVehicleVisibility.value).toBe(40)
    reloaded.dispose()
  })

  it('leaves remote, pre-hidden, and MovingBatch transform handles untouched with zero cloned opaque pipelines', () => {
    const material = new MeshStandardNodeMaterial({ color: 0x336699 })
    const geometry = new BoxGeometry()
    const source = new InstancedMesh(geometry, material, 2)
    source.setMatrixAt(1, new Matrix4().makeTranslation(3, 0, 0))
    const remote = new Mesh(geometry, material)
    const preHidden = new Mesh(geometry, material)
    preHidden.layers.disableAll()
    const handle = new Mesh(new BoxGeometry(), material)
    const gear = new Group().add(handle)
    const batch = new MovingBatch(gear, [handle], 'gear')
    const object = new Group().add(source, preHidden, gear)
    const look = new RideVehicleLook()
    look.select({ object, colors: { accent: 0x9bcaff, body: 0x112231 } })
    try {
      // Zero extra warm/depth/wire children on opaque hulls.
      expect([...look.precompileMeshes()]).toHaveLength(0)

      look.apply(50)
      expect(source.material).toBe(material)
      expect(remote.material).toBe(material)
      expect(source.layers.mask).toBe(1 << RIDE_HULL_LAYER)
      expect(remote.layers.mask).toBe(1)
      expect(preHidden.layers.mask).toBe(0)
      expect(handle.visible).toBe(false)
      expect(handle.children).toHaveLength(0)

      look.restore()
      expect(source.layers.mask).toBe(1)
      expect(preHidden.layers.mask).toBe(0)
      expect(rideOverlayState.active).toBe(false)
    } finally {
      look.dispose()
      batch.dispose()
      geometry.dispose()
      handle.geometry.dispose()
      material.dispose()
    }
  })

  it('reuses rideFadeInline transparent materials on layer 0 without cloning and isolates per-object fade across vehicles', () => {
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
      look.apply(50)
      // Transparent part stays on layer 0 (scenePass) with same shared material instance.
      expect(localMesh.layers.mask).toBe(1)
      expect(localMesh.material).toBe(sharedMat)
      expect(remoteMesh.material).toBe(sharedMat)
      expect(localMesh.userData.rideFade).toMatchObject({ x: rideVisibilityMix(50).solid, y: rideVignetteClear(50, 70, 10).centre, z: rideVignetteClear(50, 70, 10).edge })
      expect(remoteMesh.userData.rideFade).toBeUndefined()
      expect(RIDE_FADE_NONE).toMatchObject({ x: 1, y: 0, z: 0 })

      for (const [lang, Builder] of [['wgsl', WGSLNodeBuilder], ['glsl', GLSLNodeBuilder]] as const) {
        const st = buildStages(localMesh, Builder)
        expect(shaderScopeErrors(st.vertex, st.fragment, lang), `rideFadeInline (${lang})`).toEqual([])
      }

      look.restore()
      expect(localMesh.userData.rideFade).toBeUndefined()
      look.select(undefined)
      look.dispose()
      expect(disposed).toBe(0)
    } finally {
      localMesh.geometry.dispose()
      remoteMesh.geometry.dispose()
      sharedMat.dispose()
    }
  })

  it('marks cabin interiors on Hovercraft, Jet, Omega and Tank consistently', () => {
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

    const hoverA = new HoverBody(LOWWING_SPEC, 0, true)
    const hoverB = new HoverBody(LOWWING_SPEC, 0, true)
    expect(hasInteriorGeometry(hoverA.object)).toBe(true)
    expect(hasInteriorGeometry(hoverB.object)).toBe(true)
    hoverA.dispose()
    hoverB.dispose()

    const jetA = new NextJet(SHIPPED_JET, 0.5)
    expect(hasInteriorGeometry(jetA.object)).toBe(true)
    jetA.optimize()
    expect(hasInteriorGeometry(jetA.object)).toBe(true)
    const jetB = new NextJet(SHIPPED_JET, 0.5)
    jetB.optimize()
    expect(hasInteriorGeometry(jetB.object)).toBe(true)
    jetA.dispose()
    jetB.dispose()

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

  it('compiles the screen-space outer silhouette composite cleanly to WGSL and GLSL (reversed-Z and standard-Z)', () => {
    const pass = new RideHullOverlayPass()
    const geom = new PlaneGeometry(2, 2)
    try {
      for (const reversedDepth of [true, false]) {
        const mat = new MeshBasicNodeMaterial({ toneMapped: false, fog: false })
        mat.outputNode = vec4(
          buildRideOverlayCompositeNode(vec3(0.2, 0.4, 0.6), uv(), pass.uniforms, {
            sampleSceneDepth: () => float(reversedDepth ? 0.1 : 0.9),
            reversedDepth,
          }),
          float(1),
        )
        const mesh = new Mesh(geom, mat)
        for (const [lang, Builder] of [['wgsl', WGSLNodeBuilder], ['glsl', GLSLNodeBuilder]] as const) {
          const st = buildStages(mesh, Builder)
          expect(shaderScopeErrors(st.vertex, st.fragment, lang), `rideOverlay rev=${reversedDepth} (${lang})`).toEqual([])
        }
        mat.dispose()
      }
    } finally {
      geom.dispose()
      pass.dispose()
    }
  })

  it('hides seated GeckoDriver in local Ride view at 80% and 100%, survives LOD/remount, restores in Chase, and never hides remote drivers (#679)', () => {
    const camera = new PerspectiveCamera(60)
    const chase = new ChaseCamera(
      { camera, input: { suspended: false } } as unknown as Game,
      { heightAt: () => 0 } as unknown as Terrain,
    )
    const localOmega = new OmegaBody()
    const remoteOmega = new OmegaBody()
    const localRoot = new Group().add(localOmega.object)
    const lateGlass = new Mesh(new BoxGeometry(), new MeshStandardNodeMaterial({ color: 0x88bbdd }))
    lateGlass.userData.hideInRide = true
    const vehicle = {
      kind: 'omega',
      camOffset: 3,
      object: localRoot,
      colors: { accent: 0x49e6ff, body: 0x112231 },
      body: { isValid: () => true, linvel: () => ({ x: 0, y: 0, z: 0 }) },
    } as unknown as CameraVehicle

    try {
      expect(localOmega.driver.object.userData.hideInRide).toBe(true)
      expect(localOmega.driver.object.userData.rideDriver).toBe(true)
      expect(localOmega.driver.object.visible).toBe(true)
      expect(remoteOmega.driver.object.visible).toBe(true)

      chase.setVehicle(vehicle)
      params.set(camMode.def.id, 1)
      params.set(id, 80)
      chase.update(1 / 60)

      // Driver is hidden AND excluded from RIDE_HULL_LAYER at the 80% global default.
      expect(localOmega.driver.object.visible).toBe(false)
      expect(remoteOmega.driver.object.visible).toBe(true)
      localOmega.driver.object.traverse(o => {
        if (o instanceof Mesh) expect(o.layers.mask, 'driver mesh suppressed at 80%').toBe(0)
      })

      // Bug caught (#679): LOD setLevel(0) or async sculpted mount flipping near parts visible while in Ride view.
      localOmega.setLevel(0)
      expect(localOmega.driver.object.visible).toBe(false)
      localRoot.add(lateGlass)
      localRoot.userData.ridePartsVersion = 1
      chase.update(1 / 60)
      expect(localOmega.driver.object.visible).toBe(false)
      expect(lateGlass.visible).toBe(false)
      expect(lateGlass.layers.mask).toBe(0)

      // At 100% solid Ride view, seated driver stays hidden (including after an explicit setLevel(0)).
      params.set(id, 100)
      chase.update(1 / 60)
      expect(localOmega.driver.object.visible).toBe(false)
      localOmega.setLevel(0)
      chase.update(1 / 60)
      expect(localOmega.driver.object.visible).toBe(false)

      // Leaving Ride view restores the local driver immediately.
      params.set(camMode.def.id, 0)
      chase.update(1 / 60)
      expect(localOmega.driver.object.visible).toBe(true)
      expect(lateGlass.visible).toBe(true)
      localOmega.driver.object.traverse(o => {
        if (o instanceof Mesh) expect(o.layers.mask, 'driver mesh layer restored in Chase').toBe(1)
      })
      expect(remoteOmega.driver.object.visible).toBe(true)
    } finally {
      chase.dispose()
      localOmega.dispose()
      remoteOmega.dispose()
      lateGlass.geometry.dispose()
      ;(lateGlass.material as Material).dispose()
    }
  })

  it('hides seated GeckoDriver even inside cockpit-flagged vehicles and preserves Rey-on-foot head-only hiding (#679)', () => {
    const camera = new PerspectiveCamera(60)
    const chase = new ChaseCamera(
      { camera, input: { suspended: false } } as unknown as Game,
      { heightAt: () => 0 } as unknown as Terrain,
    )
    const cockpitRoot = new Group()
    cockpitRoot.userData.cockpit = true
    const canopy = new Mesh(new BoxGeometry(), new MeshStandardNodeMaterial({ color: 0x336699 }))
    canopy.userData.hideInRide = true
    const driver = new GeckoDriver()
    cockpitRoot.add(canopy, driver.object)
    const cockpitVehicle = {
      kind: 'buggy',
      camOffset: 3,
      object: cockpitRoot,
      colors: { accent: 0x49e6ff, body: 0x112231 },
      body: { isValid: () => true, linvel: () => ({ x: 0, y: 0, z: 0 }) },
    } as unknown as CameraVehicle

    const reyRig = new ReyRig()
    reyRig.head.userData.hideInRide = true
    const reyRoot = new Group().add(reyRig.object)
    const reyVehicle = {
      kind: 'rey',
      camOffset: 3,
      object: reyRoot,
      colors: { accent: 0x49e6ff, body: 0x112231 },
      body: { isValid: () => true, linvel: () => ({ x: 0, y: 0, z: 0 }) },
    } as unknown as CameraVehicle

    try {
      params.set(camMode.def.id, 1)
      params.set(id, 80)

      chase.setVehicle(cockpitVehicle)
      chase.update(1 / 60)
      expect(canopy.visible).toBe(true)
      expect(canopy.layers.mask).toBe(1 << RIDE_HULL_LAYER)
      expect(driver.object.visible).toBe(false)
      driver.object.traverse(o => {
        if (o instanceof Mesh) expect(o.layers.mask).toBe(0)
      })

      // Playable Rey on foot keeps body visible on RIDE_HULL_LAYER while hiding only rig.head.
      chase.setVehicle(reyVehicle)
      chase.update(1 / 60)
      expect(driver.object.visible).toBe(true)
      expect(reyRig.head.visible).toBe(false)
      expect(reyRoot.visible).toBe(true)
      let headMeshes = 0, bodyHullMeshes = 0
      reyRig.head.traverse(o => {
        if (o instanceof Mesh) { headMeshes++; expect(o.layers.mask).toBe(0) }
      })
      // The skinned hull is attached beside the skeleton. Only the head is hidden.
      reyRig.object.traverseVisible(o => {
        if (o instanceof Mesh && o.parent !== reyRig.head) {
          let inHead = false
          for (let p = o.parent; p; p = p.parent) if (p === reyRig.head) { inHead = true; break }
          if (!inHead) { bodyHullMeshes++; expect(o.layers.mask).toBe(1 << RIDE_HULL_LAYER) }
        }
      })
      expect(headMeshes).toBeGreaterThan(0)
      expect(bodyHullMeshes).toBeGreaterThan(0)

      params.set(camMode.def.id, 0)
      chase.update(1 / 60)
      expect(reyRig.head.visible).toBe(true)
    } finally {
      chase.dispose()
      canopy.geometry.dispose()
      ;(canopy.material as Material).dispose()
      driver.object.traverse(o => {
        if (o instanceof Mesh) {
          o.geometry.dispose()
          for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.dispose()
        }
      })
      reyRig.dispose()
    }
  })
})
