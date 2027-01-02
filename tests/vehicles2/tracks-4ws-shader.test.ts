/**
 * Blocking invariants for the upgraded Kevlar track tread shader, shared mechanical pod
 * mounting across Cyber (#450) and Omega (#451), and chamfer-a +/-15 deg all-4-tracks steering
 * (counter-phase turning + 4-track diagonal crab walk).
 */
import { stockOmegaBase } from '../../src/vehicles/omega/stockBase'
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { vehicleShading } from '../../src/core/quality'
import { TRACK_LUGS, applyShowroom, setRole, wrapTrackScroll } from '../../src/vehicles/skins/showroom'
import {
  loadTrackPod, TRACK_POD_HALF_WIDTH, TRACK_POD_LIFT, TRACK_POD_MAX_STEER_DEG, TRACK_POD_TARGET_LENGTH,
} from '../../src/vehicles/trackPod'
import { Cyber, CYBER_TRACKS_CHASSIS, CYBER_WHEELS } from '../../src/vehicles/cyber/Cyber'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { CYBER_SHAPE } from '../../src/vehicles/cyber/shape'
import { loadCyberShape } from '../../src/vehicles/cyber/stockBase'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { CYBER_CRAB } from '../../src/vehicles/accessories'
import { Omega } from '../../src/vehicles/omega/Omega'
import { OMEGA } from '../../src/vehicles/omega/omegaBody'
import { OMEGA_BUILDS } from '../../src/vehicles/omega/omegaChassis'
import { omegaVariant } from '../../src/vehicles/omega/omegaVariant'
import { POD_RADIUS } from '../../src/vehicles/omega/omegaWheels'
import { harness } from './harness'

beforeAll(initPhysics)

describe('Procedural 3D Kevlar chevron track tread shader', () => {
  it('compiles beveled V-chevron relief, valley AO, and shared per-object scrolling at tiers 1..3', () => {
    const prevTier = vehicleShading.value
    try {
      for (const tier of [1, 2, 3] as const) {
        params.set(vehicleShading.def.id, tier)
        const root = new THREE.Group()
        const mat = setRole(new THREE.MeshStandardMaterial({ color: 0x17191d, roughness: 0.90, metalness: 0.02, name: 'kevlar-belt' }), 'track')
        mat.userData.trackWidth = TRACK_POD_HALF_WIDTH * 2
        const geo = new THREE.BoxGeometry(TRACK_POD_HALF_WIDTH * 2, 0.05, 1.65)
        const left = new THREE.Mesh(geo, mat)
        const right = new THREE.Mesh(geo, mat)
        root.add(left, right)

        const dispose = applyShowroom(root, () => {})
        const built = left.material as unknown as THREE.MeshStandardNodeMaterial
        expect(built).toBe(right.material)
        expect(built.normalNode).not.toBeNull()
        expect(built.aoNode).not.toBeNull()
        expect(built.colorNode).not.toBeNull()
        expect(built.roughnessNode).not.toBeNull()
        expect(built.map).toBeNull()
        expect(built.normalMap).toBeNull()
        expect(built.userData.instancedScroll).toBe(false)

        const scrollNode = built.userData.trackScrollNode as { value: number; update(frame: unknown): void }
        left.userData.trackScroll = -0.45
        right.userData.trackScroll = 0.45
        scrollNode.update({ object: left })
        expect(scrollNode.value).toBeCloseTo(wrapTrackScroll(-0.45), 6)
        scrollNode.update({ object: right })
        expect(scrollNode.value).toBeCloseTo(wrapTrackScroll(0.45), 6)
        expect(scrollNode.value).toBeGreaterThanOrEqual(0)
        expect(scrollNode.value).toBeLessThan(TRACK_LUGS.pitch)

        dispose()
        geo.dispose()
        mat.dispose()
      }
    } finally {
      params.set(vehicleShading.def.id, prevTier)
    }
  })

  it('shares one track showroom material across different track widths with per-object chevron sweep', () => {
    const prevTier = vehicleShading.value
    const decorate = Object.assign(() => {}, { decorationId: 'test-track-width-share' })
    const tanChevron = Math.tan(TRACK_LUGS.chevron * Math.PI / 180)
    try {
      for (const tier of [1, 2, 3] as const) {
        params.set(vehicleShading.def.id, tier)
        const geo = new THREE.BoxGeometry(0.54, 0.05, 1.65)
        const podMat = setRole(new THREE.MeshStandardMaterial({ color: 0x17191d, roughness: 0.90, metalness: 0.02, name: 'pod-belt' }), 'track')
        podMat.userData.trackWidth = TRACK_POD_HALF_WIDTH * 2
        const tankMat = setRole(new THREE.MeshStandardMaterial({ color: 0x17191d, roughness: 0.90, metalness: 0.02, name: 'tank-belt' }), 'track')
        tankMat.userData.trackWidth = 0.93
        const podRoot = new THREE.Group(), tankRoot = new THREE.Group()
        const podMesh = new THREE.Mesh(geo, podMat), tankMesh = new THREE.Mesh(geo, tankMat)
        podRoot.add(podMesh); tankRoot.add(tankMesh)

        const disposePod = applyShowroom(podRoot, decorate)
        const disposeTank = applyShowroom(tankRoot, decorate)
        try {
          expect(tankMesh.material).toBe(podMesh.material)
          const sweepNode = (podMesh.material as THREE.Material).userData.trackSweepNode as { value: number; update(frame: unknown): void }
          sweepNode.update({ object: podMesh })
          expect(sweepNode.value).toBeCloseTo(TRACK_POD_HALF_WIDTH * 2 * tanChevron, 6)
          sweepNode.update({ object: tankMesh })
          expect(sweepNode.value).toBeCloseTo(0.93 * tanChevron, 6)
        } finally {
          disposeTank()
          disposePod()
          geo.dispose()
          podMat.dispose()
          tankMat.dispose()
        }
      }
    } finally {
      params.set(vehicleShading.def.id, prevTier)
    }
  })
})

describe('Shared track pod mounting across Cyber and Omega', () => {
  it.each(['Cyber', 'Omega'])('keeps both trucks grounded with independent moving pods when %s leaves first', async first => {
    const [[cyberBase, cyberTracksDelta, cyberWheelsSource], trackPod] = await Promise.all([
      loadCyberShape(CYBER_CONFIG.tracks),
      loadTrackPod(),
    ])
    expect(cyberWheelsSource).toBeNull()

    // 1. Cyber Tracks
    const skin = new CyberSkin(CYBER_WHEELS, CYBER_SHAPE, CYBER_CONFIG.tracks)
    skin.attachGlbAssets(cyberBase, trackPod, cyberTracksDelta)
    const cyberWheels = skin.object.getObjectByName('cyber-wheels')!
    const cyberPods = CYBER_WHEELS.map((_, i) => skin.trackPod(i)!.root)
    expect(cyberPods).toHaveLength(4)
    expect(cyberWheels.getObjectByName('cyber-linkages')).toBeDefined()
    skin.setWheel(0, new THREE.Vector3(-0.955, 0, -1.924), 0, -2.0) // left (-X), forward roll (spin < 0)
    skin.setWheel(1, new THREE.Vector3(0.955, 0, -1.924), 0, -2.0)  // right (+X), forward roll (spin < 0)
    skin.object.updateMatrixWorld(true)

    const leftBeltC = cyberPods[0].getObjectByName('Track_Belt') as THREE.Mesh
    const rightBeltC = cyberPods[1].getObjectByName('Track_Belt') as THREE.Mesh
    expect(leftBeltC).toBeDefined()
    expect(rightBeltC).toBeDefined()
    // Mirrored left pod must carry opposite local trackScroll sign so both sides roll backward on the ground when driving forward.
    expect(rightBeltC.userData.trackScroll).toBeGreaterThan(0)
    expect(leftBeltC.userData.trackScroll).toBeCloseTo(-rightBeltC.userData.trackScroll, 6)

    const batch = cyberWheels.getObjectByName('cyber-track-pod:Track_Belt') as THREE.InstancedMesh
    expect(batch.count).toBe(cyberPods.length)
    expect(batch.geometry.getAttribute('trackScroll').getX(0)).toBeCloseTo(wrapTrackScroll(leftBeltC.userData.trackScroll), 5)
    const pose = new THREE.Matrix4()
    batch.getMatrixAt(1, pose)
    pose.elements.forEach((v, i) => expect(v).toBeCloseTo(rightBeltC.matrixWorld.elements[i], 5))
    const cBox = new THREE.Box3().setFromObject(rightBeltC)
    expect(cBox.max.z - cBox.min.z).toBeCloseTo(TRACK_POD_TARGET_LENGTH, 2)
    expect(cBox.min.y).toBeCloseTo(-CYBER_SHAPE.wheelRadius, 2)

    // 2. Omega Tracks (replaces fallback links with the same shared pod)
    const h = harness()
    const omega = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, 2)
    expect(omega.gear.hasGlbPods).toBe(false) // Headless fallback intact before mountSculpted
    omega.mountSculpted(stockOmegaBase(), trackPod, omegaVariant(2))
    expect(omega.gear.hasGlbPods).toBe(true)
    expect(omega.gear.meshes).toHaveLength(0)

    omega.gear.set(0, -0.97, 0, -1.6, 0, 0.12, 1, 1, 1.8) // left (-X), forward run > 0
    omega.gear.set(1, 0.97, 0, -1.6, 0, 0.12, 1, 1, 1.8)  // right (+X), forward run > 0
    omega.gear.object.updateMatrixWorld(true)

    const leftPodO = omega.gear.object.getObjectByName('omega-track-pod-0')!
    const rightPodO = omega.gear.object.getObjectByName('omega-track-pod-1')!
    const leftBeltO = leftPodO.getObjectByName('Track_Belt') as THREE.Mesh
    const rightBeltO = rightPodO.getObjectByName('Track_Belt') as THREE.Mesh
    const leftSprocketO = leftPodO.getObjectByName('omega-track-pod-0-sprocket')!
    const rightSprocketO = rightPodO.getObjectByName('omega-track-pod-1-sprocket')!
    expect(leftBeltO).toBeDefined()
    expect(rightBeltO).toBeDefined()
    expect(rightBeltO.userData.trackScroll).toBeGreaterThan(0)
    expect(leftBeltO.userData.trackScroll).toBeCloseTo(-rightBeltO.userData.trackScroll, 6)
    expect(rightSprocketO.rotation.x).toBeLessThan(0)
    expect(leftSprocketO.rotation.x).toBeCloseTo(-rightSprocketO.rotation.x, 6)

    const oBox = new THREE.Box3().setFromObject(rightBeltO)
    // With 0.12 rad rock pitch removed, measure straight length & ground height.
    omega.gear.set(1, 0.97, 0, -1.6, 0, 0, 1, 1, 1.8)
    omega.gear.object.updateMatrixWorld(true)
    oBox.setFromObject(rightBeltO)
    expect(oBox.max.z - oBox.min.z).toBeCloseTo(TRACK_POD_TARGET_LENGTH, 2)
    expect(oBox.min.y).toBeCloseTo(-POD_RADIUS, 2)

    expect(rightBeltO.geometry).toBe(rightBeltC.geometry)
    expect(rightBeltO.material).not.toBe(rightBeltC.material)
    const cyberRun = rightBeltC.userData.trackScroll
    omega.gear.set(1, 0.97, 0, -1.6, 0.1, -0.09, 1, 1, -0.7)
    expect(rightBeltO.userData.trackScroll).toBeCloseTo(-0.7)
    expect(rightBeltC.userData.trackScroll).toBe(cyberRun)

    // Every corner retains the same source buffers. Only the last truck releases them.
    const releases = new Map<THREE.BufferGeometry, number>()
    const onRelease = (event: { target: THREE.BufferGeometry }) => {
      releases.set(event.target, releases.get(event.target)! + 1)
    }
    trackPod.traverse(node => {
      if (!(node instanceof THREE.Mesh) || releases.has(node.geometry)) return
      releases.set(node.geometry, 0)
      node.geometry.addEventListener('dispose', onRelease)
    })
    const [departing, surviving] = first === 'Cyber' ? [skin, omega] : [omega, skin]
    departing.dispose()
    expect([...releases.values()].every(count => count === 0)).toBe(true)
    surviving.dispose()
    for (const [geometry, count] of releases) {
      geometry.removeEventListener('dispose', onRelease)
      expect(count).toBe(1)
    }
    h.world.free()
  })
})

describe('All-4-tracks steering (+/-15 deg counter-phase + 4-track diagonal crab walk) and chamfer-a stance', () => {
  const MAX_RAD = TRACK_POD_MAX_STEER_DEG * Math.PI / 180

  it('parameterizes both Cyber Tracks and Omega Tracks to chamfer-a (+0.15 m lift, +/-15 deg lock, tucked zero-clip hubs)', () => {
    expect(CYBER_TRACKS_CHASSIS.maxSteerDeg).toBe(TRACK_POD_MAX_STEER_DEG)
    const omegaTracks = OMEGA_BUILDS[2]
    expect(omegaTracks.gear).toBe('tracks')
    expect(omegaTracks.lift).toBe(TRACK_POD_LIFT)
    expect(omegaTracks.maxSteerDeg).toBe(TRACK_POD_MAX_STEER_DEG)
    expect(omegaTracks.maxRearSteerDeg).toBe(TRACK_POD_MAX_STEER_DEG)

    const sweptHalf = (TRACK_POD_TARGET_LENGTH / 2) * Math.sin(MAX_RAD) + TRACK_POD_HALF_WIDTH * Math.cos(MAX_RAD)
    expect(CYBER_TRACKS_CHASSIS.wheel.x - sweptHalf).toBeGreaterThan(0.54)
    expect((OMEGA.track + omegaTracks.outset) - sweptHalf).toBeGreaterThan(0.54)
  })

  it('Cyber Tracks steers counter-phase <= 15 deg normally and walks diagonally with Q / E held (thrusters disabled on non-Standard Cyber)', () => {
    const h = harness()
    const cyber = new Cyber(h.game, h.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, CYBER_CONFIG.tracks)
    cyber.isLocal = false
    expect(cyber.hasCrabToggle).toBe(true)
    expect(CYBER_CRAB.shown?.(cyber)).toBe(true)
    expect(cyber.hasThrusters).toBe(false)

    // Standard config does NOT show Cyber Tracks crab toggle.
    const std = new Cyber(h.game, h.terrain, new THREE.Vector3(10, 1.8, 0), 0, undefined, CYBER_CONFIG.standard)
    expect(std.hasCrabToggle).toBe(false)
    expect(CYBER_CRAB.shown?.(std)).toBe(false)
    std.dispose()

    h.step(cyber, 60)

    // 1. Counter-phase steering at low speed (even with creep brakes held): front and rear oppose, strictly <= 15 deg.
    cyber.input.x = 1
    cyber.input.y = 0.5
    cyber.input.brakes = true
    h.step(cyber, 30)
    const steer = (cyber as unknown as { steer: number[] }).steer
    expect(steer[0]).toBeLessThan(-0.18)
    expect(steer[2]).toBeGreaterThan(0.18)
    for (let i = 0; i < 4; i++) expect(Math.abs(steer[i])).toBeLessThanOrEqual(MAX_RAD + 1e-4)

    // 2. Q or E held: 4-track diagonal crab walk, all 4 tracks turn in the SAME direction <= 15 deg and drive diagonally!
    cyber.teleport(new THREE.Vector3(0, 1.2, 0), 0)
    cyber.input.brakes = false
    cyber.input.w = 1
    cyber.input.x = 1
    cyber.input.y = 1
    h.step(cyber, 90)
    expect(cyber.crabWalk).toBe(true)
    for (let i = 0; i < 4; i++) {
      expect(steer[i]).toBeLessThan(-0.2)
      expect(Math.abs(steer[i])).toBeLessThanOrEqual(MAX_RAD + 1e-4)
    }
    expect(steer[0]).toBeCloseTo(steer[2], 4)
    // Heading stayed straight while translating sideways (+X) and forward (-Z).
    const pos = cyber.body.translation()
    expect(pos.z).toBeLessThan(-3)
    expect(Math.abs(pos.x)).toBeGreaterThan(0.5)

    // 3. Space cold-gas thrusters stay disabled on Cyber Tracks (#450: Standard Cyber only).
    cyber.input.w = 0
    cyber.input.special = true
    h.step(cyber, 10)
    expect(cyber.thrusterActive).toBe(0)

    cyber.dispose()
    h.world.free()
  })

  it('Omega Tracks steers symmetric counter-phase <= 15 deg and walks diagonally on Q/E without ever exceeding +/-15 deg', () => {
    const h = harness()
    const omega = new Omega(h.game, h.terrain, new THREE.Vector3(0, 1.8, 0), 0, 2)
    omega.isLocal = false
    h.step(omega, 60)

    // 1. Counter-phase steering at low speed: both front and rear reach symmetric +/-15 deg (not capped at Stock's 9 deg).
    omega.input.x = 1
    omega.input.y = 0.2
    h.step(omega, 40)
    expect(omega.steer[0]).toBeCloseTo(-MAX_RAD, 2)
    expect(omega.steer[2]).toBeCloseTo(MAX_RAD, 2)

    // 2. Combining A/D + Q/E + Shift creep still strictly clamps every track pod to +/-15 deg!
    omega.input.w = 1
    omega.input.brakes = true
    h.step(omega, 30)
    for (let i = 0; i < 4; i++) expect(Math.abs(omega.steer[i])).toBeLessThanOrEqual(MAX_RAD + 1e-4)

    // 3. Pure Q/E crab walk: all 4 tracks turn together in phase (full -15 deg at low speed, smoothly faded at speed) and drive diagonally.
    omega.teleport(new THREE.Vector3(0, 1.4, 0), 0)
    omega.input.x = 0
    omega.input.brakes = false
    omega.input.w = 1
    omega.input.y = 0.15
    h.step(omega, 40)
    for (let i = 0; i < 4; i++) expect(omega.steer[i]).toBeCloseTo(-MAX_RAD, 2)
    omega.input.y = 1
    h.step(omega, 90)
    for (let i = 0; i < 4; i++) {
      expect(omega.steer[i]).toBeLessThan(-0.15)
      expect(Math.abs(omega.steer[i])).toBeLessThanOrEqual(MAX_RAD + 1e-4)
    }
    expect(omega.steer[0]).toBeCloseTo(omega.steer[2], 4)
    const pos = omega.body.translation()
    expect(pos.z).toBeLessThan(-3)
    expect(Math.abs(pos.x)).toBeGreaterThan(0.5)

    omega.dispose()
    h.world.free()
  })
})
