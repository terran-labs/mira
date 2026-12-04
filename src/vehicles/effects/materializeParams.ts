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

/** The pad motes share the arrival's hold duration. These tune only their path. */
export const padMoteRadius = defineParam({
  id: 'materialize.padMoteRadius', label: 'Pad mote radius (m)', group: 'Vehicle looks', scope: 'world',
  default: 4.85, min: 0, max: 10, step: 0.05,
})
export const padMoteSpeed = defineParam({
  id: 'materialize.padMoteSpeed', label: 'Pad mote speed multiplier', group: 'Vehicle looks', scope: 'world',
  default: 1, min: 0, max: 4, step: 0.05,
})
