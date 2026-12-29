/**
 * A splash on water or lava from something that is not a vehicle (a Plasma Tag or Thunder shot
 * hitting the surface), drawn by the same spray as a vehicle's entry (WaterEffects' Spray): one
 * look for every splash, crown, column and foam ring, lit as the scene is. WaterEffects
 * registers its sprays; gear calls `splash` and does nothing if none are registered (unit tests,
 * a viewer without water).
 */
import type { Vector3 } from 'three/webgpu'

export type SplashKind = 'water' | 'lava'
type Splasher = (at: Vector3, kind: SplashKind, speed: number) => void
const splashers = new WeakMap<object, Splasher>()

/** WaterEffects, for its game: register its sprays (null to clear). */
export function setSplash(game: object, fn: Splasher | null): void {
  if (fn) splashers.set(game, fn)
  else splashers.delete(game)
}

type BodySplasher = (at: Vector3, velocity: Vector3, halfBeam: number, mass: number) => void
const bodySplashers = new WeakMap<object, BodySplasher>()
type BodyFoam = (at: Vector3, radius: number, ring?: boolean) => void
const foam = new WeakMap<object, BodyFoam>()
type Footfall = (at:Vector3, yaw:number, side:number, ringOnly?:boolean, speed?:number) => void
type Flick = (at:Vector3, yaw:number, strength:number) => void
const flicks = new WeakMap<object, Flick>()
const steps = new WeakMap<object, Footfall>()
export function waterStep(game:object, at:Vector3, yaw:number, side:number, ringOnly=false, speed=0) {
  steps.get(game)?.(at,yaw,side,ringOnly,speed)
}

/** A wet surface shaking dry. No footfall, foam or ring below the tip. */
export function shedWater(game:object, at:Vector3, yaw:number, strength:number) {
  if (strength>0) flicks.get(game)?.(at,yaw,Math.min(1,strength))
}

/** WaterEffects, for its game: register its water spray for big bodies (null to clear). */
export function setBodySplash(game: object, fn: BodySplasher | null, wash?: BodyFoam, step?: Footfall, flick?: Flick): void {
  if (fn) bodySplashers.set(game, fn)
  else bodySplashers.delete(game)
  if (fn && wash) foam.set(game, wash)
  else foam.delete(game)
  if (fn && step) steps.set(game, step)
  else steps.delete(game)
  if (fn && flick) flicks.set(game, flick)
  else flicks.delete(game)
}

/** The swell washes past a body already afloat. No impact or spray column. */
export function bodyFoam(game: object, at: Vector3, radius: number, ring = false): void {
  foam.get(game)?.(at, radius, ring)
}

/**
 * A big body that is not a vehicle crossing the water's surface (a breaching whale shark, #717):
 * the same crown, sheet, mist and rings a vehicle of that mass and half-beam makes.
 */
export function bodySplash(game: object, at: Vector3, velocity: Vector3, halfBeam: number, mass: number): void {
  bodySplashers.get(game)?.(at, velocity, halfBeam, mass)
}

/** A splash at `at` on `kind`, as an entry at `speed` m/s straight down would make. */
export function splash(game: object, at: Vector3, kind: SplashKind, speed: number): void {
  splashers.get(game)?.(at, kind, speed)
}
