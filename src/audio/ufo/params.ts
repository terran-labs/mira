/** UFO Studies sound knobs on the parameter registry. Client scope; the lab only imports this. */
import { defineParam } from '../../../shared/params'

const group = 'UFO Studies'

export const ufoVolume = defineParam<number>({ id: 'ufo.volume', label: 'UFO voices volume', group, scope: 'client', default: 0.8, min: 0, max: 1.5, step: 0.05 })
export const ufoHumLevel = defineParam<number>({ id: 'ufo.humLevel', label: 'Hull hum level', group, scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
export const ufoSilenceDepth = defineParam<number>({ id: 'ufo.silenceDepth', label: 'How far the world goes quiet (dB)', group, scope: 'client', default: 12, min: 0, max: 30, step: 1 })
export const ufoDopplerScale = defineParam<number>({ id: 'ufo.dopplerScale', label: 'Doppler shift (1 real)', group, scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
