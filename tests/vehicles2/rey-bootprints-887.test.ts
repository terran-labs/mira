/**
 * Bootprints (#887). The bugs these would catch: a walker who leaves no prints at all, prints
 * laid by a vehicle that is not stepping (or every frame of one step), prints that ignore the
 * player's "no marks" setting, and a gait that reports a landing somewhere the boot is not.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { attachVehicleEffects } from '../../src/vehicles/effects'
import { bootprintStrength, tyreMarkStrength } from '../../src/vehicles/effects/markParams'
import { ReyFootGait } from '../../src/vehicles/rey/footGait'
import { resetSnowIndents, SNOW_INDENT_HEADER_VEC4S, SNOW_INDENT_KIND_PRINT, snowIndentDebugState, syncSnowIndents } from '../../src/world/terrain/snowIndents'
import type { Game, System } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import type { Vehicle } from '../../src/vehicles/Vehicle'

afterEach(resetSnowIndents)

function world(surface = 'snow', look = 1) {
  const systems: System[] = []
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  camera.position.set(0, 3, 8); camera.updateMatrixWorld(true)
  const game = {
    scene, camera, frames: 0,
    renderer: { toneMappingExposure: 1 },
    add(system: System) { systems.push(system) },
    remove(system: System) { system.dispose?.(); const i = systems.indexOf(system); if (i >= 0) systems.splice(i, 1) },
  } as unknown as Game
  const terrain = {
    size: 1000, renderCellSize: 4,
    heightAt: () => 0,
    normalAt: (_x: number, _z: number, out: T.Vector3) => out.set(0, 1, 0),
    surfaceAt: () => surface,
    lookIndex: () => look,
    spawnPoint: () => ({ position: new T.Vector3(0, 2, 0), heading: 0 }),
    dispose() {},
  } as unknown as Terrain
  const object = new T.Object3D()
  scene.add(object)
  const walker = {
    kind: 'rey', object, wheelsGrounded: 2, wingsOpen: false, zorbed: false, landedThisStep: false, landingImpact: 0,
    colors: { body: '#1768b4', accent: '#49e6ff' },
    input: { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false, zorb: false },
    body: { linvel: () => ({ x: 0, y: 0, z: -1.5 }) },
    getWingTip: () => false,
    footfalls: 0,
    lastFootfall: { point: new T.Vector3(), facing: new T.Vector3(0, 0, -1), side: 1 as -1 | 1 },
  }
  const detach = attachVehicleEffects(game, terrain, walker as unknown as Vehicle, { local: true })
  const frame = () => { for (const s of systems) s.update?.(1 / 60, 1) }
  const marks = () => (scene.userData.vehicleEffects as { marks: number }).marks
  /** One boot comes down a stride further on, on the other side. */
  const step = () => {
    walker.footfalls++
    const side: -1 | 1 = walker.lastFootfall.side === 1 ? -1 : 1
    walker.lastFootfall.side = side
    walker.lastFootfall.point.set(side * 0.1, 0, -0.6 * walker.footfalls)
    // Twice, so the batch's count of live marks has been read after the print was laid.
    frame(); frame()
  }
  return { walker, frame, step, marks, detach }
}

describe('a walker leaves a print for each boot that comes down (#887)', () => {
  it('lays a print per step and nothing between steps', () => {
    const { frame, step, marks, detach } = world()
    try {
      frame(); frame()
      expect(marks()).toBe(0)
      step()
      const one = marks()
      expect(one).toBeGreaterThan(0)
      // Standing on that boot for a second lays no more.
      for (let i = 0; i < 60; i++) frame()
      expect(marks()).toBe(one)
      step()
      expect(marks()).toBe(one * 2)
    } finally { detach() }
  })

  it.each(['sand', 'snow', 'mud'])('prints on soft ground: %s', (surface) => {
    const { frame, step, marks, detach } = world(surface)
    try { frame(); step(); expect(marks()).toBeGreaterThan(0) } finally { detach() }
  })

  it('presses each boot into snow as a print, and nothing into sand', () => {
    const snow = world('snow')
    try {
      snow.frame(); snow.step(); snow.step()
      expect(syncSnowIndents(0, 0, 1000)).toBe(2)
      const { data } = snowIndentDebugState()
      for (let i = 0; i < 2; i++) expect(data[(SNOW_INDENT_HEADER_VEC4S + i * 2) * 4 + 7]).toBe(SNOW_INDENT_KIND_PRINT)
    } finally { snow.detach() }
    resetSnowIndents()
    const sand = world('sand')
    try { sand.frame(); sand.step(); expect(syncSnowIndents(0, 0, 1000)).toBe(0) } finally { sand.detach() }
  })

  it.each(['grass', 'rock', 'road'])('leaves nothing on ground that takes no print: %s', (surface) => {
    const { frame, step, marks, detach } = world(surface)
    try { frame(); step(); step(); expect(marks()).toBe(0) } finally { detach() }
  })

  it('prints on a worn track across sand and not on one across a grass world', () => {
    const desert = world('track', 1)
    try { desert.frame(); desert.step(); expect(desert.marks()).toBeGreaterThan(0) } finally { desert.detach() }
    const meadow = world('track', 3)
    try { meadow.frame(); meadow.step(); meadow.step(); expect(meadow.marks()).toBe(0) } finally { meadow.detach() }
  })

  it('lays none when the player has turned bootprints or all marks off', () => {
    for (const param of [bootprintStrength, tyreMarkStrength]) {
      const saved = param.value
      const { frame, step, marks, detach } = world()
      try {
        frame()
        param.value = 0
        step(); step()
        expect(marks()).toBe(0)
      } finally { param.value = saved; detach() }
    }
  })
})

describe('the gait says where each boot came down', () => {
  it('reports a finite landing near the walker, alternating boots, pointing the way she walks', () => {
    const gait = new ReyFootGait()
    const root = new T.Vector3(0, 1, 0), rotation = new T.Quaternion()
    const sides: number[] = []
    const across: Record<number, number> = { [-1]: 0, [1]: 0 }
    let seen = 0
    for (let t = 0; t < 4; t += 1 / 60) {
      root.z -= 2 / 60
      gait.update(1 / 60, 2, root, rotation, undefined, 2, 0)
      if (gait.footfalls === seen) continue
      seen = gait.footfalls
      const { point, facing, side } = gait.footfall
      expect(Number.isFinite(point.x + point.y + point.z)).toBe(true)
      expect(Math.hypot(point.x - root.x, point.z - root.z)).toBeLessThan(1.5)
      expect(facing.z).toBeLessThan(-0.9)
      across[side] = point.x
      sides.push(side)
    }
    expect(sides.length).toBeGreaterThan(3)
    for (let i = 1; i < sides.length; i++) expect(sides[i]).toBe(-sides[i - 1])
    // Each boot lands on its own side of her.
    expect(Math.sign(across[-1])).toBe(-Math.sign(across[1]))
    expect(Math.abs(across[1] - across[-1])).toBeGreaterThan(0.05)
  })
})
