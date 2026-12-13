/**
 * A headless stage for one player vehicle on a real world, stepped the way the game steps it
 * (Game.ts: fixedUpdate, world.step, postPhysics at FIXED_HZ) and driven through the same
 * Input.state a person's controls or a scene's `axes` and `input` keys write. The ground is the
 * game's heightfield collider; launch ramps, overlooks and the monument are their real
 * colliders (monumentColliderDesc); mushrooms are mushroomColliders on the cap's contact shape.
 *
 * As tools/cinema.mjs films a scene: the player is teleported to `start` at ground + clearance,
 * the preroll runs with the controls idle, and the timeline (axes, keys) starts `lead` seconds
 * before the first recorded frame.
 */
import * as THREE from 'three/webgpu'
import { initPhysics, createWorld, FIXED_DT, RAPIER, groups, GROUP_TERRAIN, GROUP_ALL } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { monumentColliderDesc } from '../../src/world/terrain/MonumentSystem'
import { mushroomColliders } from '../../src/world/terrain/mushroomContact'
import { SpringFlora, mushroomShapes } from '../../src/world/terrain/springFlora'
import { scenerySpringPhysics, mushroomSpringUpgrade } from '../../shared/previewParams'
import { classifySurface, type SurfaceInput } from '../../src/world/terrain/surface'
import { terrainSnowHeight } from '../../src/world/terrain/alpineIce'
import { paletteFor } from '../../src/world/terrain/palettes'
import { terrainRoadStyle, worldSeaKind } from '../../src/world/terrain/settings'
import { worldGravity } from '../../shared/params'
import { seaLevel } from '../../src/world/seaLevel'
// The capture's own easing (installed in the page by tools/cinema.mjs), so a solved take eases identically.
// @ts-expect-error: an untyped .mjs module; axesAt(keys, t) returns { x?, y?, z?, w? }.
import { axesAt } from '../lib/cinema-scene.mjs'
import { activate, type World } from '../cinema-scout/world'
import { archShape } from '../cinema-scout/structures'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { scenery, type Mushroom } from '../cinema-scout/scenery'
import { WeatherSystem } from '../../src/world/weather/WeatherSystem'
import { setWeatherClock } from '../../src/world/weather/wind'

let ready: Promise<void> | null = null
const cavernVolumes = new Map<unknown, ReturnType<typeof buildCavernVolume>>()
export function physicsReady(): Promise<void> { return (ready ??= initPhysics()) }

export interface AxisKey { at: number; x?: number; y?: number; z?: number; w?: number; ease?: 'linear' | 'in' | 'out' | 'inOut' }
export interface KeyEvent { at: number; code: string; down: boolean }
export interface Start { x: number; z: number; heading: number; clearance?: number }

export interface RunSpec {
  kind: VehicleKind
  config?: number
  start: Start
  axes: AxisKey[]
  input?: KeyEvent[]
  /** Timeline seconds to simulate. */
  duration: number
  /** Seconds stepped idle before the timeline starts (the capture's preroll minus lead). */
  settle?: number
  /** The scene's frame rate: the capture applies axes and keys once a recorded frame (default 60). */
  fps?: number
  /** A bots-timeline `place` for the player at timeline 0 (choreo.ts place): teleport, then velocity along the heading. */
  place?: { at: [number, number, number]; headingDeg: number; speed: number }
  /** Absolute start height (the capture's start is ground plus clearance); used before a place. */
  startY?: number
  /** Run the game's weather (WeatherSystem: wind, gusts, thermals) on the capture's clock: the scene
   * epoch (Unix ms) plus the capture's elapsed time (the idle preroll, then the timeline). */
  wind?: { epochMs: number }
}

export interface Sample {
  t: number
  x: number; y: number; z: number
  vx: number; vy: number; vz: number
  /** World up of the vehicle's own up axis (1 upright, below 0 upside down). */
  upY: number
  /** Heading of the vehicle's nose, radians, game convention. */
  heading: number
  /** Height of the body over the ground (or liquid) beneath it. */
  clear: number
  /** The chassis touches a mushroom this step, by SpringFlora's own test (the one that drives the sway). */
  onCap: boolean
  /** Largest tilt of any mushroom's spring hinge this step, degrees: how far the caps sway. */
  capTilt: number
  /** Wheels on the ground (Vehicle.wheelsGrounded), and the nose's pitch (forward.y). */
  wheels: number
  noseY: number
}

/** The surface kind as ProceduralTerrain.surfaceAt reads it (without inland ice). */
function surfaceFn(w: World) {
  const d = w.data, q: SurfaceInput = { look: 0, slope: 0, height: 0, sea: 0, lavaSea: false, snowHeight: 1e6, volcanic: 0, roadDist: 1e6, madeRoad: true, padDist: Infinity }
  const n = d.resolution, inv = 1 / d.cell, snow = terrainSnowHeight(d)
  return (x: number, z: number) => {
    const height = w.ground(x, z), nrm = w.normal(x, z)
    const wx = w.wrap(x), wz = w.wrap(z)
    let ix = Math.min(n - 2, Math.floor((wx + w.half) * inv)), iz = Math.min(n - 2, Math.floor((wz + w.half) * inv))
    ix = Math.max(0, ix); iz = Math.max(0, iz)
    const fx = (wx + w.half) * inv - ix, fz = (wz + w.half) * inv - iz, idx = iz * n + ix
    const lerp = (a: Float32Array) => { const t = a[idx] + (a[idx + 1] - a[idx]) * fx, b = a[idx + n] + (a[idx + n + 1] - a[idx + n]) * fx; return t + (b - t) * fz }
    let pad = Infinity
    for (const s of d.layout.spawns) pad = Math.min(pad, Math.hypot(w.delta(x, s.x), w.delta(z, s.z)))
    const style = terrainRoadStyle.value as number, look = d.settings.look
    q.look = look; q.slope = 1 - nrm.y; q.height = height; q.sea = seaLevel(); q.lavaSea = worldSeaKind.value === 0
    q.snowHeight = snow; q.volcanic = lerp(d.volcanic); q.roadDist = lerp(d.roadDist)
    q.madeRoad = style === 1 || (style === 0 && paletteFor(look).track === 0)
    q.padDist = pad
    q.waterDepth = !q.lavaSea ? w.depth(x, z) : 0
    return classifySurface(q)
  }
}

export interface Stage {
  world: World
  /** Run one take; returns the samples (one per fixed step on the timeline). */
  run(spec: RunSpec, onStep?: (s: Sample, v: Vehicle) => void, pilot?: (t: number, v: Vehicle, input: { x: number; y: number; z: number; w: number; brakes: boolean }) => void): Sample[]
  /** Mushrooms given colliders on this stage. */
  mushrooms: Mushroom[]
}

/**
 * Build a stage around (cx, cz): the heightfield collider, every architecture collider and
 * mushroom within `radius` metres. One Rapier world a stage; each run makes and frees its vehicle.
 */
export async function makeStage(w: World, cx: number, cz: number, radius = 400): Promise<Stage> {
  await physicsReady()
  activate(w)
  const surfaceAt = surfaceFn(w)
  const liquidKind = (x: number, z: number) => (w.depth(x, z) > 0 ? (w.lavaSea ? 'lava' : 'water') : null) as 'lava' | 'water' | null
  const terrain = {
    size: w.size, wrapSize: w.size,
    heightAt: (x: number, z: number) => w.ground(x, z),
    normalAt: (x: number, z: number, out: THREE.Vector3) => { const n = w.normal(x, z); return out.set(n.x, n.y, n.z) },
    liquidHeightAt: (x: number, z: number) => (liquidKind(x, z) ? w.liquid(x, z) : -Infinity),
    liquidLevelAt: (x: number, z: number) => (liquidKind(x, z) ? w.liquid(x, z) : -Infinity),
    liquidKindAt: liquidKind,
    liquidVerticalSpeedAt: () => 0,
    liquidNormalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
    surfaceAt, lookIndex: () => w.data.settings.look,
    spawnPoint: () => ({ position: new THREE.Vector3(cx, w.ground(cx, cz) + 2, cz), heading: 0 }),
    dispose() {},
  } as unknown as Terrain

  const near = (x: number, z: number) => Math.hypot(w.delta(cx, x), w.delta(cz, z)) < radius
  const sc = scenery(w)
  const mushrooms = sc.mushrooms.filter(m => near(m.x, m.z))

  const build = () => {
    const world = createWorld(Number(worldGravity.value))
    createTerrainCollider(world, w.data, cx, cz)
    // Caverns: roof, walls and collar as one triangle mesh, placed as Caverns.ts places it (the floor is the heightfield).
    for (const c of w.data.caverns ?? []) {
      if (!near(c.centreX, c.centreZ)) continue
      const vol = cavernVolumes.get(c) ?? buildCavernVolume(w.data, c, 1)
      cavernVolumes.set(c, vol)
      world.createCollider(RAPIER.ColliderDesc.trimesh(vol.collider.vertices, vol.collider.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(1).setTranslation(c.centreX, 0, c.centreZ))
    }
    for (const a of w.data.architectures ?? []) {
      if (!near(a.x, a.z)) continue
      const shape = archShape(w, a), yaw = Math.atan2(a.dirX, a.dirZ)
      for (const spec of [...shape.colliders, ...shape.fitted]) world.createCollider(monumentColliderDesc(spec, a, yaw).desc)
    }
    const capHandles = new Set<number>()
    // Mushrooms as play has them: with spring physics and the spring upgrade on (the defaults),
    // every mushroom is a SpringFlora plant whose hinge bends under load (Grottos.plant).
    // Otherwise they stand as fixed contact shapes.
    let springs: SpringFlora | null = null
    const flex = Number(scenerySpringPhysics.value) > 0 && Number(mushroomSpringUpgrade.value) > 0
    for (const m of mushrooms) {
      const contact = {
        height: m.height, stem: m.stem, cap: m.cap, neckHeight: m.neck, scale: m.scale,
        horizontalScale: m.scale * m.girth, verticalScale: m.scale * m.tall, yaw: m.yaw, profile: m.profile,
      }
      if (flex) {
        springs ??= new SpringFlora(world, w.size)
        springs.register({ x: m.x, y: m.y, z: m.z, yaw: m.yaw, radius: m.height + m.cap, mushroom: contact as never,
          shapes: () => mushroomShapes(m.height, m.stem, m.cap), draw: () => {}, visible: () => true })
      } else {
        const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(m.x, m.y, m.z))
        for (const desc of mushroomColliders(contact as never)) capHandles.add(world.createCollider(desc, body).handle)
      }
    }
    world.step()
    return { world, capHandles, springs }
  }

  return {
    world: w, mushrooms,
    run(spec, onStep, pilot) {
      const { world, capHandles, springs } = build()
      const input = new Input(new EventTarget() as unknown as Window)
      const game = { world, scene: new THREE.Scene(), input, time: 0, camera: null } as unknown as Game & { time: number }
      const g0 = Math.max(w.ground(spec.start.x, spec.start.z), liquidKind(spec.start.x, spec.start.z) ? w.liquid(spec.start.x, spec.start.z) : -Infinity)
      const pos = new THREE.Vector3(spec.start.x, spec.startY ?? g0 + (spec.start.clearance ?? 1.2), spec.start.z)
      const v = createVehicle(game, terrain, spec.kind, pos, spec.start.heading, spec.config ?? 0)
      v.isLocal = true
      v.teleport(pos, spec.start.heading)
      const st = input.state
      const keys = [...(spec.input ?? [])].sort((a, b) => a.at - b.at)
      const held = new Set<string>()
      let special = false
      let simElapsed = 0
      const weather = spec.wind ? new WeatherSystem(() => terrain, () => [v as never]) : null
      if (spec.wind) { const e = spec.wind.epochMs / 1000; setWeatherClock(() => e + simElapsed) }
      const out: Sample[] = []
      const settleSteps = Math.round((spec.settle ?? 1) / FIXED_DT), steps = Math.round(spec.duration / FIXED_DT)
      const q = new THREE.Quaternion(), up = new THREE.Vector3(), fwd = new THREE.Vector3()
      try {
        for (let i = -settleSteps; i < steps; i++) {
          const t = i * FIXED_DT
          const tf = Math.floor(t * (spec.fps ?? 60) + 1e-6) / (spec.fps ?? 60)
          // The capture writes axes into Input.external on the page; with no other control held,
          // Input.state is exactly those values (Input.ts), and keys set brakes (Shift) as typed.
          const a = t >= 0 ? axesAt(spec.axes, tf) as Record<string, number> : {}
          while (keys.length && keys[0].at <= tf && t >= 0) {
            const k = keys.shift()!
            // Space toggles the special ability on key down, as Input.pressSpecial does (submarine, wings).
            if (k.code === 'Space' && k.down && !held.has('Space')) special = !special
            if (k.down) held.add(k.code); else held.delete(k.code)
          }
          st.x = a.x ?? 0; st.y = a.y ?? 0; st.z = a.z ?? 0; st.w = a.w ?? 0
          // The place cue fires one step before timeline 0 (tools/cinema.mjs starts the timeline 20 ms early).
          if (spec.place && i === -1) {
            const h = spec.place.headingDeg * Math.PI / 180
            v.teleport(new THREE.Vector3(...spec.place.at), h)
            v.body.setLinvel({ x: -Math.sin(h) * spec.place.speed, y: 0, z: -Math.cos(h) * spec.place.speed }, true)
          }
          st.brakes = held.has('ShiftLeft') || held.has('ShiftRight')
          st.special = special
          // The pilot last: what it sets (brakes included) is what the vehicle receives and what it records.
          if (pilot && t >= 0) pilot(t, v, st)
          springs?.step(v.body, FIXED_DT)
          simElapsed = (i + settleSteps) * FIXED_DT
          weather?.fixedUpdate()
          v.fixedUpdate(FIXED_DT)
          world.step()
          v.postPhysics(FIXED_DT)
          v.update(FIXED_DT, 1)
          game.time += FIXED_DT
          if (t < 0) continue
          const p = v.body.translation(), r = v.body.rotation(), lv = v.body.linvel()
          q.set(r.x, r.y, r.z, r.w)
          up.set(0, 1, 0).applyQuaternion(q)
          fwd.set(0, 0, -1).applyQuaternion(q)
          let onCap = false, capTilt = 0
          if (springs) {
            // SpringFlora's active plants (private in the game's class): its touching set and hinge pose.
            // A mushroom bends by its `lean` (the colliders follow it, bendMushroomColliders, and the
            // renderer draws it); its hinge body does not turn.
            const active = (springs as unknown as { activeList: { touchingBodies: Set<number>; lean: { x: number; z: number } }[] }).activeList
            for (const e of active) {
              if (e.touchingBodies.has(v.body.handle)) onCap = true
              capTilt = Math.max(capTilt, Math.hypot(e.lean.x, e.lean.z) * 180 / Math.PI)
            }
          } else if (capHandles.size) {
            for (let c = 0; c < v.body.numColliders(); c++) world.contactPairsWith(v.body.collider(c), (other) => { if (capHandles.has(other.handle)) onCap = true })
          }
          const s: Sample = {
            t, x: p.x, y: p.y, z: p.z, vx: lv.x, vy: lv.y, vz: lv.z, upY: up.y, heading: Math.atan2(-fwd.x, -fwd.z),
            clear: p.y - Math.max(w.ground(p.x, p.z), liquidKind(p.x, p.z) ? w.liquid(p.x, p.z) : -Infinity), onCap, capTilt, wheels: (v as unknown as { wheelsGrounded?: number }).wheelsGrounded ?? NaN, noseY: fwd.y,
          }
          if (!Number.isFinite(s.x + s.y + s.z)) break
          out.push(s)
          onStep?.(s, v)
        }
      } finally {
        v.dispose()
        springs?.dispose()
        world.free()
      }
      return out
    },
  }
}
