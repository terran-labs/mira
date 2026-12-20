/**
 * Issue #777: Unified Orbit camera invariants.
 * - Camera cycle (C key, Settings choices, toasts) shrinks cleanly to Orbit, Ride, Stationary, Roam.
 * - Legacy camera.mode = 2 maps cleanly to unified Orbit (0) without breaking saves, links, or helpers.
 * - Auto-follow while driving (camera.autoFollow) defaults to true in Orbit and holds a fixed compass
 *   angle when switched off.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Object3D, PerspectiveCamera, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import {
  CAMERA_MODE,
  CAMERA_MODE_CYCLE,
  ChaseCamera,
  camAutoDelay,
  camAutoFollow,
  camMode,
  cameraModeName,
  nextCameraMode,
  normalizeCameraMode,
} from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import { choicesOf } from '../../src/ui/inspector/Inspector'
import { buildTree } from '../../src/ui/inspector/model'
import { cameraModeToastText } from '../../src/ui/ToastStack'
import type { Terrain } from '../../src/world/Terrain'

afterEach(() => {
  for (const p of params.all().filter(p => p.def.group === 'Camera')) params.set(p.def.id, p.def.default)
  vi.unstubAllGlobals()
})

function makeHarness() {
  const camera = new PerspectiveCamera(60)
  const target = new Object3D()
  target.position.set(0, 1, 0)
  const canvas = new EventTarget()
  const game = { camera, canvas, input: { suspended: false, typing: false } } as unknown as Game
  const terrain = { heightAt: () => 0 } as unknown as Terrain
  const chase = new ChaseCamera(game, terrain)
  chase.target = target
  return { camera, target, canvas, chase }
}

describe('unified Orbit camera (#777)', () => {
  it('cycles Orbit -> Ride -> Stationary -> Roam -> Orbit on KeyC and exposes 4 Settings choices', () => {
    const win = new EventTarget()
    vi.stubGlobal('window', win)
    vi.stubGlobal('document', { pointerLockElement: null })
    vi.stubGlobal('HTMLElement', class {})
    vi.stubGlobal('KeyboardEvent', class extends Event {
      readonly code: string
      readonly repeat: boolean
      readonly ctrlKey = false
      readonly metaKey = false
      readonly altKey = false
      constructor(type: string, init: { code?: string; repeat?: boolean } = {}) {
        super(type, { cancelable: true })
        this.code = init.code ?? ''
        this.repeat = Boolean(init.repeat)
      }
    })

    const { chase } = makeHarness()
    try {
      const seen: number[] = [camMode.value]
      const labels: string[] = [cameraModeName(camMode.value)]
      for (let i = 0; i < CAMERA_MODE_CYCLE.length; i++) {
        win.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyC' }))
        seen.push(camMode.value)
        labels.push(cameraModeName(camMode.value))
      }
      expect(seen).toEqual([CAMERA_MODE.orbit, CAMERA_MODE.ride, CAMERA_MODE.stationary, CAMERA_MODE.roam, CAMERA_MODE.orbit])
      expect(labels).toEqual(['Orbit', 'Ride', 'Stationary', 'Roam', 'Orbit'])
      expect(seen).not.toContain(2)

      const choices = choicesOf(camMode.def)
      expect(choices?.name).toBe('Camera')
      expect(choices?.options).toEqual([
        { value: CAMERA_MODE.orbit, label: 'Orbit' },
        { value: CAMERA_MODE.ride, label: 'Ride' },
        { value: CAMERA_MODE.stationary, label: 'Stationary' },
        { value: CAMERA_MODE.roam, label: 'Roam' },
      ])

      // Camera mode and Auto-follow while driving are pinned to the top of Settings -> Camera.
      const settings = buildTree(params.all().map(p => p.def)).find(s => s.id === 'performance')!
      const cameraGroup = settings.tree.find(g => g.name === 'Camera')!
      expect(cameraGroup.properties.slice(0, 2).map(p => p.id)).toEqual(['camera.mode', 'camera.autoFollow'])
    } finally {
      chase.dispose()
    }
  })

  it('maps legacy camera.mode 2 cleanly to Orbit (0) across params.set, snapshots, and helpers', () => {
    expect(normalizeCameraMode(2)).toBe(CAMERA_MODE.orbit)
    expect(nextCameraMode(2)).toBe(CAMERA_MODE.ride)
    expect(cameraModeName(2)).toBe('Orbit')
    expect(cameraModeToastText(2)).toBe('Switched camera to Orbit')

    params.set('camera.mode', CAMERA_MODE.ride)
    expect(camMode.value).toBe(CAMERA_MODE.ride)
    params.set('camera.mode', 2)
    expect(camMode.value).toBe(CAMERA_MODE.orbit)

    params.applySnapshot({ 'camera.mode': 3 }, 'local')
    expect(camMode.value).toBe(CAMERA_MODE.stationary)
    params.applySnapshot({ 'camera.mode': 2 }, 'local')
    expect(camMode.value).toBe(CAMERA_MODE.orbit)
    params.applySnapshot({ 'camera.mode': 4 }, 'local')
    expect(camMode.value).toBe(CAMERA_MODE.roam)
  })

  it('auto-follows behind travel by default in Orbit after autoDelay, and holds a fixed compass angle when camera.autoFollow is off', () => {
    expect(camAutoFollow.def.default).toBe(true)
    expect(camAutoFollow.value).toBe(true)

    // 1) Auto-follow ON (default): manual look holds during autoDelay, then recenters behind travel.
    {
      const { camera, target, chase } = makeHarness()
      params.set(camAutoDelay.def.id, 1)
      chase.update(0.02)
      chase.look(220, 0)
      for (let i = 0; i < 20; i++) { target.position.z -= 0.2; chase.update(0.02) }
      const looked = camera.getWorldDirection(new Vector3())
      expect(Math.abs(looked.x)).toBeGreaterThan(0.5)

      // Continue driving past autoDelay: camera smoothly recenters behind -Z travel direction.
      for (let i = 0; i < 250; i++) { target.position.z -= 0.2; chase.update(0.02) }
      const recentered = camera.getWorldDirection(new Vector3())
      expect(recentered.z).toBeLessThan(-0.98)
      chase.dispose()
    }

    // 2) Auto-follow OFF: camera holds its manual compass angle indefinitely while driving > 1 m/s.
    {
      params.set(camAutoFollow.def.id, false)
      params.set(camAutoDelay.def.id, 1)
      const { camera, target, chase } = makeHarness()
      chase.update(0.02)
      chase.look(220, 0)
      for (let i = 0; i < 30; i++) chase.update(0.02)
      const manualDir = camera.getWorldDirection(new Vector3())
      expect(Math.abs(manualDir.x)).toBeGreaterThan(0.5)

      // Drive 5 s (> 1 m/s, well past autoDelay): compass heading must stay fixed.
      for (let i = 0; i < 250; i++) { target.position.z -= 0.2; chase.update(0.02) }
      const afterDriveDir = camera.getWorldDirection(new Vector3())
      expect(afterDriveDir.angleTo(manualDir)).toBeLessThan(0.05)
      chase.dispose()
    }
  })
})
