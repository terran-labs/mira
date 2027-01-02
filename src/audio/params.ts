import {
  defineParam,
  params,
  planetaryAmbienceDensity,
  planetaryAmbienceVolume,
  surfaceFoleyVolume,
  voiceDuck,
  voiceVolume,
  voiceWorld,
  type LobbySettingsGroup,
} from '../../shared/params'
export { planetaryAmbienceDensity, planetaryAmbienceVolume, surfaceFoleyVolume }
import { rememberSettings } from '../core/rememberedSettings'
import { localStore } from '../core/safeStorage'
import { deviceClassSync } from '../core/device'

export const audioAtmosphericAcoustics = defineParam<boolean>({ id: 'audio.atmosphericAcoustics', label: 'Atmospheric acoustics', group: 'Audio', scope: 'client', default: true })

/**
 * Entering a world from the galaxy (issue 453): the music slows and falls in pitch, dims
 * through a resonant filter and fades out under a generated whoosh for the length of the dive,
 * in place of the 0.12 s cut. A preview: on in beta, off in production until the owner signs off.
 */
export const descentWarp = defineParam<boolean>({ id: 'audio.descentWarp', label: 'Warp fade on entering a world', group: 'Audio', scope: 'client', default: true })

const mix = (id: string, label: string, value: number, lobbyGroup?: LobbySettingsGroup) => defineParam({
  id: `audio.${id}`, label, lobbyGroup, group: 'Audio', scope: 'client', default: value, min: 0, max: 1, step: 0.01,
})
/** First in the Me card's Audio group: the one sound switch a player reaches for (moved from Players & session, 22 November 2026). */
export const muted = defineParam({ id: 'audio.muted', label: 'Audio', group: 'Audio', scope: 'client', default: false })
/**
 * Mute survives a reload (the owner, 15 December 2026, #739: "Reloading with audio muted should
 * leave audio muted"). It is read here, as the setting is defined and before anything can make a
 * sound, so a muted visit starts silent with no blip; every later change is written back. Storage
 * may be blocked: then mute lasts for the visit only.
 */
export const MUTED_KEY = 'mira.audio.muted'
export function storedMuted(storage: Pick<Storage, 'getItem'> | null = localStore()): boolean {
  try { return storage?.getItem(MUTED_KEY) === '1' } catch { return false }
}
export function storeMuted(on: boolean, storage: Pick<Storage, 'setItem' | 'removeItem'> | null = localStore()): void {
  try { if (on) storage?.setItem(MUTED_KEY, '1'); else storage?.removeItem(MUTED_KEY) } catch { /* kept for this visit only */ }
}
if (storedMuted()) params.set(muted.def.id, true)
params.onChange((id, value) => { if (id === muted.def.id) storeMuted(value === true) })
/** Silences score and arrival music while keeping vehicle, world, and voice audio active. */
export const musicMuted = defineParam({ id: 'audio.musicMuted', label: 'Music', group: 'Audio', scope: 'client', default: false })
export const masterVolume = mix('master', 'Master volume', 0.8)
export const musicVolume = mix('music', 'Music volume', 0.22)
export const effectsVolume = mix('effects', 'Effects volume', 0.7)
export const engineVolume = mix('engine', 'Engine volume', 0.24)
export const dirtVolume = mix('dirt', 'Ground rumble', 0.10)
/** The tyres scrubbing in a real slide. Its own slider since 16 November 2026; it was under Engine volume as a pitched squeal. */
export const slipVolume = mix('slip', 'Tyre slip volume', 0.3)
export const windVolume = mix('wind', 'Wind volume', 0.4)
/**
 * iPhone and iPad: a page's Web Audio is "ambient" by default and goes silent when the ring/silent
 * switch is on, with no sign of why. On, the game declares itself as playback (unlock.ts), so it
 * is heard on silent, and other apps' music pauses while it plays. Off, it mixes with the
 * player's own music and obeys the switch. Added 17 November 2026; the owner decides the default.
 */
/**
 * The context's sample rate in Hz; 0 takes the device's (48 kHz on most phones). Every node's
 * cost scales with it: offline, the non-score graph costs 41 ms/s at 48 kHz, 29 at 32 kHz and 22
 * at 24 kHz. 32 kHz loses content above 16 kHz, which phone speakers do not reproduce; 24 kHz
 * dulls hats and splashes. Read when the context is made (unlock.ts), so it takes a reload.
 *
 * 32 kHz by default in Chromium on Android since 7 December 2026: on a Galaxy Z Fold8 it took
 * the audio thread from a median 757 to 649 ms busy per second with the frame rate unchanged
 * (docs/research/fold-frame-rate.md, section 6.1). Chromium resamples a voice chat track into a
 * context of any rate. Other browsers keep the device's rate: Firefox has refused a media
 * stream source whose rate differs from its context's, and iOS Safari was not measured.
 */
export const defaultSampleRate = (ua = typeof navigator === 'undefined' ? '' : navigator.userAgent ?? ''): number =>
  /Android/.test(ua) && /Chrome\//.test(ua) && !/Firefox/.test(ua) ? 32000 : 0
export const sampleRate = defineParam({ id: 'audio.sampleRate', label: 'Sample rate (Hz, 0 device, reload)', group: 'Audio', scope: 'client', default: defaultSampleRate(), min: 0, max: 48000, step: 8000 })
/**
 * Head-related (HRTF) panning for positional sound: remote vehicles, positional cues and spatial
 * speech. It places a sound in front, behind and above on headphones, but each HRTF panner runs
 * two FFT convolutions every 128 samples, about seven times an equal-power panner (offline at
 * 48 kHz, 1.5 against 0.22 ms per second of audio per panner on a desktop, and FFTs are slow on
 * Android). Phone and tablet speakers cannot place sound outside the stereo line anyway, so they
 * default to equal-power left and right panning; desktops keep HRTF. Applies to panners made
 * after the change. Added 7 December 2026 for the Galaxy Z Fold8 audio thread.
 */
export const hrtf = defineParam({ id: 'audio.hrtf', label: 'Head-related spatial audio (headphones)', group: 'Audio', scope: 'client', default: deviceClassSync() === 'desktop' })
/** The panning model `hrtf` asks for. */
export const panningModel = (): PanningModelType => hrtf.value ? 'HRTF' : 'equalpower'
export const playOnSilent = defineParam({ id: 'audio.playOnSilent', label: 'Play when the phone is on silent', group: 'Audio', scope: 'client', default: true })
/** Name the world's composition once when its music comes in (#848). */
export const nowPlayingTitle = defineParam({ id: 'audio.nowPlaying', label: 'Show the music\'s title', group: 'Audio', scope: 'client', default: true })
export { hornsPerMinute, hornSecondsPerMinute } from './hornLimits'
/** The horn's level against the other cues (#847). Tuning, not shown in Settings. */
export const hornLevel = defineParam({ id: 'audio.hornLevel', label: 'Horn level', group: 'Audio', scope: 'client', default: 1, min: 0, max: 1.5, step: 0.05, hidden: true })
/**
 * Musical convoy (#869): each player's horn takes a different note of the chord the music is on,
 * so a group honking together plays the chord. On for everyone: the owner's choice by ear,
 * 24 December 2026.
 */
export const hornConvoy = defineParam({ id: 'audio.hornConvoy', label: 'Horns in a group play a chord', group: 'Audio', scope: 'client', default: true })
/** Bots now and then play a short tune on their horns while they follow each other or fool about (issue 1023). Off, you hear none. */
export const botTunes = defineParam({ id: 'audio.botTunes', label: 'Bots play tunes on their horns', group: 'Audio', scope: 'client', default: true })
export const crossfade = defineParam({ id: 'audio.crossfade', label: 'Music fade in (s)', group: 'Audio', scope: 'client', default: 2, min: 0.1, max: 8, step: 0.1 })
export const engineIdle = defineParam({ id: 'audio.engineIdle', label: 'Engine idle (Hz)', group: 'Audio', scope: 'client', default: 36, min: 20, max: 70, step: 1 })
export const engineRange = defineParam({ id: 'audio.engineRange', label: 'Engine pitch range', group: 'Audio', scope: 'client', default: 95, min: 20, max: 180, step: 1 })
/** Omega electric space-vehicle voice tuning (issue 500): deep consonant reactor core + silky turbine shimmer. */
export const omegaBaseHz = defineParam({ id: 'audio.omegaBaseHz', label: 'Omega motor base (Hz)', group: 'Audio', scope: 'client', default: 36, min: 20, max: 80, step: 1 })
export const omegaSpanHz = defineParam({ id: 'audio.omegaSpanHz', label: 'Omega motor span (Hz)', group: 'Audio', scope: 'client', default: 60, min: 20, max: 140, step: 1 })
export const omegaResonance = defineParam({ id: 'audio.omegaResonance', label: 'Omega motor resonance (Q)', group: 'Audio', scope: 'client', default: 1.9, min: 0.5, max: 4.0, step: 0.1 })
export const omegaShimmer = defineParam({ id: 'audio.omegaShimmer', label: 'Omega turbine shimmer', group: 'Audio', scope: 'client', default: 0.055, min: 0, max: 0.2, step: 0.005 })
/** Airborne unloaded motor free-rev pitch and inverter harmonic resonance boost on Omega (#555). 0 disables spool-up. */
export const omegaAirWhine = defineParam({ id: 'audio.omegaAirWhine', label: 'Omega airborne motor whine', group: 'Audio', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })

/** The launch note (issue 922, launchVoice.ts): its level against the motor, where it starts and how far it climbs while arming. */
export const launchVolume = defineParam({ id: 'audio.launchVolume', label: 'Launch note volume', group: 'Audio', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
export const launchBaseHz = defineParam({ id: 'audio.launchBaseHz', label: 'Launch note base (Hz)', group: 'Audio', scope: 'client', default: 120, min: 40, max: 400, step: 5 })
export const launchRise = defineParam({ id: 'audio.launchRise', label: 'Launch note climb (octaves)', group: 'Audio', scope: 'client', default: 1.5, min: 0, max: 3, step: 0.1 })

export const worldVolume = mix('world', 'World ambience', 0.45)
/** Procedural fire and lava combustion audio (dQ/dt whump, roar AM, clustered crackles and pops, #1577/#1355). 0 silences it. */
export const combustionVolume = defineParam({ id: 'audio.combustion', label: 'Hearth and lava combustion volume', group: 'Audio', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
export const cuesVolume = mix('cues', 'Game and UI cues', 0.5)
export const remoteVolume = mix('remote', 'Other vehicles', 0.65)
/** The water entry splash against the other cues (src/audio/Cues.ts, splash). Added 30 November 2026 with the synthesised splash. */
export const splashVolume = defineParam({ id: 'audio.splash', label: 'Water splash volume', group: 'Audio', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
/**
 * Vehicles running into each other (src/audio/Impacts.ts, vehicleClash): loudness against the
 * other effects, how bright a blow sounds, and the scrape while two vehicles slide together.
 * Added 30 November 2026 with the rebuilt contact sound (issue #90).
 */
/** Rey's boots on the ground (#883). Zero turns them off. */
export const footstepVolume = defineParam({ id: 'audio.footsteps', label: 'Footstep volume', group: 'Audio', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
export const impactVolume = defineParam({ id: 'audio.vehicleContact', label: 'Vehicle contact volume', group: 'Audio', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
export const impactBrightness = defineParam({ id: 'audio.vehicleContactBright', label: 'Vehicle contact brightness', group: 'Audio', scope: 'client', default: 1, min: 0.3, max: 2, step: 0.05 })
export const scrapeVolume = defineParam({ id: 'audio.vehicleScrape', label: 'Vehicle scrape volume', group: 'Audio', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })

// The adaptive score's slow build and its theremin lead (src/audio/score/arc.ts). In the Audio
// group so they sit under Sound, Advanced.
/** Seconds of play for the music to build from its bare opening (pads and drone) to its full arc. */
export const scoreBuildTime = defineParam({ id: 'audio.buildTime', label: 'Music build time (s)', group: 'Audio', scope: 'client', default: 300, min: 30, max: 1200, step: 10 })
/** The theremin lead's level at night, where it is most at home. 1 was the level before 16 November 2026. */
export const leadVolume = mix('lead', 'Theremin level', 0.5)
/** Share of the night level the lead keeps in full daylight. Dusk and dawn ease between the two. */
export const leadDaylight = mix('leadDay', 'Theremin by day', 0.25)
/** The lead in the lobby. 0 keeps it silent there. */
export const leadLobby = mix('leadLobby', 'Theremin in the lobby', 0, 'Lobby music')

// The landmark's chord (src/audio/landmarkVoice.ts), added 3 December 2026. It sounds on the
// World ambience bus, so that slider, the master volume and the mute all apply to it too.
/** Its loudness against the designed level (1). 0 silences it; `world.monumentEffect` 0 does too. */
export const landmarkVolume = defineParam({ id: 'audio.landmark', label: 'Landmark chord volume', group: 'Audio', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
/** The space bases' machine hum against its designed level (1). 0 silences it (#850). */
export const baseHumVolume = defineParam({ id: 'audio.baseHum', label: 'Space base hum volume', group: 'Audio', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
/** Deer hooves and the loon's call against their designed level (1). 0 silences them (#849). */
export const wildlifeVolume = defineParam({ id: 'audio.wildlife', label: 'Wildlife sounds volume', group: 'Audio', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
/** The Yetis' voices against their designed level (1). 0 silences them (#1087). */
export const yetiVolume = defineParam({ id: 'audio.yetiVoice', label: 'Yeti voices volume', group: 'Audio', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
/** Metres from the landmark where its chord is first heard, faintly; it opens up from there in. */
export const landmarkRange = defineParam({ id: 'audio.landmarkRange', label: 'Landmark heard from (m)', group: 'Audio', scope: 'client', default: 360, min: 80, max: 900, step: 10 })
/** Echoes timed from a cave's own width, height and length (#870). On for everyone: the owner's choice by ear, 24 December 2026. */
export const caveShapeEcho = defineParam({ id: 'audio.caveShape', label: 'Caves sound like their shape', group: 'Audio', scope: 'client', default: true })
/**
 * How strongly the landmark answers a player moving near or through it: the chord's swell, its
 * overtone shimmer and the brightening of its inlay light (MonumentSystem.ts). 0 keeps it still.
 */
export const landmarkAnswer = defineParam({ id: 'audio.landmarkAnswer', label: 'Landmark answer strength', group: 'Audio', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })

// Mute music, every volume a player can move, and clear voices under water and in caves (#868) survive a
// reload (#975). A new volume joins this list.
rememberSettings([
  musicMuted, masterVolume, musicVolume, effectsVolume, engineVolume, dirtVolume, slipVolume, windVolume,
  worldVolume, cuesVolume, remoteVolume, voiceVolume, voiceDuck, voiceWorld,
  surfaceFoleyVolume, planetaryAmbienceVolume, combustionVolume,
  splashVolume, footstepVolume, impactVolume, scrapeVolume, landmarkVolume, baseHumVolume, wildlifeVolume, yetiVolume,
  leadVolume, leadDaylight, leadLobby,
])
