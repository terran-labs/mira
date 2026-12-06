import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { GameHover } from '../../src/vehicles/hover/GameHover'
import { HOVER_DESIGN } from '../../src/vehicles/Hovercraft'
import { GameJet } from '../../src/vehicles/jetgen/GameJet'
import { PORT_JET_UNIFORM } from '../../src/vehicles/jetgen/JetPlume'
import { jetRepulsors } from '../../shared/params'

/**
 * The jet's belly ports are physical lift thrusters and the hovercraft's pads are maglev (issue
 * 367, the owner on 6 December 2026: "they should look like actual physical thrusters and not
 * maglev"). What must stay true, however either is tuned: with the hover thrusters on, a jet
 * port is a filled, tapering exhaust jet whose bands stand still; the hovercraft's pad fields
 * stay hollow rings that never taper; and with the thrusters off (production today) the jet
 * draws what it shipped with.
 */
describe('jet hover thrusters are exhaust, hovercraft pads are maglev', () => {
  const sent = (plume: { mesh: T.Mesh; beyond: T.Mesh }) => [plume.mesh, plume.beyond].map(m => ({
    ports: m.userData.thrusterPorts as T.Vector4, jet: m.userData[PORT_JET_UNIFORM] as T.Vector2, fade: m.userData.thrusterPortFade as T.Vector4,
  }))
  const hoverJet = (jet: GameJet, load: number, throttle = .5) => jet.update(1, throttle, undefined, true, .02, false, { pitch: 0, rollYaw: 0, lift: throttle }, load)

  it('draws a jet port as a filled exhaust jet with standing bands while the hover thrusters are on', () => {
    const jet = new GameJet(), was = jetRepulsors.value
    try {
      jetRepulsors.value = 1
      for (const load of [.35, 1, 2.2]) {
        for (let i = 0; i < 30; i++) hoverJet(jet, load)
        for (const u of sent(jet.plume)) {
          // Filled (1), never the hollow rings of light (0); a jet that narrows (1); bands that do not travel.
          expect(u.ports.z).toBe(1)
          expect(u.jet.y).toBe(1)
          expect(u.jet.x).toBe(0)
          expect(u.ports.y).toBe(0)
        }
        expect([...jet.plume.levels, ...jet.plume.width].every(Number.isFinite)).toBe(true)
      }
    } finally { jetRepulsors.value = was; jet.dispose() }
  })

  it('draws the jet as it shipped while the hover thrusters are off', () => {
    const jet = new GameJet(), was = jetRepulsors.value
    try {
      jetRepulsors.value = 0
      for (let i = 0; i < 30; i++) hoverJet(jet, 0)
      for (const u of sent(jet.plume)) {
        expect(u.ports.toArray()).toEqual([2, 0, 0, 16])
        expect(u.fade.x).toBeCloseTo(2.6, 5)
        expect(u.jet.toArray()).toEqual([0, 0])
      }
      // The ports' reach and width are throttle's alone, as before the thrusters existed.
      expect(jet.plume.levels[2]).toBeCloseTo(.3 + .7 * .5, 2)
      expect(jet.plume.width[1]).toBeLessThanOrEqual(1)
    } finally { jetRepulsors.value = was; jet.dispose() }
  })

  it('leaves the hovercraft on hollow maglev rings that never taper, whatever the jet does', () => {
    const hover = new GameHover(HOVER_DESIGN), was = jetRepulsors.value
    try {
      for (const value of [0, 1]) {
        jetRepulsors.value = value
        hover.update(0, 1, false, true, .02, 2.2)
        for (const u of sent(hover.plume)) {
          expect(u.ports.z).toBe(0)
          expect(u.ports.x).toBe(2)
          expect(u.ports.w).toBe(16)
          expect(u.jet.y).toBe(0)
        }
      }
    } finally { jetRepulsors.value = was; hover.dispose() }
  })
})
