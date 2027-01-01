/**
 * The buggy's steering on real ground: the generated island (tests/bots/island.ts), not the flat
 * test bed. On 26 November 2026 the game and the flat-ground sim agreed exactly on a flat slab,
 * and disagreed on the island's rolling ground, where both handling presets slide further and
 * settle later (tools/buggy-browser-diag.mjs). These scenarios measure that, for the handling
 * report and the rough-ground steering test.
 *
 * Each seed's island is built once and kept. The report starts at the flattest dry 600 m.
 * The turn test also needs contact before steering and room beside the straight.
 */
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import type { BotTerrain } from '../../src/bots/BotBrain'
import { island } from '../bots/island'
import { slip } from './miraScenarios'

const STRIP = 600
interface Strip { x: number; z: number; heading: number; roughness: number }
interface Ground { game: Game; terrain: BotTerrain; strips: Strip[] }
interface RunUp { strip: number; offset: number }
const grounds = new Map<number, Ground>()

/**
 * The island for `seed` and its flattest straight strip (searched on a fixed grid, so it repeats).
 * Seed 0 is the control: a flat slab through the same code, which reads as the flat test bed does.
 */
async function ground(seed: number): Promise<Ground> {
  const known = grounds.get(seed)
  if (known) return known
  await initPhysics()
  const world = createWorld(9.81)
  if (seed === 0) {
    world.createCollider(RAPIER.ColliderDesc.cuboid(20000, 1, 20000).setTranslation(0, -1, 0).setFriction(1).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    const flat = { size: 40000, heightAt: () => 0, normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0), spawnPoint: () => ({ position: new THREE.Vector3(0, 1, 0), heading: 0 }), dispose() {} } as unknown as BotTerrain
    const g = { game: { world, scene: new THREE.Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game, terrain: flat, strips: [{ x: 0, z: 0, heading: 0, roughness: 0 }] }
    grounds.set(0, g)
    return g
  }
  const terrain = island(world, seed)
  const game = { world, scene: new THREE.Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
  const half = terrain.size / 2 - STRIP
  const strips: Strip[] = []
  for (let x = -half; x <= half; x += 80) for (let z = -half; z <= half; z += 80) for (let k = 0; k < 8; k++) {
    const heading = (k * Math.PI) / 4, dx = -Math.sin(heading), dz = -Math.cos(heading)
    const hs: number[] = []
    let dry = true
    for (let s = 0; s <= STRIP && dry; s += 10) {
      const px = x + dx * s, pz = z + dz * s, h = terrain.heightAt(px, pz)
      if (h < (terrain.liquidHeightAt?.(px, pz) ?? -Infinity) + 2) dry = false
      hs.push(h)
    }
    if (!dry) continue
    const mean = hs.reduce((a, b) => a + b, 0) / hs.length
    const roughness = Math.max(...hs.map((h) => Math.abs(h - mean)))
    strips.push({ x, z, heading, roughness })
  }
  // Stable sort preserves the original first minimum, including ties.
  strips.sort((a, b) => a.roughness - b.roughness)
  const g = { game, terrain, strips }
  grounds.set(seed, g)
  return g
}

/**
 * On the island for `seed`, at `v` m/s along its flattest strip: `kick` false steers `lock` for
 * one second then lets go; `kick` true yaws the nose 40 degrees off the travel and holds full
 * counter-steer. The largest slide angle, the seconds until the slide is over for good after
 * letting go (or after the kick; Infinity if not within the run), and the least upright.
 */
export async function onGround(seed: number, v: number, kick: boolean, lock = 1,
  turn?: { seconds: number; runUp?: RunUp }) {
  const g = await ground(seed)
  // Pick using only ground and pre-steer contact. Both presets run the
  // same start, even if the second loses grip. Never retry a turn.
  if (!turn || turn.runUp) return drive(g, v, kick, lock, turn?.runUp ?? { strip: 0, offset: 0 }, turn?.seconds)!
  for (let strip = 0; strip < g.strips.length; strip++) {
    for (let offset = 0; offset <= STRIP - v * (1 + turn.seconds); offset += 10) {
      const result = drive(g, v, kick, lock, { strip, offset }, turn.seconds, true)
      if (result) return result
    }
  }
  throw new Error(`No four-wheel run-up on island ${seed} at ${v} m/s`)
}

// The strip is one line. A one-second turn can leave it by up to v metres.
// Start off the road (half a second of travel from its centre) and reject
// walls higher than the strip's entire +/- roughness band around the mean.
function roomToTurn(terrain: BotTerrain, { x, z }: { x: number; z: number }, v: number, roughness: number) {
  for (const road of terrain.roadPaths?.() ?? []) {
    if (road.points.some(p => Math.hypot(p.x - x, p.z - z) < v * 0.5)) return false
  }
  const h = terrain.heightAt(x, z)
  for (let dx = -v; dx <= v; dx += 4) for (let dz = -v; dz <= v; dz += 4) {
    if (dx * dx + dz * dz > v * v) continue
    if (Math.abs(terrain.heightAt(x + dx, z + dz) - h) > 2 * roughness) return false
  }
  return true
}

function drive(g: Ground, v: number, kick: boolean, lock: number, runUp: RunUp, turnSeconds?: number, finding = false) {
  const strip = g.strips[runUp.strip]
  const dir = new THREE.Vector3(-Math.sin(strip.heading), 0, -Math.cos(strip.heading))
  const x = strip.x + dir.x * runUp.offset, z = strip.z + dir.z * runUp.offset
  const start = new THREE.Vector3(x, g.terrain.heightAt(x, z) + 1.5, z)
  const b = new MiraBuggy(g.game, g.terrain, start, strip.heading)
  b.isLocal = false
  const world = g.game.world
  const step = (each?: () => void) => { b.fixedUpdate(FIXED_DT); world.step(); b.postPhysics(FIXED_DT); each?.() }
  try {
    for (let i = 0; i < 1 / FIXED_DT; i++) step()
    // Up to speed along the strip, as miraScenarios.cruise does, for one second.
    b.input.y = 1
    b.motorSpeed = v
    let contact = 0
    for (let i = 0; i < 1 / FIXED_DT; i++) step(() => {
      contact = b.wheelsGrounded === 4 ? contact + 1 : 0
      const l = b.body.linvel()
      b.body.setLinvel({ x: dir.x * v, y: l.y, z: dir.z * v }, true)
    })
    const approach = contact * FIXED_DT
    if (finding && approach < 0.5) return
    if (kick) {
      const r = b.body.rotation()
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (40 * Math.PI) / 180).multiply(new THREE.Quaternion(r.x, r.y, r.z, r.w))
      b.body.setRotation(q, true)
      b.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
    }
    let t = 0, worstSlip = 0, settled = Infinity, upright = 1
    const seconds = turnSeconds ?? (kick ? 5 : 6)
    let steeringContact = 0
    for (let i = 0; i < seconds / FIXED_DT; i++) {
      step()
      if (i === 0) {
        steeringContact = b.wheelsGrounded
        if (finding && (steeringContact !== 4 || !roomToTurn(g.terrain, b.body.translation(), v, strip.roughness))) return
      }
      t += FIXED_DT
      const s = slip(b)
      if (kick) b.input.x = Math.abs(s) > 1 ? Math.sign(s) : 0
      else b.input.x = t <= 1 ? lock : 0
      const r = b.body.rotation()
      upright = Math.min(upright, 1 - 2 * (r.x * r.x + r.z * r.z))
      const l = b.body.linvel()
      if (Math.hypot(l.x, l.z) > 2) worstSlip = Math.max(worstSlip, Math.abs(s))
      const after = kick ? t : t - 1
      if (after <= 0) continue
      const still = Math.abs(s) < 3 && Math.abs(b.body.angvel().y) < 0.3
      if (still && settled === Infinity) settled = after
      else if (Math.abs(s) > 6) settled = Infinity
    }
    const p = b.body.translation(), q = b.body.rotation()
    return { worstSlip, settled, upright, roughness: strip.roughness, runUp, approach, steeringContact,
      endSlip: Math.abs(slip(b)), endPos: [p.x, p.y, p.z], endRot: [q.x, q.y, q.z, q.w] }
  } finally { b.dispose() }
}
