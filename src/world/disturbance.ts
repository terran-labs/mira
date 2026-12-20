/**
 * Something in the world was disturbed at a point: a shot landed there. Whoever causes it says
 * so here, and whoever lives nearby may listen. The two never import each other: weapons know
 * nothing of wildlife and wildlife knows nothing of weapons.
 *
 * It is called for every shot that lands, so it passes plain numbers and makes no objects. With
 * nobody listening an emit is one length check.
 */

/** A laser shot ended here. */
export const DISTURBANCE_LASER = 1

export type DisturbanceListener = (x: number, y: number, z: number, radius: number, source: number, kind: number) => void

const listeners: DisturbanceListener[] = []

/** Hear every disturbance until the returned function is called. Listeners must be cheap. */
export function onDisturbance(listener: DisturbanceListener): () => void {
  listeners.push(listener)
  return () => {
    const i = listeners.indexOf(listener)
    if (i >= 0) listeners.splice(i, 1)
  }
}

/** A disturbance of `kind` at a world point, reaching `radius` metres, caused by vehicle `source`. */
export function emitDisturbance(x: number, y: number, z: number, radius: number, source: number, kind: number): void {
  for (let i = 0; i < listeners.length; i++) listeners[i](x, y, z, radius, source, kind)
}

/** How many are listening, for checks. */
export function disturbanceListeners(): number { return listeners.length }

/** Zero-allocation visitor for live in-flight weapon bolts, decoupling weapons from wildlife. */
export type ActiveShotVisitor = (x: number, y: number, z: number, vx: number, vy: number, vz: number) => void

let shotSource: (fn: ActiveShotVisitor) => void = () => {}

/** Register the active-shot scanner once at start-up. */
export function setActiveShots(scanner: (fn: ActiveShotVisitor) => void): void { shotSource = scanner }

/** Visit every active in-flight shot without allocating. No-op when no scanner is bound. */
export function forEachActiveShot(fn: ActiveShotVisitor): void { shotSource(fn) }
