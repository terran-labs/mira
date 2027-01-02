/**
 * The link switches (core/flashSwitches.ts) as switches in the running game: Performance,
 * Diagnostics, Field switches (the owner, 23 November 2026: "Is it possible to also have all of
 * these be checkboxes inside the performance card from inside the running game?").
 *
 * One list. FIELD_SWITCHES is every link switch that diagnoses the renderer: the rows, the copied
 * link, the report's "Flash switches" line and the README's field switch table (between its
 * field-switches markers) are all read from it, so a new switch is one entry here plus the
 * place in the game that acts on it.
 *
 * One state. `flashSwitches` is the only record: read from the address at start, changed here,
 * and every change is written back into the address (history.replaceState), so a reload keeps
 * the visit's switches and "Copy link" is the address itself. A box and its link switch cannot
 * disagree, because they are the same field.
 *
 * Nothing saved. This module writes to no storage. Pinned parameters reach the game only through
 * the quality controller's own write (QualityController.refreshPins), which is not recorded as
 * the player's override and so is never saved with the level; Flat glass for the visit goes
 * through setGlassForVisit, which skips the saved style. Close the tab and every switch is gone;
 * only a link that carries them brings them back.
 *
 * Live or not, read from where each switch acts:
 *  - live: shadows=0 and =1, shading, lowrest (pinned parameters, written again now; the sun
 *    shadow gate is worked out again from the device it already knows), post=base (the post
 *    chain asks for its tier every frame), post=off (the game takes or drops its post chain),
 *    freeze (the governor checks it every frame), ui=flat, blank (the recorder and its counter).
 *  - after a reload: samples=1 (antialias is fixed when the renderer is made, Game.ts), webgl=1
 *    (the backend is chosen then) and gpuTrace=1 (allocations are wrapped then, Game.ts).
 *  - not rows: gfx=N (a level for one load; the card's level picker does it live) and diag=1
 *    (it opens Diagnostics, where these rows are). They are kept in a copied link and named
 *    in the report like the rest.
 */
import { flashPins, flashSwitches, pinnedParams, pins, regateSunShadows, type FlashSwitches } from './flashSwitches'
import type { ParamValue } from '../../shared/params'

export type SwitchKey = 'blank' | 'shadows0' | 'shadows1' | 'shading0' | 'postBase' | 'postOff' | 'samples1' | 'samples4' | 'lowRest' | 'freeze' | 'uiFlat' | 'webgl' | 'gpuTrace' | 'gfx' | 'diag' | 'arch'
  | 'hitchTrace' | 'frameCanary' | 'frameProbe' | 'canvasOpaque' | 'presentHold' | 'canvasBackdrop' | 'shadowCascades' | 'shadowMap512' | 'shadowMap1024' | 'shadowMap2048' | 'shadowColor0' | 'shadowHard' | 'shadowFade0'
  | 'presentLate' | 'frameCap30' | 'shadowOnce' | 'shadowEvery2' | 'textures16' | 'airVolume0' | 'pbrRocks0' | 'fissures0' | 'snowDeform1' | 'gpuGrass1' | 'sandCraft0' | 'skyComputePmrem1' | 'aoGtvbao' | 'waterLean0' | 'seaIceGlint0' | 'fireBlackbody0' | 'tapPipes1' | 'tapPipes0' | 'ddgi0' | 'ddgi1' | 'causticMap0' | 'causticMap1' | 'wakeCaustics0' | 'wakeCaustics1' | 'gridStep2' | 'gridStep4' | 'skyVars0' | 'lateShaders1' | 'lateShaders0' | 'capture' | 'meet'
  | 'vehicleShade0'
  | 'riftView0'
  | 'cameraCaves0'
  | 'ownEdges0'
  | 'meniscus0'
  | 'vehicleReflections0'
  | 'vehicleReflections1'
  | 'vehicleReflections2'
  | 'vehicleReflections3'
  | 'vehicleProbe0'
  | 'vehicleProbe1'

/** How the rows group the switches; a group is a sub-heading. */
export type SwitchGroup = 'Graphics' | 'Sun shadows' | 'Renderer' | 'Interface' | 'Governor' | 'Recorder'

/**
 * One link switch. The single list (FIELD_SWITCHES): the rows, the copied link, the report's
 * names and the documentation table (fieldSwitchTable) are all read from it.
 */
export interface FieldSwitch {
  key: SwitchKey
  /** The name in the address, and the value that turns it on: ?name=value. */
  name: string
  value: string
  /** The values the documentation lists. */
  values: string
  /** In plain words, as the row says it. */
  label: string
  /** What it does, for the documentation table. */
  note: string
  /** True: it applies at once. False: it applies after a reload. */
  live: boolean
  group: SwitchGroup
  /** False: not a row of its own (a device gate's row forces it, or the card already does it). */
  row: boolean
  /** Entries that share a name and a choice are one row: a choice among their values, or none. */
  choice?: string
}

export const FIELD_SWITCHES: readonly FieldSwitch[] = [
  { key: 'shadows0', name: 'shadows', value: '0', values: '`0`', label: 'Sun shadows off', note: 'No sun shadows, as at Low, at every level.', live: true, group: 'Graphics', row: true },
  { key: 'shadows1', name: 'shadows', value: '1', values: '`1`', label: 'Sun shadows on where not yet proven', note: 'Sun shadows on where they are held off as not yet proven: WebGPU on Safari, iPhone, iPad and other touch devices. In play it is the sun shadow row under the device gates.', live: true, group: 'Graphics', row: false },
  { key: 'shading0', name: 'shading', value: '0', values: '`0`', label: 'Plain vehicle shading', note: 'Plain vehicle materials, as at Low, at every level.', live: true, group: 'Graphics', row: true },
  { key: 'postBase', name: 'post', value: 'base', values: '`base`', label: 'Post effects at their base tier', note: 'Only the base tier of the post chain (the look pass, as at Low): no sun shafts or other upper tier passes.', live: true, group: 'Graphics', row: true },
  { key: 'postOff', name: 'post', value: 'off', values: '`off`', label: 'No post effects at all', note: 'No post chain: the scene is drawn straight to the canvas, with Flat interface glass.', live: true, group: 'Graphics', row: true },
  { key: 'lowRest', name: 'lowrest', value: '1', values: '`1`', label: 'Other Medium settings at Low', note: 'Hold the remaining Medium differences at their Low values: water ripple size, fog bank samples, ground cover and tyre mark life.', live: true, group: 'Graphics', row: true },
  { key: 'gfx', name: 'gfx', value: 'N', values: '`0` to `5`', label: 'Quality level for this visit', note: 'Pin the quality level for this visit, as choosing it by hand does: 0 Minimal, 1 Low, 2 Medium, 3 High, 4 Cinematic, 5 Ultra. Nothing is saved unless you change a setting. In play the card\'s level picker does the same.', live: false, group: 'Graphics', row: false },
  // A switch of the visit: read once at start, nothing when absent, kept in a copied link and named in the report.
  { key: 'meet', name: 'meet', value: 'ANIMAL', values: '`yeti`, `yeti-harp`, `polar-bear`, `walrus`, `tortoise`, `flamingos`, `glasswing`, `emberling`, `chime`, `capybara`, `manatee`, `mire-gecko`, `glow-shrimp`, `archerfish`, `waft`, `monk-seals`, `garden-eel`, `octopus`, `pufferfish`, `whale-shark`, `great-whale`, `dolphin`, `turtle`, `manta`, `booby`, `frigatebird`, `beluga`, `goat`, `bigfoot`, `bigfoot-home`, `elk`, `black-bear`, `golden-trout`, `golden-eagle`, `otter`, `desert-lizard`, `lizard-surf`, `rust-tumbler` or `cyber`', label: 'Meet wildlife or drive on Mars', note: 'Open `?meet=cyber` to drive the Standard Cybertruck on public Mars with cold-gas thrusters. Animal links open a planet card and start beside the animal: Yetis, the ice harp, polar bears, walruses and belugas on Glacial, flamingos on Desert, tortoises, Glasswings, Emberlings and the Chime on Fire, capybaras, manatees, geckos, glow shrimp, archerfish and the Waft garden on Mire, monk seals, garden eels, day octopuses, pufferfish, whale sharks, great whales, dolphins, turtles, manta rays, blue-footed boobies and frigatebirds on Tropic, mountain goats, Bigfoot and his home, elk, black bears, golden trout, golden eagles and river otters on Alpine, lizards playing games or riding leaves on Desert, and rust tumblers on Mars. The Yeti family is met together at its fire where it sits at one, the Chime near enough for it to answer, and the garden from the start of the way in to it. For the manatees, glow shrimp and archerfish the vehicle stays on shore while the camera dives; for garden eels, day octopuses, pufferfish and whale sharks the vehicle parks on the sand beside them while the camera opens underwater. Golden eagles, frigatebirds, dolphins, turtles, manta rays, river otters and belugas have a camera of their own beside them while the vehicle waits on dry ground, and the great whales are met at night from a Hovercraft. The first picture is theirs, and the view goes back to the vehicle at the first touch of the controls. It chooses the start and does nothing after it: a reload resumes where you drove to. Whoever opens the room has the hour set to the best hour where they live, after dark for geckos; `&time=HH` asks for another hour there. Where none lives, the visit starts at the pad and the console says so.', live: false, group: 'Interface', row: false },
  // How sun shadows are drawn, not whether: with shadows off they change nothing, so their rows show
  // only while shadows are on. Build choices of the shadow node (world/Environment.ts, Game.ts),
  // read once at start: all after a reload.
  { key: 'shadowCascades', name: 'shadowCascades', value: '1', values: '`1`', label: 'One shadow cascade', note: 'One sun shadow cascade instead of the level\'s two or three.', live: false, group: 'Sun shadows', row: true },
  { key: 'shadowMap512', name: 'shadowMap', value: '512', values: '`512`', label: '512', note: 'Every sun shadow cascade 512 pixels square, whatever the level.', live: false, group: 'Sun shadows', row: true, choice: 'Shadow map size' },
  { key: 'shadowMap1024', name: 'shadowMap', value: '1024', values: '`1024`', label: '1024', note: 'Every sun shadow cascade 1024 pixels square, whatever the level.', live: false, group: 'Sun shadows', row: true, choice: 'Shadow map size' },
  { key: 'shadowMap2048', name: 'shadowMap', value: '2048', values: '`2048`', label: '2048', note: 'Every sun shadow cascade 2048 pixels square, whatever the level.', live: false, group: 'Sun shadows', row: true, choice: 'Shadow map size' },
  { key: 'shadowColor0', name: 'shadowColor', value: '0', values: '`0`', label: 'Depth-only shadow maps', note: 'Depth-only sun shadow maps: no colour target beside each cascade\'s depth.', live: false, group: 'Sun shadows', row: true },
  { key: 'shadowHard', name: 'shadowFilter', value: 'hard', values: '`hard`', label: 'Hard-edged shadows', note: 'Basic shadow maps: one depth comparison per pixel, no soft filtering.', live: false, group: 'Sun shadows', row: true },
  { key: 'shadowFade0', name: 'shadowFade', value: '0', values: '`0`', label: 'No blending between cascades', note: 'No blend between one sun shadow cascade and the next.', live: false, group: 'Sun shadows', row: true },
  // How often the shadow maps are drawn (world/Environment.ts, QualitySunShadow), read every frame.
  { key: 'shadowOnce', name: 'shadowUpdate', value: 'once', values: '`once`', label: 'Once', note: 'Draw the sun shadow maps once and reuse them (again only on a level change), so no frame draws them. Shadows stay where they were drawn.', live: true, group: 'Sun shadows', row: true, choice: 'Shadow map refresh' },
  { key: 'shadowEvery2', name: 'shadowUpdate', value: '2', values: '`2`', label: 'Every second frame', note: 'Draw the sun shadow maps every second frame instead of every frame.', live: true, group: 'Sun shadows', row: true, choice: 'Shadow map refresh' },
  { key: 'samples1', name: 'samples', value: '1', values: '`1`', label: 'No multisampling', note: 'Draw the scene without multisampling. Antialias is fixed when the renderer is made.', live: false, group: 'Renderer', row: true },
  { key: 'samples4', name: 'samples', value: '4', values: '`4`', label: 'Multisampling on', note: 'Force 4x multisampling on phones and tablets where single-sample passes and TAAU are used by default. Antialias is fixed when the renderer is made.', live: false, group: 'Renderer', row: true },
  { key: 'webgl', name: 'webgl', value: '1', values: 'present, any value', label: 'WebGL 2 instead of WebGPU', note: 'Start on WebGL 2 instead of WebGPU. The backend is chosen when the renderer is made.', live: false, group: 'Renderer', row: true },
  // How the frame reaches the screen (WebKit's canvas presentation, core/Game.ts).
  { key: 'canvasOpaque', name: 'canvasAlpha', value: 'opaque', values: '`opaque`', label: 'Opaque canvas', note: 'Configure the canvas opaque instead of premultiplied, so the browser composites the frame without blending. The canvas is configured when the renderer is made.', live: false, group: 'Renderer', row: true },
  { key: 'presentHold', name: 'presentHold', value: '1', values: '`1`', label: 'One frame in flight', note: 'Draw no new frame while the GPU is still working on the previous one, so the browser never hands back a picture that is still on screen to draw into. Frames skipped this way are counted in the report.', live: true, group: 'Renderer', row: true },
  { key: 'presentLate', name: 'presentLate', value: '1', values: '`1`', label: 'Canvas taken at the end of the frame', note: 'Draw the frame into a texture of our own and take the canvas\'s texture only at the end, filling it with one copy in a submit of its own, instead of taking it first and holding it while the shadows and the scene are drawn. One extra full-screen copy per frame. Installed when the renderer is made; WebGPU only.', live: false, group: 'Renderer', row: true },
  { key: 'frameCap30', name: 'frameCap', value: '30', values: '`30`', label: 'At most 30 frames a second', note: 'In play, draw at most one frame every 30 milliseconds, about 30 a second, so the browser has longer to finish showing each frame before the next. The governor targets the cap, so the slower frames are not read as a slow device; the Frame rate cap setting offers 30, 60, 90 and the display\'s maximum without a switch.', live: true, group: 'Renderer', row: true },
  { key: 'textures16', name: 'textures', value: '16', values: '`16`', label: 'Device held to 16 textures', note: 'Ask the graphics device for no more than the 16 textures per shader every device allows, as a device that grants no more would, so the ground draws with its fallback: on a computer, three sun shadow cascades at Ultra instead of four, and lava worlds without their ground photographs. A phone or tablet looks the same as without it. The device is made with the renderer.', live: false, group: 'Renderer', row: true },
  { key: 'gpuTrace', name: 'gpuTrace', value: '1', values: 'present, any value', label: 'Count live GPU memory exactly', note: 'Count live WebGPU texture and buffer bytes exactly, by wrapping every allocation, and add a "Live WebGPU memory (gpuTrace)" line to the report. The wrapping starts with the renderer.', live: false, group: 'Renderer', row: true },
  { key: 'freeze', name: 'freeze', value: '1', values: '`1`', label: 'Quality governor frozen', note: 'Freeze the quality governor: no level, rung or bot count changes, and the render scale stays fixed.', live: true, group: 'Governor', row: true },
  // Not a row: it shapes the world this visit opens, and in play the World arch setting does the same.
  { key: 'arch', name: 'arch', value: '1', values: '`1`', label: 'World arch standing', note: 'Open this visit\'s world with the world arch standing on it, its picture of the next world already in the ring. For a visit that opens a room of its own, by a seed or a room name in the link: `?planet=alpine&seed=7&arch=1`. Everyone who then joins that room finds the arch too. In a planet\'s shared world, and in a room that is already open, it changes nothing and the console says so.', live: false, group: 'Interface', row: false },
  // Not a row: it hides the whole interface, this card included, so a box would strand the player.
  // Only a link turns it on, and taking it out of the address brings everything back.
  { key: 'capture', name: 'capture', value: '1', values: '`1`', label: 'Capture mode', note: 'For filming (tools/cinema.mjs): nothing on the page but the game\'s picture, no interface glass drawn into it, and a frame clock a tool can step one frame at a time. Remove it from the address to get the interface back.', live: false, group: 'Interface', row: false },
  { key: 'uiFlat', name: 'ui', value: 'flat', values: '`flat`', label: 'Flat interface glass', note: 'Flat interface glass for this visit. The saved choice is kept.', live: true, group: 'Interface', row: true },
  { key: 'blank', name: 'blank', value: '1', values: '`1`', label: 'Blank frame counter on screen', note: 'Turn the blank-frame recorder on, with its counter on screen in play and a Test flash button that shows whether the recorder can see frames in this browser.', live: true, group: 'Recorder', row: true },
  { key: 'airVolume0', name: 'airVolume', value: '0', values: '`0`', label: 'Per-pixel air on small things', note: 'Vehicles, smoke, sparks and small props work out the distance haze, aerial light and fog banks in their own shaders, as the land does, instead of reading them from the shared air volume. Slower to prepare and to draw; for finding a fault in the volume.', live: false, group: 'Graphics', row: true },
  { key: 'pbrRocks0', name: 'pbrRocks', value: '0', values: '`0`', label: 'Procedural rock shaders (KTX2 PBR off)', note: 'Use the procedural granite, talus, lakebed and boulder shaders instead of the lazy-loaded KTX2 PBR terrain packs.', live: true, group: 'Graphics', row: true },
  { key: 'fissures0', name: 'fissureFloor', value: 'off', values: '`off`', label: 'No glowing fissures', note: 'Draw no glowing fissures on Fire and Seam ground, to tell a fault of theirs from one of the ground under them.', live: false, group: 'Graphics', row: true },
  { key: 'snowDeform1', name: 'snowDeform', value: '1', values: '`1`', label: 'Toroidal snow deformation (probe)', note: 'Enable the 512x512 toroidal snow-rut deformation buffer and snow shading probe on Desktop High/Ultra Glacial and Alpine.', live: false, group: 'Graphics', row: true },
  { key: 'gpuGrass1', name: 'gpuGrass', value: '1', values: '`1`', label: 'GPU compute grass culling (probe)', note: 'Enable opt-in WebGPU Desktop High/Ultra hierarchical 32x32 compute tile culling and 4-byte drawIndirect IDs for the primary grass layer.', live: false, group: 'Graphics', row: true },
  { key: 'sandCraft0', name: 'sandCraft', value: '0', values: '`0`', label: 'Legacy Desert sand shading (aeolian craft off)', note: 'Revert Desert aeolian ripples, powder vs crust roughness split, and bufferless wind-transport sand gusts to the previous shading.', live: true, group: 'Graphics', row: true },
  { key: 'skyComputePmrem1', name: 'skyComputePmrem', value: '1', values: '`1`', label: 'Single-pass compute sky PMREM (probe)', note: 'Prefilter SkyEnvironmentMap IBL cubemap mips in one WebGPU compute pass instead of 24 fragment cube-face draws.', live: false, group: 'Graphics', row: true },
  { key: 'aoGtvbao', name: 'ao', value: 'gtvbao', values: '`gtvbao`', label: 'GT-VBAO visibility-bitmask AO (probe)', note: 'Use cosine-weighted visibility-bitmask GT-VBAO in place of GTAO where ambient occlusion is enabled.', live: true, group: 'Graphics', row: true },
  { key: 'waterLean0', name: 'waterLean', value: '0', values: '`0`', label: 'Legacy water sun glitter (LEAN off)', note: 'Revert water sun glitter, grazing reflection tilt and wind-aligned aged foam streaks to the legacy sun-path shading.', live: true, group: 'Graphics', row: true },
  { key: 'meniscus0', name: 'water.meniscus', value: '0', values: '`0`', label: 'Plain waterline film', note: 'Keep the aligned waterline and soft blur without the optical rim or surfacing sheen.', live: true, group: 'Graphics', row: true },
  { key: 'vehicleShade0', name: 'vehicleShade', value: '0', values: '`0`', label: 'Phone vehicle shadows off', note: 'Hide the soft vehicle shadows on phones at Medium.', live: true, group: 'Graphics', row: true },
  { key: 'riftView0', name: 'riftView', value: '0', values: '`0`', label: 'Rift camera straight ahead', note: 'Keep the opening camera directly behind the vehicle on Rift in phone portrait mode.', live: false, group: 'Graphics', row: true },
  { key: 'seaIceGlint0', name: 'seaIceGlint', value: '0', values: '`0`', label: 'Level ice highlights', note: 'Use a flat surface for sea ice highlights on computers, as on phones.', live: false, group: 'Graphics', row: true },
  { key: 'fireBlackbody0', name: 'fireBlackbody', value: '0', values: '`0`', label: 'Legacy fire ramps (blackbody off)', note: 'Revert lava melt, flames, Yeti campfires and embers to legacy RGB fire ramps and unscaled sparks.', live: true, group: 'Graphics', row: true },
  { key: 'vehicleReflections0', name: 'vehicleReflections', value: '0', values: '`0`', label: 'Baseline', note: 'Keep the baseline vehicle shading and sky environment reflections for this visit.', live: true, group: 'Graphics', row: true, choice: 'Vehicle reflections' },
  { key: 'vehicleReflections1', name: 'vehicleReflections', value: '1', values: '`1`', label: 'Brushed + horizon', note: 'Enable procedural 30X brushed stainless steel on Cyber and the enriched horizon-silhouette band in the sky reflection map for all vehicles.', live: true, group: 'Graphics', row: true, choice: 'Vehicle reflections' },
  { key: 'vehicleReflections2', name: 'vehicleReflections', value: '2', values: '`2`', label: 'Local probe', note: 'Enable Variant 1 plus the time-sliced 128x128 local CubeCamera reflection probe (1 face per frame) across all showroom vehicles.', live: true, group: 'Graphics', row: true, choice: 'Vehicle reflections' },
  { key: 'vehicleReflections3', name: 'vehicleReflections', value: '3', values: '`3`', label: 'Probe + SSR', note: 'Enable Variant 2 plus WebGPU screen-space reflections on glossy and metallic vehicle panels falling back to the local reflection probe.', live: true, group: 'Graphics', row: true, choice: 'Vehicle reflections' },
  { key: 'vehicleProbe0', name: 'vehicleProbe', value: '0', values: '`0`', label: 'Off', note: 'Disable the local vehicle reflection probe even when vehicleReflections is 2 or 3.', live: true, group: 'Graphics', row: true, choice: 'Local vehicle reflection probe' },
  { key: 'vehicleProbe1', name: 'vehicleProbe', value: '1', values: '`1`', label: 'On', note: 'Force the local vehicle reflection probe on when vehicleReflections is 2 or 3.', live: true, group: 'Graphics', row: true, choice: 'Local vehicle reflection probe' },
  { key: 'tapPipes1', name: 'tapPipes', value: '1', values: '`1`', label: 'On', note: 'Keep each planet\'s shader requests on this device and hand them to the browser at the next tap on it, so they are built during the flight down. The first entry to a planet still builds them after it.', live: false, group: 'Renderer', row: true, choice: 'World shaders built at the tap' },
  { key: 'tapPipes0', name: 'tapPipes', value: '0', values: '`0`', label: 'Off', note: 'Never keep or hand over shader requests: every entry builds its shaders after the flight down.', live: false, group: 'Renderer', row: true, choice: 'World shaders built at the tap' },
  { key: 'ddgi0', name: 'ddgi', value: '0', values: '`0`', label: 'Off', note: 'Disable 2-cascade toroidal DDGI outdoor global illumination at every level (zero DDGI shader code compiled).', live: false, group: 'Graphics', row: true, choice: 'Outdoor GI (DDGI)' },
  { key: 'ddgi1', name: 'ddgi', value: '1', values: '`1`', label: 'On', note: 'Force 2-cascade toroidal DDGI outdoor global illumination on at every WebGPU level for this visit.', live: false, group: 'Graphics', row: true, choice: 'Outdoor GI (DDGI)' },
  { key: 'causticMap0', name: 'causticMap', value: '0', values: '`0`', label: 'Off', note: 'Keep the traced caustic map off at every level: the bed under water uses the per-pixel caustics every other device draws.', live: true, group: 'Graphics', row: true, choice: 'Traced caustic map' },
  { key: 'causticMap1', name: 'causticMap', value: '1', values: '`1`', label: 'On', note: 'Ask for the traced caustic map at every level. It is still drawn only by a desktop on WebGPU that was granted the one extra texture it needs.', live: true, group: 'Graphics', row: true, choice: 'Traced caustic map' },
  { key: 'wakeCaustics0', name: 'wakeCaustics', value: '0', values: '`0`', label: 'Off', note: 'Keep wake and splash caustics off for this visit.', live: true, group: 'Graphics', row: true, choice: 'Wake caustics' },
  { key: 'wakeCaustics1', name: 'wakeCaustics', value: '1', values: '`1`', label: 'On', note: 'Enable wake and splash caustics on desktop WebGPU at Cinematic and Ultra.', live: true, group: 'Graphics', row: true, choice: 'Wake caustics' },
  { key: 'gridStep2', name: 'gridStep', value: '2', values: '`2`', label: '2 m', note: 'Generate a 2 m physical heightfield, Rapier collider and terrain atlas (1025x1025 on a 2048 m world) for this visit.', live: false, group: 'Graphics', row: true, choice: 'Heightfield grid step' },
  { key: 'gridStep4', name: 'gridStep', value: '4', values: '`4`', label: '4 m', note: 'Force the standard 4 m physical heightfield (513x513 on a 2048 m world) for this visit.', live: false, group: 'Graphics', row: true, choice: 'Heightfield grid step' },
  { key: 'skyVars0', name: 'skyVars', value: '0', values: '`0`', label: 'Sky shader as three writes it', note: 'Leave the variables of the sky\'s shader outside its main function, which takes some phones longer to build.', live: false, group: 'Renderer', row: true },
  { key: 'cameraCaves0', name: 'cameraCaves', value: '0', values: '`0`', label: 'Full chase camera checks', note: 'Check distant caves and every candidate camera angle to compare frame times.', live: true, group: 'Renderer', row: true },
  { key: 'ownEdges0', name: 'ownEdges', value: '0', values: '`0`', label: 'Camera motion only', note: 'Ignore vehicle motion when upscaling the player’s vehicle.', live: true, group: 'Renderer', row: true },
  { key: 'lateShaders1', name: 'lateShaders', value: '1', values: '`1`', label: 'On', note: 'Ask for the shaders of things nobody sees at the landing after all others, and enter without waiting for them.', live: false, group: 'Renderer', row: true, choice: 'Unseen shaders last at the entry' },
  { key: 'lateShaders0', name: 'lateShaders', value: '0', values: '`0`', label: 'Off', note: 'Leave the shaders of things nobody sees at the landing to the first seconds of play, one at a time.', live: false, group: 'Renderer', row: true, choice: 'Unseen shaders last at the entry' },
  { key: 'frameCanary', name: 'frameCanary', value: '1', values: '`1`', label: 'Dropped frame counter on screen', note: 'Count WebGPU command buffers the browser accepted but never ran, which shows on screen as a black frame and which Safari reports nowhere, in the same on-screen counter as ?blank=1 and in the report. It starts with the renderer.', live: false, group: 'Recorder', row: true },
  { key: 'hitchTrace', name: 'hitchTrace', value: '1', values: '`1`', label: 'Detailed hitch tracing', note: 'Capture extra timing details for long frames. In Settings, open Diagnostics to copy the hitch log or download it as JSON.', live: false, group: 'Recorder', row: true },
  { key: 'frameProbe', name: 'frameProbe', value: '1', values: '`1`', label: 'Black frame probe on screen', note: 'Read a grid of pixels back from the scene image and from the picture handed to the screen after every frame in play, and count frames where either is black, transparent or not a number, and frames where the sun shadow or exposure values are not finite, in the same on-screen counter as ?blank=1 and in the report. WebGPU only; it starts with the renderer.', live: false, group: 'Recorder', row: true },
  { key: 'canvasBackdrop', name: 'canvasBackdrop', value: '1', values: '`1`', label: 'Magenta behind the picture', note: 'Put a magenta page behind the canvas in play. Every frame we draw covers it, so a flash of magenta is a frame shown with nothing drawn in it (the browser\'s doing), and a flash of black is a frame drawn black.', live: true, group: 'Recorder', row: true },
  { key: 'diag', name: 'diag', value: '1', values: '`1`', label: 'Diagnostics open at load', note: 'Start diagnostic sampling at load, as opening the Diagnostics fold of the Performance card does.', live: false, group: 'Recorder', row: false },
]

/** ?name=value for a switch, with the visit's own value for one that takes a number (gfx). */
export const linkOf = (f: Pick<FieldSwitch, 'key' | 'name' | 'value'>, s: FlashSwitches = flashSwitches) =>
  f.key === 'gfx' ? `gfx=${s.gfx ?? 'N'}` : f.key === 'meet' ? `meet=${s.meet ?? 'ANIMAL'}` : `${f.name}=${f.value}`

/** Every address name a switch uses, once each. */
export const SWITCH_NAMES: readonly string[] = [...new Set(FIELD_SWITCHES.map(f => f.name))]
const SWITCH_OWNERS_BY_NAME = new Map<string, FieldSwitch[]>()
for (let i = 0; i < FIELD_SWITCHES.length; i++) {
  const f = FIELD_SWITCHES[i]
  let list = SWITCH_OWNERS_BY_NAME.get(f.name)
  if (!list) SWITCH_OWNERS_BY_NAME.set(f.name, list = [])
  list.push(f)
}

/** What a live switch needs the game to do now; set by main.ts. */
export interface FieldSwitchHooks {
  /** Write these level-owned parameters again: the pin where there is one, else the level's value. */
  refreshPins(ids: readonly string[]): void
  /** Draw through the post chain, or straight to the canvas. */
  setPost(on: boolean): void
  /** Flat interface glass for this visit, or back to the player's own. */
  setFlatGlass(on: boolean): void
  /** The blank-frame recorder and its on-screen counter. */
  setBlankCounter(on: boolean): void
}

let hooks: Partial<FieldSwitchHooks> = {}
export function setFieldSwitchHooks(next: Partial<FieldSwitchHooks>): void { hooks = { ...hooks, ...next } }

/** ?gpuTrace is not one of the flash switches; Game.ts reads it once at start, as this does. */
let gpuTrace = typeof location !== 'undefined' && new URLSearchParams(location.search).has('gpuTrace')
/** ?ui=flat turned on only because ?post=off was ticked; it goes with it. */
let flatForPostOff = false

export function isOn(key: SwitchKey, s: FlashSwitches = flashSwitches): boolean {
  switch (key) {
    case 'postBase': return s.post === 'base'
    case 'postOff': return s.post === 'off'
    case 'gfx': return s.gfx !== undefined
    case 'meet': return s.meet !== undefined
    case 'gpuTrace': return gpuTrace
    case 'shadowCascades': return s.shadowCascades !== null
    case 'shadowMap512': return s.shadowMap === 512
    case 'shadowMap1024': return s.shadowMap === 1024
    case 'shadowMap2048': return s.shadowMap === 2048
    case 'tapPipes1': return s.tapPipes === 1
    case 'tapPipes0': return s.tapPipes === 0
    case 'lateShaders1': return s.lateShaders === 1
    case 'lateShaders0': return s.lateShaders === 0
    case 'gridStep2': return s.gridStep === 2
    case 'gridStep4': return s.gridStep === 4
    case 'fireBlackbody0': return s.fireBlackbody === 0
    case 'vehicleReflections0': return s.vehicleReflections === 0
    case 'vehicleReflections1': return s.vehicleReflections === 1
    case 'vehicleReflections2': return s.vehicleReflections === 2
    case 'vehicleReflections3': return s.vehicleReflections === 3
    default: return s[key]
  }
}

const startedWith = Object.fromEntries(FIELD_SWITCHES.map(f => [f.key, isOn(f.key)])) as Record<SwitchKey, boolean>
/** A reload-only switch whose box differs from what this page was started with. */
export function pendingReload(): boolean {
  for (let i = 0; i < FIELD_SWITCHES.length; i++) {
    const f = FIELD_SWITCHES[i]
    if (f.row && !f.live && isOn(f.key) !== startedWith[f.key]) return true
  }
  return false
}

const listeners = new Set<() => void>()
export function onFieldSwitches(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn) } }

const heldValues = () => Object.fromEntries(Object.entries(pins()).map(([id, pin]) => [id, pin.value]))

/** Turn one switch on or off for this visit, live where it can be, and write it into the address. */
export function setFieldSwitch(key: SwitchKey, on: boolean): void {
  if (isOn(key) === on || key === 'gfx' || key === 'meet') return
  const before = heldValues()
  const s = flashSwitches
  switch (key) {
    case 'postBase': {
      const wasOff = s.post === 'off'
      s.post = on ? 'base' : s.post === 'base' ? null : s.post
      if (on && wasOff) {
        hooks.setPost?.(true)
        if (flatForPostOff) { s.uiFlat = false; flatForPostOff = false; hooks.setFlatGlass?.(false) }
      }
      break
    }
    case 'postOff': {
      s.post = on ? 'off' : s.post === 'off' ? null : s.post
      hooks.setPost?.(!on)
      // The post chain draws the Liquid glass: without it the interface takes Flat, as ?post=off
      // does at start (flashSwitches.ts), and gives it back after unless Flat was on already.
      if (on && !s.uiFlat) { s.uiFlat = true; flatForPostOff = true; hooks.setFlatGlass?.(true) }
      if (!on && flatForPostOff) { s.uiFlat = false; flatForPostOff = false; hooks.setFlatGlass?.(false) }
      break
    }
    // ?shadows=0 and ?shadows=1 are one name: turning one on turns the other off.
    case 'shadows0': s.shadows0 = on; if (on) s.shadows1 = false; break
    case 'shadows1': s.shadows1 = on; if (on) s.shadows0 = false; break
    // ?samples=1 and ?samples=4 are one name: turning one on turns the other off.
    case 'samples1': s.samples1 = on; if (on) s.samples4 = false; break
    case 'samples4': s.samples4 = on; if (on) s.samples1 = false; break
    // ?shadowUpdate=once and ?shadowUpdate=2 are one choice group: turning one on turns the other off.
    case 'shadowOnce': s.shadowOnce = on; if (on) s.shadowEvery2 = false; break
    case 'shadowEvery2': s.shadowEvery2 = on; if (on) s.shadowOnce = false; break
    // ?ddgi=0 and ?ddgi=1 are one choice group: turning one on turns the other off.
    case 'ddgi0': s.ddgi0 = on; if (on) s.ddgi1 = false; break
    case 'ddgi1': s.ddgi1 = on; if (on) s.ddgi0 = false; break
    // ?causticMap=0 and ?causticMap=1 are one choice group too.
    case 'causticMap0': s.causticMap0 = on; if (on) s.causticMap1 = false; break
    case 'causticMap1': s.causticMap1 = on; if (on) s.causticMap0 = false; break
    case 'wakeCaustics0': s.wakeCaustics0 = on; if (on) s.wakeCaustics1 = false; break
    case 'wakeCaustics1': s.wakeCaustics1 = on; if (on) s.wakeCaustics0 = false; break
    case 'gpuTrace': gpuTrace = on; break
    case 'shadowCascades': s.shadowCascades = on ? 1 : null; break
    case 'shadowMap512': case 'shadowMap1024': case 'shadowMap2048': {
      const size = Number(key.slice('shadowMap'.length)) as 512 | 1024 | 2048
      s.shadowMap = on ? size : s.shadowMap === size ? null : s.shadowMap
      break
    }
    case 'tapPipes1': case 'tapPipes0': {
      const value = key === 'tapPipes1' ? 1 : 0
      s.tapPipes = on ? value : s.tapPipes === value ? null : s.tapPipes
      break
    }
    case 'lateShaders1': case 'lateShaders0': {
      const value = key === 'lateShaders1' ? 1 : 0
      s.lateShaders = on ? value : s.lateShaders === value ? null : s.lateShaders
      break
    }
    case 'gridStep2': case 'gridStep4': {
      const step = key === 'gridStep2' ? 2 : 4
      s.gridStep = on ? step : s.gridStep === step ? null : s.gridStep
      break
    }
    case 'fireBlackbody0': {
      s.fireBlackbody = on ? 0 : null
      break
    }
    case 'vehicleReflections0': case 'vehicleReflections1': case 'vehicleReflections2': case 'vehicleReflections3': {
      const mode = Number(key.slice('vehicleReflections'.length)) as 0 | 1 | 2 | 3
      s.vehicleReflections = on ? mode : s.vehicleReflections === mode ? null : s.vehicleReflections
      break
    }
    case 'vehicleProbe0': s.vehicleProbe0 = on; if (on) s.vehicleProbe1 = false; break
    case 'vehicleProbe1': s.vehicleProbe1 = on; if (on) s.vehicleProbe0 = false; break
    default: s[key] = on
  }
  if (key === 'uiFlat') { flatForPostOff = false; hooks.setFlatGlass?.(on) }
  if (key === 'blank') hooks.setBlankCounter?.(on)
  // The pins follow the switches (and the sun shadow gate follows ?shadows=1); every id that
  // gained, lost or changed a pin is written again now.
  const pinsNow = flashPins as Record<string, ParamValue>
  for (const id of Object.keys(pinsNow)) delete pinsNow[id]
  Object.assign(pinsNow, pinnedParams(s))
  regateSunShadows(s)
  const after = heldValues()
  const changed: string[] = []
  for (const id in before) if (before[id] !== after[id]) changed.push(id)
  for (const id in after) if (!(id in before) && before[id] !== after[id]) changed.push(id)
  if (changed.length) hooks.refreshPins?.(changed)
  writeAddress()
  for (const fn of listeners) fn()
}

/** The address with every active switch in it, and every other query left as it was. */
export function linkWithSwitches(href: string = location.href): string {
  const url = new URL(href)
  const q = url.searchParams
  // Only what the list owns: ?post=1 and ?post=0 (the post effects setting) share a name with
  // ?post=base and ?post=off and are left alone. A switch on any value (webgl, gpuTrace, gfx) owns them all.
  for (let i = 0; i < SWITCH_NAMES.length; i++) {
    const name = SWITCH_NAMES[i]
    const value = q.get(name)
    if (value === null) continue
    const owners = SWITCH_OWNERS_BY_NAME.get(name)!
    for (let j = 0; j < owners.length; j++) {
      const f = owners[j]
      if (f.value === value || f.values === 'present, any value' || f.key === 'gfx' || f.key === 'meet') { q.delete(name); break }
    }
  }
  for (let i = 0; i < FIELD_SWITCHES.length; i++) {
    const f = FIELD_SWITCHES[i]
    if (!isOn(f.key)) continue
    // ?post=off already means flat glass (flashSwitches.ts); ui=flat beside it would only repeat it.
    if (f.key === 'uiFlat' && flashSwitches.post === 'off') continue
    q.set(f.name, f.key === 'gfx' ? String(flashSwitches.gfx ?? 'N') : f.key === 'meet' ? String(flashSwitches.meet) : f.value)
  }
  return url.toString()
}

function writeAddress(): void {
  if (typeof history === 'undefined' || typeof location === 'undefined') return
  const next = linkWithSwitches()
  if (next !== location.href) history.replaceState(history.state, '', next)
}

/** Reload to the address with these switches in it (it already carries them). */
export function reloadWithSwitches(): void { writeAddress(); location.reload() }

/** For the copied report: every switch that is on, as ?name=value, in the list's order. */
export function fieldSwitchNames(s: FlashSwitches = flashSwitches): string[] {
  const out: string[] = []
  for (let i = 0; i < FIELD_SWITCHES.length; i++) {
    const f = FIELD_SWITCHES[i]
    if (isOn(f.key, s)) out.push(linkOf(f, s))
  }
  return out
}

/** The report's line. */
export function fieldSwitchLine(s: FlashSwitches = flashSwitches): string {
  const names = fieldSwitchNames(s)
  return 'Flash switches: ' + (names.length ? names.join(', ') : 'none')
}

/** The documentation table (README, between its field-switches markers), from the list. */
export function fieldSwitchTable(): string {
  const rows = FIELD_SWITCHES.map(f => `| \`?${f.key === 'gfx' ? 'gfx=N' : f.key === 'meet' ? 'meet=ANIMAL' : linkOf(f)}\` | ${f.values} | ${f.choice ? `${f.choice}: ` : ''}${f.note} | ${f.live ? 'at once' : 'after a reload'} |`)
  return ['| Switch | Values | What it does | In play |', '| --- | --- | --- | --- |', ...rows].join('\n')
}
