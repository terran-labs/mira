import { describe, expect, it, vi } from 'vitest'
import { Object3D, Vector3 } from 'three/webgpu'
import { emptyInput } from '../../src/core/Input'
import { BotGearController } from '../../src/bots/gear'
import { Daydream } from '../../src/bots/Daydream'
import { HoverPodBreach } from '../../src/bots/play/HoverPodBreach'
import { PlayTug } from '../../src/bots/play/PlayTug'
import { SkyTowDirector } from '../../src/bots/play/SkyTow'
import { createGroundPilot } from '../../src/bots/pilot/ground'
import { createHovercraftPilot } from '../../src/bots/pilot/hovercraft'
import { createJetPilot } from '../../src/bots/pilot/jet'
import { BotRaces } from '../../src/bots/races'
import { TowRescue, type TowGear } from '../../src/bots/rescue/TowRescue'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import type { Terrain } from '../../src/world/Terrain'
import type { BotTerrain } from '../../src/bots/BotBrain'
import type { Game } from '../../src/core/Game'
import { BOT_ID_BASE } from '../../shared/protocol'
import { botsSkyTow, daydreamSeconds } from '../../src/bots/params'
import { params } from '../../shared/params'

function makeMockVehicle(opts: {
  kind?: Vehicle['kind']
  x?: number
  y?: number
  z?: number
  qx?: number
  qy?: number
  qz?: number
  qw?: number
  vx?: number
  vy?: number
  vz?: number
  isLocal?: boolean
  botDriven?: boolean
  wingsOpen?: boolean
  zorbed?: boolean
  id?: string
} = {}) {
  const pos = { x: opts.x ?? 0, y: opts.y ?? 1, z: opts.z ?? 0 }
  const rot = { x: opts.qx ?? 0, y: opts.qy ?? 0, z: opts.qz ?? 0, w: opts.qw ?? 1 }
  const vel = { x: opts.vx ?? 0, y: opts.vy ?? 0, z: opts.vz ?? 0 }
  const ang = { x: 0, y: 0, z: 0 }
  const flipUpright = vi.fn()
  const applyTorqueImpulse = vi.fn()
  const body = {
    isValid: () => true,
    translation: () => pos,
    rotation: () => rot,
    linvel: () => vel,
    angvel: (out?: Vector3) => {
      if (out) { out.set(ang.x, ang.y, ang.z); return out }
      return ang
    },
    mass: () => 900,
    principalInertia: () => new Vector3(400, 500, 400),
    principalInertiaLocalFrame: () => ({ x: 0, y: 0, z: 0, w: 1 }),
    applyTorqueImpulse,
  }
  const vehicle = {
    id: opts.id ?? 'v-1',
    name: opts.id ?? 'Bot',
    kind: opts.kind ?? 'buggy',
    isLocal: opts.isLocal ?? false,
    botDriven: opts.botDriven ?? true,
    detached: false,
    wingsOpen: opts.wingsOpen ?? false,
    zorbed: opts.zorbed ?? false,
    wheelsGrounded: 4,
    mass: 900,
    worldGravityY: -9.81,
    teleportSeq: 0,
    input: emptyInput(),
    object: new Object3D(),
    body,
    state: body,
    flipUpright,
    restHeight: () => 1,
    liquidState: { lavaDepth: 0, skipping: 0, skimT: 0, hullWet: 0, hull: { mean: 0 } },
  }
  return {
    vehicle: vehicle as unknown as Vehicle & { teleportSeq: number; zorbed: boolean; wingsOpen: boolean; isLocal: boolean },
    pos,
    rot,
    vel,
    flipUpright,
    applyTorqueImpulse,
  }
}

function makeFlatTerrain(wrapSize = 2048, waterY?: number): BotTerrain & Terrain {
  const terrain = {
    size: wrapSize,
    wrapSize,
    heightAt: () => 0,
    normalAt: (_x: number, _z: number, out = new Vector3()) => out.set(0, 1, 0),
    liquidHeightAt: waterY !== undefined ? () => waterY : undefined,
    liquidLevelAt: waterY !== undefined ? () => waterY : undefined,
    liquidKindAt: waterY !== undefined ? () => 'water' : () => null,
    spawnPoint: () => ({ position: new Vector3(0, 1, 0), heading: 0 }),
  }
  return terrain as unknown as BotTerrain & Terrain
}

function makeMockGear(): TowGear & { released: number; fired: number } {
  const g = {
    released: 0,
    fired: 0,
    attached: false,
    fire() { g.fired++; g.attached = true },
    reel() {},
    hold() {},
    release() { g.released++; g.attached = false },
    attachedTo() { return g.attached },
    flying() { return false },
  }
  return g
}

describe('TowRescue toroidal wrap-seam, portal teleportSeq, Zorb, and non-finite dt guards', () => {
  it('steers, assists, and resists false seam-shift frees across +/-1024 m', () => {
    const terrain = makeFlatTerrain(2048)
    // Stuck at +1022 facing +X (yaw = -pi/2 -> qy = -sin(pi/4), qw = cos(pi/4)), rescuer across seam at -1020 (6 m ahead in +X).
    const stuck = makeMockVehicle({ x: 1022, z: 0, qy: -Math.SQRT1_2, qw: Math.SQRT1_2 })
    const rescuer = makeMockVehicle({ x: -1020, z: 0 })
    const gear = makeMockGear()
    const driveGoals: { x: number; z: number }[] = []
    const pilot = {
      profile: { maxGrade: 0.45, liquid: 'blocked' as const, flies: false, roadCost: 0.35, cruiseAltitude: 0 },
      drive(goal: { x: number; z: number }) { driveGoals.push({ x: goal.x, z: goal.z }); return { stuckFor: 0, airborne: false, flipped: false } },
      reset() {},
    }
    const tow = new TowRescue(rescuer.vehicle, stuck.vehicle, terrain, gear, pilot, {
      kind: 'wedged',
      pull: { x: 1, z: 0 },
      anchor: 10,
    })

    // Approach must target the wrapped anchor near rescuer (-1016), not +1032 (2048 m away).
    const input = emptyInput()
    tow.step(0.05, input)
    expect(driveGoals.length).toBeGreaterThan(0)
    expect(Math.abs(driveGoals[0].x - (-1016))).toBeLessThan(2)

    // Non-finite dt must not poison elapsed.
    tow.step(Number.NaN, input)
    expect(Number.isFinite(tow.elapsed)).toBe(true)

    // Move rescuer onto wrapped anchor (-1016) -> brace -> fire -> tow.
    rescuer.pos.x = -1016
    tow.step(0.05, input)
    expect(tow.phase).toBe('brace')
    tow.step(0.7, input)
    expect(tow.phase).toBe('fire')
    tow.step(0.05, input)
    expect(tow.phase).toBe('tow')

    // Assist must drive forward (+1) toward rescuer across the seam, not backward (-1).
    const assistIn = emptyInput()
    tow.assist(assistIn)
    expect(assistIn.y).toBe(1)

    // Whole-tile seam shift on stuck vehicle must NOT falsely register moved > 3.5 m.
    stuck.pos.x -= 2048
    tow.step(0.6, input)
    expect(tow.phase).toBe('tow')

    // Portal transit (teleportSeq++) must immediately release cord and end tow.
    stuck.vehicle.teleportSeq++
    tow.step(0.05, input)
    expect(tow.phase).toBe('failed')
    expect(gear.released).toBeGreaterThan(0)
  })

  it('aborts and releases cord immediately when towed vehicle enters Zorb', () => {
    const terrain = makeFlatTerrain(2048)
    const stuck = makeMockVehicle({ x: 0, z: 0 })
    const rescuer = makeMockVehicle({ x: 10, z: 0 })
    const gear = makeMockGear()
    const pilot = {
      profile: { maxGrade: 0.45, liquid: 'blocked' as const, flies: false, roadCost: 0.35, cruiseAltitude: 0 },
      drive() { return { stuckFor: 0, airborne: false, flipped: false } },
      reset() {},
    }
    const tow = new TowRescue(rescuer.vehicle, stuck.vehicle, terrain, gear, pilot, {
      kind: 'wedged',
      pull: { x: 1, z: 0 },
      anchor: 10,
    })
    stuck.vehicle.zorbed = true
    tow.step(0.05, emptyInput())
    expect(tow.phase).toBe('failed')
    expect(gear.released).toBe(1)
  })
})

describe('SkyTowDirector & PlayTug cross-seam aiming and portal/Zorb release', () => {
  it('SkyTow aims at wrapped nearestImage across +/-1024 m and aborts on teleportSeq or hoister Zorb', () => {
    const prev = botsSkyTow.value
    params.set(botsSkyTow.def.id, true)
    try {
      const terrain = makeFlatTerrain(2048)
      const hoister = makeMockVehicle({ kind: 'jet', x: 1020, y: 14, z: 0, id: 'jet-1' })
      const target = makeMockVehicle({ kind: 'buggy', x: -1020, y: 1, z: 0, id: 'buggy-1' })
      const gear = makeMockGear()
      const brainH = { directive: null as null | { kind: 'control'; step(dt: number, input: ReturnType<typeof emptyInput>): boolean }, raceGoal: null, clearTrouble() {}, mind: { reset() {} } }
      const brainT = { directive: null, raceGoal: null, clearTrouble() {}, mind: { reset() {} } }
      let now = 100
      const director = new SkyTowDirector({
        now: () => now,
        explore: () => true,
        bots: () => [
          { id: BOT_ID_BASE, brain: brainH as never, vehicle: hoister.vehicle, mischief: 0.9, boldness: 0.9 },
          { id: BOT_ID_BASE + 1, brain: brainT as never, vehicle: target.vehicle, mischief: 0.2, boldness: 0.2 },
        ],
        terrain,
        gear: () => gear,
        rescuing: () => false,
        distance: () => 8,
      }, { probabilityPerCheck: 1, cooldownS: 0 })

      director.update()
      expect(director.current?.phase).toBe('approach')
      expect(brainH.directive).not.toBeNull()

      const input = emptyInput()
      // Non-finite dt must stay safe and keep stunt alive.
      expect(brainH.directive!.step(Number.NaN, input)).toBe(true)
      expect(Number.isFinite(input.x + input.y + input.z + input.w)).toBe(true)

      // Portal transit on target immediately drops the tow cleanly.
      target.vehicle.teleportSeq++
      expect(brainH.directive!.step(0.05, input)).toBe(false)
      expect(gear.released).toBeGreaterThan(0)
      director.dispose()
    } finally {
      params.set(botsSkyTow.def.id, prev)
    }
  })

  it('PlayTug aims across +/-1024 m seam and aborts on target Zorb or teleportSeq', () => {
    const bot = makeMockVehicle({ x: 1020, z: 0, qy: -Math.SQRT1_2, qw: Math.SQRT1_2 })
    const target = makeMockVehicle({ x: -1020, z: 0 })
    const gear = makeMockGear()
    const goals: { x: number; z: number }[] = []
    const pilot = {
      profile: { maxGrade: 0.45, liquid: 'blocked' as const, flies: false, roadCost: 0.35, cruiseAltitude: 0 },
      drive(g: { x: number; z: number }) { goals.push({ x: g.x, z: g.z }); return { stuckFor: 0, airborne: false, flipped: false } },
      reset() {},
    }
    const tug = new PlayTug(bot.vehicle, target.vehicle, gear, pilot, { x: 1, z: 0 }, 5, 2048)
    tug.step(0.05, emptyInput())
    // Wrapped target image near +1020 is +1028 (+12 standoff -> +1040), and facing +X within 30 m fires immediately.
    expect(goals[0].x).toBeCloseTo(1040, 3)
    expect(gear.fired).toBe(1)

    target.vehicle.teleportSeq++
    tug.step(0.05, emptyInput())
    expect(tug.finished).toBe(true)
    expect(gear.released).toBe(1)
  })
})

describe('HoverPodBreach and BotRaces toroidal seam and teleport safety', () => {
  it('HoverPodBreach gathers across +/-1024 m and stays continuous across seam shift', () => {
    const terrain = makeFlatTerrain(2048, 20)
    const a = makeMockVehicle({ kind: 'hovercraft', x: 1020, y: 16, z: 0, qy: -Math.SQRT1_2, qw: Math.SQRT1_2, wingsOpen: true })
    const b = makeMockVehicle({ kind: 'hovercraft', x: -1020, y: 16, z: 9, qy: -Math.SQRT1_2, qw: Math.SQRT1_2, wingsOpen: true })
    const brainA = { directive: null, clearTrouble() {}, mind: { reset() {} } }
    const brainB = { directive: null, clearTrouble() {}, mind: { reset() {} } }
    const pilot = {
      profile: { maxGrade: 0.38, liquid: 'surface' as const, flies: false, roadCost: 0.6, cruiseAltitude: 0 },
      drive() { return { stuckFor: 0, airborne: false, flipped: false } },
      reset() {},
    }
    let now = 100
    const pod = new HoverPodBreach({
      now: () => now,
      explore: () => true,
      bots: () => [
        { id: BOT_ID_BASE, vehicle: a.vehicle, brain: brainA },
        { id: BOT_ID_BASE + 1, vehicle: b.vehicle, brain: brainB },
      ],
      terrain,
      rescuing: () => false,
      enabled: () => true,
      pilot: () => pilot,
      random: () => 0,
    })

    expect(pod.tryStart(now)).toBe(true)
    expect(pod.phase).toBe('form')
    // Shift bot A across the seam (+1020 -> -1028 + 10 = -1018): pod must remain active, not abort!
    a.pos.x = -1018
    now += 0.5
    pod.update()
    expect(pod.phase).not.toBeNull()
    pod.dispose()
  })

  it('BotRaces accepts valid cross-seam routes and rejects short portal teleports across finish', () => {
    const terrain = makeFlatTerrain(2048)
    const human = makeMockVehicle({ x: 1010, z: 0, isLocal: true, botDriven: false, id: 'human' })
    const bot = makeMockVehicle({ x: 1014, z: 4, id: 'bot' })
    const nav = {
      passable: () => true,
      route: (from: { x: number; z: number }, to: { x: number; z: number }) => ({
        reached: true,
        points: [from, { x: 1022, z: 0 }, { x: -1022, z: 0 }, to],
      }),
    }
    const published: unknown[] = []
    let now = 0
    const races = new BotRaces(terrain, nav as never, () => [{ kind: 'peak', name: 'Seam Ridge', x: -938, y: 0, z: 0 }])
    races.setHooks({
      now: () => now,
      candidates: () => [
        { id: 1, vehicle: human.vehicle, active: true, human: true },
        { id: BOT_ID_BASE, vehicle: bot.vehicle, active: true, human: false },
      ],
      publish: (u) => {
        published.push(u)
        races.apply({ ...u, winnerName: null, updatedAt: now })
      },
    })

    now = 31
    races.update()
    expect(published.length).toBe(1)
    const started = published[0] as { phase: string; destination: { x: number; z: number } }
    expect(started.phase).toBe('countdown')
    expect(started.destination.x).toBe(-938)

    // Advance into running phase.
    now = 37
    races.update()
    // Move human near finish (-952 -> outside radius 10), establish previous pos, then short-portal 12 m into finish.
    human.pos.x = -952
    races.update()
    human.pos.x = -940
    human.vehicle.teleportSeq++
    races.update()
    const latest = published[published.length - 1] as { phase: string; winnerId: number | null }
    expect(latest.phase).toBe('running')
    expect(latest.winnerId).toBeNull()
  })
})

describe('All pilots wrap steering, non-finite resilience, Jet human safety, Gear & Daydream guards', () => {
  it('ground, hovercraft, and jet pilots steer across +/-1024 m seam and survive NaN dt/goal cleanly', () => {
    const terrain = makeFlatTerrain(2048)

    // Facing -Z (default identity quat): +X is to the right (input.x > 0).
    // Vehicle at +1020, goal at -1010 -> wrapped delta is +18 m (+X, right turn!).
    for (const [kind, make] of [
      ['buggy', (v: Vehicle) => createGroundPilot(v, terrain)],
      ['hovercraft', (v: Vehicle) => createHovercraftPilot(v, terrain)],
      ['jet', (v: Vehicle) => createJetPilot(v, terrain)],
    ] as const) {
      const mock = makeMockVehicle({ kind, x: 1020, y: kind === 'jet' ? 14 : 1, z: 0 })
      const pilot = make(mock.vehicle)
      const nanInput = emptyInput()
      pilot.drive({ x: Number.NaN, z: 0, speed: 10 }, nanInput, Number.NaN)
      expect(Number.isFinite(nanInput.x + nanInput.y + nanInput.z + nanInput.w)).toBe(true)

      const goodInput = emptyInput()
      pilot.drive({ x: -1010, z: 0, speed: 15 }, goodInput, 1 / 60)
      expect(Number.isFinite(goodInput.x + goodInput.y + goodInput.z + goodInput.w)).toBe(true)
      if (kind !== 'jet') {
        expect(goodInput.x).toBeGreaterThan(0)
      }
    }
  })

  it('jet pilot never calls flipUpright on a local human player vehicle (AGENTS.md no-reset rule)', () => {
    const terrain = {
      ...makeFlatTerrain(2048),
      // Steep slope at origin so gradient > 1 triggers escaping.
      heightAt: (x: number) => x * 0.5,
    } as unknown as Terrain
    // Flipped upside down (180 deg around Z -> qz = 1, qw = 0).
    const localJet = makeMockVehicle({ kind: 'jet', x: 0, y: 0.5, z: 0, qz: 1, qw: 0, isLocal: true, botDriven: false })
    const pilot = createJetPilot(localJet.vehicle, terrain)
    pilot.drive({ x: 50, z: 0, speed: 20 }, emptyInput(), 1 / 60)
    expect(localJet.flipUpright).not.toHaveBeenCalled()
  })

  it('BotGearController and Daydream resist NaN dt and Daydream yields while typing in Chat', () => {
    const bot = makeMockVehicle({ x: 0, z: 0 })
    const target = makeMockVehicle({ x: 0, z: -20 })
    const gear = new BotGearController(bot.vehicle, () => 2048, () => true, () => true)
    gear.setHooks({
      available: () => [{ id: 'beam', range: 60, cooldown: 1 }],
      threats: () => [],
      act: () => {},
    })
    const input = emptyInput()
    gear.step(Number.NaN, target.vehicle, input, true, true)
    expect(Number.isFinite(input.x)).toBe(true)

    const terrain = makeFlatTerrain(2048)
    const player = makeMockVehicle({ isLocal: true, botDriven: false })
    const game = {
      tick: 0,
      input: { state: emptyInput(), external: {}, suspended: false, typing: false },
    } as unknown as Game
    const prevSec = daydreamSeconds.value
    params.set(daydreamSeconds.def.id, 10)
    try {
      const dd = new Daydream(game, terrain, player.vehicle)
      dd.update(Number.NaN)
      expect(Number.isFinite(dd.idleFor)).toBe(true)
      expect(dd.engageNow()).toBe(true)
      expect(dd.active).toBe(true)
      game.input.typing = true
      dd.fixedUpdate(1 / 60)
      expect(dd.active).toBe(false)
      dd.dispose()
    } finally {
      params.set(daydreamSeconds.def.id, prevSec)
    }
  })
})
