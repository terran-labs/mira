/**
 * Post effect sliders. All client scope, one group, so they appear together under
 * Settings > Advanced > Post and are never shared with the room.
 *
 * Every strength is a uniform: dragging a slider costs nothing. Taking a strength to 0
 * removes that effect from the pipeline at the next frame (one shader rebuild), so an
 * effect that is off costs nothing either.
 */
import { defineParam, params } from '../../../shared/params'

const g = 'Post'
const c = 'client' as const

export const postOn = defineParam({ id: 'post.on', label: 'Post effects on', group: g, scope: c, default: true })
export const postTemporal = defineParam({ id: 'post.temporal', label: 'Temporal antialiasing', group: g, scope: c, default: true })
export const postTaauPreset = defineParam({
  id: 'post.taauPreset',
  label: 'Use Zero-MRT TAAU by default on Medium and High',
  group: g, scope: c, default: true, deferred: true,
})
/**
 * The upscaler on a level that draws no effects (#1041). Without it such a level ignores
 * `post.taauScale` and draws its scene at the whole canvas: phone Low shaded 1.6 times the pixels
 * of the Medium it relieves. Phones turn it on at Minimal and Low; desktops keep the whole canvas.
 */
export const postUpscaleAlone = defineParam({
  id: 'post.upscaleAlone',
  label: 'Upscale on levels without post effects',
  group: g, scope: c, default: false, deferred: true,
})
export const postAAMode = defineParam({
  id: 'post.aaMode',
  label: 'Antialiasing experiment: 0 preset default (MSAA/TRAA or TAAU), 1 TAAU (MRT velocity), 2 MSAA-off inline edge AA, 3 TAAU (zero-MRT depth reprojection)',
  group: g, scope: c, default: 0, min: 0, max: 3, step: 1, deferred: true,
})
export const postTaauScale = defineParam({
  id: 'post.taauScale',
  label: 'TAAU internal render scale (1 = native, 0.75 = 56% pixels)',
  group: g, scope: c, default: 0.75, min: 0.5, max: 1, step: 0.05, deferred: true,
})
export const postSharpen = defineParam({
  id: 'post.sharpen',
  label: 'Contrast-adaptive sharpening (0 off)',
  group: g, scope: c, default: 0.45, min: 0, max: 1, step: 0.05, deferred: true,
})

export const postBloom = defineParam<number>({ id: 'post.bloom', label: 'Glow strength', group: g, scope: c, default: 1, min: 0, max: 1.5, step: 0.05, deferred: true })
export const postBloomThreshold = defineParam({ id: 'post.bloomThreshold', label: 'Glow threshold (on-screen brightness)', group: g, scope: c, default: 3, min: 0.5, max: 6, step: 0.05 })
export const postBloomRadius = defineParam({ id: 'post.bloomRadius', label: 'Glow radius', group: g, scope: c, default: 0.4, min: 0, max: 1, step: 0.05 })
/**
 * Bloom overhaul (#537, phys_karis_anamorphic): chroma-aware soft-knee threshold and
 * Cinematic/Ultra horizontal anamorphic optical streaks. Client uniforms: free to drag
 * without rebuilding the post graph, previewed on by default in beta.
 */
export const postBloomChroma = defineParam({
  id: 'post.bloomChroma',
  label: 'Glow chroma weight (0 luminance, 1 peak channel)',
  group: g, scope: c, default: 0.72, min: 0, max: 1, step: 0.05,
})
export const postBloomKnee = defineParam({
  id: 'post.bloomKnee',
  label: 'Glow soft-knee width',
  group: g, scope: c, default: 1.35, min: 0.01, max: 3, step: 0.05,
})
export const postBloomAnamorphic = defineParam({
  id: 'post.bloomAnamorphic',
  label: 'Horizontal anamorphic optical streaks (Cinematic / Ultra)',
  group: g, scope: c, default: 0.35, min: 0, max: 1.5, step: 0.05,
})

/**
 * Sun ray strength. The rays are a burst of streaks round the sun, in the lobby sun's style
 * (src/fx/post/sunburst.ts), cut by ridges, cloud and vehicles. Every quality level draws them:
 * Medium and up with beams through the gaps (the post chain), Minimal and Low as a cheaper
 * form over open sky (the sky shader). 0 removes them everywhere.
 */
export const postShafts = defineParam({ id: 'post.shafts', label: 'Sun ray strength', group: g, scope: c, default: 0.55, min: 0, max: 3, step: 0.05, deferred: true })
/**
 * Sun rays with the sun high, as a share of their strength at a sun on the horizon. The rays
 * carry the sky's forward glow round the sun; this keeps a share of it once the sun is up
 * about 27 degrees (skyMath.rayGlowShare). 0 is the sunrise and sunset only rays of v26.11.1611.
 */
export const postRayHighSun = defineParam({ id: 'post.rayHighSun', label: 'Sun rays with a high sun (share of low-sun strength)', group: g, scope: c, default: 0.4, min: 0, max: 1, step: 0.05 })
/**
 * How far the rays reach from the sun, in degrees of sky, with the sun on the horizon. A high
 * sun's are three quarters as long. The streaks fade over this angle, so they are faint well before it.
 */
/**
 * Share of the sky's own light the rays move, on top of the glow round the sun. The glow ends
 * 45 degrees from the sun; this carries rays to the frame's edge with the sun off to the side.
 */
export const postRayFill = defineParam({ id: 'post.rayFill', label: 'Sun rays across the sky (share of sky light)', group: g, scope: c, default: 0.25, min: 0, max: 1, step: 0.05 })
export const postRayLength = defineParam({ id: 'post.rayLength', label: 'Sun ray length at a low sun (°)', group: g, scope: c, default: 45, min: 10, max: 90, step: 1 })
export const postShaftLength = defineParam({ id: 'post.shaftLength', label: 'Sun shaft march toward the sun (share of the way)', group: g, scope: c, default: 0.9, min: 0.2, max: 1, step: 0.05 })
/**
 * Share of the low sun's glow the shafts add in front of what blocks it (cloud, and terrain
 * by its distance), as lit haze. 0 leaves occluders dark; open sky always gets it all back.
 */
export const postShaftHaze = defineParam({ id: 'post.shaftHaze', label: 'Sun shaft haze', group: g, scope: c, default: 0.35, min: 0, max: 1, step: 0.05 })
/** How strongly the sunburst's bright and dark streaks differ: 0 is the plain glow. */
export const postShaftContrast = defineParam({ id: 'post.shaftContrast', label: 'Sun ray contrast', group: g, scope: c, default: 0.8, min: 0, max: 2, step: 0.05 })
/** How far from the sun (screen heights) the gaps and clouds that shape the beams are weighed. */
export const postShaftReach = defineParam({ id: 'post.shaftReach', label: 'Sun shaft source size', group: g, scope: c, default: 0.12, min: 0.02, max: 0.5, step: 0.01 })
/**
 * Sun rays where the way to the sun is partly blocked: ray strength and contrast are multiplied
 * by up to these where the march toward the sun crosses an edge (a ridge, a spire, trees, a
 * break in cloud), and by 1 where it is all open sky or all shut. So beams through gaps and past
 * edges sharpen while a sun in open sky keeps its soft shipped burst. Both scale the same
 * streaks: their product is what shows (2 and 1.75 give 3.5 times the swing, as post.shafts 1.1
 * with post.shaftContrast 1.4 did globally). 1 and 1 turn it off.
 */
export const postGapShafts = defineParam({ id: 'post.gapShafts', label: 'Sun rays through gaps: extra strength', group: g, scope: c, default: 2, min: 1, max: 4, step: 0.05 })
export const postGapContrast = defineParam({ id: 'post.gapContrast', label: 'Sun rays through gaps: extra contrast', group: g, scope: c, default: 1.75, min: 1, max: 3, step: 0.05 })
/**
 * The reworked sun shafts (issue 360; src/fx/post/godRays.ts): light from a warm corona round
 * the sun carried through the gaps in cloud and past ridges by two cascaded radial blurs, in
 * place of the shipped burst. On by default (1).
 * The switch is part of the graph; the look and every slider under it are uniforms, free to drag.
 */
export const postShaftRework = defineParam({ id: 'post.shaftRework', label: 'Sun shafts: reworked light shafts (preview)', group: g, scope: c, default: 1, min: 0, max: 1, step: 1, deferred: true })
export const postShaftStyle = defineParam({ id: 'post.shaftStyle', label: 'Sun shaft look: 1 lobby golden silk, 2 cinematic haze, 3 golden-hour drama', group: g, scope: c, default: 1, min: 1, max: 3, step: 1 })
export const postShaftBeams = defineParam({ id: 'post.shaftBeams', label: 'Sun shaft beam strength (of the look)', group: g, scope: c, default: 1, min: 0, max: 3, step: 0.05 })
export const postShaftCorona = defineParam({ id: 'post.shaftCorona', label: 'Sun shaft corona round the sun (of the look)', group: g, scope: c, default: 1, min: 0, max: 3, step: 0.05 })
export const postShaftShade = defineParam({ id: 'post.shaftShade', label: 'Sun shaft shade behind cloud and ridges (of the look)', group: g, scope: c, default: 1, min: 0, max: 3, step: 0.05 })
/**
 * The share of post.shaftShade left when land or an object covers the whole of the sun's disc (#823). With
 * the sun showing in a gap the shade is whole, and it is what makes the rays bold (#494). Behind a peak the
 * same shade stood over it as one wide dark smudge, so it eases to this as the disc goes. Where the lost
 * glare (post.sunGlare) darkens the same pixel, the stronger of the two counts, never both.
 */
export const postShaftShadeCovered = defineParam({ id: 'post.shaftShadeCovered', label: 'Sun shaft shade left when the sun is covered', group: g, scope: c, default: 0.5, min: 0, max: 1, step: 0.05 })
/**
 * How slowly the glare and that shade follow the disc being covered and uncovered, seconds (0: at once).
 * A cliff edge crosses the disc in a few frames, and both reach far round the sun, so followed at once
 * they stepped the whole sky's light (#823).
 */
export const postCoveredSunEase = defineParam({ id: 'post.coveredSunEase', label: 'Sun glare and shade: time to take hold as the sun is covered (s)', group: g, scope: c, default: 0.5, min: 0, max: 3, step: 0.05 })
export const postCoveredSunRelease = defineParam({ id: 'post.coveredSunRelease', label: 'Sun glare and shade: time to let go as the sun comes out (s)', group: g, scope: c, default: 0.15, min: 0, max: 3, step: 0.05 })
export const postLowSun = defineParam({ id: 'post.lowSun', label: 'Extra shafts at low sun', group: g, scope: c, default: 0.6, min: 0, max: 3, step: 0.05 })
/**
 * The sun's glare: share of the light round the sun that is the lens's own glare from the sun's
 * disc, so it goes when something covers the disc. The chain reads how much of the disc is seen
 * (a 1x1 pass over full-resolution depth and the cloud at the sun); a vehicle passing in front
 * dims the frame round the sun by up to this, and its struts and edges make it flicker. With the
 * sun in clear view nothing changes. 0 is the look before 3008. 0.35 since #823: at 0.75 a peak over a
 * low sun stood in a dark smudge.
 */
export const postSunGlare = defineParam({ id: 'post.sunGlare', label: 'Sun glare lost when the sun is covered', group: g, scope: c, default: 0.35, min: 0, max: 0.9, step: 0.05 })
/** How far the sun's glare reaches, in screen heights (it falls off exponentially). */
export const postSunGlareReach = defineParam({ id: 'post.sunGlareReach', label: 'Sun glare reach (screen heights)', group: g, scope: c, default: 0.3, min: 0.05, max: 1, step: 0.01 })
export const postFlare = defineParam({ id: 'post.flare', label: 'Lens streak and ghosts', group: g, scope: c, default: 0.5, min: 0, max: 2, step: 0.05, deferred: true })

export const postMotionBlur = defineParam({ id: 'post.motionBlur', label: 'Motion blur (shutter)', group: g, scope: c, default: 0.5, min: 0, max: 1.5, step: 0.05, deferred: true })
/** Keep the ten jittered samples within about four pixels of each other at 4K. */
export const postMotionMax = defineParam({ id: 'post.motionMax', label: 'Longest blur (screen fraction)', group: g, scope: c, default: 0.01, min: 0.001, max: 0.04, step: 0.001 })
/**
 * Issue 824: how long a frame may take before the picture's history (clouds, fog, anti-aliasing) is thrown away
 * as if the camera had jumped. A long frame is not a jump: the view is checked for one on its own (40 m or
 * about 50 degrees in a frame), and a tab that was hidden clears history when it returns. At 0.25 s, as before
 * issue 954, every hitch in play (a shader built at a quality step, a busy phone) blinked the whole sky for a
 * few frames; at 1 s one slow frame never does. A preview: the default stays at 0.25 s, today's rule, until
 * the owner has seen a capture of it.
 */
export const postHistoryGap = defineParam({ id: 'post.historyGap', label: 'Longest frame that keeps picture history (s)', group: g, scope: c, default: 0.25, min: 0.25, max: 4, step: 0.25 })
/**
 * Issue 954: seconds the marched clouds and the sky dome's painted clouds take to hand over when a graphics
 * level crosses the line where the march exists. Both are drawn for that long and their shares add to 1
 * (cloudHandover.ts). The mist volume and the headlight beams it draws cross with it. The owner approved a fade
 * of 0.6 s on 24 December 2026 (issue 824). 0 still swaps them all in one frame.
 */
export const postCloudHandover = defineParam({ id: 'post.cloudHandover', label: 'Handover of clouds, mist and headlight beams at a level change (s)', group: g, scope: c, default: 0.6, min: 0, max: 3, step: 0.1 })
export const postMotionNear = defineParam({ id: 'post.motionNear', label: 'Motion blur starts past (m)', group: g, scope: c, default: 2, min: 2, max: 60, step: 1 })

export const postAO = defineParam({ id: 'post.ao', label: 'Ambient occlusion', group: g, scope: c, default: 1, min: 0, max: 2, step: 0.05, deferred: true })
export const postGI = defineParam({ id: 'post.gi', label: 'Indirect light from visible surfaces', group: g, scope: c, default: 1, min: 0, max: 4, step: 0.1, deferred: true })
export const postGIRadius = defineParam({ id: 'post.giRadius', label: 'Indirect light reach (m)', group: g, scope: c, default: 6, min: 1, max: 20, step: 0.5 })
export const postClouds = defineParam({ id: 'post.clouds', label: 'Volumetric clouds', group: g, scope: c, default: 1, min: 0, max: 2, step: 0.1, deferred: true })
export const postCloudHighRes = defineParam({ id: 'post.cloudHighRes', label: 'Full resolution high clouds', group: g, scope: c, default: true, deferred: true })
export const postCloudTemporal = defineParam({ id: 'post.cloudTemporal', label: 'Accumulate cloud history', group: g, scope: c, default: true, deferred: true })
export const postCloudChromaClamp = defineParam({ id: 'post.cloudChromaClamp', label: 'Limit cloud color and brightness separately', group: g, scope: c, default: true, deferred: true })
export const postCloudAdaptive = defineParam({ id: 'post.cloudAdaptive', label: 'Adapt cloud steps to the visible deck', group: g, scope: c, default: true, deferred: true })
export const postCloudBeforeTaau = defineParam({ id: 'post.cloudBeforeTaau', label: 'Use depth-aware cloud and mist compositing', group: g, scope: c, default: true, deferred: true })
export const postCloudTemporalBlend = defineParam({ id: 'post.cloudTemporalBlend', label: 'Cloud history weight', group: g, scope: c, default: 0.88, min: 0, max: 0.95, step: 0.02 })
/** Issue 709: how far cloud history may stray from this frame's neighbourhood, in standard deviations of it. */
export const postCloudClamp = defineParam({ id: 'post.cloudClamp', label: 'Cloud history clamp width', group: g, scope: c, default: 1, min: 0.5, max: 4, step: 0.25 })
/** Issue 709: how far the march's start offset turns each frame (1 the golden ratio, 0 held still). */
export const postCloudJitterTurn = defineParam({ id: 'post.cloudJitterTurn', label: 'Cloud march offset turn per frame', group: g, scope: c, default: 1, min: 0, max: 1, step: 1 })
/** Issue 709: open sky keeps its cloud history while the camera turns (0 as before: a fast turn threw it away and showed the raw march). */
export const postCloudSkyHistory = defineParam({ id: 'post.cloudSkyHistory', label: 'Cloud history kept over open sky while turning', group: g, scope: c, default: 1, min: 0, max: 1, step: 1 })
/** Issue 709: where there is no cloud history yet (sky newly in view), show the neighbourhood's balanced mean instead of the raw march and its 2x2 stipple (0 raw, as before). */
export const postCloudFreshSmooth = defineParam({ id: 'post.cloudFreshSmooth', label: 'Smooth cloud newly in view', group: g, scope: c, default: 1, min: 0, max: 1, step: 0.25 })
/** Issue 824: cloud history is kept when the cloud buffer changes size: a render scale step, a level's pixel ratio, a window resize (0 clears it each time, as before: a frame of the raw mean and about ten frames of settling over the whole sky). A preview: the default stays at 0 until the owner has seen a capture of it. */
export const postCloudHistoryAcrossResize = defineParam({ id: 'post.cloudHistoryAcrossResize', label: 'Cloud history kept across a change of size', group: g, scope: c, default: 0, min: 0, max: 1, step: 1 })
/** Issue 709: how much of far cloud's new sample is its balanced neighbourhood mean, which cancels the march's 2x2 phase pattern (0 the raw sample as before; near cloud already takes the mean). */
export const postCloudFarSmooth = defineParam({ id: 'post.cloudFarSmooth', label: 'Smooth the march pattern in far cloud', group: g, scope: c, default: 0, min: 0, max: 1, step: 0.05 })
/** When Auto reduces effects, smooth the low resolution cloud pass over open sky (#709). */
export const postCloudUpsample = defineParam({ id: 'post.cloudUpsample', label: 'Smooth reduced clouds', group: g, scope: c, default: 0, min: 0, max: 1, step: 0.05 })
export const postCloudDetailFootprint = defineParam({ id: 'post.cloudDetailFootprint', label: 'Fade fine detail in reduced clouds', group: g, scope: c, default: 0, min: 0, max: 2, step: 0.1 })
export const postCloudScale = defineParam({ id: 'post.cloudScale', label: 'Cloud volume resolution scale', group: g, scope: c, default: 0.35, min: 0.25, max: 0.5, step: 0.05, deferred: true })
export const postCloudSteps = defineParam({ id: 'post.cloudSteps', label: 'Cloud raymarch steps', group: g, scope: c, default: 16, min: 8, max: 32, step: 4, deferred: true })
export const postCloudBase = defineParam({ id: 'post.cloudBase', label: 'Cloud base height (m)', group: g, scope: c, default: 300, min: 50, max: 1500, step: 10 })
export const postCloudDepth = defineParam({ id: 'post.cloudDepth', label: 'Cloud layer thickness (m)', group: g, scope: c, default: 160, min: 20, max: 500, step: 10 })
/**
 * Cloud strata (post.cloudLook, issue 327; src/fx/post/cloudStrata.ts). All of these
 * are read only with it on, and all but the shadow samples are uniforms: free to drag.
 */
export { postCloudLook } from '../../../shared/previewParams'
/** Shadow samples each lit step of the low deck takes toward the sun. Levels own it (PRESET_TABLE). */
export const postCloudLightTaps = defineParam({ id: 'post.cloudLightTaps', label: 'Cloud shadow samples toward the sun', group: g, scope: c, default: 3, min: 2, max: 3, step: 1, deferred: true })
export const postCloudSilver = defineParam({ id: 'post.cloudSilver', label: 'Cloud silver lining toward the sun', group: g, scope: c, default: 1, min: 0, max: 3, step: 0.05 })
export const postCloudPowder = defineParam({ id: 'post.cloudPowder', label: 'Cloud depth shading (powder)', group: g, scope: c, default: 0.7, min: 0, max: 1, step: 0.05 })
export const postCloudFill = defineParam({ id: 'post.cloudFill', label: 'Cloud fill light from sky and ground', group: g, scope: c, default: 1, min: 0, max: 3, step: 0.05 })
/**
 * Issue 1053: the drawn sky stands for a sun many times the one that lights the clouds (cloudSun.ts). The clouds' sunlight
 * times that ratio to this power: 0 the clouds' own sun, the shader as it was; 1 the sky's. It eases out by sunset. Only
 * the clouds take it: not the land, not their shadows, not the exposure. Over 0 the march is built with it.
 * The owner, 27 December 2026: "Yes, a bit more sun". High and up on computers (quality.ts), and not on the Mire.
 */
export const postCloudSun = defineParam({ id: 'post.cloudSun', label: 'Clouds lit by the sky\'s own sun', group: g, scope: c, default: 0.3, min: 0, max: 1, step: 0.05, deferred: true })
/** Issue 1053: the sunlit ground's light on cloud bases, in the ground's own colour (cloudSun.ts cloudGroundLight). 0 the shader as it was; 1 what the ground sends up. Over 0 the march is built with it. */
export const postCloudGround = defineParam({ id: 'post.cloudGround', label: 'Sunlit ground on cloud bases', group: g, scope: c, default: 0.5, min: 0, max: 1, step: 0.05, deferred: true })
export const postCloudSunset = defineParam({ id: 'post.cloudSunset', label: 'Cloud sunset colour', group: g, scope: c, default: 1, min: 0, max: 2, step: 0.05 })
export const postCloudBillow = defineParam({ id: 'post.cloudBillow', label: 'Cumulus heaping (0 flat sheet)', group: g, scope: c, default: 1, min: 0, max: 1.5, step: 0.05 })
export const postCloudMid = defineParam({ id: 'post.cloudMid', label: 'Mid-level cloud rows and lenses', group: g, scope: c, default: 1, min: 0, max: 2, step: 0.05 })
export const postCloudMidHeight = defineParam({ id: 'post.cloudMidHeight', label: 'Mid-level cloud height (m)', group: g, scope: c, default: 570, min: 200, max: 2000, step: 10 })
export const postCloudCirrus = defineParam({ id: 'post.cloudCirrus', label: 'High cirrus', group: g, scope: c, default: 1, min: 0, max: 2, step: 0.05 })
export const postCloudCirrusHeight = defineParam({ id: 'post.cloudCirrusHeight', label: 'High cirrus height (m)', group: g, scope: c, default: 740, min: 300, max: 3000, step: 10 })
/**
 * Issue 646 (the owner, 12 December 2026: the streaky clouds "snap into being visible ... I think you
 * should just have them very, very gradually smoothly disappear as I climb an altitude and get closer
 * to them"). A thin layer (mid, cirrus) fades out as the camera comes within this many metres of its
 * height, from above or below alike, and the switch between seeing it from under and from over
 * happens inside that fade (cloudOrbit.ts thinLayerNear).
 */
export const postCloudLayerApproach = defineParam({ id: 'post.cloudLayerApproach', label: 'Streaky cloud layers: fade-out distance as you fly near them (m)', group: g, scope: c, default: 200, min: 20, max: 600, step: 10 })
/**
 * Issue 646 (the owner, 12 December 2026: "sliders in the beta for how visible the clouds are from the
 * ground, how visible they are from space"). Multiplies every cloud layer's opacity, the deck and the
 * thin layers, by the ground value up to the cirrus height and by the space value from 2.5 times it,
 * blending smoothly between (cloudOrbit.ts cloudVisibility). 1 and 1 are the look as shipped.
 */
export const postCloudFromGround = defineParam({ id: 'post.cloudFromGround', label: 'Clouds: how visible from the ground (1 = as now)', group: g, scope: c, default: 1, min: 0, max: 2, step: 0.05 })
export const postCloudFromSpace = defineParam({ id: 'post.cloudFromSpace', label: 'Clouds: how visible from high up and space (1 = as now)', group: g, scope: c, default: 1, min: 0, max: 2, step: 0.05 })
/**
 * Issue 646 (the owner, 12 December 2026: "how much they pick up the intensity of the sunrise when I'm
 * flying through them ... I want them to light up with the sunrise majestic glow"). Scales the light a
 * cloud sends forward toward the eye from a low sun (the forward lobe and the silver lining), weighted
 * by how low the sun is, so midday clouds are unchanged (cloudLook.ts sunriseGlowGain). 1 is the look
 * as shipped; up to 3 for a stronger glow.
 */
export const postCloudSunriseGlow = defineParam({ id: 'post.cloudSunriseGlow', label: 'Clouds: sunrise and sunset glow toward the sun (1 = as now)', group: g, scope: c, default: 1, min: 0, max: 3, step: 0.05 })
/**
 * Issue 646 (the owner, 12 December 2026: "clouds floating around the planet were much more visible 2
 * days ago ... They looked super cute"). The ring of low cloud standing round the planet's edge seen
 * from high up: 0 fades the deck out at the limb as 1f6790b34 did (the look since v26.12.1104), 1 keeps
 * it whole there as on 10 December (cloudOrbit.ts cloudLimbVisibility). Beta shows the ring for him to judge.
 */
export const postCloudLimbRing = defineParam({ id: 'post.cloudLimbRing', label: 'Clouds: ring of cloud round the planet seen from space (0 faded, 1 as on 10 December)', group: g, scope: c, default: 1, min: 0, max: 1, step: 0.05 })
/**
 * The low deck from baked noise and the weather map (post.cloudLook 2, issue 384). Each is a
 * uniform: dragging one rebuilds nothing.
 */
export const postCloudDetail = defineParam({ id: 'post.cloudDetail', label: 'Cloud edge wisps (detail erosion)', group: g, scope: c, default: 0.5, min: 0, max: 1, step: 0.05 })
/**
 * Shape and self-shadow of the low deck (#954, #859; cloudRelief.ts). This chooses what the march is built with, so
 * a change rebuilds the cloud pass behind the settings veil (a row of PRESET_TABLE). 0 is the shader as it was, and what
 * every level draws but Cinematic and Ultra on computers. The owner, 27 December 2026, shown shape 3: "Yes, but softer edges first".
 */
export const postCloudShape = defineParam({ id: 'post.cloudShape', label: 'Cloud shape: 0 plain, 1 solid with light and shade, 2 and round billows, 3 and small knobs on them, in more march steps', group: g, scope: c, default: 3, min: 0, max: 3, step: 1, deferred: true })
/**
 * How deep into a cloud, in metres, its edge goes on building up from the thin cloud of shape 0 to the solid body. 0 is the shader
 * without it, and over 0 the march is built with it. The owner, 27 December 2026, shown 6, 12 and 20 m: "Middle".
 */
export const postCloudSoftEdge = defineParam({ id: 'post.cloudSoftEdge', label: 'Cloud shape 2 up: see-through edge, in metres', group: g, scope: c, default: 12, min: 0, max: 40, step: 1, deferred: true })
/**
 * Thin cloud of the plain shape 0 as vapour (#1053): how many metres a cloud's density takes to build up at its rim, and how
 * much of a cloud low in the sky is lost in the air in front of it, where nearly all of the sky's glow comes from. In a deck as thin as Alpine's neither does anything (cloudRelief.ts solidShare).
 * With both at 0 the shader is the one without them, and over 0 the march is built with them.
 * The owner, 29 December 2026, for High: "Softer rims, half the fade", 20 m and 0.3.
 */
export const postCloudThinEdge = defineParam({ id: 'post.cloudThinEdge', label: 'Cloud shape 0: see-through rim in a dense deck, in metres', group: g, scope: c, default: 20, min: 0, max: 60, step: 1, deferred: true })
export const postCloudThinAir = defineParam({ id: 'post.cloudThinAir', label: 'Cloud shape 0: how much of low, far cloud in a dense deck is lost in the air', group: g, scope: c, default: 0.3, min: 0, max: 1, step: 0.05, deferred: true })
/** Tuning inside a build that has them, each a uniform: free to drag, and read by nothing while the shape is 0. */
export const postCloudSelfShadow = defineParam({ id: 'post.cloudSelfShadow', label: 'Cloud shape 1 up: dark bases and folds, bright heads', group: g, scope: c, default: 1, min: 0, max: 1, step: 0.05 })
export const postCloudSilverEdge = defineParam({ id: 'post.cloudSilverEdge', label: 'Cloud shape 2 up: silver edge against the sun', group: g, scope: c, default: 1, min: 0, max: 1, step: 0.05 })
export const postCloudBody = defineParam({ id: 'post.cloudBody', label: 'Cloud shape 1 up: solid bodies', group: g, scope: c, default: 1, min: 0, max: 1, step: 0.05 })
/**
 * The eye gets the whole body, the way to the sun this share of it. The whole would make that way six times as deep
 * over Alpine, and at dusk, when light crosses the deck at a slant, each cloud would put out the ones behind it and
 * the sky's pink underlighting (#646, #649) with them. The default is worked out, not measured: at dusk Alpine's
 * light step is 94 m, so a cloud 200 m sunward is seen by the far sun tap alone, at an optical depth of 1.4 with
 * three taps and 1.7 with two before any body. At 0.1 that is 2.1 and 3.0, and the cloud behind keeps 60 to 75
 * percent of the direct light it has now. Seen away from the sun it would keep about 40 at 0.45, a third at 1.
 */
export const postCloudBodySun = defineParam({ id: 'post.cloudBodySun', label: 'Cloud shape 1 up: how much of that the sunlight must cross', group: g, scope: c, default: 0.1, min: 0, max: 1, step: 0.05 })
export const postCloudBillowDomes = defineParam({ id: 'post.cloudBillowDomes', label: 'Cloud shape 2 up: round heads', group: g, scope: c, default: 1, min: 0, max: 1, step: 0.05 })
export const postCloudBillowLumps = defineParam({ id: 'post.cloudBillowLumps', label: 'Cloud shape 2 up: lumps on the heads', group: g, scope: c, default: 1, min: 0, max: 1, step: 0.05 })
/** How much of the billows a cloud's outline takes: 0 draws them in light alone, as a level with few march steps does (cloudRelief.ts OUTLINE_STEPS). */
export const postCloudBillowOutline = defineParam({ id: 'post.cloudBillowOutline', label: 'Cloud shape 2 up: billows in the outline (0 in light only)', group: g, scope: c, default: 1, min: 0, max: 1, step: 0.05 })
export const postCloudMultiScatter = defineParam({ id: 'post.cloudMultiScatter', label: 'Cloud light scattered many times', group: g, scope: c, default: 1, min: 0, max: 2, step: 0.05 })
export const postCloudWeather = defineParam({ id: 'post.cloudWeather', label: 'Cloud weather map (0 even cover)', group: g, scope: c, default: 1, min: 0, max: 1, step: 0.05 })
/**
 * Issue 438, stage 2: each a uniform, off in production and on in the beta for the owner to judge.
 * cloudBaseSpread: how far a column's base and top follow its weather (a moist sheet lower, dry
 * cumulus higher, a tower well over the deck). 0 is one flat base, as before.
 * cloudBreakup: a slow warp, a lean with the wind and a kind's own proportions, so the deck's
 * noise tiles do not line up from orbit.
 * cloudOutflow: the mid layer gathers in the lee of high ground and storms, the cirrus streams
 * off storm tops. 0 spreads both evenly round the planet.
 */
export const postCloudBaseSpread = defineParam<number>({ id: 'post.cloudBaseSpread', label: 'Cloud heights follow the weather (preview)', group: g, scope: c, default: 0.95, min: 0, max: 1, step: 0.05 })
export const postCloudStarlight = defineParam<number>({ id: 'post.cloudStarlight', label: 'Night-side cloud indirect starlight (0 off, 1 default, 2 bright)', group: g, scope: c, default: 1, min: 0, max: 2, step: 0.05 })
export const postCloudBreakup = defineParam<number>({ id: 'post.cloudBreakup', label: 'Cloud pattern breakup from orbit (preview)', group: g, scope: c, default: 1, min: 0, max: 1, step: 0.05 })
/** Issue 438, stage 3 (world-scoped: it lays out the weather everyone in a room shares). */
export { postCloudFogBridge } from '../../../shared/previewParams'
export const postCloudOutflow = defineParam<number>({ id: 'post.cloudOutflow', label: 'High cloud gathers round storms and peaks (preview)', group: g, scope: c, default: 1, min: 0, max: 1, step: 0.05 })
export const postAORadius = defineParam({ id: 'post.aoRadius', label: 'Ambient occlusion radius (m)', group: g, scope: c, default: 1.5, min: 0.2, max: 6, step: 0.1 })
/** Screen-space contact shadows: off by default (#672 double-shadow fix), kept tunable for diagnostics/opt-in. */
export const postContact = defineParam({ id: 'post.contact', label: 'Contact shadows', group: g, scope: c, default: 0, min: 0, max: 1, step: 0.05, deferred: true })
/**
 * Contact shadows' march (ContactShadowNode.ts, issue 488). Each a uniform: dragging one rebuilds
 * nothing. Length is how far toward the sun each pixel looks for something in the way; steps are
 * the samples along it; the shadow fades out by the far distance; thickness is how deep behind
 * its front an occluder is taken to be; bias lifts each ray off its surface, per metre away.
 */
export const postContactLength = defineParam({ id: 'post.contactLength', label: 'Contact shadow length (m)', group: g, scope: c, default: 0.5, min: 0.1, max: 2, step: 0.05 })
export const postContactSteps = defineParam({ id: 'post.contactSteps', label: 'Contact shadow samples', group: g, scope: c, default: 12, min: 4, max: 32, step: 1 })
export const postContactFar = defineParam({ id: 'post.contactFar', label: 'Contact shadows fade out by (m)', group: g, scope: c, default: 60, min: 10, max: 200, step: 5 })
export const postContactThickness = defineParam({ id: 'post.contactThickness', label: 'Contact shadow occluder thickness (m)', group: g, scope: c, default: 0.3, min: 0.05, max: 2, step: 0.05 })
export const postContactBias = defineParam({ id: 'post.contactBias', label: 'Contact shadow lift off the surface (per metre away)', group: g, scope: c, default: 0.002, min: 0, max: 0.01, step: 0.0005 })

export const postDebug = defineParam({ id: 'post.debug', label: 'Debug view: 0 off, 1 occlusion, 2 contact shadows, 3 sun shaft openness (blue: sun disc seen), 4 to 9 contact march inputs (constant, sun facing, normal y, weight, any occluder, distance)', group: g, scope: c, default: 0, min: 0, max: 9, step: 1, deferred: true })
export const postToneMap = defineParam<number>({ id: 'post.toneMap', label: 'Tone mapping: 0 ACES, 1 AgX, 2 Neutral', group: g, scope: c, default: 1, min: 0, max: 2, step: 1, deferred: true })


export const postHeat = defineParam({ id: 'post.heat', label: 'Heat shimmer over lava', group: g, scope: c, default: 0, min: 0, max: 2, step: 0.05, deferred: true })

/**
 * Underwater murk focus: water scatters light a little off its path, so what is seen through
 * more of it is softer as well as dimmer. The chain blurs each pixel by the metres of water
 * along its sight line (ending at the surface for a sight line that leaves the water), sharp
 * within post.underwaterFocusNear and fully soft past post.underwaterFocusFar. Drawn only
 * while the camera is in water: above it the pass is not redrawn and its composite is skipped.
 * 0 removes it from the pipeline. Enabled by default
 * at High, Cinematic and Ultra via PRESET_TABLE (issue 332).
 */
export const postUnderwaterFocus = defineParam<number>({ id: 'post.underwaterFocus', label: 'Underwater murk focus (distance blur)', group: g, scope: c, default: 0.55, min: 0, max: 1.5, step: 0.05, deferred: true })
export const postUnderwaterFocusScale = defineParam({ id: 'post.underwaterFocusScale', label: 'Underwater focus resolution scale', group: g, scope: c, default: 0.5, min: 0.25, max: 0.5, step: 0.25, deferred: true })
export const postUnderwaterFocusNear = defineParam({ id: 'post.underwaterFocusNear', label: 'Underwater focus: sharp within (m of water)', group: g, scope: c, default: 9, min: 1, max: 40, step: 0.5 })
export const postUnderwaterFocusFar = defineParam({ id: 'post.underwaterFocusFar', label: 'Underwater focus: fully soft past (m of water)', group: g, scope: c, default: 32, min: 10, max: 150, step: 1 })
/**
 * Width of the murk focus, in pixels of a 900 pixel tall picture (issue 501, the owner on
 * 9 December 2026: "I like how things look more blurry in the distance right after I enter
 * the water ... leave it on all the time"). 0 is the narrow blur that shipped before: at most
 * 1.2 texels of its reduced picture, 2.4 pixels at half resolution. Above 0 the reduced
 * picture is first averaged over 4 by 4 source pixels and the blur spreads up to this width,
 * held to the widest spacing that leaves no gaps between its taps (4 x scale + 0.5 texels:
 * 5 source pixels at half resolution, 6 at quarter), so it cannot ring or band. A uniform: a
 * live slider. The gentler mix and width chosen for #564 keep the bed soft at distance without
 * burying nearby detail.
 */
export const postUnderwaterFocusWidth = defineParam({ id: 'post.underwaterFocusWidth', label: 'Underwater focus: blur width (pixels, 0 the narrow blur)', group: g, scope: c, default: 3, min: 0, max: 8, step: 0.5 })

/**
 * Volumetric fog (issues 328 and 357; src/fx/post/volumetricFog.ts): the air along each sight
 * line, lit where the sun reaches it and dark in the shadow of ridges, volcanoes, arches and
 * monoliths, so the light between them shows as beams. It shades the haze and fog banks the
 * scene already draws and adds a sunlit mist of its own. A sub-resolution march, filtered and
 * brought to full resolution depth-aware. Enabled by default, and only where a level gives it
 * steps: Cinematic and Ultra (PRESET_TABLE).
 * 0 removes it from the pipeline. Steps and scale are part of the graph; the rest are uniforms,
 * free to drag.
 */
export const postVolumetricFog = defineParam({ id: 'post.volumetricFog', label: 'Volumetric fog and sun shafts', group: g, scope: c, default: 1, min: 0, max: 2, step: 0.05, deferred: true })
/**
 * Which sun shaft look (issue 357; src/world/weather/shaftLooks.ts): 1 crisp alpine rays,
 * 2 golden hour beams, 3 volcano and monument shafts, 0 the sliders below alone. A look scales
 * the sliders through uniforms, so changing it builds nothing.
 */
export const postVolumetricFogLook = defineParam({ id: 'post.volumetricFogLook', label: 'Sun shaft look: 1 crisp, 2 golden, 3 dramatic, 0 sliders only', group: g, scope: c, default: 1, min: 0, max: 3, step: 1 })
/** Steps each sight line takes. Levels own it (PRESET_TABLE): 0 below Cinematic, which is off. */
export const postVolumetricFogSteps = defineParam({ id: 'post.volumetricFogSteps', label: 'Volumetric fog march steps (0 off)', group: g, scope: c, default: 12, min: 0, max: 24, step: 4, deferred: true })
/**
 * The froxel volume (issue 403, stage 2a; froxelFog.ts): headlights scattering in the mist, in three
 * dimensions. On by default (1) on beta and production (#680). A level owns whether it runs
 * through post.froxelSlices.
 */
export const postFroxelFog = defineParam({ id: 'post.froxelFog', label: 'Headlight beams as light in the mist (preview)', group: g, scope: c, default: 1, min: 0, max: 1, step: 1, deferred: true })
export const postFroxelSun = defineParam<number>({ id: 'post.froxelSun', label: 'Sun and moon scattering in the froxel volume (preview)', group: g, scope: c, default: 1, min: 0, max: 1, step: 1, deferred: true })
/** Slabs of depth in the froxel volume. Levels own it (PRESET_TABLE): 0 below Cinematic, which is off. */
export const postFroxelSlices = defineParam({ id: 'post.froxelSlices', label: 'Froxel volume depth slices (0 off)', group: g, scope: c, default: 48, min: 0, max: 64, step: 8, deferred: true })
/** How bright a lamp's beam is in the mist, on top of the lamp's own brightness. */
export const postFroxelLampGain = defineParam<number>({ id: 'post.froxelLampGain', label: 'Froxel volume: beam brightness in mist', group: g, scope: c, default: 48, min: 0, max: 400, step: 1 })
/** How much brighter a beam is seen looking back along it toward the lamp than from the side or behind (0 the same). */
export const postFroxelLampForward = defineParam({ id: 'post.froxelLampForward', label: 'Froxel volume: forward scattering', group: g, scope: c, default: 0.25, min: 0, max: 0.95, step: 0.05 })
/**
 * How much of its painted cone a headlight keeps, seen from the side, where the froxel volume draws the
 * beam too (#860). Light added up along the line of sight finds little depth across a beam, so from the
 * side the volume alone is far dimmer than the cone. The part kept falls to almost nothing head on and
 * from behind (cones.ts keptShare), where the two already match and more would be glare (#673). 0 keeps none.
 */
export const postFroxelBeamKeep = defineParam<number>({ id: 'post.froxelBeamKeep', label: 'Froxel volume: beam kept from the side (0 none, preview)', group: g, scope: c, default: 0, min: 0, max: 1, step: 0.05 })
/**
 * Headlight beams added up exactly along each line of sight (#860, beamSum.ts) in place of the froxel
 * volume's own, where the volume draws them: their brightness against the painted cones'. 0 builds none.
 * The owner chose a third on 25 December 2026, from pictures drawn at 0.33 on the desktop. Phones and tablets
 * hold 0 (core/quality.ts). Part of the post graph's key by being above 0; its value is live.
 */
export const postBeamSum = defineParam<number>({ id: 'post.beamSum', label: 'Froxel volume: headlight beams summed exactly (0 off)', group: g, scope: c, default: 0.33, min: 0, max: 1, step: 0.01, deferred: true })
export const postVolumetricFogScale = defineParam({ id: 'post.volumetricFogScale', label: 'Volumetric fog resolution scale', group: g, scope: c, default: 0.3, min: 0.25, max: 0.35, step: 0.05, deferred: true })
/** The pass's own mist, on top of the scene's haze: extinction per metre at sea level. It glows where the sun is on it. */
export const postVolumetricFogDensity = defineParam({ id: 'post.volumetricFogDensity', label: 'Volumetric fog added mist at sea level (per m)', group: g, scope: c, default: 0.00035, min: 0, max: 0.004, step: 0.00005 })
/** Metres above the sea over which the fog thins to a third: low pools it in valleys. */
export const postVolumetricFogHeight = defineParam({ id: 'post.volumetricFogHeight', label: 'Volumetric fog height falloff (m)', group: g, scope: c, default: 200, min: 10, max: 600, step: 5 })
/** Who draws the added mist (#954, world/weather/mistLayer.ts). Part of the post graph's key; a player's change is prepared behind the settings veil (core/quality.ts). */
export const postMistMatch = defineParam<number>({ id: 'post.mistMatch', label: 'Added mist: 0 upper levels only, 1 every level, 2 none (preview)', group: g, scope: c, default: 0, min: 0, max: 2, step: 1, deferred: true })
export const postVolumetricFogDistance = defineParam({ id: 'post.volumetricFogDistance', label: 'Volumetric fog reach (m)', group: g, scope: c, default: 900, min: 100, max: 1000, step: 10 })
/** Henyey-Greenstein g: 0 scatters evenly, toward 1 the beams gather round the sun and the rest of the sky stays clear. */
export const postVolumetricFogAnisotropy = defineParam({ id: 'post.volumetricFogAnisotropy', label: 'Volumetric fog forward scattering (g)', group: g, scope: c, default: 0.62, min: 0, max: 0.9, step: 0.01 })
/**
 * How brightly sunlit air glows. The air scatters this many times the light its own thin mist
 * would: the beams are bright without the mist being thick enough to wash out what is behind.
 */
export const postVolumetricFogShafts = defineParam({ id: 'post.volumetricFogShafts', label: 'Volumetric fog glow of sunlit air', group: g, scope: c, default: 9, min: 0, max: 40, step: 0.1 })
/**
 * How dark haze in shadow is drawn. The scene's haze and fog banks and the sky's glow are drawn
 * as if nothing shaded the air, so where a ridge or a monolith shades them the pass takes the
 * sun's light back out: this share of the shadowed haze's light, toward the sun. This is what
 * draws a trough between beams. 0 leaves only the glow of sunlit mist.
 */
export const postVolumetricFogShade = defineParam({ id: 'post.volumetricFogShade', label: 'Volumetric fog shadow shaft depth', group: g, scope: c, default: 1.2, min: 0, max: 2, step: 0.05 })
/** The sky's light in the fog, as a share of the horizon's colour: the mist seen in shadow. */
export const postVolumetricFogAmbient = defineParam({ id: 'post.volumetricFogAmbient', label: 'Volumetric fog sky fill', group: g, scope: c, default: 0.15, min: 0, max: 1, step: 0.01 })
/**
 * How the march's steps gather toward the camera: 1 spaces them evenly, 2 puts half of them in
 * the nearest quarter of the reach. Near steps are what find a monolith's or an arch's shadow.
 */
export const postVolumetricFogNear = defineParam({ id: 'post.volumetricFogNear', label: 'Volumetric fog steps gathered near (1 even)', group: g, scope: c, default: 1.7, min: 1, max: 3, step: 0.05 })

export const postBiomeLooks = defineParam<number>({ id: 'post.biomeLooks', label: 'Biome colour grades', group: g, scope: c, default: 1, min: 0, max: 1, step: 1 })
export const postLook = defineParam({ id: 'post.look', label: 'Planet colour look', group: g, scope: c, default: 1, min: 0, max: 2, step: 0.05 })
export const postContrast = defineParam({ id: 'post.contrast', label: 'Contrast', group: g, scope: c, default: 0, min: -0.5, max: 0.5, step: 0.01 })
export const postSaturation = defineParam({ id: 'post.saturation', label: 'Saturation', group: g, scope: c, default: 1, min: 0, max: 2, step: 0.01 })
export const postWarmth = defineParam({ id: 'post.warmth', label: 'Warmth', group: g, scope: c, default: 0, min: -1, max: 1, step: 0.01 })
/**
 * How much of the slope at black the planet's grade takes away is given back by day (#1080). The S curve keeps
 * 1 minus its contrast of a dark tone (0.18 on Fire, 0.34 on Alpine, 0.45 on Desert), so shaded slopes there turned
 * black under a bright sky. Only the darkest tones ease, by the brightest channel, so lit rock, snow, sky and lava
 * stay; none at dusk, by night or deep in a cave (looks.ts shadowToeNow). A world with little contrast of its own
 * hardly changes. The default is the owner's "Medium", 27 December 2026. 0 builds the shader without it.
 */
export const postShadowToe = defineParam({ id: 'post.shadowToe', label: 'Readable shade by day (0 off)', group: g, scope: c, default: 0.7, min: 0, max: 1, step: 0.05, deferred: true })
export const postVignette = defineParam({ id: 'post.vignette', label: 'Vignette', group: g, scope: c, default: 0.3, min: 0, max: 1, step: 0.01 })
export const postGrain = defineParam({ id: 'post.grain', label: 'Film grain', group: g, scope: c, default: 0.35, min: 0, max: 2, step: 0.05 })

/** `?post=1` turns post effects on for this page load and `?post=0` off, for checks and comparisons. */
export function postOverride(search: string): boolean | undefined {
  const value = new URLSearchParams(search).get('post')
  if (value === null) return undefined
  return value !== '0' && value !== 'false' && value !== 'off'
}
/**
 * The cinematic look in one switch, for the owner to compare: the post chain plus the
 * light rig's ground bounce, the Weather Lab's aerial perspective and the Terrain Lab's
 * material sliders. Normal entry uses these defaults too; this remains a comparison preset.
 */
export const CINEMATIC: Readonly<Record<string, number | boolean>> = {
  'post.on': true, 'light.bounce': 1, 'weather.aerial': 1,
  'terrain.detailNormal': 1, 'terrain.surfaceResponse': 0.5, 'terrain.macroColour': 1, 'terrain.accent': 1,
}

if (typeof location !== 'undefined') {
  const on = postOverride(location.search)
  if (on !== undefined) params.set(postOn.def.id, on)
  // ?cinematic=1. Applied after every module has registered its sliders (unknown ids are
  // ignored by params.set, so the order of imports cannot drop one silently: retry once).
  if (new URLSearchParams(location.search).has('cinematic')) {
    const apply = () => { for (const [id, v] of Object.entries(CINEMATIC)) params.set(id, v) }
    apply()
    setTimeout(apply, 0)
  }
}
