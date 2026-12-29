/**
 * World arch (#993): the next world's planets and moon, in the sky behind the opening, and where its sun and stars stand there.
 *
 * Which bodies there are, where each stands, how large it is and how much of it is lit comes from the
 * function the game's own sky asks (`surfaceSky`), and each is drawn by that sky's own disc and glow
 * (AlienSkyMesh.ts). So the planet in the ring is the one that hangs there once the driver is through.
 *
 * All of them are placed for the eye as it is carried through the arch and not for the arch itself: these worlds
 * are small, and on one two kilometres round six metres turn the sky by a degree. The land's light and shade are
 * worked out for the arch and stay so, or they would crawl over the ground as the driver comes nearer.
 *
 * Every form of the view takes its sky from the opening's shader, so these few lines there serve the
 * painted one as well as the live. The land covers a planet as it covers the sun; its light comes through
 * the far air, less of it the lower it stands, and through the far cloud. Its map, where the graphics level
 * draws maps, is the game's own (`skyPlanetMaps`), never a second one, and until there is one the
 * planet is plain, as it is over the player.
 *
 * Main thread only: `surfaceSky` knows the lobby's orbits.
 */
import * as THREE from 'three/webgpu'
import { Break, If, Loop, abs, dFdx, dFdy, dot, float, int, max, mix, renderGroup, select, smoothstep, sqrt, texture, uniform, uniformArray, vec3, vec4 } from 'three/tsl'
import { lobbyCelestial, skyAtmoOptics, skyNeighbourWorlds } from '../../../shared/previewParams'
import { tileSize } from '../../../shared/protocol'
import { callCelestialBodyDisc, celestialAtlasUvFn } from '../sky/AlienSkyMesh'
import { lunarAureoleNode } from '../sky/atmoOptics'
import { setBodyDisc, type SkyBody } from '../sky/bodyDisc'
import { currentPlanet } from '../planets'
import { dayNow, effectiveDayLength, hourAt } from '../sky/dayCycle'
import { MAX_CELESTIAL_BODIES, surfaceSky } from '../sky/ephemeris'
import { skyClock } from '../sky/localHour'
import { ATMO_MIN_ALTITUDE, FLAT_WORLD_RADIUS, atmoMarch, createAtmoRay, limbSine } from '../sky/planetaryAtmo'
import { luminance, nightAmount, solarCoordinates, twilightAmount, wrapHour, type Vec3 } from '../sky/skyMath'
import { sunAzimuth, sunSpatialScale, sunTilt } from '../sky/skyParams'
import { skyBodyStyleForId, skyPlanetMaps, skyPlanetMapsDrawn } from '../sky/skyPlanetAtlas'
import { planetStarFrame } from '../sky/terminator'
import { archWorldRecipe, archWorldSettings } from './archGround'
import type { ArchDestination } from './contract'
import { farHourOf } from './farLight'
import { farAtmo } from './farWorld'

type N = any // TSL node

/** A part of the sky that can be seen: every direction within `angle` radians of `axis`, a unit vector on the far world. */
export interface FarSight { axis: THREE.Vector3; angle: number }

/** How far past its disc a moon's glow reaches, radians (`lunarAureoleNode`). */
const GLOW_REACH = 0.19
/** What a sight may be out by, radians: the planet's own curve bends the ring a little on the screen. */
const SIGHT_SLACK = 0.03
/** The lowest a sight line is marched through the air, the sine: the sky's own table begins there (`farSkySteps`). */
const LOWEST = Math.sin(0.02)
/** Two looks at that world's sun further apart than this say nothing of how fast its day goes, seconds. */
const LOOKS_APART = 1
/** An entered world's hour further than this from where the hour at the plane has come to since is not that hour gone on, but another room's, hours. */
const CLOCK_APART = 0.25
const HOURS = 12 / Math.PI, DEGREES = 180 / Math.PI

/** What of a world decides where its planets stand. */
interface Place { dest: ArchDestination; recipe: ReturnType<typeof archWorldRecipe>; size: number; scale: number; tilt: number; azimuth: number; on: boolean; neighbours: boolean }
function placeOf(dest: ArchDestination): Place {
  const recipe = archWorldRecipe(dest), of = (def: { id: string; default: unknown }): number => Number(recipe.values[def.id] ?? def.default)
  return { dest, recipe, size: tileSize(archWorldSettings(dest).planetSize), scale: of(sunSpatialScale.def), tilt: of(sunTilt.def), azimuth: of(sunAzimuth.def), on: of(lobbyCelestial.def) > 0, neighbours: of(skyNeighbourWorlds.def) > 0 }
}

/** In the maps' place while none are drawn: one texel, read as the maps are, for that decides the shader. A phone up to High never holds more. */
const blank = (): THREE.DataTexture => {
  const t = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat)
  t.minFilter = t.magFilter = THREE.LinearFilter
  t.colorSpace = THREE.SRGBColorSpace
  t.needsUpdate = true
  return t
}

export class FarPlanets {
  /** All that world's sky holds for an eye there, over the horizon or under it, as the game would have it. */
  bodies: readonly SkyBody[] = []
  /** Those of them on show, in the shader's order. */
  readonly shown: SkyBody[] = []
  /** Toward that world's sun, and the turn of its stars (`starFrame`), for that eye. */
  readonly sun: Vec3 = [0, 1, 0]
  readonly stars: number[] = [1, 0, 0, 0, 1, 0, 0, 0, 1]
  private place: Place | null = null
  /** The hour at the arch as it was last told, when that was, and how fast it had come from the one before: hours, seconds, hours a second. */
  private readonly told = { hour: NaN, at: 0, pace: 0 }
  /**
   * While a driver is held: that planet's hour as the hold began, the time then and the length of its day, seconds; how far the clock of the world
   * entered is from that hour gone on; and whether it has gone another way since.
   */
  private held: { hour: number; at: number; day: number; off: number; apart: boolean } | null = null
  private readonly here = { longitude: 0, latitude: 0 }
  private readonly there = { longitude: 0, latitude: 0 }
  private readonly toward: Vec3 = [0, 0, 0]
  private readonly ray = createAtmoRay()
  private readonly v = new THREE.Vector3()
  private readonly blank = blank()

  /**
   * Five for each: its disc, its light and phase, its colour, its turn, map and kind, all as the sky's own shader has them (`AlienSkyMesh.bodies`); and the far
   * air before it: its colour, for the sky's table holds how much of the light comes through, and in `w` how much air that is.
   * All in one array: a stage of a shader may bind twelve, and this world's fog has some of them.
   */
  private readonly numbers = Array.from({ length: MAX_CELESTIAL_BODIES * 5 }, () => new THREE.Vector4())
  private readonly array: N = (uniformArray(this.numbers, 'vec4') as N).setGroup(renderGroup)
  private readonly slots = Array.from({ length: MAX_CELESTIAL_BODIES }, (_, i) => ({
    disk: { value: this.numbers[i * 5] }, light: { value: new THREE.Vector3() }, phase: { value: 0 }, lit: this.numbers[i * 5 + 1], color: { value: this.numbers[i * 5 + 2] },
    meta: { value: this.numbers[i * 5 + 3] }, air: this.numbers[i * 5 + 4],
  }))
  private readonly maps: N = texture(this.blank)
  /** How many are on show; what a planet keeps of its light by day behind a whole sky of air; how strongly a moon glows; and the sine of the horizon. */
  private readonly uSky: N = uniform(new THREE.Vector4(0, 1, 0, 0))

  /** No planets: that sky has none, or nobody knows yet from where on that world it is seen. */
  none(): void { this.bodies = []; this.shown.length = 0; this.uSky.value.x = 0 }

  /**
   * Set them for this frame. `sun` is toward that world's sun from `site` (its x and z), which says what hour it is; `eye` is the driver's, carried through the arch; `radius` the planet's; and only what stands in all of `sights` is drawn.
   * `held`: a crossing has the picture over the screen, and that world is entered behind it.
   */
  set(dest: ArchDestination, sun: ArrayLike<number>, site: readonly [number, number], eye: THREE.Vector3, radius: number, sights: readonly FarSight[], held = false, now = dayNow()): void {
    if (this.place?.dest !== dest) { this.place = placeOf(dest); this.told.hour = NaN; this.held = null }
    const { recipe, size, scale, tilt, azimuth, on, neighbours } = this.place, { here, there, toward, ray, shown } = this
    solarCoordinates(site[0], site[1], size, scale, tilt, here)
    solarCoordinates(eye.x, eye.z, size, scale, tilt, there)
    toward[0] = sun[0]; toward[1] = sun[1]; toward[2] = sun[2]
    const told = this.hourNow(farHourOf(toward, azimuth, here.latitude * DEGREES), now)
    if (!held) this.held = null
    const hour = wrapHour((held ? this.hourHeld(told, recipe.id, here.longitude * HOURS, now) : told) + (there.longitude - here.longitude) * HOURS)
    const latitude = there.latitude * DEGREES
    planetStarFrame(wrapHour(hour - there.longitude * HOURS), tilt, azimuth, this.stars)
    // The time the sky over the player is drawn for: after a pause that one is still catching up.
    this.bodies = surfaceSky(recipe.id, Number.isFinite(skyClock.now) ? skyClock.now : now, hour, latitude, azimuth, this.sun, there.longitude, neighbours)
    // Even with the planets hidden, the destination orbit sets the season and the sun.
    if (!on) { this.none(); return }
    // From here on as Environment.ts and the sky's shader have it.
    const altitude = Math.max(eye.y, ATMO_MIN_ALTITUDE)
    const horizon = -limbSine(Math.min(radius, FLAT_WORLD_RADIUS), altitude), high = this.sun[1], atmo = farAtmo(recipe)
    const byDay = Math.min(1, Math.max(0, (high + 0.1) / 0.45)), glow = atmo && skyAtmoOptics.value > 0 ? Math.max(nightAmount(high), Math.min(1, twilightAmount(high) * 0.55)) : 0
    const mapped = skyPlanetMapsDrawn(), maps = mapped ? skyPlanetMaps() : null
    this.maps.value = maps?.texture ?? this.blank
    shown.length = 0
    for (const body of this.bodies) {
      const at = body.direction, reach = body.radius + SIGHT_SLACK + (glow > 0 ? GLOW_REACH : 0)
      if (at[1] + Math.sin(body.radius) <= horizon) continue
      this.v.fromArray(at)
      if (sights.some(sight => sight.angle + reach < Math.PI && this.v.dot(sight.axis) < Math.cos(sight.angle + reach))) continue
      const slot = this.slots[shown.push(body) - 1], air = slot.air
      setBodyDisc(slot, body)
      slot.lit.set(slot.light.value.x, slot.light.value.y, slot.light.value.z, slot.phase.value)
      const style = skyBodyStyleForId(body.id)
      slot.meta.value.set(body.spin ?? 0, maps ? maps.guestSlot(body.id, mapped) : -1, style.style, style.nightGlow)
      air.set(1, 1, 1, 0)
      if (!atmo) continue
      toward[0] = at[0]; toward[1] = Math.max(at[1], LOWEST); toward[2] = at[2]
      const { through, column } = atmoMarch(toward, this.sun, altitude, atmo, ray), all = Math.max(luminance(through), 1e-4)
      air.set(through[0] / all, through[1] / all, through[2] / all, Math.min(column, 1) * atmo.air)
    }
    if (shown.length < MAX_CELESTIAL_BODIES) this.slots[shown.length].disk.value.w = 0
    this.uSky.value.set(shown.length, 1 - 0.76 * byDay * byDay * (3 - 2 * byDay), glow, horizon)
  }

  /**
   * The hour `told` as it is by `now`. The sun is looked at a few times a second (WorldArch `followSun`), and in that time a planet
   * moves more than a pixel: between two looks it goes on as fast as it came, or it would tick across the sky.
   */
  private hourNow(told: number, now: number): number {
    const last = this.told
    if (told !== last.hour) {
      const since = now - last.at, went = wrapHour(told - last.hour + 12) - 12
      last.pace = since > 0 && since < LOOKS_APART && Number.isFinite(last.hour) ? went / since : 0
      last.hour = told; last.at = now
    } else if (now - last.at > LOOKS_APART) last.pace = 0 // that clock stands still
    return told + last.pace * Math.max(0, now - last.at)
  }

  /**
   * The same while a driver is held, when nobody looks at the arch's hour. It goes on from the hour at the plane as that world's days go, more than
   * twice as fast by night, for that world is entered behind the picture and its clock began with the same hour: with this sky left behind, everything
   * in it would stand degrees off as the picture gives way. What little that clock is off is gone along with. A room somebody is in may have quite
   * another hour, or another world: that comes with the change, land and light and all, and until then this sky goes on as if nobody had answered.
   */
  private hourHeld(told: number, recipe: string, longitude: number, now: number): number {
    // The time the sky over the player is drawn for, which after a pause glides as its hour does.
    const time = Number.isFinite(skyClock.now) ? skyClock.now : now
    const held = this.held ??= { hour: wrapHour(told - longitude), at: time, day: effectiveDayLength(), off: 0, apart: false }
    const gone = hourAt(held.hour, held.at, held.day, time)
    if (!held.apart && Number.isFinite(skyClock.hour)) {
      const off = wrapHour(skyClock.hour - gone + 12) - 12
      if (currentPlanet().id === recipe && Math.abs(off) < CLOCK_APART) held.off = off
      else held.apart = true
    }
    return wrapHour(gone + held.off + longitude)
  }

  /**
   * What stands in the sky toward `dir`, laid over one another as in the game: its light, what it takes of the sky's own light behind it,
   * and how much of the sun and the stars it leaves. The first two are still to be taken through the air (the sky table's `a`).
   * Call where every pixel comes by, land or not: a disc's edge is as soft as its neighbours are apart.
   */
  over(dir: N): { light: N; hides: N; past: N } {
    const light: N = vec3(0).toVar(), hides: N = vec3(0).toVar(), past: N = float(1).toVar(), sky = this.uSky
    If(sky.x.greaterThan(0), () => {
      const open: N = select(dir.y.greaterThan(sky.w), 1, 0).toVar()
      Loop(MAX_CELESTIAL_BODIES, ({ i }: { i: N }) => {
        const first: N = i.mul(int(5)).toVar(), [disk, lit, colour, meta, air]: N[] = [0, 1, 2, 3, 4].map(k => this.array.element(first.add(int(k)))), disc: N = disk.toVar()
        If(disc.w.lessThanEqual(0), () => { Break() })
        const kind: N = meta.toVar(), shone: N = lit.toVar(), before: N = air.toVar(), glow: N = before.w.mul(sky.z).mul(open).toVar()
        If(glow.greaterThan(0).and(disc.y.greaterThan(sky.w)), () => { light.addAssign(lunarAureoleNode(dir, disc.xyz, disc.w, shone.w, glow).mul(before.rgb)) })
        const along: N = dot(dir, disc.xyz).toVar(), off: N = sqrt(max(float(1).sub(along.mul(along)), 0)).toVar()
        const map: N = vec4(0).toVar()
        If(kind.y.greaterThanEqual(0).and(along.greaterThan(0)).and(off.lessThan(disc.w.add(0.002))), () => {
          map.assign(this.maps.sample(celestialAtlasUvFn(dir, disc, kind.x, kind.y)).level(float(0)))
        })
        // The disc over nothing, through no air, is its own light by how much of the pixel it covers; and that share again by itself, for what it hides.
        const own: N = callCelestialBodyDisc(vec3(0), dir, disc, colour, shone.xyz, shone.w, vec3(1), vec3(0), vec3(0), vec3(0), vec4(0, 1, 0, 1), vec4(1, open, 0, glow), float(1), kind, map).toVar()
        const soft: N = max(abs(dFdx(off)).add(abs(dFdy(off))), 0.00001).toVar()
        const left: N = select(along.greaterThan(0), smoothstep(disc.w.sub(soft), disc.w.add(soft), off), 1).oneMinus().mul(open).oneMinus().toVar()
        const comes: N = before.rgb.mul(mix(float(1), sky.y, before.w)).toVar()
        light.assign(light.mul(left).add(own.mul(comes)))
        hides.assign(hides.mul(left).add(comes.mul(left.oneMinus())))
        past.mulAssign(left)
      })
    })
    return { light, hides, past }
  }

  dispose(): void { this.blank.dispose() }
}
