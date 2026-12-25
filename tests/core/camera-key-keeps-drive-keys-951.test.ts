// Issue #951. Bug caught: pressing C to change the camera let go of W, A, S, D (and Q, E, left
// Shift) on every press, so a held throttle or steer went dead until the key was lifted and
// pressed again. The release belongs only to entering Roam, where those keys fly the camera.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Object3D, PerspectiveCamera } from 'three/webgpu'
import { params } from '../../shared/params'
import { CAMERA_MODE, ChaseCamera, camMode } from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import { Input } from '../../src/core/Input'
import type { Terrain } from '../../src/world/Terrain'

afterEach(() => {
  params.set(camMode.def.id, camMode.def.default)
  vi.unstubAllGlobals()
})

/** The real camera and the real input on one window, as in the game. */
function makeHarness() {
  const win = new EventTarget()
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', { pointerLockElement: null })
  vi.stubGlobal('navigator', {})
  vi.stubGlobal('HTMLElement', class {})
  vi.stubGlobal('KeyboardEvent', class extends Event {
    readonly code: string
    readonly repeat = false
    readonly ctrlKey = false
    readonly metaKey = false
    readonly altKey = false
    constructor(type: string, init: { code?: string } = {}) {
      super(type, { cancelable: true })
      this.code = init.code ?? ''
    }
  })
  const input = new Input(win as unknown as Window)
  const camera = new PerspectiveCamera(60)
  const game = { camera, canvas: new EventTarget(), input } as unknown as Game
  const chase = new ChaseCamera(game, { heightAt: () => 0 } as unknown as Terrain)
  chase.target = new Object3D()
  const down = (code: string) => win.dispatchEvent(new KeyboardEvent('keydown', { code }))
  return { input, chase, down }
}

describe('C changes the camera without letting go of the drive keys (#951)', () => {
  it('keeps a held W driving through Orbit to Ride and Ride to Stationary', () => {
    const { input, chase, down } = makeHarness()
    try {
      params.set(camMode.def.id, CAMERA_MODE.orbit)
      down('KeyW'); down('KeyD')
      expect(input.poll().y).toBe(1)
      down('KeyC')
      expect(camMode.value).toBe(CAMERA_MODE.ride)
      expect(input.poll().y).toBe(1)
      expect(input.poll().x).toBe(1)
      down('KeyC')
      expect(camMode.value).toBe(CAMERA_MODE.stationary)
      expect(input.poll().y).toBe(1)
    } finally { chase.dispose() }
  })

  it('still lets go of them on entering Roam, where the same keys fly the camera', () => {
    const { input, chase, down } = makeHarness()
    try {
      params.set(camMode.def.id, CAMERA_MODE.stationary)
      down('KeyW')
      expect(input.poll().y).toBe(1)
      down('KeyC')
      expect(camMode.value).toBe(CAMERA_MODE.roam)
      expect(input.poll().y).toBe(0)
    } finally { chase.dispose() }
  })
})
