import { afterEach, describe, expect, it, vi } from 'vitest'
import { BoxGeometry, GLSLNodeBuilder, Group, InstancedMesh, type Material, Matrix4, Mesh, MeshBasicNodeMaterial, MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, PlaneGeometry, WGSLNodeBuilder } from 'three/webgpu'
import { float, uv, vec3, vec4 } from 'three/tsl'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { params } from '../../shared/params'
import { camMode, cockpitZoomDial } from '../../src/core/ChaseCamera'
import { cameraModeToastText } from '../../src/ui/ToastStack'
import { cameraHelp } from '../../src/ui/VehicleHelp'
import { DESCRIPTIONS } from '../../src/ui/inspector/descriptions'
import { RideHullOverlayPass, buildRideOverlayCompositeNode } from '../../src/fx/post/rideHullOverlay'
import {
  RIDE_FADE_NONE,
  RIDE_HULL_LAYER,
  RideVehicleLook,
  RideVisibilityPreference,
  applyInlineRideFade,
  markRideInterior,
  resetRideOverlayState,
  rideCentreClear,
  rideEdgeClear,
  rideOverlayState,
  rideVehicleVisibility,
  rideVignetteClear,
  rideVisibilityMix,
} from '../../src/vehicles/effects/rideVisibility'
import { HoverBody } from '../../src/vehicles/hover/HoverBody'
import { LOWWING_SPEC } from '../../src/vehicles/hover/lowwing'
import { MovingBatch } from '../../src/vehicles/jetgen/MovingBatch'
import { NextJet } from '../../src/vehicles/jetgen/NextJet'
import { SHIPPED_JET } from '../../src/vehicles/jetgen/shipped'
import { OmegaBody } from '../../src/vehicles/omega/omegaBody'
import { mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'
import { ExpeditionTank, SOLIDS } from '../../src/vehicles/tank/kit'
import { round7 } from '../../src/vehicles/tankDesigns/round7'

const id = rideVehicleVisibility.def.id

afterEach(() => {
  vi.unstubAllGlobals()
  params.set(id, 100)
  params.set(rideCentreClear.def.id, 0)
  params.set(rideEdgeClear.def.id, 0)
  resetRideOverlayState()
})

describe('ride vehicle visibility and isolated outer contour (#653)', () => {
  it('holds the 100% opaque, ~50% translucent ghost, and aggressive low-end contour curves', () => {
    expect(rideVisibilityMix(100)).toEqual({ solid: 1, contour: 0 })
    expect(rideVisibilityMix(0)).toEqual({ solid: 0, contour: 0 })
    expect(Object.keys(rideVisibilityMix(25))).toEqual(['solid', 'contour'])

    // 99% drops immediately below 0.995 so HeadlampBatch physical lamp blobs hide the instant fade starts.
    expect(rideVisibilityMix(99).solid).toBeLessThan(0.995)

    // ~50%: translucent single-layer ghost (~0.42 solid; ~0.13 centre / ~0.38 edge with beta 70/10 vignette).
    const at50 = rideVisibilityMix(50)
    expect(at50.solid).toBeCloseTo(0.42, 4)
    const vig50 = rideVignetteClear(50, 70, 10)
    expect(at50.solid * (1 - vig50.centre)).toBeCloseTo(0.126, 2)
    expect(at50.solid * (1 - vig50.edge)).toBeCloseTo(0.378, 2)

    // Solid reaches 0 cleanly by 18% and stays monotonic across 0..100%.
    expect(rideVisibilityMix(18).solid).toBe(0)
    let prevSolid = 1
    for (let p = 100; p >= 0; p -= 1) {
      const { solid } = rideVisibilityMix(p)
      expect(solid, `monotonic solid at ${p}%`).toBeLessThanOrEqual(prevSolid + 1e-12)
      prevSolid = solid
    }

    // Outer contour eases in below 72%, peaks near 38..42% (~0.85), and fades aggressively below 38%.
    expect(rideVisibilityMix(72).contour).toBe(0)
    expect(rideVisibilityMix(40).contour).toBeCloseTo(0.85, 2)
    expect(rideVisibilityMix(20).contour).toBeLessThan(0.35)
    expect(rideVisibilityMix(20).contour).toBeGreaterThan(0.15)
    expect(rideVisibilityMix(10).contour).toBeLessThan(0.12)
    expect(rideVisibilityMix(10).contour).toBeGreaterThan(0)
    expect(rideVisibilityMix(0).contour).toBe(0)

    // Smooth vignette ramp eases out from 0 at 100% to full strength at 55%.
    expect(rideVignetteClear(100, 70, 10)).toEqual({ centre: 0, edge: 0 })
    expect(rideVignetteClear(99, 70, 10).centre).toBeLessThan(0.02)
    expect(rideVignetteClear(55, 70, 10)).toEqual({ centre: 0.7, edge: 0.1 })

    // Production defaults keep vignette off until owner sign-off.
    expect(rideVehicleVisibility.def.betaDefault).toBeUndefined()
    expect(rideCentreClear.def.default).toBe(0)
    expect(rideEdgeClear.def.default).toBe(0)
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
      expect(object.userData.rideSolid).toBeCloseTo(0.42, 4)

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
      expect(localMesh.userData.rideFade).toMatchObject({ x: rideVisibilityMix(50).solid, y: 0.7, z: 0.1 })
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

  it('uses "Ride" instead of "Cockpit" in all player-facing camera labels and help text (#653)', () => {
    expect(camMode.def.label).toBe('0 chase 1 ride 2 orbit 3 stationary 4 roam')
    expect(cockpitZoomDial.def.label).toBe('Ride zoom dial')
    expect(cameraModeToastText(1)).toBe('Switched camera to Ride')
    expect(cameraHelp.join(' ').toLowerCase()).not.toContain('cockpit')
    expect(cameraHelp[1]).toContain('ride')
    expect(DESCRIPTIONS['camera.mode'].toLowerCase()).not.toContain('cockpit')
    expect(DESCRIPTIONS['camera.rideVehicleVisibility']).toContain('100%')
  })
})
