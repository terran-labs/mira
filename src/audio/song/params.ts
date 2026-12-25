/** Fire-song knobs on the parameter registry (#1087). Client scope; one default on every channel. */
import { defineParam } from '../../../shared/params'
import { rememberSettings } from '../../core/rememberedSettings'
import { deviceClassSync } from '../../core/device'

const group = 'Audio'

/** The songs against their designed level (1). 0 silences them and stops their scheduling. */
export const songVolume = defineParam<number>({ id: 'audio.song', label: 'Fire songs volume', group, scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
/** How far the score recedes for someone stopped at the fire. Zero leaves the music alone. */
export const songMusicDip = defineParam<number>({ id: 'audio.songMusicDip', label: 'Music reduction by a singing fire (dB)', group, scope: 'client', default: 6, min: 0, max: 12, step: 1 })
/** Metres from a fire where its song is first heard, as a drone and a pulse on the wind. */
export const songRange = defineParam<number>({ id: 'audio.songRange', label: 'Fire songs heard from (m)', group, scope: 'client', default: 320, min: 60, max: 900, step: 10 })
/**
 * Most singers voiced at once. Past it the group singers farthest from the listener go unvoiced;
 * the caller, the drone and the pulse always sound. Each voice uses ten nodes.
 */
export const songMaxVoices = defineParam<number>({ id: 'audio.songVoices', label: 'Fire songs: most voices', group, scope: 'client', default: deviceClassSync() === 'desktop' ? 8 : 5, min: 1, max: 12, step: 1 })
/** Metres inside which each singer is heard from their own seat, the near ones louder. */
export const songCircle = defineParam<number>({ id: 'audio.songCircle', label: 'Fire songs: circle opens within (m)', group, scope: 'client', default: 40, min: 5, max: 120, step: 1 })
/** The drone and the struck pulse against the voices. */
export const songDrone = defineParam<number>({ id: 'audio.songDrone', label: 'Fire songs: drone level', group, scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
export const songPulse = defineParam<number>({ id: 'audio.songPulse', label: 'Fire songs: struck pulse level', group, scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })

rememberSettings([songVolume, songMusicDip])
