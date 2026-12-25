/**
 * Driving a real vehicle in through a real cave mouth (#705, #720), shared by the blocking test
 * (cave-drive-through-705.test.ts: one cave of each kind at three gravities, and the widest and
 * smallest vehicle on every other terrain) and the report
 * (tools/cave-drive-report.ts: every mouth on every swept world).
 *
 * Each run starts on the cave's carved apron facing in, drives at a careful 6 m/s and steers for
 * the lane's centre line, and must reach a point past the portal before its time runs out. The real
 * vehicles' wheels and suspension run on the real terrain collider and the cave's own collider.
 */
import * as THREE from 'three/webgpu'
import { RAPIER, GROUP_ALL, GROUP_TERRAIN, groups } from '../../src/core/physics'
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

/** The gravities players drive in: the Moon, Mars and Earth. */
export const GRAVITIES = [1.62, 3.71, 9.81]
/** Every wheeled vehicle and configuration a player can drive (the Leviathan is the widest). */
export const VEHICLES: readonly [VehicleKind, number, string][] = [
  ['buggy', 0, 'Buggy'], ['cyber', 0, 'Cyber'], ['cyber', 3, 'Leviathan'], ['omega', 0, 'Omega'], ['rey', 0, 'Rey'],
]
/**
 * The widest vehicle and the Buggy, the pair the trimmed terrains are driven with. The Leviathan is
 * the widest thing a mouth must admit. The Buggy is simply a second, small and light vehicle: it is
 * not shown to be the one a lip or a steep apron stops first. All five vehicles on every mouth is
 * the report (tools/cave-drive-report.ts).
 */
export const BOUNDING_VEHICLES: readonly [VehicleKind, number, string][] = [['cyber', 3, 'Leviathan'], ['buggy', 0, 'Buggy']]
/** Past the portal by this much counts as through the mouth (m). */
export const PAST_PORTAL = 8
/** Speed (m/s) the driver holds below. */
const DRIVE_PACE = 6
/** Simulated seconds a run gets. */
const SECONDS = 22

/** The worlds the cave report sweeps, the Moon and Mars among them. */
export const ALL_WORLDS: readonly [string, number][] = [
  ['archipelago', 7], ['archipelago', 8526], ['alpine', 7], ['alpine', 373048],
  ['volcanic', 1], ['volcanic', 3], ['volcanic', 4], ['volcanic', 7],
  ['ice', 7], ['desert', 7], ['swamp', 7], ['moon', 1], ['ares', 1], ['badlands', 3],
]

/**
 * One world for each terrain generator that `mouths()` does not reach (it draws from alpine,
 * archipelago and volcanic ground). #720's blocked mouths were on worlds like these.
 */
export const OTHER_TERRAINS: readonly [string, number][] = [
  ['moon', 1], ['ares', 1], ['ice', 7], ['desert', 7], ['swamp', 7], ['badlands', 3],
]

export interface Mouth { label: string; data: TerrainData; ground: HeightSampler; cave: CavernPlacement; exit: boolean }

export function world(planet: string, seed: number): { data: TerrainData; ground: HeightSampler } {
  applyPlanet(planet, seed, { nameSeed: 1 })
  snapSeaLevel()
  params.set(terrainCaves.def.id, 1)
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  return { data, ground: new HeightSampler(data) }
}

export function kindOf(c: CavernPlacement): string {
  return isSubmergedCavern(c) ? 'submarine cave' : isCoastalGrotto(c) ? 'coastal grotto' : c.kind ?? 'cavern'
}

/** True for a cave that exists only on ocean worlds, at Earth gravity, and full of water. */
export function seaOnly(c: CavernPlacement): boolean {
  return isSubmergedCavern(c) || isCoastalGrotto(c)
}

/** Every mouth kind, from worlds that between them hold all of them: one cave of each kind per world, both ends. */
export function mouths(): Mouth[] {
  const out: Mouth[] = []
  // Alpine 5, 2024 and 65537 are there for their cliff outlets alone. Which springs have a steep
  // enough face depends on where the roads run, so no one world is relied on to hold one (#1009).
  // Theirs have level ground to stand a car on in front. Some outlets (Alpine 3, 10 and 123456)
  // open high in a cliff behind a 3 m ledge: a long vehicle put down there hangs over the edge.
  for (const [planet, seed, only] of [
    ['alpine', 7], ['archipelago', 7], ['volcanic', 3], ['alpine', 5, 'spring-outlet'], ['alpine', 2024, 'spring-outlet'], ['alpine', 65537, 'spring-outlet'],
  ] as const) {
    const wd = world(planet, seed)
    const seen = new Set<string>()
    for (const c of wd.data.caverns ?? []) {
      const kind = kindOf(c)
      if (seen.has(kind) || (only && kind !== only)) continue
      seen.add(kind)
      for (const exit of c.through ? [false, true] : [false]) out.push({ label: `${planet} ${seed} ${kind}${exit ? ' (exit)' : ''}`, ...wd, cave: c, exit })
    }
  }
  return out
}

/** Every mouth of every cave on one world, both ends of a through-cave, and the world's own gravity. */
export function worldMouths(planet: string, seed: number): { mouths: Mouth[]; gravity: number } {
  const wd = world(planet, seed)
  const gravity = Number(params.get('world.gravity')?.value ?? 9.81)
  const out: Mouth[] = []
  for (const c of wd.data.caverns ?? []) {
    for (const exit of c.through ? [false, true] : [false]) {
      out.push({ label: `${planet} ${seed} ${kindOf(c)} (${c.x.toFixed(0)}, ${c.z.toFixed(0)})${exit ? ' exit' : ''}`, ...wd, cave: c, exit })
    }
  }
  return { mouths: out, gravity }
}

/** One cave of each kind on one world, both ends of a through-cave, and the world's own gravity. */
export function terrainMouths(planet: string, seed: number): { mouths: Mouth[]; gravity: number } {
  const all = worldMouths(planet, seed)
  const seen = new Set<CavernPlacement>(), kinds = new Set<string>()
  for (const m of all.mouths) {
    const kind = kindOf(m.cave)
    if (!kinds.has(kind)) { kinds.add(kind); seen.add(m.cave) }
  }
  return { mouths: all.mouths.filter(m => seen.has(m.cave)), gravity: all.gravity }
}

/** Drives one vehicle in from the apron; returns how far past the portal it got (m, may be negative). */
export function driveIn(m: Mouth, kind: VehicleKind, config: number, gravity: number): number {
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

/** Drives every vehicle into each mouth; one line per vehicle that stopped short. */
export function faultsFor(list: readonly Mouth[], gravity: number, vehicles: readonly [VehicleKind, number, string][] = VEHICLES): string[] {
  const faults: string[] = []
  for (const m of list) {
    for (const [kind, config, name] of vehicles) {
      const got = driveIn(m, kind, config, gravity)
      if (got < PAST_PORTAL) faults.push(`${name} into ${m.label}: stopped ${got.toFixed(1)} m past the portal`)
    }
  }
  return faults
}
