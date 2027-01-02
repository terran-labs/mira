/**
 * Link switches for finding the black flashes on the owner's iPhone (Safari WebGPU, November 2026).
 *
 * His tests: flashes at Medium and High, none at Low set by hand, none at ?webgl=1, the same with
 * Liquid glass on or off. So something on at Medium and off at Low, on WebGPU only. Each switch
 * below turns one Medium difference back to its Low value (or removes a suspect outright) so he
 * can change one thing at a time from a link, and ?blank=1 puts the blank-frame recorder on
 * screen with a Test flash control that shows whether the recorder can see on his Safari.
 *
 * Read once at start from the address. Absent, nothing here changes anything. Every switch that
 * is on is named in the copied Diagnostics report (flashSwitchLine), with ?gfx=N, ?diag=1 and
 * ?webgl=1, which are read elsewhere. They combine freely.
 *
 *   ?blank=1      the recorder on, its counter on screen, and a Test flash control
 *   ?shadows=0    no sun shadows (gfx.shadowQuality 0, as at Low)
 *   ?shadows=1    sun shadows on where they are not yet proven (see gateSunShadows below)
 *   ?shading=0    plain vehicle materials (gfx.vehicleShading 0, as at Low)
 *   ?post=base    the post chain's base tier (the look pass only, as at Low): no sun shaft passes
 *   ?post=off     no post chain: the scene straight to the canvas (implies flat interface glass)
 *   ?samples=1    the scene without multisampling (antialias off: one sample)
 *   ?samples=4    force 4x multisampling on phones and tablets where it is held off by default
 *   ?lowrest=1    the other Medium differences at their Low values: water ripple size, fog
 *                 bank samples, ground cover, tyre mark life
 *   ?freeze=1     the quality governor frozen: no rung, level or bot steps, render scale fixed
 *   ?ui=flat      Flat interface glass for this visit; the saved choice is kept
 *   ?frameCanary=1      count WebGPU command buffers the browser accepted and never ran
 *                       (core/frameCanary.ts), on screen in the ?blank=1 counter box
 *   ?canvasAlpha=opaque  the canvas configured opaque (three's alpha false): another WebKit
 *                       compositing path for the drawn frame
 *   ?presentHold=1      no new frame while the previous frame's GPU work is unfinished
 *                       (Game.ts), so at most one frame is in flight
 *   ?canvasBackdrop=1   a magenta page behind the canvas in play: a frame shown with nothing
 *                       drawn in it (transparent) flashes magenta, not black
 *   ?frameProbe=1       what our passes drew, frame by frame: the scene image and the canvas read
 *                       back on the GPU and classified (core/frameProbe.ts), in the same counter box
 *   ?shadowCascades=1   one sun shadow cascade instead of the level's two or three
 *   ?shadowMap=512      a fixed sun shadow cascade size: 512, 1024 or 2048
 *   ?shadowColor=0      depth-only sun shadow maps: no colour target or attachment per cascade
 *   ?shadowFilter=hard  basic shadow maps: one depth compare, no filtering
 *   ?shadowFade=0       no blend between sun shadow cascades
 *   ?presentLate=1      the canvas texture taken at the end of the frame and filled with one copy
 *                       (core/presentLate.ts), not taken first and held across the frame
 *   ?frameCap=30        in play, draw at most every 30 ms: about 30 frames a second
 *   ?textures=16        hold the graphics device to the 16 textures per shader every device allows
 *                       (core/textureBudget.ts), so the ground's fallback shows: three sun cascades at Ultra
 *                       on a computer, and lava worlds there without photographs; a phone looks the same
 *   ?shadowUpdate=once  sun shadow maps drawn once and then reused (and again on a level change)
 *   ?shadowUpdate=2     sun shadow maps drawn every second frame
 *   ?pbrRocks=0         procedural terrain and boulder rock shaders instead of KTX2 PBR packs (#762)
 *   ?fissureFloor=off   no glowing fissures on Fire and Seam ground (#898)
 *   ?arch=1             the world arch standing, in a room this visit opens (world/arch/archLink.ts)
 *   ?capture=1          capture mode for filming (tools/cinema.mjs): nothing on the page but the
 *                       canvas, no interface glass in the picture, and the game's frame clock
 *                       driven from outside (Game.beginCapture, core/clock.ts)
 * The five shadow switches shape how shadows are drawn, not whether: with shadows off (Low, ?shadows=0,
 * or the device gate below) they change nothing. They are build choices of the shadow node, not
 * level-owned parameters, so they are read here and applied where the shadow is built
 * (world/Environment.ts, Game.ts), not held through pins(). All take effect after a reload.
 *
 * The value of a pinned parameter is applied after every level change too (QualityController
 * write), and never saved.
 */
import type { ParamValue } from '../../shared/params'
import { resolveVanityAlias } from '../../shared/vanityAliases'
import { graphicsOverride } from './renderOptions'

export interface FlashSwitches {
  blank: boolean
  shadows0: boolean
  shadows1: boolean
  shading0: boolean
  post: 'base' | 'off' | null
  samples1: boolean
  samples4: boolean
  lowRest: boolean
  freeze: boolean
  uiFlat: boolean
  frameCanary: boolean
  hitchTrace: boolean
  frameProbe: boolean
  canvasOpaque: boolean
  presentHold: boolean
  canvasBackdrop: boolean
  /** Sun shadow cascades for every level, or null for the level's own. */
  shadowCascades: number | null
  /** Sun shadow cascade size for every level, or null for the level's own. */
  shadowMap: 512 | 1024 | 2048 | null
  shadowColor0: boolean
  shadowHard: boolean
  shadowFade0: boolean
  presentLate: boolean
  frameCap30: boolean
  textures16: boolean
  shadowOnce: boolean
  shadowEvery2: boolean
  /** The small things' air read per pixel instead of from the air volume (#771). */
  airVolume0: boolean
  /** ?pbrRocks=0: procedural terrain and boulder rock shaders instead of KTX2 PBR packs (#762). */
  pbrRocks0: boolean
  /** No glowing fissures on Fire and Seam ground: tells a fault of theirs from one of the ground under them (#898). */
  fissures0: boolean
  /** ?snowDeform=1: 512x512 toroidal snow-rut deformation buffer and snow shading probe on Desktop High/Ultra Glacial and Alpine (#1576). */
  snowDeform1: boolean
  /** ?gpuGrass=1: opt-in WebGPU Desktop High/Ultra hierarchical 32x32 compute tile culling and 4-byte drawIndirect IDs for primary grass (#1659). */
  gpuGrass1: boolean
  /** ?sandCraft=0: revert Desert aeolian sand ripples, powder/crust roughness split, and bufferless sand gusts (#1430). */
  sandCraft0: boolean
  /** ?skyComputePmrem=1: single-pass WebGPU compute GGX PMREM prefilter for SkyEnvironmentMap (#1658). */
  skyComputePmrem1: boolean
  /** ?ao=gtvbao: cosine-weighted visibility-bitmask GT-VBAO probe in place of GTAO where AO is enabled (#1656). */
  aoGtvbao: boolean
  /** ?arch=1 (#993): the world arch stands from the start, in a room of this visit's own (world/arch/archLink.ts). */
  arch: boolean
  /** ?waterLean=0: revert water sun glitter, grazing reflection tilt, and aged foam streaks to pre-LEAN shading (#1431). */
  waterLean0: boolean
  /** Keep the original split and blur, bypass the capillary optics and drain. */
  meniscus0: boolean
  vehicleShade0: boolean
  riftView0: boolean
  seaIceGlint0: boolean
  /** ?fireBlackbody=0..3: force legacy fire ramps (0) or pin a CIE 1931 Planck blackbody variant (1..3); null follows lava.fireBlackbody (#1577). */
  fireBlackbody: 0 | 1 | 2 | 3 | null
  /** ?vehicleReflections=0..3: pin vehicle reflection prototype mode (0 baseline, 1 brushed+horizon, 2 local probe, 3 probe+SSR, #2105). */
  vehicleReflections: 0 | 1 | 2 | 3 | null
  /** ?vehicleProbe=0 / ?vehicleProbe=1: disable or force the local CubeCamera vehicle reflection probe (#2105). */
  vehicleProbe0: boolean
  vehicleProbe1: boolean
  /** Keep pipeline requests and hand them over at the tap (1), or not (0), whatever the setting says (#904, Game.ts). */
  tapPipes: 0 | 1 | null
  /** ?ddgi=0 / ?ddgi=1: disable or force 2-cascade toroidal DDGI outdoor GI (#1339). */
  ddgi0: boolean
  ddgi1: boolean
  /** ?causticMap=0 / ?causticMap=1: keep the traced caustic map off, or ask for it at every level a capable desktop draws (#1469). */
  causticMap0: boolean
  causticMap1: boolean
  wakeCaustics0: boolean
  wakeCaustics1: boolean
  /** Physical heightfield cell spacing override for this visit (2 m or 4 m, #1352). */
  gridStep: 2 | 4 | null
  /** The sky's shader with its variables where three writes them (#1477, skyVariables.ts). */
  skyVars0: boolean
  /** Compare the chase camera with every cave and escape angle checked (#1533). */
  cameraCaves0: boolean
  ownEdges0: boolean
  /** Shaders nobody sees at the landing: asked for last under the cover, not waited for, or not. Null leaves gfx.lateShaders to decide (#1477). */
  lateShaders: 0 | 1 | null
  /** ?capture=1: filming (tools/cinema.mjs). Hides every element but the canvas; read once at start. */
  capture: boolean
  /** Not flash switches, but named in the same report line so every switch that is on is named. */
  gfx: number | undefined
  /** ?meet=<animal> (world/linkStart.ts): the visit starts beside it. As typed. */
  meet?: string
  diag: boolean
  webgl: boolean
}

/** Low's values for the level-owned parameters ?lowrest=1 holds (quality.ts PRESET_TABLE, column 1). */
export const LOW_REST: Readonly<Record<string, ParamValue>> = {
  'water.rippleSize': 64,
  'water.detail': false,
  'gfx.fogBanks': 1,
  'cover.density': 0.3,
  'cover.reach': 0.45,
  'cover.detail': 12,
  'cover.flowers': 0.5,
  'cover.bend': false,
  'cover.nightLife': 0,
  'gfx.tyreMarks.life': 0.6,
}

const on = (q: URLSearchParams, name: string, value = '1') => q.get(name) === value

export function readFlashSwitches(search: string, pathname = ''): FlashSwitches {
  const q = new URLSearchParams(search)
  const post = q.get('post')
  const shadowMap = q.get('shadowMap')
  const gridStep = q.get('gridStep')
  const fb = q.get('fireBlackbody')
  const vr = q.get('vehicleReflections')
  const vanityMeet = !q.get('meet') && !['room', 'seed', 'world', 'forge'].some(key => q.has(key))
    ? resolveVanityAlias(pathname)?.meet
    : undefined
  return {
    blank: on(q, 'blank'),
    shadows0: on(q, 'shadows', '0'),
    shadows1: on(q, 'shadows', '1'),
    shading0: on(q, 'shading', '0'),
    post: post === 'base' || post === 'off' ? post : null,
    samples1: on(q, 'samples'),
    samples4: on(q, 'samples', '4'),
    lowRest: on(q, 'lowrest'),
    freeze: on(q, 'freeze'),
    // The post chain draws the Liquid glass; without it the interface takes Flat glass.
    uiFlat: q.get('ui') === 'flat' || post === 'off',
    frameCanary: on(q, 'frameCanary'),
    hitchTrace: on(q, 'hitchTrace'),
    frameProbe: on(q, 'frameProbe'),
    canvasOpaque: q.get('canvasAlpha') === 'opaque',
    presentHold: on(q, 'presentHold'),
    canvasBackdrop: on(q, 'canvasBackdrop'),
    shadowCascades: on(q, 'shadowCascades') ? 1 : null,
    shadowMap: shadowMap === '512' ? 512 : shadowMap === '1024' ? 1024 : shadowMap === '2048' ? 2048 : null,
    shadowColor0: on(q, 'shadowColor', '0'),
    shadowHard: q.get('shadowFilter') === 'hard',
    shadowFade0: on(q, 'shadowFade', '0'),
    presentLate: on(q, 'presentLate'),
    frameCap30: on(q, 'frameCap', '30'),
    textures16: on(q, 'textures', '16'),
    shadowOnce: on(q, 'shadowUpdate', 'once'),
    shadowEvery2: on(q, 'shadowUpdate', '2'),
    airVolume0: on(q, 'airVolume', '0'),
    pbrRocks0: on(q, 'pbrRocks', '0'),
    fissures0: on(q, 'fissureFloor', 'off'),
    snowDeform1: on(q, 'snowDeform', '1'),
    gpuGrass1: on(q, 'gpuGrass', '1'),
    sandCraft0: on(q, 'sandCraft', '0'),
    skyComputePmrem1: on(q, 'skyComputePmrem', '1'),
    aoGtvbao: on(q, 'ao', 'gtvbao'),
    arch: on(q, 'arch'),
    waterLean0: on(q, 'waterLean', '0'),
    meniscus0: on(q, 'water.meniscus', '0'),
    vehicleShade0: on(q, 'vehicleShade', '0'),
    riftView0: on(q, 'riftView', '0'),
    seaIceGlint0: on(q, 'seaIceGlint', '0'),
    fireBlackbody: fb === '0' ? 0 : fb === '1' ? 1 : fb === '2' ? 2 : fb === '3' ? 3 : null,
    vehicleReflections: vr === '0' ? 0 : vr === '1' ? 1 : vr === '2' ? 2 : vr === '3' ? 3 : null,
    vehicleProbe0: on(q, 'vehicleProbe', '0'),
    vehicleProbe1: on(q, 'vehicleProbe', '1'),
    tapPipes: on(q, 'tapPipes') ? 1 : on(q, 'tapPipes', '0') ? 0 : null,
    ddgi0: on(q, 'ddgi', '0'),
    ddgi1: on(q, 'ddgi', '1'),
    causticMap0: on(q, 'causticMap', '0'),
    causticMap1: on(q, 'causticMap', '1'),
    wakeCaustics0: on(q, 'wakeCaustics', '0'),
    wakeCaustics1: on(q, 'wakeCaustics', '1'),
    gridStep: gridStep === '2' ? 2 : gridStep === '4' ? 4 : null,
    skyVars0: on(q, 'skyVars', '0'),
    cameraCaves0: on(q, 'cameraCaves', '0'),
    ownEdges0: on(q, 'ownEdges', '0'),
    lateShaders: on(q, 'lateShaders') ? 1 : on(q, 'lateShaders', '0') ? 0 : null,
    capture: on(q, 'capture'),
    gfx: graphicsOverride(search),
    meet: q.get('meet') || vanityMeet || undefined,
    diag: on(q, 'diag'),
    // Game.ts starts WebGL 2 on any ?webgl, whatever its value.
    webgl: q.has('webgl'),
  }
}

/** Parameters held at a value for this visit, whatever the level says. */
export function pinnedParams(s: FlashSwitches): Record<string, ParamValue> {
  const out: Record<string, ParamValue> = {}
  if (s.shadows0) out['gfx.shadowQuality'] = 0
  if (s.shading0) out['gfx.vehicleShading'] = 0
  if (s.ddgi0) out['gfx.ddgi'] = 0
  else if (s.ddgi1) out['gfx.ddgi'] = 1
  if (s.causticMap0) out['water.causticMap'] = 0
  else if (s.causticMap1) out['water.causticMap'] = 1
  if (s.wakeCaustics0) out['water.wakeCaustics'] = 0
  else if (s.wakeCaustics1) out['water.wakeCaustics'] = 1
  if (s.vehicleReflections !== null) out['gfx.vehicleReflections'] = s.vehicleReflections
  if (s.vehicleProbe0) out['gfx.vehicleProbe'] = 0
  else if (s.vehicleProbe1) out['gfx.vehicleProbe'] = 1
  if (s.lowRest) Object.assign(out, LOW_REST)
  return out
}

/** For the copied report: which switches were on. */
export function flashSwitchNames(s: FlashSwitches): string[] {
  const out: string[] = []
  if (s.blank) out.push('blank=1')
  if (s.shadows0) out.push('shadows=0')
  if (s.shadows1) out.push('shadows=1')
  if (s.shading0) out.push('shading=0')
  if (s.post) out.push('post=' + s.post)
  if (s.samples1) out.push('samples=1')
  if (s.samples4) out.push('samples=4')
  if (s.lowRest) out.push('lowrest=1')
  if (s.freeze) out.push('freeze=1')
  if (s.uiFlat) out.push('ui=flat')
  if (s.frameCanary) out.push('frameCanary=1')
  if (s.frameProbe) out.push('frameProbe=1')
  if (s.hitchTrace) out.push('hitchTrace=1')
  if (s.canvasOpaque) out.push('canvasAlpha=opaque')
  if (s.presentHold) out.push('presentHold=1')
  if (s.canvasBackdrop) out.push('canvasBackdrop=1')
  if (s.shadowCascades) out.push('shadowCascades=' + s.shadowCascades)
  if (s.shadowMap) out.push('shadowMap=' + s.shadowMap)
  if (s.shadowColor0) out.push('shadowColor=0')
  if (s.shadowHard) out.push('shadowFilter=hard')
  if (s.shadowFade0) out.push('shadowFade=0')
  if (s.presentLate) out.push('presentLate=1')
  if (s.frameCap30) out.push('frameCap=30')
  if (s.textures16) out.push('textures=16')
  if (s.shadowOnce) out.push('shadowUpdate=once')
  if (s.shadowEvery2) out.push('shadowUpdate=2')
  if (s.airVolume0) out.push('airVolume=0')
  if (s.pbrRocks0) out.push('pbrRocks=0')
  if (s.fissures0) out.push('fissureFloor=off')
  if (s.snowDeform1) out.push('snowDeform=1')
  if (s.gpuGrass1) out.push('gpuGrass=1')
  if (s.sandCraft0) out.push('sandCraft=0')
  if (s.skyComputePmrem1) out.push('skyComputePmrem=1')
  if (s.aoGtvbao) out.push('ao=gtvbao')
  if (s.arch) out.push('arch=1')
  if (s.waterLean0) out.push('waterLean=0')
  if (s.meniscus0) out.push('water.meniscus=0')
  if (s.vehicleShade0) out.push('vehicleShade=0')
  if (s.riftView0) out.push('riftView=0')
  if (s.seaIceGlint0) out.push('seaIceGlint=0')
  if (s.fireBlackbody !== null) out.push('fireBlackbody=' + s.fireBlackbody)
  if (s.vehicleReflections !== null) out.push('vehicleReflections=' + s.vehicleReflections)
  if (s.vehicleProbe0) out.push('vehicleProbe=0')
  if (s.vehicleProbe1) out.push('vehicleProbe=1')
  if (s.tapPipes !== null) out.push('tapPipes=' + s.tapPipes)
  if (s.ddgi0) out.push('ddgi=0')
  if (s.ddgi1) out.push('ddgi=1')
  if (s.causticMap0) out.push('causticMap=0')
  if (s.causticMap1) out.push('causticMap=1')
  if (s.wakeCaustics0) out.push('wakeCaustics=0')
  if (s.wakeCaustics1) out.push('wakeCaustics=1')
  if (s.gridStep) out.push('gridStep=' + s.gridStep)
  if (s.skyVars0) out.push('skyVars=0')
  if (s.cameraCaves0) out.push('cameraCaves=0')
  if (s.ownEdges0) out.push('ownEdges=0')
  if (s.lateShaders !== null) out.push('lateShaders=' + s.lateShaders)
  if (s.capture) out.push('capture=1')
  if (s.gfx !== undefined) out.push('gfx=' + s.gfx)
  if (s.meet !== undefined) out.push('meet=' + s.meet)
  if (s.diag) out.push('diag=1')
  if (s.webgl) out.push('webgl=1')
  return out
}

export const flashSwitches: FlashSwitches = readFlashSwitches(
  typeof location === 'undefined' ? '' : location.search,
  typeof location === 'undefined' ? '' : location.pathname,
)
export const flashPins: Readonly<Record<string, ParamValue>> = pinnedParams(flashSwitches)

/**
 * Sun shadows on Safari WebGPU (v26.11.2305 stopgap). The owner's iPhone flashed the whole screen
 * black dozens of times a minute at Medium and High, and not at all with ?shadows=0, at Low (no
 * shadows) or on WebGL 2 (23 November 2026). Until the cause is found and proven fixed on such a
 * device, the cascaded sun shadow is held off on WebKit and touch devices running WebGPU, with
 * the same device test as the mid-pass copies (midPassCopy.ts). ?shadows=1 turns them back on for
 * the visit, to test a fix. Desktop Chromium and every WebGL 2 device keep their shadows.
 */
let shadowsUnproven = false
let shadowsGated = false
/** Set once the backend is known (QualityController.attachRenderer). */
export function gateSunShadows(webgpu: boolean, unproven: boolean, s: FlashSwitches = flashSwitches): void {
  shadowsUnproven = webgpu && unproven
  shadowsGated = shadowsUnproven && !s.shadows1
}

/**
 * The gate again after ?shadows=1 changes in play (Performance, Diagnostics, Field switches:
 * core/fieldSwitches.ts). The device was found when the renderer was attached; only the switch
 * changed, so this needs nothing from the renderer.
 */
export function regateSunShadows(s: FlashSwitches = flashSwitches): void { shadowsGated = shadowsUnproven && !s.shadows1 }
/** True on a device where sun shadows are not yet proven (whether or not ?shadows=1 lifts the gate). */
export function sunShadowsUnproven(): boolean { return shadowsUnproven }
/** Why a parameter is held: the link switch that holds it, or a device gate. */
export interface Pin { value: ParamValue; by: string }

/**
 * Every level-owned parameter held at a value for this visit, and why: the one place that says so,
 * read at run time. A link switch wins over a device gate (?shadows=0 holds shadows off either way).
 */
export function pins(s: FlashSwitches = flashSwitches): Record<string, Pin> {
  const held: Record<string, Pin> = {}
  if (shadowsGated) held['gfx.shadowQuality'] = { value: 0, by: 'device gate: sun shadows not yet proven on this device' }
  const by = (id: string) => id === 'gfx.shadowQuality' ? 'shadows=0' : id === 'gfx.vehicleShading' ? 'shading=0' : id === 'gfx.ddgi' ? (s.ddgi0 ? 'ddgi=0' : 'ddgi=1') : id === 'water.causticMap' ? (s.causticMap0 ? 'causticMap=0' : 'causticMap=1') : id === 'water.wakeCaustics' ? (s.wakeCaustics0 ? 'wakeCaustics=0' : 'wakeCaustics=1') : id === 'gfx.vehicleReflections' ? `vehicleReflections=${s.vehicleReflections}` : id === 'gfx.vehicleProbe' ? (s.vehicleProbe0 ? 'vehicleProbe=0' : 'vehicleProbe=1') : 'lowrest=1'
  for (const [id, value] of Object.entries(s === flashSwitches ? flashPins : pinnedParams(s))) held[id] = { value, by: 'link switch ?' + by(id) }
  return held
}

/** The value a level-owned parameter is held at for this visit, or undefined when it is free. */
export function pinnedValue(id: string): ParamValue | undefined {
  if (Object.hasOwn(flashPins, id)) return flashPins[id]
  if (shadowsGated && id === 'gfx.shadowQuality') return 0
  return undefined
}

/** For the copied report. */
export function sunShadowsLine(s: FlashSwitches = flashSwitches): string {
  return 'Sun shadows: ' + (s.shadows0 ? 'off: ?shadows=0' : shadowsGated ? 'off: not yet proven on this device'
    : shadowsUnproven ? 'on: ?shadows=1, though not yet proven on this device' : 'on')
}

/** A level's post tier, after ?post=base. (?post=off removes the chain instead: main.ts.) */
export function flashPostTier<T extends string>(tier: T): T | 'base' {
  return flashSwitches.post === 'base' && tier !== 'off' ? 'base' : tier
}

export function flashSwitchLine(s: FlashSwitches = flashSwitches): string {
  const names = flashSwitchNames(s)
  return 'Flash switches: ' + (names.length ? names.join(', ') : 'none')
}

/**
 * Whether the WebGPU/WebGL renderer enables 4x MSAA.
 * Phones and tablets default to single-sample passes because Medium..Ultra use Zero-MRT TAAU,
 * while Low, Minimal, and shed passes avoid 4x MSAA tile bandwidth and duplicate msaa=4 shader
 * compilation during entry. `?samples=1` forces 1x everywhere; `?samples=4` forces 4x on mobile.
 */
export function rendererAntialias(deviceClass: 'desktop' | 'tablet' | 'phone', s: FlashSwitches = flashSwitches): boolean {
  if (s.samples1) return false
  if (s.samples4) return true
  return deviceClass === 'desktop'
}
