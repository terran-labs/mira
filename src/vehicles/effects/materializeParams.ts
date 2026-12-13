/**
 * Sliders for vehicle materialization (Materialize.ts). Free of Three.js so the room server
 * can import and validate them. The hold and hover change where a vehicle is and when it can
 * move, so they are shared by the room; the look is personal.
 */
import {defineParam} from '../../../shared/params'
export {materializeHold} from './materializeHoldParam'

// The arrival cloud is how a vehicle looks to everyone: world settings, in the Game card's Vehicle
// looks group (22 November 2026). Each player's quality level still sets its particle budget.

export const materializeHover=defineParam({
  id:'materialize.hover',label:'Materialize hover height (m)',group:'Vehicle looks',scope:'world',
  default:1.5,min:0,max:5,step:.1,
})

/**
 * Share of `materialize.hover` used on world entry (#668): holds arriving vehicles visibly floating
 * above the materialization point (~1.05 m at the 1.5 m default) so every vehicle drops cleanly and
 * gives a tactile bounce on suspension, cushion, landing gear, or feet without hitting hard stops.
 */
export const WORLD_ENTRY_HOVER_SHARE=0.7

/** Height (m) above resting clearance at which an arriving vehicle floats on world entry (#668). */
export function worldEntryHover(hover:number=materializeHover.value):number {
  const h=Number.isFinite(hover)?Math.max(0,hover):0
  return h*WORLD_ENTRY_HOVER_SHARE
}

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
  default:1.6,min:0,max:3,step:.05,
})

/**
 * The share of every materialization's hold the vehicle stays wholly light (its X-ray state)
 * before the scan line starts to climb and resolve it. 0 is as shipped: the scan starts at once.
 */
export const materializeXray=defineParam({
  id:'materialize.xrayShare',label:'Materialize: share of the hold spent as light (X-ray)',group:'Vehicle looks',scope:'world',
  default:.5,min:0,max:.85,step:.05,
})

/**
 * Share of the materialization hold spent sweeping the X-ray hologram into existence during
 * Pass 1 before the suspended X-ray beat and bottom-to-top solidification scan (#538).
 * 0 keeps the single-pass shipped look; 0.45 in beta gives a 0-45% beam-down, 45-55% hold beat,
 * and 55-100% bottom-to-top solidification sweep.
 */
export const materializeScanIn=defineParam({
  id:'materialize.scanInShare',label:'Materialize: X-ray scan-in share',group:'Vehicle looks',scope:'client',
  default:0,betaDefault:.45,min:0,max:.5,step:.05,
})

/** Direction of the Pass 1 X-ray scan-in: 1 beams down top-to-bottom, 0 scans bottom-to-top (#538). */
export const materializeBeamDown=defineParam({
  id:'materialize.beamDown',label:'Materialize: top-to-bottom beam-down',group:'Vehicle looks',scope:'client',
  default:1,min:0,max:1,step:1,
})

/** Brightness multiplier for the Prismatic White-Ice Grid materialization X-ray hologram. */
export const materializeXrayGlow=defineParam({
  id:'materialize.xrayGlow',label:'Materialize: X-ray hologram brightness',group:'Vehicle looks',scope:'client',
  default:1,min:.25,max:2.5,step:.05,
})

/** 3D lattice grid intensity for the Prismatic White-Ice Grid materialization X-ray hologram. */
export const materializeXrayGrid=defineParam({
  id:'materialize.xrayGrid',label:'Materialize: X-ray lattice grid intensity',group:'Vehicle looks',scope:'client',
  default:1,min:0,max:2,step:.05,
})

/**
 * Pass 1 progress (0 to 1) for sweeping the X-ray hologram into existence (#538).
 * Returns 1 immediately when `scanInShare <= 0` (single-pass mode).
 */
export function xrayScanInProgress(progress:number,scanInShare:number):number {
  const p=Math.min(1,Math.max(0,Number.isFinite(progress)?progress:1))
  const s=Math.min(.5,Math.max(0,Number.isFinite(scanInShare)?scanInShare:0))
  if(s<=0)return 1
  return Math.min(1,p/s)
}

/**
 * Pass 2 solidification scan progress (0 under tires, 1 over roof) (#538).
 * When two-pass `scanInShare > 0` is active, leaves a brief 10% suspended X-ray beat after Pass 1
 * (e.g. 0-45% X-ray scan-in, 45-55% suspended X-ray beat, 55-100% bottom-to-top solidification).
 * When `scanInShare <= 0`, matches `scanProgress(progress, xray)` identically.
 */
export function solidifyProgress(progress:number,xray:number,scanInShare:number):number {
  const s=Math.min(.5,Math.max(0,Number.isFinite(scanInShare)?scanInShare:0))
  if(s<=0)return scanProgress(progress,xray)
  const x=Math.min(.9,Math.max(0,Number.isFinite(xray)?xray:0))
  const solidStart=Math.min(.9,Math.max(x,s+.1))
  return scanProgress(progress,solidStart)
}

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
