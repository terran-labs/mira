/**
 * World arch (#993): what must stay true while one world's look gives way to the next at a crossing.
 *
 * A player would see each of these as a bug: a ring over them that changes colour in one frame, as
 * its far arch is built or because a frame was long, and one left in the wrong world's colours. And
 * a vehicle whose light changes in one frame, or that is left lit as no world lights it.
 */
import { DirectionalLight, HemisphereLight, Matrix4, PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { RECIPE_IDS } from '../../shared/recipes'
import type { Game } from '../../src/core/Game'
import { showroomLights } from '../../src/vehicles/skins/showroomLights'
import { type ArchMaterial, createArchMaterial } from '../../src/world/arch/archMaterial'
import { StoneTurn, TURN_FRAME, TURN_SECONDS, turnOn, turnShown } from '../../src/world/arch/crossingTurn'
import { createEnvironment } from '../../src/world/Environment'
import { applyPlanet } from '../../src/world/planets'
import { terminatorLive } from '../../src/world/sky/terminator'
import type { Terrain } from '../../src/world/Terrain'

/** Everything the stone is drawn with that is not baked into its mesh. */
const look = (stone: ArchMaterial): Record<string, number[]> => Object.fromEntries(Object.entries(stone.uniforms).map(([name, { value }]) =>
  [name, typeof value === 'number' ? [value] : (value as { toArray(): number[] }).toArray()]))

describe('the ring over the picture at a crossing', () => {
  it('keeps its colours in the step the far arch is built, and ends in exactly the far world\'s', () => {
    const near = RECIPE_IDS.indexOf('alpine')
    for (const far of RECIPE_IDS.keys()) {
      const stone = createArchMaterial(near), before = look(stone), turn = new StoneTurn(stone, far), label = RECIPE_IDS[far]
      expect(look(stone), label).toEqual(before)
      turn.show(0.4)
      const under = look(stone)
      // As `buildArch` does to the one stone all arches share.
      stone.setWorldLook(far)
      turn.aim()
      expect(look(stone), label).toEqual(under)
      turn.show(1)
      expect(look(stone), label).toEqual(look(createArchMaterial(far)))
      // A crossing whose far ground never came.
      turn.show(0)
      expect(look(stone), label).toEqual(before)
    }
  })

  it('glows as it did when the far world is exposed another way', () => {
    const stone = createArchMaterial(RECIPE_IDS.indexOf('alpine')), far = RECIPE_IDS.indexOf('volcanic')
    const glow = () => stone.uniforms.accent.value.toArray(), before = glow(), turn = new StoneTurn(stone, far, 0.2)
    turn.show(0, 1.4)
    glow().forEach((v, i) => expect(v * 1.4).toBeCloseTo(before[i] * 0.2, 6))
    turn.show(1, 1.4)
    expect(look(stone)).toEqual(look(createArchMaterial(far)))
  })

  it('does not change in the one long frame in which the far ground is made', () => {
    let share = turnOn(0, 2), frames = 1
    expect(turnShown(share)).toBeLessThan(0.1)
    for (; share < 1 && frames < 1000; frames++) share = turnOn(share, 2)
    expect(turnShown(share)).toBe(1)
  })
})

describe('the light on a vehicle over the picture at a crossing', () => {
  const TILE = 2048
  /** All that lights it, as it comes to the screen. */
  const lit = ({ scene, renderer }: { scene: Scene; renderer: { toneMappingExposure: number } }) => {
    const exposure = renderer.toneMappingExposure
    const sun = scene.children.find((c): c is DirectionalLight => c instanceof DirectionalLight)!
    const sky = scene.children.find((c): c is HemisphereLight => c instanceof HemisphereLight)!
    const hull = showroomLights, vector = (v: unknown) => (v as Vector3).toArray()
    return {
      exposure, lamps: scene.userData.headlightLevel as number,
      colours: [...terminatorLive.camLight, ...sun.color.toArray(), ...sky.color.toArray(), ...sky.groundColor.toArray(), ...vector(hull.sunColor.value), ...vector(hull.skyRimColor.value)].map(v => v * exposure),
      toLight: [sun.position.clone().normalize(), (hull.sunDir.value as Vector3).clone()],
    }
  }
  /** From Alpine at noon to a Desert ring `place` metres round that planet, where it is another hour. `hold` false: as if there were no crossing. */
  const cross = (place: number, hold: boolean) => {
    const saved = params.snapshot('all')
    const world = (id: string) => {
      applyPlanet(id, 4, { timeOfDay: 12 })
      params.applySnapshot({ 'sun.dayLength': 0, 'sun.spatialScale': 1, 'sky.lobbyCelestial': 0, 'light.landShadow': 0 })
    }
    params.set('light.landShadow', 0)
    const game = { scene: new Scene(), camera: new PerspectiveCamera(), renderer: { toneMappingExposure: 1 }, worldDrawDue: () => false }
    const env = createEnvironment(game as unknown as Game, { size: TILE, heightAt: () => 0 } as unknown as Terrain)
    try {
      world('alpine')
      for (let i = 0; i < 3; i++) env.update!(1 / 60, 0)
      const near = lit(game)
      world('desert')
      if (hold) env.holdLight(true)
      env.update!(0.25, 0)
      params.set('gfx.shadowQuality', 1)
      env.update!(0.25, 0)
      const held = lit(game), turn = new Matrix4().makeRotationY(2).setPosition(place, 3, -7)
      game.camera.position.x = place
      if (!hold) env.resumeVisualClock(false)
      env.holdLight(false, turn)
      const carried = lit(game)
      env.update!(0.25, 0)
      const frames = [lit(game)]
      for (let i = 0; i < 40; i++) {
        // A setting changed on the way makes the sky's light anew.
        if (i === 5) params.set('light.landShadow', 1)
        env.update!(1 / 60, 0)
        frames.push(lit(game))
      }
      return { near, held, carried, frames, turn }
    } finally {
      env.dispose?.()
      params.applySnapshot(saved)
    }
  }
  const alike = (a: readonly number[], b: readonly number[], what: string) => a.forEach((v, i) => expect(Math.abs(v - b[i]), `${what} ${i}: ${v} and ${b[i]}`).toBeLessThan(1e-5 * (1 + Math.abs(v))))

  it.each([['noon', 0], ['dusk', TILE / 4], ['midnight', TILE / 2]])('stays until it is carried over, and goes to the far world\'s own without a step: %s there', (_hour, place) => {
    const { near, held, carried, frames, turn } = cross(place, true), own = cross(place, false)
    // The far world's own light over the near ring is another one, and is never shown.
    expect(own.held.colours).not.toEqual(near.colours)
    alike(held.colours, near.colours, 'held')
    expect(held.exposure).toBe(near.exposure)
    held.toLight.forEach((d, i) => alike(d.toArray(), near.toLight[i].toArray(), 'held from'))
    // It is on the same side of the hull after the turn, from that very step.
    for (const { toLight } of [carried, frames[0]]) toLight.forEach((d, i) => alike(d.toArray(), near.toLight[i].clone().transformDirection(turn).toArray(), 'carried from'))
    alike(frames[0].colours, near.colours, 'carried')

    const last = frames[frames.length - 1], most = 1.5 * TURN_FRAME / TURN_SECONDS
    for (let f = 1; f < frames.length; f++) {
      frames[f].colours.forEach((v, i) => {
        const a = frames[0].colours[i], b = last.colours[i]
        expect(Math.abs(v - frames[f - 1].colours[i]), `frame ${f}, colour ${i}`).toBeLessThan(most * Math.abs(b - a) + 0.01 * (Math.abs(a) + Math.abs(b)) + 1e-6)
      })
      frames[f].toLight.forEach((d, i) => expect(d.angleTo(frames[f - 1].toLight[i]), `frame ${f}`).toBeLessThan(most * (Math.PI + 1)))
    }
    const there = own.frames[own.frames.length - 1]
    alike(last.colours, there.colours, 'in the end')
    alike([last.exposure, last.lamps], [there.exposure, there.lamps], 'in the end')
    last.toLight.forEach((d, i) => alike(d.toArray(), there.toLight[i].toArray(), 'in the end from'))
  })
})
