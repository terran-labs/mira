import { describe, expect, it } from 'vitest'
import {
  ARANETH_FAR_SIDE_BASE_DIR,
  LOBBY_AXIAL_TILT,
  LOBBY_DESERT_SCALE,
  LOBBY_GLACIAL_SCALE,
  LOBBY_PHENOM,
  bodyToWorldDirection,
  firePlumeState,
  lobbyAtmospheresGlsl,
  lobbyPhenomenonOf,
  lobbyPlanetScale,
  NO_FIRE_PLUME,
  tidalLockSpin,
} from '../../src/ui/galaxy/lobbyAtmospheres'
import { lobbyQualityPolicy } from '../../src/ui/galaxy/lobbyQuality'
import {
  arrivalPose,
  LobbyOverviewOffsets,
  orbitLayout,
  overviewProjection,
  pickLobbyTarget,
  type OrbitBody,
} from '../../src/ui/galaxy/Galaxy'
import { captionBlocked, captionOptions } from '../../src/ui/galaxy/labels'
import { poseView } from '../../src/ui/brand/wordmarkScene'
import { lobbyOrbitPlanets, ORDINARY_BODY, PLANETS } from '../../src/world/planets'

describe('Lobby diorama scale, Araneth tidal lock & procedural atmospheres (#1681)', () => {
  it('trims Glacial ~15% smaller and enlarges Desert ~1.25 to 1.3x while keeping hit-testing and captions clear', () => {
    expect(LOBBY_GLACIAL_SCALE).toBeCloseTo(0.85, 2)
    expect(LOBBY_DESERT_SCALE).toBeGreaterThanOrEqual(1.25)
    expect(LOBBY_DESERT_SCALE).toBeLessThanOrEqual(1.30)
    expect(lobbyPlanetScale('ice')).toBe(LOBBY_GLACIAL_SCALE)
    expect(lobbyPlanetScale('desert')).toBe(LOBBY_DESERT_SCALE)
    expect(lobbyPlanetScale('alpine')).toBe(1)

    // Physical recipe sizes mirror the scale contrast.
    const iceRecipe = PLANETS.find(p => p.id === 'ice')!
    const desertRecipe = PLANETS.find(p => p.id === 'desert')!
    expect(iceRecipe.body!.size).toBeCloseTo(0.425, 3)
    expect(desertRecipe.body!.size).toBeGreaterThanOrEqual(1.25)
    expect(desertRecipe.body!.size).toBeLessThanOrEqual(1.30)

    const bodies: OrbitBody[] = lobbyOrbitPlanets().map(p => ({ ...(p.body ?? ORDINARY_BODY), id: p.id }))
    const places = orbitLayout(bodies, 0, false, 'lobby-display')
    const radiusOf = (id: string) => places[bodies.findIndex(b => b.id === id)].radius
    expect(radiusOf('ice') / radiusOf('alpine')).toBeCloseTo(0.85, 6)
    expect(radiusOf('desert') / radiusOf('alpine')).toBeCloseTo(LOBBY_DESERT_SCALE, 6)

    // Desktop and phone overview hit-testing and captions stay clear with the scaled globes.
    for (const [width, height] of [[1280, 720], [390, 844]] as const) {
      const pose = arrivalPose(bodies, width, height)
      const view = poseView({ ...pose, reach: pose.distance, target: [0, 0, 0] }, 0.62)
      const bounds = { left: 8, top: 8, right: width - 8, bottom: height - 16 }
      const viewport = { width, height, frame: [0.5, 0.5, 1] as const, bounds, blockers: [] }
      const { project, sun } = overviewProjection(view, viewport)
      const discs = places.map((place, i) => ({ id: bodies[i].id!, ...project(place.position, place.radius) }))
      new LobbyOverviewOffsets().step(discs, viewport, sun, 0, true, true)
      for (const disc of discs) {
        expect(pickLobbyTarget(discs, sun, disc.x, disc.y, 0)).toBe(disc.id)
      }
      const desertDisc = discs.find(d => d.id === 'desert')!
      const glacialDisc = discs.find(d => d.id === 'ice')!
      for (const disc of [desertDisc, glacialDisc]) {
        const opts = captionOptions(disc, { scale: 1, name: { width: 92, height: 22 }, biome: { width: 0, height: 0 } }, viewport, discs, sun)
        expect(opts.some(o => !captionBlocked(o.box, viewport.blockers))).toBe(true)
      }
    }
  })

  it('tidally locks Araneth near face (+Z) directly toward Alpine and keeps the Alien Base strictly on the far side', () => {
    const bodies: OrbitBody[] = lobbyOrbitPlanets().map(p => ({ ...(p.body ?? ORDINARY_BODY), id: p.id }))
    const moonIdx = bodies.findIndex(b => b.id === 'moon')
    const alpineIdx = bodies.findIndex(b => b.id === 'alpine')
    expect(moonIdx).toBeGreaterThanOrEqual(0)
    expect(alpineIdx).toBeGreaterThanOrEqual(0)
    expect(ARANETH_FAR_SIDE_BASE_DIR[2]).toBeLessThan(-0.9)

    // Sample a full 360-degree lunar orbit around Alpine.
    for (let step = 0; step < 36; step++) {
      const places = orbitLayout(bodies, step * 5, false, 'lobby-display')
      const moonPos = places[moonIdx].position
      const alpinePos = places[alpineIdx].position
      const spin = tidalLockSpin(moonPos, alpinePos, LOBBY_AXIAL_TILT)

      // Transform near face (+Z) back into world space and compare against vector toward Alpine.
      const nearWorld = bodyToWorldDirection([0, 0, 1], spin, LOBBY_AXIAL_TILT)
      const dx = alpinePos[0] - moonPos[0]
      const dy = alpinePos[1] - moonPos[1]
      const dz = alpinePos[2] - moonPos[2]
      const invLen = 1 / Math.hypot(dx, dy, dz)
      const toAlpine: [number, number, number] = [dx * invLen, dy * invLen, dz * invLen]

      // Project toAlpine onto the tilted equatorial plane (since axial tilt is fixed at 23.5 deg):
      // nearWorld's dot product with toAlpine must stay strongly positive (> 0.9) with zero longitude drift!
      const ct = Math.cos(LOBBY_AXIAL_TILT), st = Math.sin(LOBBY_AXIAL_TILT)
      const g0x = toAlpine[0]
      const g0z = st * toAlpine[1] + ct * toAlpine[2]
      const cs = Math.cos(spin), ss = Math.sin(spin)
      // Body-space longitude X component of Alpine direction must be exactly 0 (perfect tidal lock).
      const bodyAlpineX = cs * g0x + ss * g0z
      const bodyAlpineZ = -ss * g0x + cs * g0z
      expect(bodyAlpineX).toBeCloseTo(0, 10)
      expect(bodyAlpineZ).toBeGreaterThan(0.85)
      expect(nearWorld[0] * toAlpine[0] + nearWorld[1] * toAlpine[1] + nearWorld[2] * toAlpine[2]).toBeGreaterThan(0.85)

      // Far-side Alien Base always faces away from Alpine (negative dot product with toAlpine).
      const baseWorld = bodyToWorldDirection(ARANETH_FAR_SIDE_BASE_DIR, spin, LOBBY_AXIAL_TILT)
      const baseDotAlpine = baseWorld[0] * toAlpine[0] + baseWorld[1] * toAlpine[1] + baseWorld[2] * toAlpine[2]
      expect(baseDotAlpine).toBeLessThan(-0.7)
    }
  })

  it('maps every lobby planet to its procedural phenomenon and cleanly gates Minimal (gfx=0) and Fire plume', () => {
    expect(lobbyPhenomenonOf({ id: 'ice' })).toBe(LOBBY_PHENOM.GLACIAL)
    expect(lobbyPhenomenonOf({ id: 'alpine' })).toBe(LOBBY_PHENOM.ALPINE)
    expect(lobbyPhenomenonOf({ id: 'swamp' })).toBe(LOBBY_PHENOM.MIRE)
    expect(lobbyPhenomenonOf({ id: 'archipelago' })).toBe(LOBBY_PHENOM.TROPIC)
    expect(lobbyPhenomenonOf({ id: 'volcanic' })).toBe(LOBBY_PHENOM.FIRE)
    expect(lobbyPhenomenonOf({ id: 'desert' })).toBe(LOBBY_PHENOM.DESERT)
    expect(lobbyPhenomenonOf({ id: 'ares' })).toBe(LOBBY_PHENOM.RIFT)
    expect(lobbyPhenomenonOf({ id: 'moon' })).toBe(LOBBY_PHENOM.MOON)
    expect(lobbyPhenomenonOf({ id: 'volcanic', forming: true })).toBe(LOBBY_PHENOM.NONE)

    // Minimal (gfx=0) and severe thermal still-hold disable all extra lobby atmosphere math.
    expect(lobbyQualityPolicy(0, null, false, true).atmoFx).toBe(0)
    expect(lobbyQualityPolicy(0, null, true, true).atmoFx).toBe(0)
    expect(lobbyQualityPolicy(3, 4, true, true).atmoFx).toBe(0)
    expect(lobbyQualityPolicy(2, null, true, true).atmoFx).toBeCloseTo(0.85, 5)
    expect(lobbyQualityPolicy(3, null, false, true).atmoFx).toBe(1)

    const worlds = [{ id: 'volcanic' }, { id: 'desert' }, { id: 'ice' }]
    expect(firePlumeState(worlds, [1, 1, 1], -1, 0, -1, 1)).toEqual({ index: 0, strength: 1 })
    expect(firePlumeState(worlds, [1, 1, 1], -1, 0, -1, 0)).toBe(NO_FIRE_PLUME)
    expect(firePlumeState(worlds, [1, 1, 1], 2, 0, 2, 1)).toBe(NO_FIRE_PLUME)
    expect(firePlumeState(worlds, [1, 1, 1], -1, 0.5, 0, 1)).toBe(NO_FIRE_PLUME)
  })

  it('keeps the embedded GLSL 100% procedural with zero texture samplers and zero divergent fwidth calls', () => {
    const glsl = lobbyAtmospheresGlsl(12)
    expect(glsl).not.toMatch(/sampler2D|samplerCube|texture\s*\(/i)
    expect(glsl).not.toMatch(/\bfwidth\s*\(/)
    expect(glsl).toContain('uPhenom')
    expect(glsl).toContain('uAtmoFx')
    expect(glsl).toContain('uPlumeIndex')
    expect(glsl).toContain('lobbyTropicCyclones')
    expect(glsl).toContain('lobbyPolarAurora')
    expect(glsl).toContain('lobbyAranethAlienBase')
    expect(glsl).toContain('lobbyPlanetPhenomena')
    expect(glsl).toContain('lobbyFirePlumeSample')
  })
})
