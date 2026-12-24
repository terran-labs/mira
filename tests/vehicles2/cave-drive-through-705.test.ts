/**
 * Every wheeled vehicle drives in through every kind of cave mouth, at both ends of a through-cave,
 * at Moon, Mars and Earth gravity, and keeps moving (#705, #720).
 *
 * The bug this catches: a mouth a vehicle cannot drive into, such as one perched metres above a
 * steep approach (#720: 40 of 146 mouths on 14 worlds once blocked some vehicle). The real
 * vehicles' wheels and suspension run on the real terrain collider and the cave's own collider.
 *
 * Each run starts on the cave's carved apron facing in, drives at a careful 6 m/s and steers for
 * the lane's centre line, and must reach a point past the portal before its time runs out.
 * A spring's cave (#819) has no such lane: spring-cave-drive-819 drives those.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics, RAPIER, GROUP_ALL, GROUP_TERRAIN, groups } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { type CavernPlacement, centreline, toLocal, toWorld } from '../../src/world/terrain/caves/cavernShape'
import { isCoastalGrotto, isSubmergedCavern } from '../../src/world/terrain/caves/seaCaveLayout'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { harness } from './harness'

beforeAll(initPhysics)

/** The gravities players drive in: the Moon, Mars and Earth. */
const GRAVITIES = [1.62, 3.71, 9.81]
/** Every wheeled vehicle and configuration a player can drive (the Leviathan is the widest). */
const VEHICLES: readonly [VehicleKind, number, string][] = [
  ['buggy', 0, 'Buggy'], ['cyber', 0, 'Cyber'], ['cyber', 3, 'Leviathan'], ['omega', 0, 'Omega'], ['rey', 0, 'Rey'],
]
/** Past the portal by this much counts as through the mouth (m). */
const PAST_PORTAL = 8
/** Speed (m/s) the driver holds below. */
const DRIVE_PACE = 6
/** Simulated seconds a run gets. */
const SECONDS = 22

interface Mouth { label: string; data: TerrainData; ground: HeightSampler; cave: CavernPlacement; exit: boolean }

function world(planet: string, seed: number): { data: TerrainData; ground: HeightSampler } {
  applyPlanet(planet, seed, { nameSeed: 1 })
  snapSeaLevel()
  params.set(terrainCaves.def.id, 1)
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  return { data, ground: new HeightSampler(data) }
}

function kindOf(c: CavernPlacement): string {
  return isSubmergedCavern(c) ? 'submarine cave' : isCoastalGrotto(c) ? 'coastal grotto' : c.kind ?? 'cavern'
}

/** Every mouth kind, from worlds that between them hold all of them: one cave of each kind per world, both ends. */
function mouths(): Mouth[] {
  const out: Mouth[] = []
  for (const [planet, seed] of [['alpine', 7], ['archipelago', 7], ['volcanic', 3]] as const) {
    const wd = world(planet, seed)
    const seen = new Set<string>()
    for (const c of wd.data.caverns ?? []) {
      if (c.solved) continue
      const kind = kindOf(c)
      if (seen.has(kind)) continue
      seen.add(kind)
      for (const exit of c.through ? [false, true] : [false]) out.push({ label: `${planet} ${seed} ${kind}${exit ? ' (exit)' : ''}`, ...wd, cave: c, exit })
    }
  }
  return out
}

/** Drives one vehicle in from the apron; returns how far past the portal it got (m, may be negative). */
function driveIn(m: Mouth, kind: VehicleKind, config: number, gravity: number): number {
  const exit = m.exit
  const h = harness(gravity, false)
  const c = m.cave
  createTerrainCollider(h.world, m.data, c.centreX, c.centreZ)
  const vol = buildCavernVolume(m.data, c, 1)
  h.world.createCollider(
    RAPIER.ColliderDesc.trimesh(vol.collider.vertices, vol.collider.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setTranslation(c.centreX, 0, c.centreZ),
  )
  const terrain = h.terrain as unknown as Record<string, unknown>
  terrain.size = m.data.size
  terrain.heightAt = (x: number, z: number) => m.ground.heightAt(x, z)
  terrain.normalAt = (x: number, z: number, out: THREE.Vector3) => m.ground.normalAt(x, z, out)
  terrain.liquidHeightAt = () => -Infinity
  terrain.liquidKindAt = () => null
  const input = new Input(new EventTarget() as unknown as Window)
  const game = h.game as unknown as { input: Input; time: number }
  game.input = input; game.time = 0

  const w = { x: 0, z: 0 }
  const s0 = exit ? c.length + (c.exitApron ?? c.apron) - 2 : -c.apron + 2
  toWorld(c, s0, centreline(c, s0), w)
  const start = new THREE.Vector3(w.x, m.ground.heightAt(w.x, w.z) + 1.4, w.z)
  const v = createVehicle(h.game, h.terrain, kind, start, 0, config, false)
  v.isLocal = true
  // Face into the cave: read the body's forward at heading 0, then correct the heading once.
  const fwd = () => { const q = v.body.rotation(); return { x: -(2 * (q.x * q.z + q.w * q.y)), z: -(1 - 2 * (q.x * q.x + q.y * q.y)) } }
  const into = Math.atan2(exit ? -c.dirX : c.dirX, exit ? -c.dirZ : c.dirZ), f0 = fwd()
  v.teleport(start, into - Math.atan2(f0.x, f0.z))
  h.step(v, 50) // settle on the suspension

  const local = { s: 0, t: 0 }
  let best = -Infinity
  for (let i = 0; i < Math.round(SECONDS * 50); i++) {
    const p = v.body.translation()
    toLocal(c, p.x, p.z, local)
    best = Math.max(best, exit ? (c.exitPortal ?? c.length) - local.s : local.s - c.portal)
    if (best >= PAST_PORTAL) break
    // Steer for a point on the centre line 8 m ahead.
    const ahead = exit ? local.s - 8 : local.s + 8
    toWorld(c, ahead, centreline(c, ahead), w)
    const f = fwd()
    const err = Math.atan2(Math.sin(Math.atan2(w.x - p.x, w.z - p.z) - Math.atan2(f.x, f.z)), Math.cos(Math.atan2(w.x - p.x, w.z - p.z) - Math.atan2(f.x, f.z)))
    // A driver heading into a cave at a careful pace: full throttle in low gravity launched the
    // Buggy off the Moon's open ground and tumbled it before it ever reached a mouth.
    const v2 = v.body.linvel()
    input.state.y = Math.hypot(v2.x, v2.z) < DRIVE_PACE ? 1 : 0
    input.state.x = Math.max(-1, Math.min(1, -err * 2.5))
    h.step(v)
    game.time += 0.02
  }
  h.world.free()
  return best
}

describe('every wheeled vehicle drives in through every kind of cave mouth (#705, #720)', () => {
  const all = mouths()
  it('the worlds hold the mouth kinds', () => {
    for (const k of ['cavern', 'through-tunnel', 'volcano-chamber', 'lava-tube', 'submarine cave', 'coastal grotto', 'burrow']) {
      expect(all.some(m => kindOf(m.cave) === k), k).toBe(true)
    }
  })
  for (const g of GRAVITIES) {
    it(`at ${g} m/s²`, () => {
      const faults: string[] = []
      for (const m of all) {
        // Sea caves and grottos exist only on ocean worlds, at Earth gravity, and full of water;
        // driven dry they are held at the gravity they are found in.
        if (g !== 9.81 && (isSubmergedCavern(m.cave) || isCoastalGrotto(m.cave))) continue
        for (const [kind, config, name] of VEHICLES) {
          const got = driveIn(m, kind, config, g)
          if (got < PAST_PORTAL) faults.push(`${name} into ${m.label}: stopped ${got.toFixed(1)} m past the portal`)
        }
      }
      expect(faults, faults.join('\n')).toEqual([])
    }, 300_000)
  }
})

/** The worlds the cave tests sweep, the Moon and Mars among them. */
const ALL_WORLDS: readonly [string, number][] = [
  ['archipelago', 7], ['archipelago', 8526], ['alpine', 7], ['alpine', 373048],
  ['volcanic', 1], ['volcanic', 3], ['volcanic', 4], ['volcanic', 7],
  ['ice', 7], ['desert', 7], ['swamp', 7], ['moon', 1], ['ares', 1], ['badlands', 3],
]

describe('every wheeled vehicle drives into every cave mouth on every swept world, at its own gravity (#705, #720)', () => {
  for (const [planet, seed] of ALL_WORLDS) {
    it(`${planet} ${seed}`, () => {
      const wd = world(planet, seed)
      const gravity = Number(params.get('world.gravity')?.value ?? 9.81)
      const faults: string[] = []
      for (const c of wd.data.caverns ?? []) {
        if (c.solved) continue
        for (const exit of c.through ? [false, true] : [false]) {
          const m: Mouth = { label: `${planet} ${seed} ${kindOf(c)} (${c.x.toFixed(0)}, ${c.z.toFixed(0)})${exit ? ' exit' : ''}`, ...wd, cave: c, exit }
          for (const [kind, config, name] of VEHICLES) {
            const got = driveIn(m, kind, config, gravity)
            if (got < PAST_PORTAL) faults.push(`${name} into ${m.label}: stopped ${got.toFixed(1)} m past the portal`)
          }
        }
      }
      expect(faults, faults.join('\n')).toEqual([])
    }, 600_000)
  }
})

