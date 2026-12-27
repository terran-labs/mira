import { defineParam } from '../../../shared/params'

const group = 'Singing dunes'
export const singingDunes = defineParam<boolean>({ id:'dunes.sing', group, label:'Singing dunes', scope:'world', default:true })
export const slipAngle = defineParam<number>({ id:'dunes.slipAngle', group, label:'Slope in degrees', scope:'world', default:30, min:20, max:40, step:1 })
export const slipSpeed = defineParam<number>({ id:'dunes.slipSpeed', group, label:'Track speed (m/s)', scope:'world', default:4, min:2, max:15, step:.5 })
export const duneVolume = defineParam<number>({ id:'dunes.hum', group, label:'Dune hum', scope:'client', default:1, min:0, max:2, step:.05 })
export const duneHeight = defineParam<number>({ id:'dunes.relief', group, label:'Ripple relief', scope:'client', default:1, min:0, max:2, step:.05 })
