/**
 * World arch (#993): a driver who clips the foot of the ring at speed.
 *
 * A player would hit each of these as a bug: a vehicle jammed against the ring with no way off it,
 * one carried to another world for hitting the stone, and one that drove through and was not taken.
 * Real vehicles on their own wheels run at the real stone. How far they are thrown is not pinned.
 */
import { beforeAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { Input } from '../../src/core/Input'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import { archReach, checkArchCrossing } from '../../src/world/arch/archCrossing'
import { buildArchShape } from '../../src/world/arch/archShapes'
import { ARCH_OPENING_HEIGHT, archRingGap, ARCH_SILL_HALF_WIDTH, type PortalPose } from '../../src/world/arch/contract'
import { monumentColliderDesc } from '../../src/world/terrain/MonumentSystem'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)

/** How far the ground lies under the deck, metres. */
const DROP = 3.5
const SPEED = 20
const ARCH: PortalPose = { p: [0, ARCH_OPENING_HEIGHT / 2, 0], n: [0, 0, 1], up: [0, 1, 0] }
/** The Leviathan is the longest and heaviest on wheels; a jet's wings are the widest of all. */
const VEHICLES: readonly [VehicleKind, number, string][] = [['buggy', 0, 'Buggy'], ['cyber', 3, 'Leviathan'], ['jet', 0, 'Jet']]

/** Runs one vehicle at the ring, `x` metres off the middle where it would meet it. Returns what went wrong, if anything. */
function clip(shape: ReturnType<typeof buildArchShape>, kind: VehicleKind, config: number, x: number, angle: number): string | null {
  const h = harness(9.81, false)
  try {
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(200, 0.5, 200).setTranslation(0, -DROP - 0.5, 0))
    const stone = shape.colliders.map(c => h.world.createCollider(monumentColliderDesc(c, { x: 0, y: ARCH.p[1], z: 0, scale: 1 }, 0).desc))
    const terrain = h.terrain as unknown as Record<string, unknown>
    terrain.heightAt = () => -DROP
    terrain.liquidHeightAt = () => -Infinity
    terrain.liquidKindAt = () => null
    const input = new Input(new EventTarget() as unknown as Window)
    const game = h.game as unknown as { input: Input; time: number }
    game.input = input; game.time = 0
    const start = new THREE.Vector3(x + Math.tan(angle) * 11, 1.6, 11)
    const v = createVehicle(h.game, h.terrain, kind, start, angle, config, false)
    v.isLocal = true
    v.teleport(start, angle)
    h.step(v, 60)
    v.body.setLinvel({ x: -Math.sin(angle) * SPEED, y: 0, z: -Math.cos(angle) * SPEED }, true)
    let prev = { ...v.body.translation() }
    let ended: string | null | undefined
    const drive = (steps: number) => {
      for (let i = 0; i < steps && ended === undefined; i++) {
        h.step(v); game.time += 0.02
        const p = { ...v.body.translation() }, vel = v.body.linvel()
        if (!Number.isFinite(p.x + p.y + p.z + vel.x + vel.y + vel.z)) ended = 'not finite'
        else if (checkArchCrossing(ARCH, prev, p, vel, archReach(v.bottomOffset))) ended = stone.some(s => s.containsPoint(p)) ? 'taken while in the stone' : null
        else if (prev.z >= 0 && p.z < 0 && p.y > 0 && archRingGap(p.x, p.y - ARCH.p[1]) > 0) ended = 'through the ring and not taken'
        prev = p
      }
    }
    input.state.y = 1
    drive(100)
    if (ended !== undefined) return ended
    // Held by the stone: its driver backs off it. A jet has no reverse, and lifts.
    const at = { ...prev }
    input.state.y = kind === 'jet' ? 0 : -1
    input.state.z = kind === 'jet' ? 1 : 0
    drive(200)
    if (ended !== undefined) return ended
    const moved = Math.hypot(prev.x - at.x, prev.y - at.y, prev.z - at.z)
    return moved > 3 ? null : `stuck: moved ${moved.toFixed(1)} m in 4 s`
  } finally {
    h.world.free()
  }
}

it.each([0, 1, 2] as const)('glances off the foot of the ring, goes through or stops, and can always drive on (look %i)', look => {
  const shape = buildArchShape(look, { look: 2, designation: 'VELMORA-0417', wet: false, groundDrop: DROP, ground: () => -DROP })
  const faults: string[] = []
  for (const [kind, config, name] of VEHICLES) for (const off of [-1, 0, 1, 2.5]) for (const degrees of [0, 15, -15]) {
    const fault = clip(shape, kind, config, ARCH_SILL_HALF_WIDTH + off, degrees * Math.PI / 180)
    if (fault) faults.push(`${name}, ${off} m past the end of the sill, ${degrees} degrees: ${fault}`)
  }
  expect(faults, faults.join('\n')).toEqual([])
}, 30_000)
