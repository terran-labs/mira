import { beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { pointsOfInterest } from '../../src/bots/nav/explore'
import {
  CavernHangout,
  CAVERN_EXIT_LINES,
  CAVERN_HANGOUT_MAX_S,
  CAVERN_HANGOUT_MIN_S,
  CAVERN_INSIDE_LINES,
  CAVERN_INVITE_LINES,
  CAVERN_REPLY_LINES,
  cavernFormationPoint,
  cavernPillarLocal,
  cavernTunnelWaypoint,
} from '../../src/bots/play/CavernHangout'
import { StructurePlay } from '../../src/bots/play/StructurePlay'
import { type CavernPlacement, planDistance, toLocal, toWorld } from '../../src/world/terrain/caves/cavernShape'
import type { BotBrain, BotTerrain } from '../../src/bots/BotBrain'
import type { InputState } from '../../src/core/Input'

beforeEach(() => {
  for (const p of params.all().filter(p => p.def.group === 'Bots')) params.set(p.def.id, p.def.default)
})

function sampleCavern(): CavernPlacement {
  return {
    x: 40,
    z: 20,
    y: 18,
    dirX: 1,
    dirZ: 0,
    length: 58,
    bend: 9,
    tunnelHalf: 6.5,
    tunnelHeight: 6.2,
    chamberLong: 19,
    chamberWide: 16,
    chamberHeight: 12,
    apron: 12,
    portal: 14,
    centreX: 80,
    centreZ: 25,
    clearRadius: 60,
    seed: 1234,
    ground: { ix0: 0, iz0: 0, nx: 1, nz: 1, heights: new Float32Array([18]), volcanic: new Float32Array([0]) },
  }
}

function fakeBrain(name: string, x: number, z: number): BotBrain {
  let px = x
  let pz = z
  const vehicle = {
    kind: 'buggy',
    name,
    isLocal: false,
    wheelsGrounded: 4,
    zorb: { active: false },
    body: {
      isValid: () => true,
      translation: () => ({ x: px, y: 18, z: pz }),
      linvel: () => ({ x: 0, y: 0, z: 0 }),
      rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
    },
    setPos(nx: number, nz: number) { px = nx; pz = nz },
  }
  return {
    vehicle,
    directive: null,
    holdRecovery: false,
    remote: false,
    raceGoal: null,
  } as unknown as BotBrain
}

describe('bot cavern exploration, periodic hangouts & intriguing chatter (#516)', () => {
  it('registers terrain.data.caverns as cavern POIs in pointsOfInterest', () => {
    const cavern = sampleCavern()
    const terrain = {
      size: 512,
      heightAt: () => 18,
      spawnPoint: () => ({ position: new THREE.Vector3(0, 18, 0), rotation: 0 }),
      data: { caverns: [cavern] },
    } as unknown as BotTerrain
    const pois = pointsOfInterest(terrain)
    const cavernPoi = pois.find(p => p.kind === 'cavern')
    expect(cavernPoi).toBeDefined()
    const expected = toWorld(cavern, cavern.length, cavern.bend, { x: 0, z: 0 })
    expect(cavernPoi!.x).toBeCloseTo(expected.x, 3)
    expect(cavernPoi!.z).toBeCloseTo(expected.z, 3)
  })

  it('keeps every circular formation point inside the chamber walls and outside the central column', () => {
    const cavern = sampleCavern()
    const pillar = cavernPillarLocal(cavern)
    const pt = { x: 0, z: 0 }
    const loc = { s: 0, t: 0 }
    for (const lane of [-1, 0, 1]) {
      for (let i = 0; i < 36; i++) {
        const angle = (i * Math.PI * 2) / 36
        cavernFormationPoint(cavern, angle, lane, pt)
        toLocal(cavern, pt.x, pt.z, loc)
        const distWall = planDistance(cavern, loc.s, loc.t)
        const distPillar = Math.hypot(loc.s - pillar.s, loc.t - pillar.t)
        expect(distWall, `lane=${lane} angle=${i}`).toBeLessThan(-2.5)
        expect(distPillar, `lane=${lane} angle=${i}`).toBeGreaterThanOrEqual(6.0)
      }
    }
    // Tunnel entry waypoint approaches the mouth when outside and progresses down the tunnel when inside.
    const outsideWp = cavernTunnelWaypoint(cavern, 0, 20, true)
    expect(outsideWp.s).toBeLessThan(-cavern.apron)
    const insideWp = cavernTunnelWaypoint(cavern, cavern.x + 15, cavern.z, true)
    expect(insideWp.x).toBeGreaterThan(cavern.x + 20)
  })

  it('gathers bots periodically for 1 to 2 minutes, trades inviting secret-spot chatter, circles/stops, and exits', () => {
    const cavern = sampleCavern()
    const terrain = {
      size: 512,
      wrapSize: 0,
      // The hill the cave runs into.
      heightAt: (x: number) => x > 45 ? 40 : 18,
      data: { caverns: [cavern] },
    } as unknown as BotTerrain

    const structures = new StructurePlay()
    const hangout: CavernHangout = structures.cavernHangout
    const b1 = fakeBrain('Temolin', 10, 20)
    const b2 = fakeBrain('Sera', 15, 22)
    const b3 = fakeBrain('Milo', 18, 18)
    const brains = [b1, b2, b3]
    const lines: { who: string; text: string }[] = []
    const say = (bot: BotBrain, text: string) => lines.push({ who: bot.vehicle.name, text })

    // Starts once initial delay elapses and invites crew to the secret spot.
    structures.update(40, terrain, brains, [], true, say)
    expect(hangout.current).not.toBeNull()
    expect(hangout.current!.bots.length).toBe(3)
    expect(hangout.current!.duration).toBeGreaterThanOrEqual(CAVERN_HANGOUT_MIN_S)
    expect(hangout.current!.duration).toBeLessThanOrEqual(CAVERN_HANGOUT_MAX_S)
    expect(lines.length).toBe(1)
    expect(CAVERN_INVITE_LINES.some(t => lines[0].text === t.replace('{other}', b2.vehicle.name))).toBe(true)

    // Delayed buddy reply arrives after 3.5 s.
    structures.update(44, terrain, brains, [], true, say)
    expect(lines.length).toBe(2)
    expect(CAVERN_REPLY_LINES).toContain(lines[1].text)

    // Move bots into the chamber and step their directives so they enter hangout formation.
    const chamber = toWorld(cavern, cavern.length, cavern.bend, { x: 0, z: 0 })
    for (const b of brains) (b.vehicle as unknown as { setPos(x: number, z: number): void }).setPos(chamber.x, chamber.z)
    const input = { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false, zorb: false } as InputState
    for (const b of brains) {
      if (b.directive?.kind === 'control') {
        b.directive.step(0.1, input)
        b.directive.step(0.1, input)
      }
    }
    structures.update(46, terrain, brains, [], true, say)
    expect(hangout.current!.phase).toBe('hanging-out')

    // Inside chatter fires once bots settle inside.
    structures.update(51, terrain, brains, [], true, say)
    expect(lines.some(l => (CAVERN_INSIDE_LINES as readonly string[]).includes(l.text))).toBe(true)

    // Verify periodic pause (stopping) happens inside the hangout cycle.
    let sawBrakeStop = false
    for (let step = 0; step < 50; step++) {
      input.brakes = false
      if (b1.directive?.kind === 'control') b1.directive.step(1, input)
      if (input.brakes) { sawBrakeStop = true; break }
    }
    expect(sawBrakeStop).toBe(true)

    // After the 1 to 2 minute hangout duration elapses, bots announce departure and transition to leaving.
    structures.update(46 + hangout.current!.duration + 1, terrain, brains, [], true, say)
    expect(hangout.current!.phase).toBe('leaving')
    expect(lines.some(l => (CAVERN_EXIT_LINES as readonly string[]).includes(l.text))).toBe(true)

    // Once bots drive back outside the mouth, directives finish and session resets for the next interval.
    const outside = toWorld(cavern, -cavern.apron - 10, 0, { x: 0, z: 0 })
    for (const b of brains) {
      ;(b.vehicle as unknown as { setPos(x: number, z: number): void }).setPos(outside.x, outside.z)
      if (b.directive?.kind === 'control') {
        const keep = b.directive.step(0.1, input)
        if (!keep) b.directive = null
      }
    }
    structures.update(200, terrain, brains, [], true, say)
    expect(hangout.current).toBeNull()
  })
})
