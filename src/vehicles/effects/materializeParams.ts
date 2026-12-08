/**
 * Sliders for vehicle materialization (Materialize.ts). Free of Three.js so the room server
 * can import and validate them. The hold and hover change where a vehicle is and when it can
 * move, so they are shared by the room; the look is personal.
 */
import {defineParam} from '../../../shared/params'

// The arrival cloud is how a vehicle looks to everyone: world settings, in the Game card's Vehicle
// looks group (22 November 2026). Each player's quality level still sets its particle budget.

export const materializeHold=defineParam({
  id:'materialize.hold',label:'Materialize hold (seconds)',group:'Vehicle looks',scope:'world',
  default:1,min:0,max:3,step:.05,
})

export const materializeHover=defineParam({
  id:'materialize.hover',label:'Materialize hover height (m)',group:'Vehicle looks',scope:'world',
  default:1.5,min:0,max:5,step:.1,
})

export const materializeCloudSize=defineParam({
  id:'materialize.cloudSize',label:'Materialize cloud size',group:'Vehicle looks',scope:'world',
  default:1,min:.25,max:3,step:.05,
})

export const materializeBrightness=defineParam({
  id:'materialize.brightness',label:'Materialize cloud brightness',group:'Vehicle looks',scope:'world',
  default:1,min:0,max:3,step:.05,
})

/**
 * A switch made while moving faster than this (m/s) is not held (issue 83, the owner: "If my
 * vehicle is moving when I switch vehicles, it should not freeze in place and hover there for a
 * bit"): the new vehicle carries on at the old one's velocity inside a cloud that travels with it
 * and bursts like a small firework. Slower, the arrival holds as before.
 */
export const materializeMovingSpeed=defineParam({
  id:'materialize.movingSpeed',label:'Materialize: no hold above speed (m/s)',group:'Vehicle looks',scope:'world',
  default:2,min:0,max:20,step:.25,
})

/** How fast the cloud bursts outward when a moving vehicle's arrival lets go (m/s at 1). */
export const materializeFirework=defineParam({
  id:'materialize.firework',label:'Materialize burst at speed',group:'Vehicle looks',scope:'world',
  default:1,min:0,max:3,step:.05,
})

/** Small crackling arcs in the cloud. 0 is none, the default. */
export const materializeArcs=defineParam({
  id:'materialize.arcs',label:'Materialize sparks',group:'Vehicle looks',scope:'world',
  default:0,min:0,max:1,step:.05,
})

/**
 * Arriving on a world (issue 423; the owner, 8 December 2026: "have the player's vehicle start
 * materializing sooner while the camera is still transitioning towards the launch site, and have
 * the vehicle be in an X-ray state longer while it is materializing. It looks super cool, and I
 * want to play into it."). Seconds before the camera's descent ends at which the vehicle's
 * arrival starts. The arrival's hold is lengthened by the same time, so the vehicle is let go no
 * later than it was: the extra is all spent as light. 0 is as shipped: the arrival starts once
 * the camera has landed.
 */
export const materializeArrivalLead=defineParam({
  id:'materialize.arrivalLead',label:'Arrival starts this long before the camera lands (seconds)',group:'Vehicle looks',scope:'world',
  default:0,betaDefault:1.6,min:0,max:3,step:.05,
})

/**
 * The share of every materialization's hold the vehicle stays wholly light (its X-ray state)
 * before the scan line starts to climb and resolve it. 0 is as shipped: the scan starts at once.
 */
export const materializeXray=defineParam({
  id:'materialize.xrayShare',label:'Materialize: share of the hold spent as light (X-ray)',group:'Vehicle looks',scope:'world',
  default:0,betaDefault:.5,min:0,max:.85,step:.05,
})

/**
 * How far the scan line has climbed (0 under the vehicle, 1 over it) at a share `progress` of
 * the hold, with `xray` of the hold spent wholly light first. Always 0 at the start and 1 at the
 * end, whatever the share, so the vehicle is never left part resolved when it is let go.
 */
export function scanProgress(progress:number,xray:number):number {
  const p=Math.min(1,Math.max(0,Number.isFinite(progress)?progress:1))
  const x=Math.min(.95,Math.max(0,Number.isFinite(xray)?xray:0))
  return p<=x?0:(p-x)/(1-x)
}

/**
 * Seconds of lead the arrival gets when it is started at share `t` (0 to 1) of a camera descent
 * `lengthMs` long, or -1 while it is not yet due. `leadSeconds` is the setting. A descent shorter
 * than the lead starts the arrival at its first frame; no descent (a skipped or instant one)
 * gives no lead, and the arrival starts when it ends, as shipped.
 */
export function arrivalLeadDue(t:number,lengthMs:number,leadSeconds:number):number {
  const lead=Math.max(0,Number.isFinite(leadSeconds)?leadSeconds:0)
  if(!(lengthMs>0)||!(t<1))return t>=1?0:-1
  const left=(1-Math.max(0,t))*lengthMs/1000
  return lead>0&&left<=lead?left:-1
}

/** The pad motes share the arrival's hold duration. These tune only their path. */
export const padMoteRadius = defineParam({
  id: 'materialize.padMoteRadius', label: 'Pad mote radius (m)', group: 'Vehicle looks', scope: 'world',
  default: 4.85, min: 0, max: 10, step: 0.05,
})
export const padMoteSpeed = defineParam({
  id: 'materialize.padMoteSpeed', label: 'Pad mote speed multiplier', group: 'Vehicle looks', scope: 'world',
  default: 1, min: 0, max: 4, step: 0.05,
})
