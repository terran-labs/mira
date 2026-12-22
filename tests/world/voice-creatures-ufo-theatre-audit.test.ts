import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearRetired, retiredCounts } from '../../src/core/retire'
import { VoiceReadout } from '../../src/voice/VoiceReadout'
import { VoiceSession } from '../../src/voice/VoiceSession'
import {
  followCreatureTrip, proposeCreatureTrip, receiveCreatureEvent, resetCreatureEvents, setCreatureRoom, takeCreatureEvent,
} from '../../src/world/creatures/events'
import type { CreatureMember, CreaturePath, CreaturePlan } from '../../src/world/creatures/plan'
import { creatureHip, creaturePose, newCreaturePose, pathSeat, settlePose, walkPose } from '../../src/world/creatures/pose'
import { applyCreaturePose, trunkHeight, type CreatureRig } from '../../src/world/creatures/rig'
import {
  absorbCreatureShieldLaser, absorbCreatureShieldShot, createCreatureShieldState, createShieldBounce, stepCreatureShield,
} from '../../src/world/creatures/shield'
import { CreatureShieldVisual } from '../../src/world/creatures/shieldVisual'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import {
  evaluateBeaverLodgePose, evaluateDivingLoonPose, evaluatePondTurtlePose, evaluateRiverOtterPose, newAquaticPose,
} from '../../src/world/creatures/worldFauna/lakeHabitat'
import { MULE_DEER } from '../../src/world/creatures/worldFauna/species'
import { COTTONTAIL, lookout, sitUp, SWIMMING_BEAVER, waddle } from '../../src/world/creatures/worldFauna/speciesSmall'
import { keelBow } from '../../src/world/seabed/keelBend'
import { computeIslandLayout, DEFAULT_ISLAND, generateIsland, islandHeight, islandVolcanic } from '../../src/world/terrainlab/island'
import { CREATURE_VISIT } from '../../shared/creatureEvents'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetCreatureEvents()
  setCreatureRoom(undefined)
  clearRetired()
})

describe('Voice session & readout lifecycle guards', () => {
  it('caps VoiceSession TURN refresh TTL below 32-bit setTimeout overflow', async () => {
    vi.useFakeTimers()
    const sent: unknown[] = []
    const origPC = globalThis.RTCPeerConnection
    class StubPC {
      connectionState = 'connected'
      iceConnectionState = 'connected'
      signalingState = 'stable'
      ontrack: unknown = null
      onconnectionstatechange: unknown = null
      oniceconnectionstatechange: unknown = null
      close() {}
      setConfiguration() {}
    }
    globalThis.RTCPeerConnection = StubPC as unknown as typeof RTCPeerConnection
    try {
      const session = new VoiceSession({
        listenOnly: true,
        send: m => sent.push(m),
        onRemoteAudio: () => {},
        onState: () => {},
      })
      await session.enable()
      sent.length = 0
      const timeoutSpy = vi.spyOn(globalThis, 'setTimeout')
      await session.receive({ type: 'voice-session', gen: 1, iceServers: [], ttl: 1e12 })
      const refreshCall = timeoutSpy.mock.calls.at(-1)
      expect(refreshCall).toBeDefined()
      const delayMs = Number(refreshCall![1])
      expect(Number.isFinite(delayMs)).toBe(true)
      expect(delayMs).toBeGreaterThan(0)
      expect(delayMs).toBeLessThanOrEqual(86_400 * 1000)

      // Advancing 10 seconds must NOT trigger an immediate overflow refresh storm.
      await vi.advanceTimersByTimeAsync(10_000)
      expect(sent.filter(m => (m as { type?: string }).type === 'voice-ice')).toHaveLength(0)
      session.dispose(false)
    } finally {
      globalThis.RTCPeerConnection = origPC
    }
  })

  it('prevents overlapping VoiceReadout poll loops across rapid details toggles and post-dispose', async () => {
    vi.useFakeTimers()
    const makeEl = () => Object.assign(new EventTarget(), {
      className: '',
      textContent: '',
      value: '',
      open: false,
      add: vi.fn(),
      append: vi.fn(),
      remove: vi.fn(),
    })
    vi.stubGlobal('Option', class { constructor(public text = '', public value = '') {} })
    vi.stubGlobal('window', Object.assign(new EventTarget(), { isSecureContext: true }))
    vi.stubGlobal('document', Object.assign(new EventTarget(), {
      hidden: false,
      createElement: () => makeEl(),
    }))
    let resolves: Array<() => void> = []
    let candidateCalls = 0
    const fakeSession = {
      state: { status: 'live' as const, muted: false, speaking: false },
      hasConnectedPeer: true,
      micSettings: () => undefined,
      connectionSummary: () => 'SFU ok',
      selectedCandidateTypes: () => {
        candidateCalls++
        return new Promise<Array<{ local?: 'host'; remote?: 'host' }>>(resolve => {
          resolves.push(() => resolve([{ local: 'host', remote: 'host' }]))
        })
      },
    } as unknown as VoiceSession

    const readout = new VoiceReadout(() => undefined, true, () => 1)
    readout.element.open = true
    readout.afterCapture(fakeSession)
    expect(candidateCalls).toBe(1)

    // Close and re-open while the first selectedCandidateTypes() await is still pending.
    readout.element.open = false
    readout.element.dispatchEvent(new Event('toggle'))
    readout.element.open = true
    readout.element.dispatchEvent(new Event('toggle'))
    expect(candidateCalls).toBe(2)

    // Resolve both in-flight calls; only the latest token may schedule a follow-up timer.
    const pending = resolves
    resolves = []
    for (const done of pending) done()
    await Promise.resolve()
    await Promise.resolve()

    const beforeTick = candidateCalls
    await vi.advanceTimersByTimeAsync(1050)
    expect(candidateCalls).toBe(beforeTick + 1)

    // Disposing cancels active polling and ignores in-flight resolutions and the 10s snapshot timer.
    readout.dispose()
    for (const done of resolves) done()
    resolves = []
    const afterDispose = candidateCalls
    await vi.advanceTimersByTimeAsync(15_000)
    expect(candidateCalls).toBe(afterDispose)
  })
})

describe('Seabed keelBow finite output contract', () => {
  it('never returns NaN or Infinity for non-finite inputs or -Infinity clearance', () => {
    for (const [arm, aside, height, clear, weight] of [
      [5, Number.NaN, 3, 1, 1],
      [5, 1, Number.NaN, 1, 1],
      [5, Number.POSITIVE_INFINITY, 3, 1, 1],
      [5, 1, 3, Number.NEGATIVE_INFINITY, 1],
      [5, 1, 3, Number.NaN, 1],
      [Number.NaN, 1, 3, 1, Number.NaN],
    ] as const) {
      const out = keelBow(arm, aside, height, clear, weight)
      expect(Number.isFinite(out.aside)).toBe(true)
      expect(Number.isFinite(out.height)).toBe(true)
    }
  })
})

describe('Creature rig, pose, shield, and event edge guards', () => {
  function makeMember(species = MULE_DEER, scale = 1): CreatureMember {
    return {
      spec: { species, scale, lag: 0, side: 0 },
      legs: [],
      x: 0, z: 0, hx: 1, hz: 0, seed: 7,
    }
  }

  it('guards trunkHeight, creatureHip, and applyCreaturePose on zero-leg and zero-span inputs', () => {
    const swimmer = makeMember(SWIMMING_BEAVER, 1)
    expect(trunkHeight(swimmer)).toBe(0)
    const hipOut = { x: 1, y: 2, z: 3 }
    creatureHip(newCreaturePose(0), swimmer, 0, hipOut)
    expect(Number.isFinite(hipOut.x + hipOut.y + hipOut.z)).toBe(true)

    const deer = makeMember(MULE_DEER, 1)
    const pose = newCreaturePose(4)
    // Put every foot directly at its hip minus ankle so hip === ankle (span === 0).
    for (let i = 0; i < 4; i++) {
      creatureHip(pose, deer, i, hipOut)
      pose.feet[i].x = hipOut.x
      pose.feet[i].y = hipOut.y - MULE_DEER.legs[i].ankle
      pose.feet[i].z = hipOut.z
    }
    const rig: CreatureRig = {
      root: new THREE.Group(),
      trunk: new THREE.Group(),
      legs: MULE_DEER.legs.map(() => ({
        upper: new THREE.Object3D(),
        lower: new THREE.Object3D(),
        cannon: new THREE.Object3D(),
        foot: new THREE.Object3D(),
      })),
      fold: [0.95, 0.45],
    }
    applyCreaturePose(rig, deer, pose)
    for (const leg of rig.legs) {
      for (const bone of [leg.upper, leg.lower, leg.cannon, leg.foot]) {
        expect(Number.isFinite(bone.position.x + bone.position.y + bone.position.z)).toBe(true)
        expect(Number.isFinite(bone.quaternion.x + bone.quaternion.y + bone.quaternion.z + bone.quaternion.w)).toBe(true)
      }
    }
  })

  it('keeps path interpolation and walkPose finite when consecutive headings are opposite', () => {
    const path: CreaturePath = {
      x: new Float64Array([0, 1]),
      z: new Float64Array([0, 0]),
      hx: new Float64Array([1, -1]),
      hz: new Float64Array([0, 0]),
      u: new Float64Array([0, 1]),
      n: 2,
      ds: 1,
      length: 1,
    }
    const deer = makeMember(MULE_DEER, 1)
    const leg = {
      path,
      gait: MULE_DEER.walk,
      speed: 1,
      start: 0,
      pre: 0.5,
      move: 1,
      post: 0.5,
      ramp: 0.25,
      to: 0,
    }
    const pose = newCreaturePose(4)
    // Midpoint s = 0.5 averages hx = +1 and hx = -1 to 0.
    walkPose(deer, leg, 1.0, pathSeat(path, false, { x: 0, z: 0, hx: 1, hz: 0 }), () => 0, pose)
    settlePose(deer, () => 0, pose)
    expect(Number.isFinite(pose.x + pose.y + pose.z + pose.hx + pose.hz + pose.yaw)).toBe(true)
    for (const foot of pose.feet) {
      expect(Number.isFinite(foot.x + foot.y + foot.z + foot.hx + foot.hz)).toBe(true)
    }

    // Also verify creaturePose handles non-finite time safely.
    const plan: CreaturePlan = {
      groups: [{ id: 1, phase: 0, cycle: 10, members: [deer], stops: [{ x: 0, z: 0, activity: 'graze' }] }],
    }
    creaturePose(plan, 0, 0, Number.NaN, () => 0, pose)
    expect(Number.isFinite(pose.x + pose.y + pose.z + pose.yaw)).toBe(true)
  })

  it('rejects non-finite actor inputs in shield physics and sanitizes CreatureShieldVisual updates', () => {
    const state = createCreatureShieldState()
    const out = createShieldBounce()
    const badActor = { x: Number.NaN, y: 0, z: 0, radius: 1, naturalEscape: false }
    expect(stepCreatureShield(state, badActor, [{ id: 1, x: 0, y: 0, z: 0, vx: 10, vz: 0 }], 1, 1, out)).toBe(false)
    expect(absorbCreatureShieldLaser(state, badActor, 0, 0, 0, 2, 1)).toBe(false)
    expect(absorbCreatureShieldShot(state, badActor, 0, 0, 0, 10, 0, 0, 0.016, 1)).toBe(false)
    expect(state.pulseSeq).toBe(0)

    const scene = new THREE.Scene()
    const visual = new CreatureShieldVisual(scene)
    state.pulseSeq = 1
    state.impactStrength = Number.NaN
    state.impactX = Number.NaN
    state.impactY = 0
    state.impactZ = 0
    state.pulseSound = false
    visual.update(0.016, 1, state, 1, 2, 3, 1, 1, 1, 0, false)
    expect(Number.isFinite(visual.alpha)).toBe(true)
    expect(Number.isFinite(visual.tetherDir.x + visual.tetherDir.y + visual.tetherDir.z)).toBe(true)
    expect(visual.tetherDir.length()).toBeCloseTo(1, 5)

    // Non-finite position hides mesh without poisoning position.
    visual.update(0.016, 2, state, Number.NaN, 0, 0, 1, 1, 1, 0, false)
    expect(visual.mesh.visible).toBe(false)
    expect(Number.isFinite(visual.mesh.position.x)).toBe(true)

    visual.dispose()
    state.pulseSeq = 2
    visual.update(0.016, 3, state, 0, 0, 0, 1, 1, 1, 0, false)
    expect(visual.mesh.visible).toBe(false)
  })

  it('guards creature event functions against non-finite timestamps and coordinates', () => {
    const sent: unknown[] = []
    setCreatureRoom({ active: () => true, speaksFor: () => true, send: e => sent.push(e) })
    receiveCreatureEvent({ plan: 1, group: 0, member: 0, kind: CREATURE_VISIT, start: 1, end: 10, x: 4, z: 4, who: 1 })
    expect(takeCreatureEvent(1, 0, 0, Number.NaN)).toBeUndefined()
    const plan: CreaturePlan = { groups: [] }
    expect(proposeCreatureTrip(plan, 1, 0, 0, CREATURE_VISIT, Number.NaN, 1, 1, 1)).toBeUndefined()
    expect(proposeCreatureTrip(plan, 1, 0, 0, CREATURE_VISIT, 2, Number.NaN, 1, 1)).toBeUndefined()
    const tripState = {}
    expect(() => followCreatureTrip(plan, 1, 0, 0, Number.NaN, tripState)).not.toThrow()
    expect(sent).toHaveLength(0)
  })
})

describe('FaunaBatch disposal, small fauna, aquatic poses, and TerrainLab guards', () => {
  it('retires every SkinnedMesh and defers skeleton boneTexture disposal in FaunaBatch.dispose', () => {
    clearRetired()
    const rafQueue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    const top = new THREE.Group()
    const root = new THREE.Group()
    root.name = 'TestAnimal'
    const anchor = new THREE.Object3D()
    root.add(anchor)
    top.add(root)

    const makeGeom = () => {
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3))
      g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3))
      g.setAttribute('color', new THREE.Float32BufferAttribute([1, 1, 1, 1, 1, 1, 1, 1, 1], 3))
      g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2))
      g.setIndex([0, 1, 2])
      return g
    }

    const batch = new FaunaBatch()
    batch.add(anchor, false, [makeGeom(), makeGeom(), makeGeom()])
    const fur = new THREE.MeshBasicNodeMaterial()
    const gloss = new THREE.MeshBasicNodeMaterial()
    batch.build(top, fur, gloss, false)

    const skinned = top.children.filter((c): c is THREE.SkinnedMesh => c instanceof THREE.SkinnedMesh)
    expect(skinned.length).toBeGreaterThanOrEqual(4) // 3 LOD meshes + 1 warm-up mesh

    const fakeBoneTex = new THREE.DataTexture(new Uint8Array(16), 1, 1)
    const fakePrevBoneTex = new THREE.DataTexture(new Uint8Array(16), 1, 1)
    const boneDispose = vi.spyOn(fakeBoneTex, 'dispose')
    const prevDispose = vi.spyOn(fakePrevBoneTex, 'dispose')
    const animalMesh = skinned.find(m => m.name !== 'Wildlife warm-up')!
    const sk = animalMesh.skeleton as THREE.Skeleton & { previousBoneTexture?: THREE.DataTexture | null }
    sk.boneTexture = fakeBoneTex
    sk.previousBoneTexture = fakePrevBoneTex
    const skDispose = vi.spyOn(sk, 'dispose')

    const beforePending = retiredCounts().pending
    batch.dispose()

    // Every SkinnedMesh (animal LODs + warm-up) must be retired via retire().
    expect(retiredCounts().pending).toBeGreaterThanOrEqual(beforePending + skinned.length)
    // Shared animal skeleton disposed exactly once, and bone textures deferred (never synchronous).
    expect(skDispose).toHaveBeenCalledTimes(1)
    expect(boneDispose).not.toHaveBeenCalled()
    expect(prevDispose).not.toHaveBeenCalled()
    expect(sk.boneTexture).toBeNull()
    expect(sk.previousBoneTexture).toBeNull()

    // Flush two animation frames to complete deferred disposal.
    const flushFrame = () => {
      const batchCbs = rafQueue.splice(0, rafQueue.length)
      for (const cb of batchCbs) cb(0)
    }
    flushFrame()
    expect(boneDispose).not.toHaveBeenCalled()
    flushFrame()
    expect(boneDispose).toHaveBeenCalledTimes(1)
    expect(prevDispose).toHaveBeenCalledTimes(1)
    fur.dispose()
    gloss.dispose()
  })

  it('guards lookout, waddle, sitUp, and aquatic evaluators against non-finite inputs', () => {
    expect(lookout(Number.NaN, 12, 5, 10)).toBe(0)
    expect(lookout(10, 12, Number.NaN, 10)).toBe(0)

    const rabbitMember: CreatureMember = {
      spec: { species: COTTONTAIL, scale: 1, lag: 0, side: 0 },
      legs: [], x: 0, z: 0, hx: 1, hz: 0, seed: 1,
    }
    const pose = newCreaturePose(4)
    waddle(pose, Number.NaN, 1)
    expect(pose.roll).toBe(0)

    sitUp(pose, rabbitMember, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, [0.13, 0.15])
    expect(Number.isFinite(pose.x + pose.y + pose.z + pose.pitch)).toBe(true)

    const noLegMember: CreatureMember = {
      spec: { species: SWIMMING_BEAVER, scale: 1, lag: 0, side: 0 },
      legs: [], x: 0, z: 0, hx: 1, hz: 0, seed: 1,
    }
    sitUp(pose, noLegMember, 0.5, 0.5, [0.1, 0.1])
    expect(Number.isFinite(pose.x + pose.y + pose.z + pose.pitch)).toBe(true)

    const out = newAquaticPose()
    const lodge = {
      lodgeCenter: { x: 0, y: 0.2, z: 0 },
      lodgeRadius: 2,
      damLine: [{ x: -3, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }] as const,
      underwaterEntrance: { x: 0, y: -0.8, z: -2.5 },
      surfaceExit: { x: 0, y: 0, z: -5 },
    }
    evaluateBeaverLodgePose(lodge, { x: 0, y: -0.9, z: -0.4 }, Number.NaN, Number.NaN, Number.NaN, Number.NaN, () => -2, Number.NaN, Number.NaN, Number.NaN, out)
    expect(Number.isFinite(out.x + out.y + out.z + out.yaw + out.pitch + out.roll + out.submerged + out.pace)).toBe(true)

    evaluateRiverOtterPose({ x: 0, z: 0, radius: 5 }, undefined, () => -3, () => 0, Number.NaN, Number.NaN, Number.NaN, { x: Number.NaN, y: -1, z: 0 }, out)
    expect(Number.isFinite(out.x + out.y + out.z + out.yaw + out.pitch + out.roll + out.submerged + out.pace)).toBe(true)

    evaluatePondTurtlePose(undefined, { x: 0, z: 0, radius: 4 }, () => -2, () => 0, Number.NaN, Number.NaN, Number.NaN, out)
    expect(Number.isFinite(out.x + out.y + out.z + out.yaw + out.pitch + out.roll + out.submerged + out.pace)).toBe(true)

    evaluateDivingLoonPose({ x: 0, z: 0, radius: 6 }, () => -3, () => 0, Number.NaN, Number.NaN, Number.NaN, out)
    expect(Number.isFinite(out.x + out.y + out.z + out.yaw + out.pitch + out.roll + out.submerged + out.pace)).toBe(true)
  })

  it('guards TerrainLab islandHeight and generateIsland against non-finite and degenerate settings', () => {
    const layout = computeIslandLayout(1, DEFAULT_ISLAND)
    expect(islandHeight(layout, DEFAULT_ISLAND, Number.NaN, 0)).toBe(0)
    expect(islandVolcanic).toBe(0)
    expect(islandHeight(layout, DEFAULT_ISLAND, 0, Number.POSITIVE_INFINITY)).toBe(0)

    const tiny = generateIsland(1, { ...DEFAULT_ISLAND, resolution: 1, size: 0, volcanoRadius: 0 })
    expect(tiny.resolution).toBe(2)
    expect(tiny.size).toBeGreaterThan(0)
    for (let i = 0; i < tiny.heights.length; i++) {
      expect(Number.isFinite(tiny.heights[i])).toBe(true)
    }
  })
})
