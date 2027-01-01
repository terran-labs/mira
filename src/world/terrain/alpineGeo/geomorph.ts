/**
 * Alpine geomorphology (#807): the mountains of a revision 2 Alpine world, carved the way the
 * Sierra Nevada and the San Juans were.
 *
 * The shape pass stands Alpine's rock as a crag field: a narrow mask over ridged noise, which reads
 * as needles rising straight out of a meadow, with no drainage between them and no foothills below.
 * This pass keeps that field's composition (where the mountains are, how tall) and rebuilds their
 * form from geomorphic processes on a coarse periodic lattice:
 *
 *  1. Floor and uplift. A wide minimum filter finds the valley floor under the crags; the crag excess
 *     above it, blurred, becomes the tectonic uplift. Mountains stay where they were and merge into
 *     ranges instead of standing as separate needles.
 *  2. Stream-power erosion, solved implicitly along the drainage tree (Braun and Willett 2013) with
 *     uplift, coarse to fine (16 m, then 8 m). Channels cut headward into the uplift, so ridges
 *     become a branching (dendritic) network with knife-edge arêtes where two basins meet, and
 *     couloirs and gullies run down every face.
 *  3. Glaciation above the snowline: the erosion law there uses drainage area spread across the
 *     valley, the way ice fills a trough, so high valleys open into U-shaped troughs and cirque
 *     bowls with horns standing between them.
 *  4. Hillslopes: mass-conserving talus relaxation at an angle of repose that varies with rock
 *     hardness bands, so hard benches stand as cliffs and soft rock spills into scree aprons.
 *  5. Aprons: walls shed concave talus and decomposed-granite fans onto the floor below, so faces
 *     sweep down into the valley instead of standing straight out of the meadow.
 *  6. An erosion filter (gradient-aligned stripes on jittered periodic grids, 64/32/16 m) cuts
 *     couloirs and ribs down every face; crests are sharpened before it.
 *  7. The result is upsampled to the 4 m grid with the original crag field's fine relief added back
 *     for granite texture, and blended in only over mountain ground and its aprons, away from the
 *     arrival pads and the central horn.
 *
 * Deterministic across engines: arithmetic, square roots and fixed iteration orders only, no
 * Math.pow, no sorts. Periodic on the tile, so the wrap seam stays exact. No renderer imports.
 */
import { hash2, pperlin, smoothstep, subSeed } from '../noise'
import { troughLedges } from './wallRelief'

/** What the pass needs from the terrain: plain data, so tests and tools can call it directly. */
export interface GeomorphGrid {
  /** Samples per side, including the duplicated last row and column (the tile wraps). */
  resolution: number
  cell: number
  size: number
  heights: Float32Array
}

export interface GeomorphOptions {
  seed: number
  /** Arrival pads: nothing changes within `padClear` metres of one, and it eases in beyond. */
  pads: readonly { x: number; z: number }[]
  padClear: number
  /** Designed landforms left as they are (the central horn and its road), with a radius each. */
  keep?: readonly { x: number; z: number; radius: number }[]
  /** Profiling only. */
  timings?: Record<string, number>
}

/** Tuning, in one place so the lab can sweep it. Lengths in metres. */
export const GEOMORPH = {
  /** Radius of the minimum filter that finds the valley floor under the crags. */
  floorRadius: 176,
  /** Blur radius turning the crag excess into broad uplift. */
  upliftRadius: 40,
  /** Excess below this (metres) is valley floor: base level for drainage. */
  baseLevel: 4,
  /** Stream-power erodibility and the share of the uplift applied over the run. */
  erodibility: 0.008,
  upliftShare: 0.55,
  /** Total uplift over the run as a multiple of the target's remaining share: taller steady state. */
  upliftGain: 2.0,
  /** Largest gain allowed when matching the summits back to the crag field's height. */
  restoreCap: 1.4,
  /** Steps at 32 m, 16 m and 8 m. Most of the drainage organises on the coarse lattices. */
  steps32: 40,
  steps16: 14,
  steps8: 8,
  /** 0 skips the stream-power landscape and carves the crag relief with the erosion filter alone
   * (approach A on its own, for comparison). */
  streamPower: 1,
  /** Drainage area (m^2) at which a channel head forms; smaller faces stay at their angle of repose. */
  channelArea: 2500,
  /** Glacial erodibility above the snowline, as a share of the mountains' tallest uplift. */
  glacial: 0.011,
  snowline: 0.45,
  /** Talus and decomposed-granite aprons: walls taller than apronWall metres shed a concave apron
   * reaching apronReach metres (varied by up to half either way) onto the floor below. */
  apronWall: 38,
  apronReach: 120,
  /** Angle of repose (tangent) for scree and for the hardest bands. */
  screeTalus: 0.85,
  cliffTalus: 3.0,
  /** Height of the rock bands that stand as cliffs. */
  bandHeight: 46,
  /** How much of the crag field's fine relief is kept as texture. */
  detail: 0.4,
  /** How far (metres) the ranges may spread past the crag field's own footprint. */
  footprintReach: 24,
  /** Crest sharpening: the relief minus its blur over this radius, added back at this gain. */
  sharpenRadius: 24,
  sharpen: 0.7,
  /** Erosion filter: couloir spacings (metres, each dividing the tile) and depth per metre of spacing. */
  gullySpacings: [64, 32, 16] as readonly number[],
  gullyDepth: 0.3,
  /** Gully depth, as a share of the spacing, on a face too steep to drive (0: gullyDepth everywhere). */
  faceGully: 0,
  /** The slopes (tangent) over which faceGully takes over from gullyDepth. */
  faceGullyFrom: 0.65,
  faceGullyFull: 1.05,
  /** Rock strata: how far (in bands) the beds are folded, and the fold's wavelength as cells per tile. */
  strataWarp: 0.9,
  strataCells: 6,
  /**
   * The glaciated range (#1009). 0 here: the #807 landscape is unchanged. GLACIATED below turns it on.
   * summit: the range's height over its valley floor, metres, instead of the crag field's own height.
   * massive: 0 to 1, how far middling uplift is raised toward the tops, so ranges are broad massifs.
   */
  glaciate: 0,
  summit: 0,
  massive: 0,
  /** How far loose rock's angle of repose is eased at the foot of a range (0 none): soil-mantled
   * footslopes lie gentler than the rock above, so flanks sweep up concave. */
  footEase: 0,
  /** Extra angle of repose (tangent) the summit rock holds, and the stream wear low ground takes
   * as a share of the summit zone's. */
  peakSteep: 0,
  lowWear: 1,
  /**
   * The angle of repose (tangent) the rock of a glaciated peak's face holds, hard bed or not. 0: a
   * face is loose rock like any other slope and settles to scree, which is what turned every
   * headwall under half the summit height into a smooth 20 to 35 degree bank of grass.
   */
  faceTalus: 0,
  /** The glaciated range's profile in from the valley floor to the crest. The alp is the outer
   * alpShare of the way in, rising at alpGrade (tangent) to at most alpMax metres. Where the alp is
   * stepped, not an even ramp, a footslope and a bank take these shares of its width and of its height. */
  alpShare: 0.56,
  alpGrade: 0.17,
  alpMax: 48,
  /**
   * The rock of a peak is a roof over the massif's core: it rises from the alp's inner edge with
   * the distance in, so its crest is the massif's own middle line, an arete along a long massif and
   * a horn on a round one. wallGrade is the steepest mean grade (tangent) a face may take, which
   * holds a narrow massif to a low peak. headwallShare of the way up the face is the headwall, taking
   * headwallLift of the height; the upper face above it is gentler.
   */
  wallGrade: 1.3,
  headwallShare: 0.35,
  headwallLift: 0.5,
  /**
   * The widest an alp may be, in metres (0: no limit, alpShare of the massif alone), and the least
   * grade (tangent) a headwall stands at (0: headwallShare of the roof alone). Both shares are of
   * the massif's width, so on a massif 500 m from edge to crest the alp was 250 m of grass and the
   * headwall a 30 degree bank beyond it: from the valley the rock was 600 m off and under the trees.
   */
  alpWide: 0,
  headwallGrade: 0,
  /** How deep the couloirs between a face's ribs are cut, as a share of the face (0 a plain roof). */
  arete: 0,
  /**
   * The trough wall (m, 0 none): a glacier leaves a valley with a flat floor and rock walls, and the
   * alp is the shoulder on top of them. Without it the range was a grass ramp from the floor to
   * rock half a massif away, and from the valley the convex shoulder hid every face: the player
   * stood on the pad and saw trees. The wall stands troughGrade steep (tangent) on the share of
   * the range's edge that is not a gap (troughGaps, 0 walled all round to 1 none), and the gaps
   * between are the ramps a Buggy climbs to the shelf.
   */
  trough: 0,
  troughGrade: 1.6,
  /** Maximum tread width in metres at unit grade, zero for no bedding. */
  troughLedge: 0,
  /** Mean elevation of the dipping bed in world metres, independent of the local wall height. */
  troughBed: 29,
  /** Vertical separation of successive resistant beds in metres. */
  troughPitch: 15,
  /** Peak to trough displacement in plan, metres from bay to buttress. */
  troughSpur: 0,
  /** Lab only. Print changed cell counts globally and within 64 m of the probe in x and z. */
  troughReport: 0,
  troughProbeX: 0,
  troughProbeZ: 0,
  troughGaps: 0.4,
  /** How much further in the grass runs at a gap, as a share of the massif's width. */
  gapReach: 0,
  /** Narrow ramps through the wall in place of broad gaps (0 broad gaps): half the width of the
   * band of the gap noise about zero that is left unwalled. */
  troughRamp: 0,
  /** How far (m) the wall may stand over the alp's inner edge; the shelf behind it is then that much higher than the ramps arrive. */
  troughOver: 0,
  /**
   * The valley wall at its own height (0: no taller than the alp behind it, as above). The game
   * draws the world as a planet 770 m in radius (world/curve.ts), and on it a wall is seen over the
   * trees only if it stands about 95 m within 150 m of the eye: measured from the pad of seed
   * 349433 along sight lines over that planet, the alp-high wall (20 to 46 m, and the summits
   * behind it 400 m off) showed rock on 0 of 72 bearings, where the ground that ships shows it on
   * 28. So the wall stands `trough` metres whatever the alp's width allows, held only to this share
   * of the massif's width, and the shelf lies on top of it: a hanging alp.
   */
  troughShare: 0,
  /**
   * With troughShare: the way onto that shelf. A side valley (a gate) climbs at rampGrade for its
   * whole length and ends in a bowl; the shelf round the bowl stands no higher than the bowl's
   * floor plus this grade (tangent) times the distance from it. So from the head of each side
   * valley the shelf climbs away along the range at a grade a Buggy holds, and the wall at the
   * valley's edge, a gate's length from the bowl, keeps its height. 0: no bowl, the shelf is level.
   */
  shelfGrade: 0,
  /** Where the wall's foot stands in from the range's edge, metres, before its bays and buttresses move it. */
  troughFoot: 16,
  /**
   * The gap noise: its cells across the world (gaps lie along its zero lines, so fewer cells is
   * fewer gaps, further apart) and the share of fine noise that frays them. A gap a Buggy climbs
   * needs a floor several cells wide; with troughRamp that sets the width, this sets how many,
   * so wide ramps need not cost the wall its share of the range's edge.
   */
  troughGapCells: 6,
  troughGapFine: 0.35,
  /**
   * A way up beside every arrival pad, by construction. The gap noise knows nothing of where a
   * player starts: measured over 13 seeds with roads shut, 3 reached nothing off the valley floor
   * because no gap happened to open onto the pad's own meadow. So the nearest stretch of range edge
   * to each pad that has at least padGate metres of massif behind it (0: no gates) is opened as a
   * side valley padGateWidth metres to either side of its line, looked for within padGateReach.
   */
  padGate: 0,
  padGateWidth: 55,
  padGateReach: 600,
  /**
   * Side valleys out of the kept disc's meadow (the horn's ring), this many, evenly round it from a
   * seeded bearing; 0 for none. The pad gates alone left 2 seeds of 9 with nothing reached off the
   * road: a lake had been dug across the one gate. The ring meadow joins every pad, so a way out
   * of it every few hundred metres is a way up for all of them whatever is built on one.
   */
  keepGates: 0,
  /**
   * The grade of a ramp through the trough wall (tangent), 0 for the alp's own. The alp climbs at
   * alpGrade, 14 degrees, which is the most a Buggy stands on: drawn at that, smoothed and settled,
   * a ramp came out over the limit as often as under it, and on seed 894493 the only way up from
   * the pad was the monument's road. At a gentler grade the ramp runs deeper into the massif to
   * reach the same shelf, as a side valley does, and it is an even slope, with no bank across it.
   */
  rampGrade: 0,
  /**
   * The glaciated range's rock keeps this share of the crag world's own relief: the crag field less
   * its blur over cragRadius metres, added on the rock roof. The drawn profile
   * alone is a tent, and from the pad a tent reads as a dome; the crags' towers and notches are
   * what made the old skyline a mountain's. 0 leaves the profile as drawn.
   */
  crag: 0,
  cragRadius: 48,
  /** How far up a peak (0 its foot, 1 the summit height) the crag relief starts; it is full a quarter higher. Low on the rock it roughens the shelves a Buggy drives. */
  cragFrom: 0,
  /** How quickly a ramp's side becomes wall, in the gap noise's own units. */
  troughEdge: 0.06,
  footShare: 0.3,
  footRise: 0.2,
  wallShare: 0.2,
  wallRise: 0.65,
  /** How far the flanks' distance in is varied along the range (spurs and gullies between them). */
  spur: 0,
  /** Cirques (0 none to 1): how many of the sites at the head of the shoulder are carved, and how
   * wide, on a grid of cirqueSpacing metres. */
  cirque: 0,
  cirqueSpacing: 200,
  /** Benches on the strata (0 none to 1): how fully the top of each hard bed is cut back into a
   * tread, and the share of a bed's thickness the tread takes. The beds are the ones talus() stands
   * as cliff bands, so a tread lies on top of a cliff and follows the bed's dip. */
  bench: 0,
  benchTread: 0.38,
  /** Valleys narrower than about this (m) are closed into the range, where the blurred crag
   * cover passes massLevel. */
  massClose: 32,
  massLevel: 0.5,
  /**
   * A mountain on either hand of every arrival pad: its radius, metres (0 none). The crag field
   * knows nothing of where a player starts, and on the planet the game draws (770 m in radius) a
   * mountain is seen over the trees only from close under it, so the range a player sees is the one
   * within 300 m of the pad or none. Two bodies are added to the range homeSpread radians either
   * side of the way out from the meadow, their walls a pad's clearing away, with the valley between
   * them kept open; within homeWall metres of a pad the range's edge is wall whatever the gap noise
   * says, so the faces a player starts under are not ramps.
   */
  homePeak: 0,
  homeSpread: 1.1,
  /** A second pair of bodies this many radians either side of the way out (0: none), homeBackSize times the first pair's size. */
  homeBack: 0,
  homeBackSize: 1,
  /** Half the length of a home mountain's summit ridge, as a share of its radius (0: a single point). */
  homeCrest: 0,
  /** The home mountains' face, height by (distance in from the foot over distance to the crest) to this power: over 1 is concave, a horn. 0: a massif like the rest. */
  hornCurve: 0,
  /** Broken steps and facets on the steep sides of home peaks, from 0 (off) to 1. */
  hornBeds: 0,
  /** Fall-line ribs and couloirs on the home peaks, from 0 (off) to 1. */
  hornRibs: 0,
  homeWall: 0,
  homeValley: 45,
  /**
   * The valley floors (tangent, 0: the ground between the ranges is left as the crag world had it).
   * Between separate mountains the old ground was level pockets at whatever height the crag field's
   * hollows stood, each shut from the next by a bank: from the pad of seed 349433 a Buggy reached
   * none of the ground over 15 m. So the floors are drawn: every valley is joined to the ring meadow
   * (a pocket with no way out is given a pass valePass metres to either side of the shortest line
   * to ground that has one, or filled into the range if it is under valeMinCells lattice cells), and
   * a floor rises at this grade with the distance along the valleys from the meadow, easing off
   * toward valeMax metres. The mountains stand on the floor of the valley nearest them.
   */
  valeGrade: 0,
  valeMax: 50,
  valePass: 36,
  valeMinCells: 40,
  /** Steep pit grading (#1157): maximum 4-connected escape grade out of mountain depressions, and
   * maximum opposing-wall pinch grade before talus fills a razor-narrow V-cleft floor. */
  pitEscapeSlope: 0.3,
  pitPinchSlope: 0.65,
} as const

/**
 * The glaciated range's tuning (#1009), over GEOMORPH. The range is drawn, not eroded into being:
 * a broad alp by distance in from the valley floor, rock peaks on it where the crag world's summits
 * cluster, cirques and bedded benches cut into the rock. Only the 8 m stream and scree steps then
 * run, to gully and settle it. The 32 m and 16 m stream stages are off: measured, each one cut the
 * ground a Buggy can stand on and gave every slope the same angle.
 */
export const GLACIATED = {
  glaciate: 1,
  summit: 170,
  massive: 0.55,
  footEase: 0.5,
  // Separate mountains. At 220 every valley of the crag field was closed and the world outside the
  // ring meadow was ONE massif: its crest 600 to 700 m from the meadow, a grass tableland 300 m wide
  // for an alp, and the rock peaks in the far corners of the tile, over the horizon from anywhere a
  // player starts (seed 349433, pictured in relief). At 80 the field's own valleys stay and the range
  // is a dozen mountains a few hundred metres across, each with its peak a short way in. (The 220
  // was chosen on sight lines measured over a flat tile, which the round planet voids.)
  massClose: 80,
  // The peaks keep the crag world's towers from a third of the way up: lower, measured, it took
  // four points off the ground a Buggy stands on; from the pad the far range reads as peaks, not domes.
  crag: 1.6,
  cragFrom: 0.3,
  massLevel: 0.5,
  // Their radius. At 200 a horn's crest stood 300 to 350 m from the pad and 11 degrees up, under
  // the trees; at 150 it is nearer and its top stands 18 to 20 degrees up (seed 349433).
  homePeak: 160,
  // Four home mountains, not two: a pair a radian either side of the way out, and a second pair
  // further round toward the meadow, as far as the meadow lets a whole mountain stand (at most
  // homeBack). Two alone filled two compass quarters. All four are horns (hornCurve): drawn as
  // massifs they were walls 100 m from the pad whose lip hid everything above it.
  // Census at alpineSummit 200, alpineRock 0.5 on the 12 seeds, measured over the round planet,
  // with beds, ribs and couloirs on the horn faces (hornBeds 1, hornRibs 1), hornCurve 1.05 and
  // gullied faces (faceGully 0.3):
  // rock over the trees in three of four directions from the pad (4 or more of a quarter's 18
  // bearings) on 10 of 12 (today's ground: 6 of 12), the owner's seed 349433 among them (north 6,
  // east 3, south 11, west 7); bearings with rock, median 25.5 of 72, fewest 20 (today's ground: 26.5 and 11).
  // Their summits are ridges (homeCrest) with the crag field's towers at 1.6: as points at crag 1
  // they read from the pad as a loaf with a knob on it, and gave 7 of 12 and a median of 23.5.
  // With the ridge a steeper hornCurve draws a finer peak and loses rock: 1.12 gave 6 of 12, and
  // 1.25 took seeds 4, 7 and 1337 under three directions. With #1104's rule
  // every arrival faces a run of open bearings 90 degrees wide or more, no ground 12 degrees
  // over the eye line within 600 m along it or along the way out.
  homeSpread: 1.0,
  homeBack: 2.1,
  homeCrest: 0.6,
  hornCurve: 1.05,
  hornBeds: 1,
  hornRibs: 1,
  homeWall: 360,
  valeGrade: 0.05,
  peakSteep: 0.7,
  faceTalus: 1.3,
  lowWear: 0.25,
  upliftRadius: 96,
  footprintReach: 56,
  upliftShare: 0.15,
  upliftGain: 1,
  erodibility: 0.008,
  channelArea: 7000,
  glacial: 0,
  steps32: 0,
  steps16: 0,
  steps8: 3,
  spur: 0.22,
  cirque: 0.6,
  bench: 1,
  alpShare: 0.5,
  // A shelf a Buggy climbs to, up to 70 m over the valley, with faces above it that may stand
  // steeper than 50 degrees in the mean; and a wall on most of the range's edge. The shelf rises at
  // 9.6 degrees, not the 14 a Buggy just stands on: drawn at 14.04, every way onto it was over the
  // limit by construction, and with no road followed a Buggy reached none of the high ground on
  // seed 349433. At 9.6 with the gates below, nine seeds of nine reach 24 to 39 percent of it.
  alpGrade: 0.17,
  alpMax: 70,
  wallGrade: 1.8,
  // The headwall at 56 degrees or steeper, however wide the massif. As a share of the roof alone it
  // was a 30 degree bank on the wide massifs: from the pad of seed 349433, 21 of 72 bearings showed
  // rock over the trees. With this, 31, and the south is meadow, a rock wall, peaks and snow in one
  // look; the ground a Buggy reaches without a road stays 19 to 30 percent on nine seeds of nine.
  headwallGrade: 1.5,
  // Walled most of the way round, with a few broad side valleys through the wall. The first draw
  // had a narrow ramp every couple of hundred metres: a ramp 40 m wide between two rising walls
  // is over the limit everywhere but its centre line. Half as many gap lines, each wide enough to
  // carry a floor; from the pad of seed 349433 the south is then an open valley rising to peaks
  // where it was a wall with no sky over it.
  troughRamp: 0.03,
  troughGapCells: 2,
  troughGapFine: 0.1,
  // No gates cut through the wall: with the range in separate mountains the valleys between them
  // are the ways in, and the pad has its own between its two mountains (homePeak).
  padGate: 0,
  keepGates: 0,
  arete: 0.3,
  trough: 70,
  // A hanging alp: the wall at its own height at the valley's edge, the side valleys climbing to
  // bowls the shelf rises away from. From the pad of seed 349433, along sight lines over the round
  // planet, rock over the trees on 0 of 72 bearings became 17 with the walls alone.
  troughShare: 0.6,
  shelfGrade: 0.19,
  rampGrade: 0.15,
  troughFoot: 10,
  // The wall's beds and spurs are off while the range is rebuilt as separate mountains: on the new
  // walls they cut flats 100 m wide at the bed's height with a one-cell needle left standing in
  // them (seed 349433, the row west of the pad through z 100). Back on when that is mended.
  troughLedge: 0,
  troughSpur: 0,
  screeTalus: 0.7,
  cliffTalus: 2.2,
  bandHeight: 52,
  strataWarp: 1.4,
  strataCells: 3,
  detail: 0.1,
  sharpen: 0.5,
  // Shallow where a Buggy drives, full depth on the faces: at 0.06 everywhere the walls over the alp
  // and round the pad were smooth grey sheets 100 m tall. The ground reached without a road is
  // 16.6 to 26.1 percent on twelve seeds, 16.6 to 25.9 without. At 0.45 seed 349433 lost two of its
  // four lakes; ribs raised as far as the gullies are cut stood another cliff clear of the ground
  // behind it and showed no more rock.
  gullyDepth: 0.06,
  faceGully: 0.3,
} as const

/**
 * Where a point stands in the rock's bedding, 0 to 1 up through one bed: the hard band that stands
 * as a cliff is 0.55 to 0.97, and in the glaciated range (mode 2) a bench's tread lies on top of it,
 * from 0 to benchTread. The same phase talus() and the bench cut read, for anything that dresses or
 * builds on the beds (shelves, ledges, goat paths). x and z in world metres, y the ground's height.
 */
export function bedPhase(seed: number, size: number, x: number, z: number, y: number, mode: 1 | 2): number {
  const bandHeight = mode === 2 ? GLACIATED.bandHeight : GEOMORPH.bandHeight
  const warp = mode === 2 ? GLACIATED.strataWarp : GEOMORPH.strataWarp
  const cells = mode === 2 ? GLACIATED.strataCells : GEOMORPH.strataCells
  const band = y / bandHeight + warp * pperlin((x + size / 2) / size * cells, (z + size / 2) / size * cells, subSeed(seed, 8071), cells, cells)
  return band - Math.floor(band)
}

type Tuning = { -readonly [K in keyof typeof GEOMORPH]: (typeof GEOMORPH)[K] extends readonly number[] ? readonly number[] : number }

const SQRT2 = Math.SQRT2
/** A hash of two lattice coordinates and a seed, 0 to 1. */
const hash01 = (a: number, b: number, seed: number) => {
  let h = Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(seed, 1274126177) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}
const INV_SQRT2 = 1 / Math.SQRT2

const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x)
const wrapIndex = (i: number, n: number) => ((i % n) + n) % n
const isPow2 = (n: number) => n > 0 && (n & (n - 1)) === 0

/** Separable periodic box filter (radius in cells), repeated `passes` times: a cheap Gaussian. */
function blur(src: Float64Array, n: number, radius: number, passes: number, scratch?: Float64Array): Float64Array {
  const a = Float64Array.from(src)
  const b = scratch && scratch.length >= n * n ? scratch : new Float64Array(n * n)
  const colSum = new Float64Array(n)
  const w = 2 * radius + 1
  const pow2 = isPow2(n)
  const mask = n - 1
  const innerEnd = n - radius - 1

  for (let p = 0; p < passes; p++) {
    if (pow2 && radius < n) {
      for (let j = 0; j < n; j++) {
        const row = j * n
        let sum = 0
        for (let k = -radius; k <= radius; k++) sum += a[row + (k & mask)]
        let i = 0
        for (; i < radius; i++) {
          b[row + i] = sum / w
          sum += a[row + ((i + radius + 1) & mask)] - a[row + ((i - radius) & mask)]
        }
        for (; i < innerEnd; i++) {
          b[row + i] = sum / w
          sum += a[row + i + radius + 1] - a[row + i - radius]
        }
        for (; i < n; i++) {
          b[row + i] = sum / w
          sum += a[row + ((i + radius + 1) & mask)] - a[row + ((i - radius) & mask)]
        }
      }
      // Row-major vertical sweep using colSum preserves exact per-column IEEE-754 addition order
      // while turning strided column accesses into contiguous cache-line streams.
      colSum.fill(0)
      for (let k = -radius; k <= radius; k++) {
        const srcRow = (k & mask) * n
        for (let i = 0; i < n; i++) colSum[i] += b[srcRow + i]
      }
      for (let j = 0; j < n; j++) {
        const dstRow = j * n
        const addRow = ((j + radius + 1) & mask) * n
        const subRow = ((j - radius) & mask) * n
        for (let i = 0; i < n; i++) {
          const s = colSum[i]
          a[dstRow + i] = s / w
          colSum[i] = s + (b[addRow + i] - b[subRow + i])
        }
      }
    } else {
      for (let j = 0; j < n; j++) {
        const row = j * n
        let sum = 0
        for (let k = -radius; k <= radius; k++) sum += a[row + wrapIndex(k, n)]
        for (let i = 0; i < n; i++) {
          b[row + i] = sum / w
          sum += a[row + wrapIndex(i + radius + 1, n)] - a[row + wrapIndex(i - radius, n)]
        }
      }
      colSum.fill(0)
      for (let k = -radius; k <= radius; k++) {
        const srcRow = wrapIndex(k, n) * n
        for (let i = 0; i < n; i++) colSum[i] += b[srcRow + i]
      }
      for (let j = 0; j < n; j++) {
        const dstRow = j * n
        const addRow = wrapIndex(j + radius + 1, n) * n
        const subRow = wrapIndex(j - radius, n) * n
        for (let i = 0; i < n; i++) {
          const s = colSum[i]
          a[dstRow + i] = s / w
          colSum[i] = s + (b[addRow + i] - b[subRow + i])
        }
      }
    }
  }
  return a
}

/** Van Herk, Gil and Werman prefix/suffix running minimum over `line[0..len-1]`. */
function vanHerkMin(line: Float64Array, prefix: Float64Array, suffix: Float64Array, len: number, w: number) {
  let rem = 0
  for (let i = 0; i < len; i++) {
    if (rem === 0) {
      prefix[i] = line[i]
    } else {
      const p = prefix[i - 1], v = line[i]
      prefix[i] = p < v ? p : v
    }
    if (++rem === w) rem = 0
  }
  let sRem = len % w
  for (let i = len - 1; i >= 0; i--) {
    if (i === len - 1 || sRem === 0) {
      suffix[i] = line[i]
    } else {
      const s = suffix[i + 1], v = line[i]
      suffix[i] = s < v ? s : v
    }
    if (sRem === 0) sRem = w - 1
    else sRem--
  }
}

/** Separable periodic minimum filter, radius in cells (a square window). */
function minFilter(src: Float64Array, n: number, radius: number, scratch?: Float64Array): Float64Array {
  const tmp = scratch && scratch.length >= n * n ? scratch : new Float64Array(n * n)
  const out = new Float64Array(n * n)
  const w = 2 * radius + 1
  const len = n + 2 * radius
  const line = new Float64Array(len + 1), prefix = new Float64Array(len + 1), suffix = new Float64Array(len + 1)
  const pow2 = isPow2(n)
  const mask = n - 1
  const wm1 = w - 1

  for (let j = 0; j < n; j++) {
    const row = j * n
    if (pow2) {
      for (let i = 0; i < len; i++) line[i] = src[row + ((i - radius) & mask)]
    } else {
      for (let i = 0; i < len; i++) line[i] = src[row + wrapIndex(i - radius, n)]
    }
    vanHerkMin(line, prefix, suffix, len, w)
    for (let i = 0; i < n; i++) {
      const a = suffix[i], b = prefix[i + wm1]
      tmp[row + i] = a < b ? a : b
    }
  }
  for (let i = 0; i < n; i++) {
    if (pow2) {
      for (let j = 0; j < len; j++) line[j] = tmp[((j - radius) & mask) * n + i]
    } else {
      for (let j = 0; j < len; j++) line[j] = tmp[wrapIndex(j - radius, n) * n + i]
    }
    vanHerkMin(line, prefix, suffix, len, w)
    for (let j = 0; j < n; j++) {
      const a = suffix[j], b = prefix[j + wm1]
      out[j * n + i] = a < b ? a : b
    }
  }
  return out
}

/** Double a periodic lattice's resolution by cubic interpolation. */
function upsample(src: Float64Array, n: number, rowScratch?: Float64Array): Float64Array {
  const m = 2 * n
  // Rows first: each source row doubled along x, then the columns doubled along z.
  const rows = rowScratch && rowScratch.length >= n * m ? rowScratch : new Float64Array(n * m)
  const out = new Float64Array(m * m)
  const pow2 = isPow2(n)
  const mask = n - 1

  if (pow2 && n >= 4) {
    const end = n - 2
    for (let j = 0; j < n; j++) {
      const r = j * n, o = j * m
      // i = 0
      const s0 = src[r], s1 = src[r + 1]
      rows[o] = s0
      rows[o + 1] = (9 * (s0 + s1) - src[r + mask] - src[r + 2]) * 0.0625
      // Interior i = 1 .. n - 3 (no wrapping)
      for (let i = 1; i < end; i++) {
        const b = src[r + i], c = src[r + i + 1]
        const oi = o + (i << 1)
        rows[oi] = b
        rows[oi + 1] = (9 * (b + c) - src[r + i - 1] - src[r + i + 2]) * 0.0625
      }
      // i = n - 2 and n - 1
      for (let i = end; i < n; i++) {
        const b = src[r + i], c = src[r + ((i + 1) & mask)]
        const oi = o + (i << 1)
        rows[oi] = b
        rows[oi + 1] = (9 * (b + c) - src[r + ((i - 1) & mask)] - src[r + ((i + 2) & mask)]) * 0.0625
      }
    }
    for (let j = 0; j < n; j++) {
      const a = ((j - 1) & mask) * m, b = j * m, c = ((j + 1) & mask) * m, d = ((j + 2) & mask) * m
      const even = (j << 1) * m, odd = even + m
      for (let i = 0; i < m; i++) {
        const rb = rows[b + i]
        out[even + i] = rb
        out[odd + i] = (9 * (rb + rows[c + i]) - rows[a + i] - rows[d + i]) * 0.0625
      }
    }
  } else {
    for (let j = 0; j < n; j++) {
      const r = j * n, o = j * m
      for (let i = 0; i < n; i++) {
        rows[o + 2 * i] = src[r + i]
        rows[o + 2 * i + 1] = (9 * (src[r + i] + src[r + wrapIndex(i + 1, n)]) - src[r + wrapIndex(i - 1, n)] - src[r + wrapIndex(i + 2, n)]) * 0.0625
      }
    }
    for (let j = 0; j < n; j++) {
      const a = wrapIndex(j - 1, n) * m, b = j * m, c = wrapIndex(j + 1, n) * m, d = wrapIndex(j + 2, n) * m
      const even = 2 * j * m, odd = even + m
      for (let i = 0; i < m; i++) {
        out[even + i] = rows[b + i]
        out[odd + i] = (9 * (rows[b + i] + rows[c + i]) - rows[a + i] - rows[d + i]) * 0.0625
      }
    }
  }
  return out
}

/** Downsample a periodic lattice by two, averaging each 2 x 2 block's corner-centred tent. */
function downsample(src: Float64Array, n: number): Float64Array {
  const m = n >> 1, out = new Float64Array(m * m)
  const pow2 = isPow2(n)
  const mask = n - 1
  if (pow2) {
    for (let j = 0; j < m; j++) {
      const z = j << 1
      const r0 = z * n, rM = ((z - 1) & mask) * n, rP = ((z + 1) & mask) * n
      const outRow = j * m
      for (let i = 0; i < m; i++) {
        const x = i << 1
        const xm = (x - 1) & mask, xp = (x + 1) & mask
        out[outRow + i] = (4 * src[r0 + x] + 2 * (src[r0 + xm] + src[r0 + xp] + src[rM + x] + src[rP + x])
          + src[rM + xm] + src[rM + xp] + src[rP + xm] + src[rP + xp]) * 0.0625
      }
    }
  } else {
    const at = (i: number, j: number) => src[wrapIndex(j, n) * n + wrapIndex(i, n)]
    for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
      const x = 2 * i, z = 2 * j
      out[j * m + i] = (4 * at(x, z) + 2 * (at(x - 1, z) + at(x + 1, z) + at(x, z - 1) + at(x, z + 1))
        + at(x - 1, z - 1) + at(x + 1, z - 1) + at(x - 1, z + 1) + at(x + 1, z + 1)) * 0.0625
    }
  }
  return out
}

/** A deterministic hash in [0, 1) of a cell, a direction and a step. */
function jitter(k: number, d: number, step: number, seed: number): number {
  let h = Math.imul(k, 374761393) ^ Math.imul(d + 1, 668265263) ^ Math.imul(step + 7, 2246822519) ^ seed
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/**
 * One landscape on an n x n periodic lattice of spacing `cell`: uplift, stream power with a glacial
 * term above the snowline, and talus relaxation, for `steps` steps. `h` is updated in place;
 * `floor` is the base it never cuts below; `fixed` marks base-level cells.
 */
/** Step 1 of evolve: steepest-descent receivers for active cells (kept small for JIT optimization). */
function evolveReceivers(
  h: Float64Array, wobble: Float32Array,
  active: Int32Array, activeI: Uint16Array, rowStart: Int32Array,
  rec: Int32Array, recDiag: Uint8Array, donorCount: Int32Array,
  n: number, step: number,
) {
  donorCount.fill(0)
  const o0 = step & 7, o1 = (step + 1) & 7, o2 = (step + 2) & 7, o3 = (step + 3) & 7
  const o4 = (step + 4) & 7, o5 = (step + 5) & 7, o6 = (step + 6) & 7, o7 = (step + 7) & 7
  const nM1 = n - 1

  for (let j = 0; j < n; j++) {
    const a0 = rowStart[j], a1 = rowStart[j + 1]
    if (a0 === a1) continue
    const row = j * n
    const up = (j === 0 ? nM1 : j - 1) * n
    const dn = (j === nM1 ? 0 : j + 1) * n
    for (let ai = a0; ai < a1; ai++) {
      const k = active[ai]
      const i = activeI[ai]
      const l = i === 0 ? nM1 : i - 1
      const r = i === nM1 ? 0 : i + 1
      const y = h[k]
      const wb = ai << 3

      let best = 0, bestQ = k, diag = 0
      // Checking drop > 0 before reading wobble skips ~50% of wobble memory loads & multiplies.
      let q = row + r
      let drop = y - h[q]
      if (drop > 0) { const s = drop * wobble[wb + o0]; if (s > best) { best = s; bestQ = q } }
      q = row + l
      drop = y - h[q]
      if (drop > 0) { const s = drop * wobble[wb + o1]; if (s > best) { best = s; bestQ = q } }
      q = dn + i
      drop = y - h[q]
      if (drop > 0) { const s = drop * wobble[wb + o2]; if (s > best) { best = s; bestQ = q } }
      q = up + i
      drop = y - h[q]
      if (drop > 0) { const s = drop * wobble[wb + o3]; if (s > best) { best = s; bestQ = q } }
      q = dn + r
      drop = y - h[q]
      if (drop > 0) { const s = drop * INV_SQRT2 * wobble[wb + o4]; if (s > best) { best = s; bestQ = q; diag = 1 } }
      q = dn + l
      drop = y - h[q]
      if (drop > 0) { const s = drop * INV_SQRT2 * wobble[wb + o5]; if (s > best) { best = s; bestQ = q; diag = 1 } }
      q = up + r
      drop = y - h[q]
      if (drop > 0) { const s = drop * INV_SQRT2 * wobble[wb + o6]; if (s > best) { best = s; bestQ = q; diag = 1 } }
      q = up + l
      drop = y - h[q]
      if (drop > 0) { const s = drop * INV_SQRT2 * wobble[wb + o7]; if (s > best) { best = s; bestQ = q; diag = 1 } }

      rec[k] = bestQ
      recDiag[k] = diag
      if (bestQ !== k) donorCount[bestQ]++
    }
  }
}

/** Step 5 of evolve: two-ring glacial area spread above the snowline. */
function evolveGlacial(
  h: Float64Array, area: Float64Array, ring: Float64Array, spread: Float64Array,
  active: Int32Array, activeI: Uint16Array, rowStart: Int32Array,
  highCells: Int32Array, highI: Uint16Array, highJ: Uint16Array,
  prevSpread: Int32Array, prevSpreadCount: number,
  n: number, iceLo: number, iceNear: number,
): number {
  for (let p = 0; p < prevSpreadCount; p++) spread[prevSpread[p]] = 0
  const nM1 = n - 1
  let highCount = 0

  for (let j = 0; j < n; j++) {
    const a0 = rowStart[j], a1 = rowStart[j + 1]
    if (a0 === a1) continue
    const row = j * n
    const up = (j === 0 ? nM1 : j - 1) * n
    const dn = (j === nM1 ? 0 : j + 1) * n
    for (let ai = a0; ai < a1; ai++) {
      const k = active[ai]
      const y = h[k]
      if (y < iceNear) continue
      const i = activeI[ai]
      const l = i === 0 ? nM1 : i - 1
      const r = i === nM1 ? 0 : i + 1
      let m = area[k]
      let a = area[row + r] * 0.8; if (a > m) m = a
      a = area[row + l] * 0.8; if (a > m) m = a
      a = area[dn + i] * 0.8; if (a > m) m = a
      a = area[up + i] * 0.8; if (a > m) m = a
      a = area[dn + r] * 0.8; if (a > m) m = a
      a = area[dn + l] * 0.8; if (a > m) m = a
      a = area[up + r] * 0.8; if (a > m) m = a
      a = area[up + l] * 0.8; if (a > m) m = a
      ring[k] = m
      if (y >= iceLo) {
        highCells[highCount] = k
        highI[highCount] = i
        highJ[highCount] = j
        highCount++
      }
    }
  }

  for (let hi = 0; hi < highCount; hi++) {
    const k = highCells[hi]
    const i = highI[hi]
    const j = highJ[hi]
    const row = j * n
    const up = (j === 0 ? nM1 : j - 1) * n
    const dn = (j === nM1 ? 0 : j + 1) * n
    const l = i === 0 ? nM1 : i - 1
    const r = i === nM1 ? 0 : i + 1
    let m = ring[k]
    let q = row + r; let a = (h[q] < iceNear ? area[q] : ring[q]) * 0.8; if (a > m) m = a
    q = row + l; a = (h[q] < iceNear ? area[q] : ring[q]) * 0.8; if (a > m) m = a
    q = dn + i; a = (h[q] < iceNear ? area[q] : ring[q]) * 0.8; if (a > m) m = a
    q = up + i; a = (h[q] < iceNear ? area[q] : ring[q]) * 0.8; if (a > m) m = a
    q = dn + r; a = (h[q] < iceNear ? area[q] : ring[q]) * 0.8; if (a > m) m = a
    q = dn + l; a = (h[q] < iceNear ? area[q] : ring[q]) * 0.8; if (a > m) m = a
    q = up + r; a = (h[q] < iceNear ? area[q] : ring[q]) * 0.8; if (a > m) m = a
    q = up + l; a = (h[q] < iceNear ? area[q] : ring[q]) * 0.8; if (a > m) m = a
    spread[k] = m
    prevSpread[hi] = k
  }
  return highCount
}

/** Step 7 of evolve: mass-conserving talus relaxation in exact ascending k order. */
function evolveTalus(
  h: Float64Array, talusLimit: Float64Array, fixed: Uint8Array,
  active: Int32Array, activeI: Uint16Array, rowStart: Int32Array,
  n: number,
) {
  const nM1 = n - 1
  for (let pass = 0; pass < 2; pass++) {
    for (let j = 0; j < n; j++) {
      const a0 = rowStart[j], a1 = rowStart[j + 1]
      if (a0 === a1) continue
      const row = j * n
      const up = (j === 0 ? nM1 : j - 1) * n
      const dn = (j === nM1 ? 0 : j + 1) * n
      for (let ai = a0; ai < a1; ai++) {
        const k = active[ai]
        const y = h[k]
        const limit = talusLimit[k]
        const limitDiag = limit * SQRT2
        const i = activeI[ai]
        const l = i === 0 ? nM1 : i - 1
        const r = i === nM1 ? 0 : i + 1
        const q0 = row + r, q1 = row + l, q2 = dn + i, q3 = up + i
        const q4 = dn + r, q5 = dn + l, q6 = up + r, q7 = up + l
        const e0 = y - h[q0] - limit
        const e1 = y - h[q1] - limit
        const e2 = y - h[q2] - limit
        const e3 = y - h[q3] - limit
        const e4 = y - h[q4] - limitDiag
        const e5 = y - h[q5] - limitDiag
        const e6 = y - h[q6] - limitDiag
        const e7 = y - h[q7] - limitDiag
        let total = 0, most = 0
        if (e0 > 0) { total += e0; if (e0 > most) most = e0 }
        if (e1 > 0) { total += e1; if (e1 > most) most = e1 }
        if (e2 > 0) { total += e2; if (e2 > most) most = e2 }
        if (e3 > 0) { total += e3; if (e3 > most) most = e3 }
        if (e4 > 0) { total += e4; if (e4 > most) most = e4 }
        if (e5 > 0) { total += e5; if (e5 > most) most = e5 }
        if (e6 > 0) { total += e6; if (e6 > most) most = e6 }
        if (e7 > 0) { total += e7; if (e7 > most) most = e7 }
        if (total <= 0) continue
        const shed = 0.5 * most
        const share = shed / total
        h[k] = y - shed
        if (e0 > 0 && !fixed[q0]) h[q0] += e0 * share
        if (e1 > 0 && !fixed[q1]) h[q1] += e1 * share
        if (e2 > 0 && !fixed[q2]) h[q2] += e2 * share
        if (e3 > 0 && !fixed[q3]) h[q3] += e3 * share
        if (e4 > 0 && !fixed[q4]) h[q4] += e4 * share
        if (e5 > 0 && !fixed[q5]) h[q5] += e5 * share
        if (e6 > 0 && !fixed[q6]) h[q6] += e6 * share
        if (e7 > 0 && !fixed[q7]) h[q7] += e7 * share
      }
    }
  }
}

/**
 * One landscape on an n x n periodic lattice of spacing `cell`: uplift, stream power with a glacial
 * term above the snowline, and talus relaxation, for `steps` steps. `h` is updated in place;
 * `floor` is the base it never cuts below; `fixed` marks base-level cells.
 */
function evolve(
  h: Float64Array, floor: Float64Array, uplift: Float64Array, talusLimit: Float64Array, fixed: Uint8Array,
  n: number, cell: number, steps: number, T: Tuning, snowY: number, seed: number,
  /** Per-cell multiple of the stream erodibility (the glaciated range, #1009); null leaves it uniform. */
  wearScale: Float64Array | null = null,
) {
  const count = n * n

  // Compact row-grouped list of non-fixed (active) cells in exact ascending k order so every
  // per-step sweep skips base-level valley cells and hoists row/up/dn per row.
  let activeCount = 0
  for (let k = 0; k < count; k++) if (!fixed[k]) activeCount++
  const active = new Int32Array(activeCount)
  const activeI = new Uint16Array(activeCount)
  const rowStart = new Int32Array(n + 1)
  for (let j = 0, a = 0; j < n; j++) {
    rowStart[j] = a
    const row = j * n
    for (let i = 0; i < n; i++) {
      const k = row + i
      if (!fixed[k]) {
        active[a] = k
        activeI[a] = i
        a++
      }
    }
  }
  rowStart[n] = activeCount

  const rec = new Int32Array(count)
  const recDiag = new Uint8Array(count)
  const donorCount = new Int32Array(count), donorStart = new Int32Array(count + 1), donors = new Int32Array(count)
  const stack = new Int32Array(count), work = new Int32Array(count), outlets = new Int32Array(count)
  const area = new Float64Array(count), spread = new Float64Array(count), ring = new Float64Array(count)
  const highCells = new Int32Array(activeCount), highI = new Uint16Array(activeCount), highJ = new Uint16Array(activeCount)
  const prevSpread = new Int32Array(activeCount)
  let prevSpreadCount = 0
  const cellArea = cell * cell

  // Only populate wobble for active (non-fixed) cells; fixed cells never query receivers.
  const wobble = new Float32Array(activeCount * 8)
  for (let ai = 0; ai < activeCount; ai++) {
    const k = active[ai], wb = ai << 3
    for (let d = 0; d < 8; d++) wobble[wb + d] = 1 + 0.3 * jitter(k, d, 0, seed)
  }

  const channelLo = 0.3 * T.channelArea, channelHi = 1.5 * T.channelArea
  const invChannelSpan = 1 / (channelHi - channelLo)
  const iceLo = snowY - 40
  const iceNear = iceLo - 30
  const invIceSpan = 1 / 100
  const erodibility = T.erodibility
  const glacial = T.glacial

  // Initialize rec[k] = k and area[k] = cellArea once; fixed cells never change rec[k], and
  // only cells in `stack` have their area[k] modified during a step.
  for (let k = 0; k < count; k++) {
    rec[k] = k
    area[k] = cellArea
  }

  for (let step = 0; step < steps; step++) {
    // 1. Receivers
    evolveReceivers(h, wobble, active, activeI, rowStart, rec, recDiag, donorCount, n, step)

    // 2. Build CSR donor lists and collect non-trivial drainage outlets in one scan.
    let acc = 0, outletCount = 0
    for (let k = 0; k < count; k++) {
      const dc = donorCount[k]
      donorStart[k] = acc
      work[k] = acc
      acc += dc
      if (rec[k] === k && (dc > 0 || !fixed[k])) outlets[outletCount++] = k
    }
    donorStart[count] = acc
    for (let ai = 0; ai < activeCount; ai++) {
      const k = active[ai]
      const r = rec[k]
      if (r !== k) donors[work[r]++] = k
    }

    // 3. Stack: every non-trivial drainage tree from its outlet up, receivers before donors.
    let top = 0
    for (let oi = 0; oi < outletCount; oi++) {
      let read = top
      stack[top++] = outlets[oi]
      while (read < top) {
        const c = stack[read++]
        const dEnd = donorStart[c + 1]
        for (let q = donorStart[c]; q < dEnd; q++) stack[top++] = donors[q]
      }
    }

    // 4. Drainage area, from the tips down.
    for (let s = top - 1; s >= 0; s--) {
      const k = stack[s]
      const r = rec[k]
      if (r !== k) area[r] += area[k]
    }

    // 5. Glacial area spread above the snowline.
    prevSpreadCount = evolveGlacial(
      h, area, ring, spread, active, activeI, rowStart,
      highCells, highI, highJ, prevSpread, prevSpreadCount,
      n, iceLo, iceNear,
    )

    // 6. Implicit stream power (n = 1, m = 1/2), outlets first.
    for (let s = 0; s < top; s++) {
      const k = stack[s]
      const ak = area[k]
      area[k] = cellArea
      if (fixed[k]) continue
      const y = h[k] + uplift[k]
      const r = rec[k]
      const sp = spread[k]
      if (r === k || (ak <= channelLo && sp <= 0)) { h[k] = y; continue }
      let c = (ak - channelLo) * invChannelSpan
      c = c <= 0 ? 0 : c >= 1 ? 1 : c * c * (3 - 2 * c)
      let glacier = 0
      if (sp > 0) {
        let ii = (h[k] - iceLo) * invIceSpan
        ii = ii <= 0 ? 0 : ii >= 1 ? 1 : ii * ii * (3 - 2 * ii)
        let g = (sp - channelLo) * invChannelSpan
        g = g <= 0 ? 0 : g >= 1 ? 1 : g * g * (3 - 2 * g)
        glacier = ii * g
      }
      if (c <= 0 && glacier <= 0) { h[k] = y; continue }
      const rate = wearScale
        ? (c > 0 ? c * erodibility * wearScale[k] * Math.sqrt(ak) : 0)
        : (c > 0 ? c * erodibility * Math.sqrt(ak) : 0) + (glacier > 0 ? glacier * glacial * Math.sqrt(sp) : 0)
      const f = recDiag[k] ? rate * INV_SQRT2 : rate
      let next = (y + f * h[r]) / (1 + f)
      const fl = floor[k]
      if (next < fl) next = fl
      h[k] = next
    }

    // 7. Talus relaxation.
    if ((step & 1) === 1 || step === steps - 1) {
      evolveTalus(h, talusLimit, fixed, active, activeI, rowStart, n)
    }
  }
}

/** Build padded (cells + 2) x (cells + 2) interleaved [px, pz] coordinates for an erosionFilter octave. */
function buildErosionPads(cells: number, spacing: number, octaveSeed: number) {
  const padStride = cells + 2
  const pAbs = new Float64Array(padStride * padStride * 2)
  const rawX = new Float64Array(cells * cells), rawZ = new Float64Array(cells * cells)
  for (let qj = 0; qj < cells; qj++) {
    const qRow = qj * cells
    for (let qi = 0; qi < cells; qi++) {
      rawX[qRow + qi] = (0.2 + 0.6 * jitter(qi, qj, 1, octaveSeed)) * spacing
      rawZ[qRow + qi] = (0.2 + 0.6 * jitter(qj, qi, 2, octaveSeed)) * spacing
    }
  }
  for (let dj = 0; dj < padStride; dj++) {
    const qj = dj - 1
    const wj = qj < 0 ? cells - 1 : qj >= cells ? 0 : qj
    const dstRow = dj * padStride
    const srcRow = wj * cells
    const baseZ = qj * spacing
    for (let di = 0; di < padStride; di++) {
      const qi = di - 1
      const wi = qi < 0 ? cells - 1 : qi >= cells ? 0 : qi
      const o = (dstRow + di) << 1
      pAbs[o] = qi * spacing + rawX[srcRow + wi]
      pAbs[o + 1] = baseZ + rawZ[srcRow + wi]
    }
  }
  return { padStride, pAbs }
}

/** Dilate a boolean cell mask along the +-2 gradient stencil read by the next erosionFilter octave. */
function dilateGradientMask(src: Uint8Array, n: number): Uint8Array {
  const out = new Uint8Array(n * n)
  for (let j = 0; j < n; j++) {
    const up = (j + 2 < n ? j + 2 : j + 2 - n) * n
    const down = (j >= 2 ? j - 2 : j - 2 + n) * n
    const row = j * n
    for (let i = 0; i < n; i++) {
      const right = i + 2 < n ? i + 2 : i + 2 - n
      const left = i >= 2 ? i - 2 : i - 2 + n
      out[row + i] = src[row + i] | src[row + right] | src[row + left] | src[up + i] | src[down + i]
    }
  }
  return out
}

/** Single-octave 3 x 3 erosion kernel pass, kept small so JIT register allocation stays spill-free. */
function erosionPass(
  relief: Float64Array, gx: Float64Array, gz: Float64Array,
  active: Uint8Array, rowHas: Uint8Array,
  pAbs: Float64Array, padStride: number,
  n: number, cell: number, spacing: number, gullyDepth: number,
  faceGully: number, faceFrom: number, faceFull: number,
) {
  const reach = 1.5 * spacing, reach2 = reach * reach, inv = 1 / spacing
  const depthScale = gullyDepth * spacing
  const invSlopeSpan = 1 / 0.75, inv56 = 1 / 56
  const faceScale = faceGully > 0 ? (faceGully - gullyDepth) * spacing : 0, invFace = 1 / (faceFull - faceFrom)
  const perCell = Math.round(spacing / cell)
  const pow2Cell = perCell * cell === spacing && isPow2(perCell)
  const cellShift = pow2Cell ? Math.clz32(1) - Math.clz32(perCell) : 0
  const stride2 = padStride << 1

  for (let j = 0; j < n; j++) {
    if (!rowHas[j]) continue
    const row = j * n, z = j * cell
    const cj = pow2Cell ? (j >>> cellShift) : Math.floor(z * inv)
    const cjBase = cj * stride2
    for (let i = 0; i < n; i++) {
      const k = row + i
      if (!active[k]) continue
      const r = relief[k]
      const dx = gx[k], dz = gz[k]
      const slope = Math.sqrt(dx * dx + dz * dz)
      const scale = inv / slope
      const ax = -dz * scale, az = dx * scale
      const x = i * cell
      const ci = pow2Cell ? (i >>> cellShift) : Math.floor(x * inv)
      let sum = 0, weights = 0
      // (1 - d2/reach2)^2 = (reach2 - d2)^2 / reach2^2; the constant 1/reach2^2 cancels in sum/weights.
      let q = cjBase + (ci << 1)
      for (let dj = 0; dj < 3; dj++, q += stride2) {
        let ox = x - pAbs[q], oz = z - pAbs[q + 1], d2 = ox * ox + oz * oz
        if (d2 < reach2) {
          const fall = reach2 - d2, w = fall * fall
          const t = ox * ax + oz * az + 0.5
          const tri = Math.abs(2 * (t - Math.floor(t)) - 1)
          sum += w * (2 * tri * tri * (3 - 2 * tri) - 1); weights += w
        }
        ox = x - pAbs[q + 2]; oz = z - pAbs[q + 3]; d2 = ox * ox + oz * oz
        if (d2 < reach2) {
          const fall = reach2 - d2, w = fall * fall
          const t = ox * ax + oz * az + 0.5
          const tri = Math.abs(2 * (t - Math.floor(t)) - 1)
          sum += w * (2 * tri * tri * (3 - 2 * tri) - 1); weights += w
        }
        ox = x - pAbs[q + 4]; oz = z - pAbs[q + 5]; d2 = ox * ox + oz * oz
        if (d2 < reach2) {
          const fall = reach2 - d2, w = fall * fall
          const t = ox * ax + oz * az + 0.5
          const tri = Math.abs(2 * (t - Math.floor(t)) - 1)
          sum += w * (2 * tri * tri * (3 - 2 * tri) - 1); weights += w
        }
      }
      if (!(weights > 0)) continue
      const g = sum / weights
      const shaped = g >= 0 ? 0.55 * g : g
      let a = (slope - 0.15) * invSlopeSpan; a = a >= 1 ? 1 : a * a * (3 - 2 * a)
      let b = (r - 4) * inv56; b = b >= 1 ? 1 : b * b * (3 - 2 * b)
      let next = r + depthScale * a * b * shaped
      if (faceScale > 0 && slope > faceFrom) {
        let f = (slope - faceFrom) * invFace; f = f >= 1 ? 1 : f * f * (3 - 2 * f)
        // A face is ribbed nearly to its foot, so its cut fades in over 20 m of height, not 56.
        let h = (r - 4) * 0.05; h = h >= 1 ? 1 : h * h * (3 - 2 * h)
        next += faceScale * f * h * shaped
      }
      relief[k] = next > 0 ? next : 0
    }
  }
}

/**
 * The erosion filter: couloirs and ribs that run straight down every face. On a jittered grid of
 * spacing `spacing` (dividing the tile, so the pattern wraps), each grid point lays stripes across
 * the local fall line, phased from the point itself; nearby points are blended by distance. Where
 * the faces turn, the stripes turn with them, so gullies fan and converge the way water and rockfall
 * cut them. Octaves run coarse to fine, each reading the slope the last one left, so finer gullies
 * branch off the ribs of coarser ones. `relief` is updated in place; arithmetic only.
 */
function erosionFilter(
  relief: Float64Array, n: number, cell: number, size: number, seed: number,
  T: Tuning, spacings: readonly number[], finalNeedMask?: Uint8Array | null,
) {
  const validSpacings: number[] = []
  for (const spacing of spacings) {
    const cells = Math.round(size / spacing)
    if (cells * spacing === size) validSpacings.push(spacing)
  }
  if (validSpacings.length === 0) return

  // When a final output mask is supplied, build the exact per-octave dependency mask backwards
  // along the +-2 gradient stencil so masked-out valley/pad/horn cells are skipped bit-identically.
  let masks: (Uint8Array | null)[] | null = null
  if (finalNeedMask) {
    masks = new Array(validSpacings.length)
    masks[validSpacings.length - 1] = finalNeedMask
    for (let idx = validSpacings.length - 2; idx >= 0; idx--) {
      masks[idx] = dilateGradientMask(masks[idx + 1]!, n)
    }
  }

  const count = n * n
  const gx = new Float64Array(count), gz = new Float64Array(count)
  const active = new Uint8Array(count)
  const rowHas = new Uint8Array(n)
  const invStep = 1 / (4 * cell)

  for (let sIdx = 0; sIdx < validSpacings.length; sIdx++) {
    const spacing = validSpacings[sIdx]
    const cells = Math.round(size / spacing)
    const { padStride, pAbs } = buildErosionPads(cells, spacing, seed + spacing * 131)
    const need = masks ? masks[sIdx] : null

    for (let j = 0; j < n; j++) {
      const up = (j + 2 < n ? j + 2 : j + 2 - n) * n
      const down = (j >= 2 ? j - 2 : j - 2 + n) * n
      const row = j * n
      let any = 0
      for (let i = 0; i < n; i++) {
        const k = row + i
        // smoothstep(4, 60, r) is identically 0 for r <= 4, so relief[k] cannot change.
        if ((need && !need[k]) || relief[k] <= 4) { active[k] = 0; continue }
        const right = i + 2 < n ? i + 2 : i + 2 - n
        const left = i >= 2 ? i - 2 : i - 2 + n
        const dx = (relief[row + right] - relief[row + left]) * invStep
        const dz = (relief[up + i] - relief[down + i]) * invStep
        // smoothstep(0.15, 0.9, slope) is identically 0 for slope <= 0.15 (s2 <= 0.0225).
        if (dx * dx + dz * dz <= 0.0225) { active[k] = 0; continue }
        gx[k] = dx
        gz[k] = dz
        active[k] = 1
        any = 1
      }
      rowHas[j] = any
    }

    erosionPass(relief, gx, gz, active, rowHas, pAbs, padStride, n, cell, spacing, T.gullyDepth,
      T.faceGully, T.faceGullyFrom, T.faceGullyFull)
  }
}

/**
 * Concave talus aprons on an n x n periodic lattice: the horizontal distance d from every cell to
 * the nearest wall (relief over T.apronWall), by a two-sweep chamfer transform repeated so it wraps,
 * and an apron of T.apronWall (1 - d / reach)^2 above the floor.
 */
function apronField(relief: Float64Array, n: number, cell: number, seed: number, T: Tuning, distScratch?: Float64Array): Float64Array {
  const count = n * n
  const far = 1e9
  const dist = distScratch && distScratch.length >= count ? distScratch : new Float64Array(count)
  const wall = T.apronWall
  for (let k = 0; k < count; k++) dist[k] = relief[k] >= wall ? 0 : far
  const straight = cell, diagonal = cell * SQRT2
  const pow2 = isPow2(n), mask = n - 1

  for (let round = 0; round < 2; round++) {
    for (let j = 0; j < n; j++) {
      const row = j * n
      const up = (pow2 ? ((j - 1) & mask) : wrapIndex(j - 1, n)) * n
      for (let i = 0; i < n; i++) {
        const k = row + i
        const im1 = pow2 ? ((i - 1) & mask) : wrapIndex(i - 1, n)
        const ip1 = pow2 ? ((i + 1) & mask) : wrapIndex(i + 1, n)
        let d = dist[k]
        const l = dist[row + im1] + straight; if (l < d) d = l
        const u = dist[up + i] + straight; if (u < d) d = u
        const ul = dist[up + im1] + diagonal; if (ul < d) d = ul
        const ur = dist[up + ip1] + diagonal; if (ur < d) d = ur
        dist[k] = d
      }
    }
    for (let j = n - 1; j >= 0; j--) {
      const row = j * n
      const down = (pow2 ? ((j + 1) & mask) : wrapIndex(j + 1, n)) * n
      for (let i = n - 1; i >= 0; i--) {
        const k = row + i
        const im1 = pow2 ? ((i - 1) & mask) : wrapIndex(i - 1, n)
        const ip1 = pow2 ? ((i + 1) & mask) : wrapIndex(i + 1, n)
        let d = dist[k]
        const r = dist[row + ip1] + straight; if (r < d) d = r
        const dn = dist[down + i] + straight; if (dn < d) d = dn
        const dl = dist[down + im1] + diagonal; if (dl < d) d = dl
        const dr = dist[down + ip1] + diagonal; if (dr < d) d = dr
        dist[k] = d
      }
    }
  }
  const out = new Float64Array(count)
  // pperlin is bounded in [-1, 1], so reach <= 1.5 * T.apronReach; skip noise beyond 1.6x reach.
  const maxReach = T.apronReach * 1.6
  for (let j = 0; j < n; j++) {
    const row = j * n
    const py = j / n * 12
    for (let i = 0; i < n; i++) {
      const k = row + i
      const dk = dist[k]
      if (dk >= maxReach) continue
      const reach = T.apronReach * (1 + 0.5 * pperlin(i / n * 12, py, seed, 12, 12))
      const t = 1 - dk / reach
      out[k] = t > 0 ? wall * t * t : 0
    }
  }
  return out
}

/**
 * Fill razor-narrow V-cleft floors where BOTH opposite walls climb steeper than `pinchSlope`
 * directly out of a single-cell bottom (#1157). Leaves monotonic cliffs, ridges, peaks,
 * gentle valleys and all seed cells (pads, central horn, valley floor) untouched.
 */
function softenVPinches(
  heights: Float32Array,
  resolution: number,
  cell: number,
  seedMask: Uint8Array,
  pinchSlope: number,
  passes: number,
) {
  const span = resolution - 1
  const orthDrop = pinchSlope * cell
  const diagDrop = pinchSlope * cell * SQRT2
  const next = new Float32Array(span * span)
  for (let p = 0; p < passes; p++) {
    let changed = 0
    for (let j = 0; j < span; j++) {
      const row = j * resolution
      const up = (j === 0 ? span - 1 : j - 1) * resolution
      const dn = (j === span - 1 ? 0 : j + 1) * resolution
      const sRow = j * span
      for (let i = 0; i < span; i++) {
        const s = sRow + i
        const k = row + i
        const y = heights[k]
        if (seedMask[s]) { next[s] = y; continue }
        const l = i === 0 ? span - 1 : i - 1
        const r = i === span - 1 ? 0 : i + 1
        let target = y
        const ew = Math.min(heights[row + l], heights[row + r]) - orthDrop
        if (ew > target) target = ew
        const ns = Math.min(heights[up + i], heights[dn + i]) - orthDrop
        if (ns > target) target = ns
        const d1 = Math.min(heights[up + l], heights[dn + r]) - diagDrop
        if (d1 > target) target = d1
        const d2 = Math.min(heights[up + r], heights[dn + l]) - diagDrop
        if (d2 > target) target = d2
        if (target > y) {
          next[s] = Math.fround(target)
          changed++
        } else {
          next[s] = y
        }
      }
    }
    if (changed === 0) break
    for (let j = 0; j < span; j++) {
      const row = j * resolution
      const sRow = j * span
      for (let i = 0; i < span; i++) heights[row + i] = next[sRow + i]
    }
  }
}

/**
 * Grade inescapable steep pits created by geomorph erosion (#1157) without touching cliffs,
 * peaks, ridges, broad drivable bowls, arrival pads, the central horn or the valley floor.
 *
 * 1. Softens tight V-cleft pinches where opposing walls climb steeper than `pinchSlope`.
 * 2. Runs a 4-connected slope-limited Priority-Flood DAG from untouched valley/pad/keep seeds:
 *    each geomorph-modified cell u is raised only if ALL already-visited 4-neighbors v require
 *    climbing steeper than `maxSlope` to reach (`F(u) = max(h(u), min_v(F(v) - maxSlope * cell))`).
 *    Every modified cell is guaranteed a cycle-free 4-connected escape path of grade <= `maxSlope`.
 */
function gradeSteepPits(
  heights: Float32Array,
  resolution: number,
  cell: number,
  seedMask: Uint8Array,
  maxSlope: number,
  pinchSlope: number,
) {
  const span = resolution - 1
  const total = span * span

  if (pinchSlope > 0) softenVPinches(heights, resolution, cell, seedMask, pinchSlope, 3)

  const closed = new Uint8Array(total)
  const popped = new Uint8Array(total)
  const heapIdx = new Int32Array(total)
  const heapVal = new Float64Array(total)
  let heapLen = 0

  const push = (idx: number, val: number) => {
    let i = heapLen++
    while (i > 0) {
      const p = (i - 1) >> 1
      const pv = heapVal[p]
      if (pv < val || (pv === val && heapIdx[p] < idx)) break
      heapIdx[i] = heapIdx[p]
      heapVal[i] = pv
      i = p
    }
    heapIdx[i] = idx
    heapVal[i] = val
  }

  // Mark all seed cells closed; push only boundary seeds adjacent to a non-seed cell (exact parity).
  let anyNonSeed = false
  for (let j = 0; j < span; j++) {
    const sRow = j * span
    const upS = (j === 0 ? span - 1 : j - 1) * span
    const dnS = (j === span - 1 ? 0 : j + 1) * span
    const hRow = j * resolution
    for (let i = 0; i < span; i++) {
      const s = sRow + i
      if (!seedMask[s]) { anyNonSeed = true; continue }
      closed[s] = 1
      const l = i === 0 ? span - 1 : i - 1
      const r = i === span - 1 ? 0 : i + 1
      if (!seedMask[sRow + l] || !seedMask[sRow + r] || !seedMask[upS + i] || !seedMask[dnS + i]) {
        push(s, heights[hRow + i])
      }
    }
  }
  if (!anyNonSeed) return

  // Degenerate fallback if the entire tile was modified with zero seeds: seed the lowest cell.
  if (heapLen === 0) {
    let minS = 0, minH = heights[0]
    for (let j = 0; j < span; j++) {
      const hRow = j * resolution, sRow = j * span
      for (let i = 0; i < span; i++) {
        const y = heights[hRow + i]
        if (y < minH) { minH = y; minS = sRow + i }
      }
    }
    closed[minS] = 1
    push(minS, minH)
  }

  const dropStep = maxSlope * cell
  while (heapLen > 0) {
    const s = heapIdx[0]
    const spillVal = heapVal[0]
    const lastIdx = heapIdx[--heapLen]
    const lastVal = heapVal[heapLen]
    if (heapLen > 0) {
      let i = 0
      const half = heapLen >> 1
      while (i < half) {
        let c = (i << 1) + 1
        const r = c + 1
        if (r < heapLen && (heapVal[r] < heapVal[c] || (heapVal[r] === heapVal[c] && heapIdx[r] < heapIdx[c]))) c = r
        if (lastVal < heapVal[c] || (lastVal === heapVal[c] && lastIdx < heapIdx[c])) break
        heapIdx[i] = heapIdx[c]
        heapVal[i] = heapVal[c]
        i = c
      }
      heapIdx[i] = lastIdx
      heapVal[i] = lastVal
    }

    const ci = s % span
    const cj = (s - ci) / span
    const l = ci === 0 ? span - 1 : ci - 1
    const r = ci === span - 1 ? 0 : ci + 1
    const u = cj === 0 ? span - 1 : cj - 1
    const d = cj === span - 1 ? 0 : cj + 1
    const hRow = cj * resolution
    const sRow = cj * span
    const ck = hRow + ci

    if (!seedMask[s]) {
      let bestFloor = Infinity
      if (popped[sRow + r]) { const f = heights[hRow + r] - dropStep; if (f < bestFloor) bestFloor = f }
      if (popped[sRow + l]) { const f = heights[hRow + l] - dropStep; if (f < bestFloor) bestFloor = f }
      if (popped[d * span + ci]) { const f = heights[d * resolution + ci] - dropStep; if (f < bestFloor) bestFloor = f }
      if (popped[u * span + ci]) { const f = heights[u * resolution + ci] - dropStep; if (f < bestFloor) bestFloor = f }
      if (bestFloor < Infinity && heights[ck] < bestFloor) {
        heights[ck] = Math.fround(bestFloor)
      }
    }

    popped[s] = 1

    const nsR = sRow + r
    if (!closed[nsR]) { closed[nsR] = 1; const nh = heights[hRow + r]; push(nsR, nh > spillVal ? nh : spillVal) }
    const nsL = sRow + l
    if (!closed[nsL]) { closed[nsL] = 1; const nh = heights[hRow + l]; push(nsL, nh > spillVal ? nh : spillVal) }
    const nsD = d * span + ci
    if (!closed[nsD]) { closed[nsD] = 1; const nh = heights[d * resolution + ci]; push(nsD, nh > spillVal ? nh : spillVal) }
    const nsU = u * span + ci
    if (!closed[nsU]) { closed[nsU] = 1; const nh = heights[u * resolution + ci]; push(nsU, nh > spillVal ? nh : spillVal) }
  }
}

/** Reshape the mountains of `grid` in place. Returns the coarse lattice for tools. */
export function alpineGeomorph(grid: GeomorphGrid, options: GeomorphOptions, tuning: Partial<Tuning> = {}) {
  const T: Tuning = { ...GEOMORPH, ...tuning }
  const { resolution, cell, size, heights } = grid
  const timings = options.timings
  let mark = performance.now()
  const lap = (name: string) => {
    if (!timings) return
    const now = performance.now(); timings[`alpineGeomorph.${name}`] = now - mark; mark = now
  }
  const span = resolution - 1
  // Keep the geomorphology pyramid on the physical 8 m, 16 m and 32 m lattices across 4 m and 2 m grids.
  const fineStride = Math.max(2, Math.round(8 / (cell > 0 ? cell : 4)))
  if (span <= 0 || span % (fineStride * 4) !== 0 || !(cell > 0) || !(size > 0)) return null
  const fineN = span / fineStride
  const fineCount = fineN * fineN
  const fineCell = cell * fineStride
  const half = size / 2

  // Reusable local scratch buffers (released as soon as alpineGeomorph returns).
  const fineScratch = new Float64Array(fineCount)
  const upsampleRows = new Float64Array((span >> 1) * span)
  const upsampleToSpan = (src: Float64Array): Float64Array => {
    let cur = src
    let curN = fineN
    while (curN < span) {
      cur = upsample(cur, curN, upsampleRows)
      curN <<= 1
    }
    return cur
  }

  // The crag field on the 8 m lattice.
  const source = new Float64Array(fineCount)
  for (let j = 0; j < fineN; j++) {
    const srcRow = (j * fineStride) * resolution
    const dstRow = j * fineN
    for (let i = 0; i < fineN; i++) source[dstRow + i] = heights[srcRow + i * fineStride]
  }

  // 1. Floor and uplift.
  const floorRaw = minFilter(source, fineN, Math.round(T.floorRadius / fineCell), fineScratch)
  const floor = blur(floorRaw, fineN, Math.round(T.floorRadius / fineCell / 2), 2, fineScratch)
  for (let k = 0; k < fineCount; k++) if (floor[k] > source[k]) floor[k] = source[k]
  const excess = new Float64Array(fineCount)
  for (let k = 0; k < fineCount; k++) {
    const e = source[k] - floor[k]
    excess[k] = e > 0 ? e : 0
  }
  const broad = blur(excess, fineN, Math.max(1, Math.round(T.upliftRadius / fineCell / 1.7)), 3, fineScratch)
  // Keep the tallest crags' height in the ranges they become: scale the blurred field so its high
  // end matches the original's.
  let topSource = 0, topBroad = 0
  for (let k = 0; k < fineCount; k++) {
    if (excess[k] > topSource) topSource = excess[k]
    if (broad[k] > topBroad) topBroad = broad[k]
  }
  if (!(topBroad > 1)) return null
  const gain = T.glaciate ? T.summit / topBroad : 0.82 * topSource / topBroad
  const target = new Float64Array(fineCount)
  /** The glaciated range only: 1 on open ground, rising to 2 with how far up the rock of a peak a cell stands. */
  const zoneT = new Float32Array(T.glaciate ? fineCount : 0)
  const ledges = T.glaciate && (T.hornBeds > 0 || T.hornRibs > 0 || (T.troughGrade > 0 && (T.troughLedge > 0 || T.troughSpur > 0 || T.troughReport)))
    ? troughLedges(fineN, cell, subSeed(options.seed, 10091), T, subSeed(options.seed, 8071))
    : null
  /** Cirques cut into the glaciated range, on the 8 m lattice: centre cell, floor height over the valley floor, radius (m). */
  const cirques: { i: number; j: number; floor: number; radius: number }[] = []
  /** The glaciated range's side valleys through its trough wall: where each leaves the open ground, the way it runs in, and how far. */
  const sideValleys: { x: number; z: number; ux: number; uz: number; length: number; halfWidth: number }[] = []
  /** The glaciated range's drawn valley floors: height over valeLevel at each 8 m cell, under the mountains too. */
  let valeBase: Float64Array | null = null
  let valeLevel = 0
  /** The glaciated range: metres from each cell of open ground to the nearest mountain's foot (0 inside one, 255 at most); 8 m lattice. */
  const shoreRoom = new Uint8Array(T.glaciate ? fineCount : 0)
  /** The trough wall's height (m) at each cell that stands on its face or its lip, 0 elsewhere; 8 m lattice. */
  const wallHigh = new Float32Array(T.glaciate && T.trough > 0 ? fineCount : 0)
  // The ranges keep the crag field's footprint, dilated a little for their aprons: the meadows,
  // the lake basins and the pads' approaches stay open.
  const inside = new Float64Array(fineCount)
  for (let k = 0; k < fineCount; k++) inside[k] = excess[k] > 8 ? 1 : 0
  const footprint = blur(inside, fineN, Math.max(1, Math.round(T.footprintReach / fineCell)), 2, fineScratch)
  const cragMid = T.glaciate && T.crag > 0 ? blur(excess, fineN, Math.max(1, Math.round(T.cragRadius / fineCell)), 2) : null
  if (T.glaciate) {
    // The #807 uplift rises to full height across the crag mask's edge, a few tens of metres, so a
    // range is born as a wall whatever erodes it afterwards (measured: 31 to 35 degrees at every
    // height with scree, gullies and ice all switched off). A glaciated range has a profile instead:
    // a gentle footslope, the trough wall, a shoulder (the alp) where the older, wider valley floor
    // was, then the summit rock. The uplift is that profile, read by distance in from the valley
    // floor, so a wide massif carries a high peak and a narrow one is a foothill. Where the shoulder
    // lies, how wide it is and how fast the distance runs all drift across the world, and rivers
    // and ice then cut through it, so it is never a ring of terraces round a hill.
    // The crag field's mountains are threaded by valleys every 200 to 300 m, and a massif 100 m
    // from edge to crest cannot stand 150 m tall without being a wall. So valleys narrower than
    // massClose are closed: the range is fewer, wider bodies, and the valleys that remain are the
    // broad ones.
    const mass = blur(inside, fineN, Math.max(1, Math.round(T.massClose / fineCell)), 2)
    /** How far each cell is one of the pads' home mountains (hornCurve): those are drawn as horns. */
    let hornW: Float64Array | null = null
    /** Inside a home mountain's own outline, how far in from its foot toward its middle, 0 to 1. */
    let hornU: Float64Array | null = null
    if (T.homePeak > 0) {
      if (T.hornCurve > 0) { hornW = new Float64Array(fineCount); hornU = new Float64Array(fineCount) }
      const hSeed = subSeed(options.seed, 1019)
      for (let p = 0; p < options.pads.length; p++) {
        const pad = options.pads[p]
        // The way out: away from the kept disc the pad stands beside, so the mountains stand behind
        // the pad and the meadow in front of it stays open.
        let ox = 1, oz = 0, near = Infinity
        for (const o of options.keep ?? []) {
          let dx = pad.x - o.x, dz = pad.z - o.z
          dx -= size * Math.round(dx / size); dz -= size * Math.round(dz / size)
          const d = Math.hypot(dx, dz)
          if (d < near && d > 1) { near = d; ox = dx / d; oz = dz / d }
        }
        const out = Math.atan2(oz, ox)
        const clear = options.padClear + 24 + 12
        // `crest` is the way a mountain's summit ridge runs. With it the ground climbs to a line, not to
        // a point: a cone over a round foot was a dome with one tooth on it from the pad.
        const stamp = (cx: number, cz: number, r: number, value: number, warped: number, crest?: { x: number; z: number; lead: number }) => {
          const ci = Math.round((cx + size / 2) / fineCell), cj = Math.round((cz + size / 2) / fineCell)
          const reach = Math.ceil(r * (1 + warped) / fineCell)
          for (let dj = -reach; dj <= reach; dj++) {
            const j = wrapIndex(cj + dj, fineN)
            for (let di = -reach; di <= reach; di++) {
              const i = wrapIndex(ci + di, fineN)
              // A warped outline: a mountain's foot is bays and buttresses, not a circle.
              const edge = r * (1 + warped * pperlin((i * fineCell / size) * 9, (j * fineCell / size) * 9, hSeed + 3, 9, 9))
              const rho = Math.hypot(di, dj) * fineCell
              if (rho <= edge) {
                const q = j * fineN + i
                mass[q] = value
                if (hornW && hornU) {
                  hornW[q] = value
                  let inward = value > 0 ? 1 - rho / edge : 0
                  if (crest && inward > 0) {
                    const half = T.homeCrest * r
                    const along = (di * crest.x + dj * crest.z) * fineCell
                    const s = along < -half ? -half : along > half ? half : along
                    const off = Math.hypot(di * fineCell - crest.x * s, dj * fineCell - crest.z * s)
                    inward = 1 - off / (off + edge - rho + 1e-6)
                    // Along the ridge: the summit toward one end, a saddle, a lower second peak.
                    const v = (s / half) * crest.lead
                    const drop = v > 0.45 ? (v - 0.45) * 0.5 : v > -0.1 ? (0.45 - v) * 0.5 : v > -0.6 ? 0.275 - (-0.1 - v) * 0.3 : 0.125 + (-0.6 - v) * 0.6
                    inward *= 1 - drop * inward
                  }
                  hornU[q] = value > 0 && hornU[q] > inward ? hornU[q] : inward
                }
              }
            }
          }
        }
        let longest = 0
        // Two either side of the way out and, with homeBack, two more further round toward the
        // meadow: two bodies show rock in two compass quarters, and a player turning round at the
        // pad should find it in three. The meadow's own ground stays open whatever is stamped on it.
        const turns = T.homeBack > 0 ? [T.homeSpread, T.homeBack] : [T.homeSpread]
        for (let t = 0; t < turns.length; t++) for (let side = -1; side <= 1; side += 2) {
          const id = p * 4 + t * 2 + (side + 1) / 2
          const u1 = hash2(id, 1, hSeed) / 4294967296, u2 = hash2(id, 2, hSeed) / 4294967296
          const r = T.homePeak * (t === 0 ? 1 : T.homeBackSize) * (0.9 + 0.25 * u2)
          // The back pair stands as far round toward the meadow as the meadow lets a whole mountain
          // stand: the kept disc's meadow is left open whatever is stamped on it, and at a fixed
          // turn the meadow cut these two down to slivers (seed 349433: nothing to the north at all).
          let turn = turns[t] + 0.2 * (u1 - 0.5)
          if (t > 0) for (; turn > T.homeSpread + 0.5; turn -= 0.05) {
            const a = out + side * turn
            const cx = pad.x + Math.cos(a) * (clear + r), cz = pad.z + Math.sin(a) * (clear + r)
            let whole = true
            for (const o of options.keep ?? []) {
              let dx = cx - o.x, dz = cz - o.z
              dx -= size * Math.round(dx / size); dz -= size * Math.round(dz / size)
              if (Math.hypot(dx, dz) < o.radius + 80 + 0.6 * r) whole = false
            }
            if (whole) break
          }
          const a = out + side * turn
          if (t === 0 && r > longest) longest = r
          // Broadside to the pad, give or take 25 degrees, the summit at either end.
          const lie = a + Math.PI / 2 + 0.87 * (hash2(id, 3, hSeed) / 4294967296 - 0.5)
          stamp(pad.x + Math.cos(a) * (clear + r), pad.z + Math.sin(a) * (clear + r), r, 1, 0.3,
            T.homeCrest > 0 ? { x: Math.cos(lie), z: Math.sin(lie), lead: u1 < 0.5 ? -1 : 1 } : undefined)
        }
        // The valley between them, from the pad to their far side.
        if (T.homeValley > 0) {
          const run = clear + 2 * longest
          for (let s = 0; s <= run; s += fineCell) stamp(pad.x + ox * s, pad.z + oz * s, T.homeValley, 0, 0.25)
        }
      }
    }
    // Where a home mountain runs into its neighbour the two profiles meet over a few cells.
    if (hornW) hornW = blur(hornW, fineN, 3, 2)
    for (let k = 0; k < fineCount; k++) if (mass[k] > T.massLevel && footprint[k] < 1) footprint[k] = 1
    const dist = new Float64Array(fineCount)
    const FAR = 1e9
    for (let k = 0; k < fineCount; k++) dist[k] = mass[k] > T.massLevel ? FAR : 0
    // Ground this pass leaves alone is valley floor to the range: the horn's kept disc and the
    // arrival pads. A massif rises away from their edge by its footslope. Without this the range
    // stood at shoulder height right round the horn's disc, a wall that shut the arrival meadow in.
    /** Ground this pass leaves alone: the ring meadow and the pads' clearings. */
    const meadow = new Uint8Array(fineCount)
    const openGround = [
      ...(options.keep ?? []).map(o => ({ x: o.x, z: o.z, radius: o.radius + 80 })),
      ...options.pads.map(o => ({ x: o.x, z: o.z, radius: options.padClear + 24 })),
    ]
    for (const o of openGround) {
      const ci = Math.round((o.x + size / 2) / fineCell), cj = Math.round((o.z + size / 2) / fineCell)
      const reach = Math.ceil(o.radius / fineCell)
      for (let dj = -reach; dj <= reach; dj++) {
        const row = wrapIndex(cj + dj, fineN) * fineN
        for (let di = -reach; di <= reach; di++) {
          if ((di * di + dj * dj) * fineCell * fineCell <= o.radius * o.radius) { const q = row + wrapIndex(ci + di, fineN); dist[q] = 0; meadow[q] = 1 }
        }
      }
    }
    const dD = fineCell * SQRT2
    const nM1 = fineN - 1
    if (T.valeGrade > 0) {
      const DI = [1, -1, 0, 0, 1, 1, -1, -1], DJ = [0, 0, 1, -1, 1, -1, 1, -1]
      const queue = new Int32Array(fineCount), queued = new Uint8Array(fineCount)
      // Lowers the distances in `out` from the cells in `from`, through the cells `pass` allows, and adds
      // every cell reached for the first time to `reached`.
      const spread = (out: Float32Array, pass: (k: number) => boolean, from: number[], reached?: number[]) => {
        let head = 0, tail = 0, count = 0
        for (const k of from) if (!queued[k]) { queue[tail] = k; tail = tail === fineCount - 1 ? 0 : tail + 1; queued[k] = 1; count++ }
        while (count > 0) {
          const k = queue[head]; head = head === fineCount - 1 ? 0 : head + 1; count--; queued[k] = 0
          const i = k % fineN, j = (k - i) / fineN, d = out[k]
          for (let n = 0; n < 8; n++) {
            const q = wrapIndex(j + DJ[n], fineN) * fineN + wrapIndex(i + DI[n], fineN)
            if (!pass(q)) continue
            const c = d + (n < 4 ? fineCell : dD)
            if (c < out[q]) {
              if (reached && out[q] === Infinity) reached.push(q)
              out[q] = c
              if (!queued[q]) { queue[tail] = q; tail = tail === fineCount - 1 ? 0 : tail + 1; queued[q] = 1; count++ }
            }
          }
        }
      }
      const isOpen = (k: number) => dist[k] === 0
      const always = () => true
      const geo = new Float32Array(fineCount), toJoined = new Float32Array(fineCount)
      const pocket: number[] = []
      const inPocket = new Uint8Array(fineCount)
      const passCells = Math.ceil(T.valePass / fineCell)
      // Joining a pocket only opens ground, so both distances can only fall: each round goes on from the
      // cells the last one opened, and comes to the same distances as a fresh start.
      const joined: number[] = []
      let seeds: number[] = []
      for (let k = 0; k < fineCount; k++) { geo[k] = meadow[k] ? 0 : Infinity; toJoined[k] = Infinity; if (meadow[k]) { seeds.push(k); joined.push(k) } }
      for (let round = 0; round < 40; round++) {
        spread(geo, isOpen, seeds, joined)
        for (const k of joined) toJoined[k] = 0
        spread(toJoined, always, joined)
        joined.length = 0
        seeds = []
        // The pocket of open ground nearest to ground that is joined.
        let best = -1, bestD = Infinity
        for (let k = 0; k < fineCount; k++) if (dist[k] === 0 && geo[k] === Infinity && toJoined[k] < bestD) { bestD = toJoined[k]; best = k }
        if (best < 0) break
        pocket.length = 0
        pocket.push(best); inPocket[best] = 1
        for (let at = 0; at < pocket.length; at++) {
          const k = pocket[at], i = k % fineN, j = (k - i) / fineN
          for (let n = 0; n < 4; n++) {
            const q = wrapIndex(j + DJ[n], fineN) * fineN + wrapIndex(i + DI[n], fineN)
            if (dist[q] === 0 && geo[q] === Infinity && !inPocket[q]) { inPocket[q] = 1; pocket.push(q) }
          }
        }
        for (const k of pocket) inPocket[k] = 0
        if (pocket.length < T.valeMinCells) { for (const k of pocket) dist[k] = FAR; continue }
        // A pass: down the distance to joined ground, opened to either side.
        let k = best
        for (let guard = 0; guard < 2 * fineN && toJoined[k] > 0; guard++) {
          const i = k % fineN, j = (k - i) / fineN
          for (let dj = -passCells; dj <= passCells; dj++) for (let di = -passCells; di <= passCells; di++) {
            if ((di * di + dj * dj) * fineCell * fineCell > T.valePass * T.valePass) continue
            const jq = wrapIndex(j + dj, fineN), iq = wrapIndex(i + di, fineN), q = jq * fineN + iq
            if (dist[q] === 0) continue
            dist[q] = 0
            for (let n = 0; n < 8; n++) { const b = wrapIndex(jq + DJ[n], fineN) * fineN + wrapIndex(iq + DI[n], fineN); if (geo[b] < Infinity) seeds.push(b) }
          }
          let next = k, low = toJoined[k]
          for (let n = 0; n < 8; n++) {
            const q = wrapIndex(j + DJ[n], fineN) * fineN + wrapIndex(i + DI[n], fineN)
            if (toJoined[q] < low) { low = toJoined[q]; next = q }
          }
          if (next === k) break
          k = next
        }
      }
      valeBase = new Float64Array(fineCount)
      for (let k = 0; k < fineCount; k++) if (dist[k] === 0 && geo[k] < Infinity) valeBase[k] = T.valeMax * (1 - Math.exp(-T.valeGrade * geo[k] / T.valeMax))
      // The meadow's own level: the low end of the ground along the rim of the ring and the pads'
      // clearings, where the valleys leave it. (The floor field over the whole kept disc stood 15 m
      // higher on seed 349433, the horn's hills lifting it, and the valleys met the meadow at a bank.)
      const levels: number[] = []
      for (let k = 0; k < fineCount; k++) {
        if (!meadow[k]) continue
        const i = k % fineN, j = (k - i) / fineN
        let rim = false
        for (let n = 0; n < 4; n++) if (!meadow[wrapIndex(j + DJ[n], fineN) * fineN + wrapIndex(i + DI[n], fineN)]) rim = true
        if (rim) levels.push(source[k])
      }
      levels.sort((a, b) => a - b)
      valeLevel = levels.length ? levels[Math.floor(levels.length * 0.2)] : 0
      // A pad stands on the meadow by construction, and it is where a player measures from: with
      // pads, the valleys leave at the lowest pad's own ground. (The rim's low end still stood 11 m
      // over the pad of seed 349433, where crags abut the ring: a bank across every valley mouth.)
      let padLevel = Infinity
      for (const pad of options.pads) {
        const k = wrapIndex(Math.round((pad.z + size / 2) / fineCell), fineN) * fineN + wrapIndex(Math.round((pad.x + size / 2) / fineCell), fineN)
        if (source[k] < padLevel) padLevel = source[k]
      }
      if (T.troughReport) {
        const pk = wrapIndex(Math.round((T.troughProbeZ + size / 2) / fineCell), fineN) * fineN + wrapIndex(Math.round((T.troughProbeX + size / 2) / fineCell), fineN)
        console.error(`vale: rim low end ${valeLevel.toFixed(1)}, lowest pad ${padLevel.toFixed(1)}; at the probe: open ${dist[pk] === 0}, along the valleys ${geo[pk].toFixed(0)} m, floor over the level ${valeBase[pk].toFixed(1)}, old ground ${source[pk].toFixed(1)}, floor field ${floor[pk].toFixed(1)}`)
      }
      if (padLevel < valeLevel) valeLevel = padLevel
    }
    // How far each cell of open ground lies from the nearest mountain's foot, capped at 255 m: the
    // lakes read it (inlandLakes.ts) so that none fills a valley from wall to wall.
    {
      const room = new Float32Array(fineCount)
      for (let k = 0; k < fineCount; k++) room[k] = dist[k] === 0 ? 1e9 : 0
      for (let round = 0; round < 2; round++) {
        for (let j = 0; j < fineN; j++) {
          const row = j * fineN, up = (j === 0 ? nM1 : j - 1) * fineN
          for (let i = 0; i < fineN; i++) {
            const l = i === 0 ? nM1 : i - 1, r = i === nM1 ? 0 : i + 1
            const m = Math.min(room[row + l] + fineCell, room[up + i] + fineCell, room[up + l] + dD, room[up + r] + dD)
            if (m < room[row + i]) room[row + i] = m
          }
        }
        for (let j = nM1; j >= 0; j--) {
          const row = j * fineN, dn = (j === nM1 ? 0 : j + 1) * fineN
          for (let i = nM1; i >= 0; i--) {
            const l = i === 0 ? nM1 : i - 1, r = i === nM1 ? 0 : i + 1
            const m = Math.min(room[row + r] + fineCell, room[dn + i] + fineCell, room[dn + l] + dD, room[dn + r] + dD)
            if (m < room[row + i]) room[row + i] = m
          }
        }
      }
      for (let k = 0; k < fineCount; k++) shoreRoom[k] = room[k] > 255 ? 255 : Math.round(room[k])
    }
    const carry = valeBase
    const relax = (k: number, q: number, step: number) => {
      const c = dist[q] + step
      if (c < dist[k]) { dist[k] = c; if (carry) carry[k] = carry[q] }
    }
    // Chamfer distance, forward then back, twice so it settles across the tile's wrap.
    for (let round = 0; round < 2; round++) {
      for (let j = 0; j < fineN; j++) {
        const row = j * fineN, up = (j === 0 ? nM1 : j - 1) * fineN
        for (let i = 0; i < fineN; i++) {
          const l = i === 0 ? nM1 : i - 1, r = i === nM1 ? 0 : i + 1
          relax(row + i, row + l, fineCell)
          relax(row + i, up + i, fineCell)
          relax(row + i, up + l, dD)
          relax(row + i, up + r, dD)
        }
      }
      for (let j = nM1; j >= 0; j--) {
        const row = j * fineN, dn = (j === nM1 ? 0 : j + 1) * fineN
        for (let i = nM1; i >= 0; i--) {
          const l = i === 0 ? nM1 : i - 1, r = i === nM1 ? 0 : i + 1
          relax(row + i, row + r, fineCell)
          relax(row + i, dn + i, fineCell)
          relax(row + i, dn + l, dD)
          relax(row + i, dn + r, dD)
        }
      }
    }
    if (valeBase) {
      // Under a mountain the floor is its nearest valley's at the foot and an average further in,
      // so two valleys at different heights leave no step along the crest between them.
      const smooth = blur(valeBase, fineN, 6, 2)
      for (let k = 0; k < fineCount; k++) {
        const d = dist[k] >= FAR ? 0 : dist[k]
        valeBase[k] += (smooth[k] - valeBase[k]) * smoothstep(0, 80, d)
      }
      valeBase.set(blur(valeBase, fineN, 2, 2))
    }
    // How wide is the massif each cell stands in: the distance at its crest, carried down its
    // flanks.
    const crest = Float64Array.from(dist)
    for (let k = 0; k < fineCount; k++) if (crest[k] >= FAR) crest[k] = 0
    // Cells are visited from the crests outward, so each one's uphill neighbours are already settled.
    const order = new Uint32Array(fineCount)
    let inRange = 0
    for (let k = 0; k < fineCount; k++) if (crest[k] > 0) order[inRange++] = k
    const byDistance = order.subarray(0, inRange).sort((p, q) => crest[q] - crest[p])
    for (let o = 0; o < inRange; o++) {
      const k = byDistance[o]
      const d = dist[k]
      const i = k % fineN, j = (k - i) / fineN
      const l = i === 0 ? nM1 : i - 1, r = i === nM1 ? 0 : i + 1
      const up = (j === 0 ? nM1 : j - 1) * fineN, dn = (j === nM1 ? 0 : j + 1) * fineN, row = j * fineN
      let m = crest[k]
      let q = row + l; if (dist[q] > d && crest[q] > m) m = crest[q]
      q = row + r; if (dist[q] > d && crest[q] > m) m = crest[q]
      q = up + i; if (dist[q] > d && crest[q] > m) m = crest[q]
      q = dn + i; if (dist[q] > d && crest[q] > m) m = crest[q]
      q = up + l; if (dist[q] > d && crest[q] > m) m = crest[q]
      q = up + r; if (dist[q] > d && crest[q] > m) m = crest[q]
      q = dn + l; if (dist[q] > d && crest[q] > m) m = crest[q]
      q = dn + r; if (dist[q] > d && crest[q] > m) m = crest[q]
      crest[k] = m
    }
    const width = blur(crest, fineN, 6, 2)
    const headSite = new Uint8Array(fineCount)
    const pSeed = subSeed(options.seed, 1009)
    const gapCells = Math.max(1, Math.round(T.troughGapCells))
    // Each gate is a line from the range's edge straight in: from the pad, the nearest point of a
    // set lies along the set's own normal, so the line runs square to the wall.
    const gates: { x: number; z: number; ux: number; uz: number; length: number }[] = []
    if (T.trough > 0 && T.keepGates > 0) {
      const count = Math.round(T.keepGates)
      for (const o of options.keep ?? []) {
        const turn = (subSeed(options.seed, 1013) % 3600) / 3600 * Math.PI * 2
        for (let g = 0; g < count; g++) {
          const a = turn + (g / count) * Math.PI * 2
          const ux = Math.cos(a), uz = Math.sin(a)
          // The massif's width a few cells past the meadow's edge (the edge is o.radius + 80 out).
          const out = o.radius + 80 + 3 * fineCell
          const k = wrapIndex(Math.round((o.z + uz * out + size / 2) / fineCell), fineN) * fineN + wrapIndex(Math.round((o.x + ux * out + size / 2) / fineCell), fineN)
          const here = width[k] > crest[k] ? width[k] : crest[k]
          if (!(here > 0)) continue
          gates.push({ x: o.x + ux * (o.radius + 80), z: o.z + uz * (o.radius + 80), ux, uz, length: 0.85 * here })
        }
      }
    }
    if (T.trough > 0 && T.padGate > 0) {
      const reach = Math.ceil(T.padGateReach / fineCell)
      for (const pad of options.pads) {
        const pi = Math.round((pad.x + size / 2) / fineCell), pj = Math.round((pad.z + size / 2) / fineCell)
        let best = -1, bestD = Infinity, bestI = 0, bestJ = 0
        // Failing a massif that wide, the widest one in reach.
        let widest = -1, widestW = 0, widestI = 0, widestJ = 0
        for (let dj = -reach; dj <= reach; dj++) {
          const row = wrapIndex(pj + dj, fineN) * fineN
          for (let di = -reach; di <= reach; di++) {
            const k = row + wrapIndex(pi + di, fineN)
            // The edge: massif cells a cell or two in from open ground.
            if (!(dist[k] > 0) || dist[k] > 2.5 * fineCell) continue
            const d = di * di + dj * dj
            if (d > reach * reach) continue
            const here = width[k] > crest[k] ? width[k] : crest[k]
            if (here >= T.padGate) { if (d < bestD) { bestD = d; best = k; bestI = di; bestJ = dj } }
            else if (here > widestW) { widestW = here; widest = k; widestI = di; widestJ = dj }
          }
        }
        if (best < 0) { best = widest; bestI = widestI; bestJ = widestJ }
        if (best < 0) continue
        const away = Math.hypot(bestI, bestJ) || 1
        const w = width[best] > crest[best] ? width[best] : crest[best]
        gates.push({
          x: (pi + bestI) * fineCell - size / 2, z: (pj + bestJ) * fineCell - size / 2,
          ux: bestI / away, uz: bestJ / away, length: 0.85 * w,
        })
      }
    }
    for (const g of gates) sideValleys.push({ ...g, halfWidth: T.padGateWidth })
    const tallWall = T.trough > 0 && T.troughShare > 0
    const bowlRim = T.padGateWidth + 40
    // Each gate's bowl: where its floor ends, and how high it has climbed by then.
    const bowls = tallWall && T.shelfGrade > 0 && T.rampGrade > 0
      ? gates.map(g => ({ x: g.x + g.ux * g.length, z: g.z + g.uz * g.length, top: T.rampGrade * g.length }))
      : []
    const foldAt = (xN: number, zN: number) => {
      const fold = pperlin(xN * 22, zN * 22, pSeed + 7, 22, 22) + 0.5 * pperlin(xN * 45, zN * 45, pSeed + 8, 45, 45)
      return fold < 0 ? -fold : fold
    }
    for (let j = 0; j < fineN; j++) {
      const zN = (j * fineCell) / size
      for (let i = 0; i < fineN; i++) {
        const k = j * fineN + i
        const d = dist[k] >= FAR ? 0 : dist[k]
        // The massif's width here: the smoothed crest distance, but never less than this cell's own
        // crest, or every cell near a top would read as the top and the peak would be a table.
        const wHere = width[k] > crest[k] ? width[k] : crest[k]
        if (!(d > 0) || !(wHere > 1)) { target[k] = 0; continue }
        const xN = (i * fineCell) / size
        const spur = 1 + T.spur * pperlin(xN * 14, zN * 14, pSeed + 5, 14, 14)
        const wide = pperlin(xN * 5, zN * 5, pSeed + 1, 5, 5)
        const tall = pperlin(xN * 4, zN * 4, pSeed + 2, 4, 4)
        const horn = hornW ? hornW[k] : 0
        // The ribs' folds at this cell, read by the rock and twice by a horn; -1 until first asked for.
        let foldOff = -1
        let t = d / wHere
        // Spurs and the gullies between them on the flanks, fading out toward the crest line.
        t *= 1 + (spur - 1) * (1 - t)
        if (t > 1) t = 1
        // The alp. A massif this world has room for is a few hundred metres from edge to crest, and
        // 12 degrees over 250 m is 53 m: a shoulder higher than its width allows can only be ringed
        // by a wall. So the alp's height is what its own width lets a Buggy climb.
        // Where the range's edge is walled and where it is a gap. In a gap the grass runs far up
        // into the massif, a side valley's ramp between the rock on either hand: that is the way a
        // Buggy gets onto the shelves, and with the rock this far out there is no other.
        let walled = 0
        if (T.trough > 0) {
          const gap = pperlin(xN * gapCells, zN * gapCells, pSeed + 11, gapCells, gapCells) + T.troughGapFine * pperlin(xN * 17, zN * 17, pSeed + 12, 17, 17)
          // Either broad gaps (a share of the edge is unwalled), or narrow ramps: the wall runs
          // nearly all the way round and a ramp climbs through it wherever the noise crosses zero,
          // so a massif keeps its face from the valley and a Buggy still finds a way up every
          // couple of hundred metres.
          walled = T.troughRamp > 0 ? smoothstep(T.troughRamp, T.troughRamp + T.troughEdge, gap < 0 ? -gap : gap) : smoothstep(T.troughGaps - 0.5, T.troughGaps - 0.32, gap)
          for (const g of gates) {
            let dx = i * fineCell - size / 2 - g.x, dz = j * fineCell - size / 2 - g.z
            dx -= size * Math.round(dx / size); dz -= size * Math.round(dz / size)
            // Most cells are far from most gates, where the gate shuts nothing.
            const far = g.length + 24 + T.padGateWidth + 41
            if (dx > far || dx < -far || dz > far || dz < -far) continue
            const run = clamp(dx * g.ux + dz * g.uz, -24, g.length)
            const off = Math.hypot(dx - run * g.ux, dz - run * g.uz)
            const shut = smoothstep(T.padGateWidth, T.padGateWidth + 40, off)
            if (shut < walled) walled = shut
          }
          if (T.homeWall > 0) for (const pad of options.pads) {
            let dx = i * fineCell - size / 2 - pad.x, dz = j * fineCell - size / 2 - pad.z
            dx -= size * Math.round(dx / size); dz -= size * Math.round(dz / size)
            const far = T.homeWall + 81
            if (dx > far || dx < -far || dz > far || dz < -far) continue
            const home = 1 - smoothstep(T.homeWall, T.homeWall + 80, Math.hypot(dx, dz))
            if (home > walled) walled = home
          }
        }
        let t3 = T.alpShare * (1 + 0.3 * wide) + T.gapReach * (1 - walled) * (T.trough > 0 ? 1 : 0)
        if (t3 > 0.85) t3 = 0.85
        if (T.alpWide > 0 && t3 * wHere > T.alpWide) t3 = T.alpWide / wHere
        let alp = T.alpGrade * t3 * wHere
        if (alp > T.alpMax) alp = T.alpMax
        // The hanging alp's height here: the wall's own, by the massif's width, and round a side
        // valley's bowl no higher than the shelf can climb from it.
        let highPlain = 0
        if (tallWall) {
          highPlain = T.trough * (0.8 + 0.4 * tall)
          const most = T.troughShare * wHere
          if (highPlain > most) highPlain = most
          const px = i * fineCell - size / 2, pz = j * fineCell - size / 2
          for (const b of bowls) {
            let dx = px - b.x, dz = pz - b.z
            dx -= size * Math.round(dx / size); dz -= size * Math.round(dz / size)
            // From the bowl's rim, where the gate's floor has become wall: measured from its middle
            // the shelf stood 13 m over the floor across the 40 m the wall takes to rise, 18 degrees,
            // and nothing drove from one to the other (2.9 percent of the high ground reached).
            const past = Math.hypot(dx, dz) - bowlRim
            const cap = b.top + T.shelfGrade * (past > 0 ? past : 0)
            if (cap < highPlain) highPlain = cap
          }
        }
        // A ramp reaches the same shelf at its own, gentler grade: further in, through the gap.
        const gapHere = T.trough > 0 && T.rampGrade > 0 ? 1 - walled : 0
        if (gapHere > 0) {
          if (tallWall) {
            // It climbs for as long as the massif lets it, to the shelf's height if it can.
            let top = T.rampGrade * 0.85 * wHere
            if (top > highPlain) top = highPlain
            if (top > alp) {
              const deep = top / (T.rampGrade * wHere)
              if (deep > t3) t3 += (deep - t3) * gapHere
              alp += (top - alp) * gapHere
            }
          } else {
            let deep = alp / (T.rampGrade * wHere)
            if (deep > 0.85) deep = 0.85
            if (deep > t3) t3 += (deep - t3) * gapHere
          }
        }
        // Up the alp two ways, mixed by where on the range it is: an even ramp, or a footslope, a
        // steep bank and a shelf above it. Past its inner edge it goes on rising, gently.
        const along = t < t3 ? t / t3 : 1
        const t1 = T.footShare, t2 = t1 + T.wallShare
        const h1 = T.footRise, h2 = h1 + T.wallRise
        const stepped = along < t1 ? h1 * along / t1 : along < t2 ? h1 + (h2 - h1) * (along - t1) / (t2 - t1) : h2 + (1 - h2) * (along - t2) / (1 - t2)
        // A gap is always the even ramp: a bank across it would shut the way it is there to be.
        let ramp = smoothstep(-0.25, 0.2, tall)
        if (T.trough > 0 && 1 - walled > ramp) ramp = 1 - walled
        let y = alp * (stepped + (along - stepped) * ramp)
        if (t > t3) y += 0.35 * alp * (t - t3) / (1 - t3)
        // The trough wall: from a scree foot a little way in, up to the shelf in one face. Its
        // height and where it starts vary along the range, so it is buttresses and bays and not an
        // offset of the valley's edge, and where the gaps are the plain ramp above stands.
        let wallRock = 0
        if (T.trough > 0) {
          if (walled > 0) {
            const bay = pperlin(xN * 19, zN * 19, pSeed + 13, 19, 19)
            // Buttresses 50 m or so apart stand forward and taller than the bays between them, so
            // the lip is a broken skyline and the face is not one ruled plane.
            const rib = pperlin(xN * 41, zN * 41, pSeed + 14, 41, 41)
            // The wall stands to the height of the alp's own inner edge and no higher, so its top
            // is the same shelf a gap's ramp arrives at: drive up a gap, turn along the range, and
            // you are on the lip of the wall. (Taller than that, measured: a wall nothing climbs,
            // and a lip corrugated by its own buttresses, 0.3 percent of the high ground reached.)
            let high = tallWall ? highPlain : T.trough * (0.8 + 0.4 * tall)
            if (!tallWall && high > alp + T.troughOver) high = alp + T.troughOver
            // A massif too narrow to carry a wall has none: under about 20 m it was a grey band
            // painted round a grass hump, rock showing with no relief under it.
            const stands = smoothstep(12, 22, high)
            if (high < 6) high = 6
            const foot = T.troughFoot * (1 + bay - 0.875 * rib)
            const up = (t * wHere - foot) * T.troughGrade / high
            const s = up <= 0 ? 0 : up >= 1 ? 1 : up
            const wall = high * s
            if (wall > y) {
              y += (wall - y) * walled * stands
              // Rock from just above the foot to the lip; the foot itself is left to settle as scree.
              wallRock = walled * stands * (s < 1 ? smoothstep(0.08, 0.3, s) : 1 - smoothstep(0, 16, t * wHere - foot - high / T.troughGrade))
              wallHigh[k] = high * walled * stands
              if (ledges && walled === 1 && t <= t3 && high >= 20 && horn < 0.5) ledges.mark(k, i, j, high, dist)
            }
          }
        }
        // The rock. It is a roof over the core of the massif: height by the distance in past the
        // alp's inner edge, so the crest runs along the massif's middle line and every flank is a
        // face that stands on open alp. An earlier draw placed rock where the crag world's blurred
        // summit field was high: that gave a few lumps on a plain of meadow, each fading out through
        // a skirt of low rock painted on grass. Here a face starts at full grade from its first metre.
        let q = 0
        if (t > t3) {
          let u = (t - t3) / (1 - t3)
          // Ribs and the couloirs between them, deepest at the foot of the face, none at the crest.
          if (T.arete > 0) {
            const off = foldOff < 0 ? (foldOff = foldAt(xN, zN)) : foldOff
            u *= 1 - T.arete * (off > 0.5 ? 1 : off / 0.5) * (1 - 0.7 * u)
          }
          // How tall this massif's peak stands: the summit height, less on some massifs than others,
          // and never more than its core's width lets a face carry.
          let peak = (T.summit - (y > alp ? y : alp)) * (0.72 + 0.28 * smoothstep(-0.35, 0.35, tall))
          const most = T.wallGrade * (1 - t3) * wHere
          if (peak > most) peak = most
          let a = T.headwallShare
          const b = T.headwallLift
          // The headwall no gentler than headwallGrade: on a wide massif it takes less of the roof.
          if (T.headwallGrade > 0) {
            const run = b * peak / (T.headwallGrade * (1 - t3) * wHere)
            if (run < a) a = run < 0.04 ? 0.04 : run
          }
          const rise = u < a ? b * u / a : b + (1 - b) * (u - a) / (1 - a)
          y += peak * rise
          q = peak * rise / (T.summit - alp)
          // A cirque can be cut at the foot of the rock.
          if (u > 0.02 && u < 0.14 && horn < 0.5) headSite[k] = 1
        }
        // A home mountain is a horn, not a massif. The massif's profile is a wall, a shelf and a roof
        // set back on the shelf: from the pad, 100 m from its foot, the wall's lip hid everything
        // above it and the mountain was a smooth bulge with a round top (pictured from the pad of
        // seed 349433, all four ways). A horn's face is concave from its scree foot to its crest,
        // so the eye's line climbs the whole face and ends on the crest: the further up, the
        // steeper, and no lip. Its foot is lobed (the stamp's warped outline), so the distance in
        // from the foot draws aretes down the lobes and bowls in the bays between them.
        if (horn > 0) {
          let u = t
          if (T.arete > 0) {
            const off = foldOff < 0 ? (foldOff = foldAt(xN, zN)) : foldOff
            u *= 1 - T.arete * (off > 0.5 ? 1 : off / 0.5) * (1 - 0.7 * u)
          }
          const stature = T.summit * (0.72 + 0.28 * smoothstep(-0.35, 0.35, tall))
          let peak = stature
          const most = T.wallGrade * wHere
          if (peak > most) peak = most
          let face = peak * Math.pow(u, T.hornCurve)
          // Its own crest, over its own middle. Where a home mountain runs into the massif behind it
          // the distance in from the foot goes on growing into that massif, and the crest stood
          // there: 300 to 350 m from the pad behind a long bench, 11 to 17 degrees up and mostly
          // under the trees. Measured in from its own outline the crest is 250 m from the pad; the
          // massif's crest behind it is a second summit on the same ridge.
          let own = hornU ? hornU[k] : 0
          if (own > 0) {
            if (T.arete > 0) {
              const off = foldOff < 0 ? (foldOff = foldAt(xN, zN)) : foldOff
              own *= 1 - T.arete * (off > 0.5 ? 1 : off / 0.5) * (1 - 0.7 * own)
            }
            // A home mountain stands at nine tenths of the summit height or more. From 250 m off on
            // the round planet only what stands over about 100 m clears the trees: at 0.72 of the
            // summit that was the top 40 m of a horn, a tooth on four bearings.
            const front = T.summit * (0.9 + 0.1 * smoothstep(-0.35, 0.35, tall)) * Math.pow(own, T.hornCurve)
            if (front > face) face = front
          }
          y += (face - y) * horn
          q += (face / T.summit - q) * horn
          wallRock *= 1 - horn
          wallHigh[k] *= 1 - horn
        }
        if (horn > 0 && hornU) ledges?.markHorn(k, horn, hornU, y)
        if (cragMid) {
          // On the roof only. On the trough wall it dug the face away (pictured: the wall in front
          // of the pad fell to a grass bank with grey painted on it). A notch takes half what a
          // tower adds, and no tower passes the summit height, or the pass's closing rescale
          // shrinks the whole range to fit one spike.
          const w = smoothstep(T.cragFrom, T.cragFrom + 0.25, q)
          if (w > 0) {
            let d = T.crag * (excess[k] - cragMid[k]) * w
            if (d < 0) d *= 0.5
            // On a horn a tower is a tooth on the crest, not a needle: uncapped, the crag field's
            // towers stood 60 m tall and 12 m wide on its face (pictured from the pad).
            if (horn > 0) {
              const most = (0.18 + 0.82 * (1 - horn)) * y
              if (d > most) d = most
            }
            if (y + d > T.summit) d = y < T.summit ? T.summit - y : 0
            y += d < -0.3 * y ? -0.3 * y : d
          }
        }
        target[k] = y
        zoneT[k] = 1 + (q > 0.2 * wallRock ? q : 0.2 * wallRock)
      }
    }
    // Smooth the drawn profile's seams, but not the rock's relief: the higher on a peak, the less.
    const shaped = blur(target, fineN, 1, 2)
    for (let k = 0; k < fineCount; k++) {
      const keep = smoothstep(1.03, 1.2, zoneT[k])
      target[k] = shaped[k] + (target[k] - shaped[k]) * keep
    }
    if (T.bench > 0) {
      // Benches. The rock is bedded, and the beds are folded (talus() below reads the same phase),
      // so the top of a hard bed is a surface that climbs across a face at the bed's dip. Cutting
      // the softer rock back off it leaves a tread on top of a cliff band: a ledge that is also a
      // ramp, from the footslope up to the alp. Cut only, never filled, and only in some of the
      // rock, so a bench runs for a while and ends.
      const bSeed = subSeed(options.seed, 8071)
      const invBand = 1 / T.bandHeight
      const sc = T.strataCells
      const tread = T.benchTread
      for (let j = 0; j < fineN; j++) {
        const zN = (j * fineCell) / size
        for (let i = 0; i < fineN; i++) {
          const k = j * fineN + i
          const y = target[k]
          if (!(y > 0)) continue
          const xN = (i * fineCell) / size
          const weight = T.bench * smoothstep(1.04, 1.2, zoneT[k]) * smoothstep(-0.45, -0.15, pperlin(xN * 6, zN * 6, bSeed + 9, 6, 6))
          if (!(weight > 0)) continue
          const lift = T.strataWarp * pperlin(xN * sc, zN * sc, bSeed, sc, sc)
          const u = (floor[k] + y) * invBand + lift
          const base = Math.floor(u)
          const f = u - base
          const g = f < tread ? 0 : (f - tread) / (1 - tread)
          const cutTo = (base + g - lift) * T.bandHeight - floor[k]
          if (cutTo < y) target[k] = y + weight * ((cutTo > 0 ? cutTo : 0) - y)
        }
      }
    }
    if (T.cirque > 0) {
      // Cirques: one site at most per grid square, chosen by hash among the cells at the head of the
      // shoulder. Each is an armchair: a floor at the shoulder's height that the Buggy can stand on,
      // and a headwall where the cut fades back into the summit rock. Two cut back to back leave an
      // arete between them, three leave a horn.
      const grid = Math.max(8, Math.round(T.cirqueSpacing / fineCell))
      const squares = Math.ceil(fineN / grid)
      const before = Float64Array.from(target)
      for (let gj = 0; gj < squares; gj++) {
        for (let gi = 0; gi < squares; gi++) {
          let best = -1, bestHash = -1
          const j1 = Math.min(fineN, (gj + 1) * grid), i1 = Math.min(fineN, (gi + 1) * grid)
          for (let j = gj * grid; j < j1; j++) {
            for (let i = gi * grid; i < i1; i++) {
              const k = j * fineN + i
              if (!headSite[k]) continue
              const hsh = hash01(i, j, pSeed + 11)
              if (hsh > bestHash) { bestHash = hsh; best = k }
            }
          }
          if (best < 0 || hash01(gi, gj, pSeed + 12) > 0.3 + 0.7 * T.cirque) continue
          const ci = best % fineN, cj = (best - ci) / fineN
          const radius = (44 + 50 * hash01(gi, gj, pSeed + 13)) * (0.7 + 0.5 * T.cirque)
          const floorY = before[best]
          const reach = Math.ceil(radius / fineCell)
          for (let dj = -reach; dj <= reach; dj++) {
            const j = ((cj + dj) % fineN + fineN) % fineN
            for (let di = -reach; di <= reach; di++) {
              const r = Math.sqrt(di * di + dj * dj) * fineCell
              if (r >= radius) continue
              const k = j * fineN + ((ci + di) % fineN + fineN) % fineN
              // The floor rises a little toward its walls, so it drains to its lip and can hold a tarn.
              const cut = before[k] - (floorY + 0.05 * r)
              if (!(cut > 0)) continue
              const v = before[k] - cut * (1 - smoothstep(0.5, 1, r / radius))
              if (v < target[k]) target[k] = v
            }
          }
          cirques.push({ i: ci, j: cj, floor: floorY, radius })
        }
      }
    }
  } else {
    for (let k = 0; k < fineCount; k++) target[k] = broad[k] * gain * smoothstep(0.04, 0.5, footprint[k])
  }
  lap('uplift')

  // Rock hardness: banded with height, so hard strata stand as cliff bands between scree ledges,
  // broken along the strike by a periodic noise. Computed only on non-fixed cells.
  const seed = subSeed(options.seed, 8071)
  const talusSpan = T.cliffTalus - T.screeTalus
  const talus = (n: number, c: number, h: Float64Array, fixed: Uint8Array, base?: Float64Array) => {
    const out = new Float64Array(n * n)
    const invBand = 1 / T.bandHeight
    const strataCells = T.strataCells
    for (let j = 0; j < n; j++) {
      const row = j * n
      const zNorm = (j * c) / size
      const pz6 = zNorm * strataCells, pz4 = zNorm * 4
      for (let i = 0; i < n; i++) {
        const k = row + i
        if (fixed[k]) continue
        const xNorm = (i * c) / size
        const warp = pperlin(xNorm * strataCells, pz6, seed, strataCells, strataCells)
        const band = h[k] * invBand + T.strataWarp * warp
        const f = band - Math.floor(band)
        const massive = 0.5 + 0.5 * pperlin(xNorm * 4, pz4, seed + 3, 4, 4)
        const hard = clamp(smoothstep(0.55, 0.7, f) * (1 - smoothstep(0.88, 0.97, f)) * 0.8 + 0.45 * massive - 0.15, 0, 1)
        if (base) {
          // The glaciated range (#1009). Hard beds stand only in some of the rock, so a bench runs
          // for a while, thins and is gone, instead of ringing every slope like a contour. And the
          // whole angle eases toward the foot, where soil and scree lie gentler than rock.
          const beds = smoothstep(0.55, 0.7, f) * (1 - smoothstep(0.88, 0.97, f)) * smoothstep(0.45, 0.7, massive)
          const ease = 1 - T.footEase * (1 - smoothstep(0, 0.55 * T.summit, h[k] - base[k]))
          // High rock is frost-shattered and bare: it stands steeper than anything below it.
          const high = T.peakSteep * smoothstep(0.5 * T.summit, 0.85 * T.summit, h[k] - base[k])
          let slope = (T.screeTalus + talusSpan * beds) * ease + high
          // The rock of a face stands. Its lowest part does not: there the loose angle holds, so
          // scree gathers along the foot of a wall and the meadow never meets rock on a ruled line.
          if (T.faceTalus > 0 && n === fineN) {
            const rock = smoothstep(1.03, 1.14, zoneT[k])
            const face = T.faceTalus + (T.cliffTalus > T.faceTalus ? (T.cliffTalus - T.faceTalus) * beds : 0) + high
            if (face > slope) slope += (face - slope) * rock
          }
          out[k] = slope * c
          continue
        }
        out[k] = (T.screeTalus + talusSpan * hard) * c
      }
    }
    return out
  }

  let topTarget = 0
  for (let k = 0; k < fineCount; k++) if (target[k] > topTarget) topTarget = target[k]
  const snowRelative = T.snowline * topTarget

  // 2 to 4, coarse to fine: 32 m, 16 m, then 8 m.
  const relSnow = (f: Float64Array) => {
    let lo = Infinity
    for (let k = 0; k < f.length; k++) if (f[k] < lo) lo = f[k]
    return lo + snowRelative
  }
  const totalSteps = T.steps32 + T.steps16 + T.steps8
  const perStep = T.upliftShare * T.upliftGain / totalSteps
  const levels = [{ factor: 4, steps: T.steps32 }, { factor: 2, steps: T.steps16 }, { factor: 1, steps: T.steps8 }]
  const floors: Float64Array[] = [floor], targets: Float64Array[] = [target]
  for (let l = 1; l < levels.length; l++) {
    floors.push(downsample(floors[l - 1], fineN >> (l - 1)))
    targets.push(downsample(targets[l - 1], fineN >> (l - 1)))
  }
  let relief: Float64Array | null = null
  let fH: Float64Array = source
  for (let level = 0; T.streamPower && level < levels.length; level++) {
    const { factor, steps } = levels[level]
    // The glaciated range is shaped by its profile: a level it asks no steps of is not run, so the
    // profile reaches the 8 m lattice whole instead of through a 32 m copy of itself.
    if (T.glaciate && steps === 0) continue
    const depth = levels.length - 1 - level
    const n = fineN / factor, c = fineCell * factor
    const lFloor = floors[depth], lTarget = targets[depth]
    const h = new Float64Array(n * n), fixed = new Uint8Array(n * n), uplift = new Float64Array(n * n)
    const start = relief ? upsample(relief, n / 2, upsampleRows) : null
    for (let k = 0; k < h.length; k++) {
      const isFixed = lTarget[k] < T.baseLevel ? 1 : 0
      fixed[k] = isFixed
      if (isFixed) {
        uplift[k] = 0
        // The glaciated range keeps a valley floor's own gentle ground but not a stray crag standing on it.
        // Where the valley floors are drawn (valeGrade) open ground is the drawn floor itself: the
        // old ground's 8 m stood on top of it, a bank where every valley met the meadow.
        h[k] = factor !== 1 || valeBase ? lFloor[k] : T.glaciate && source[k] > lFloor[k] + 8 ? lFloor[k] + 8 : source[k]
      } else {
        uplift[k] = lTarget[k] * perStep
        if (start) {
          const sv = start[k]
          h[k] = lFloor[k] + (sv > 0 ? sv : 0)
        } else {
          const i = k % n, j = (k - i) / n
          h[k] = lFloor[k] + lTarget[k] * (1 - T.upliftShare) + 2 * pperlin(i / n * 32, j / n * 32, seed + 7, 32, 32)
        }
      }
    }
    const repose = talus(n, c, h, fixed, T.glaciate ? lFloor : undefined)
    let wearScale: Float64Array | null = null
    if (T.glaciate) {
      // Streams cut hardest into the high rock, where the gullies and arêtes are, and lightly into
      // the shoulders and footslopes, which stay whole enough to drive.
      wearScale = new Float64Array(n * n)
      for (let k = 0; k < wearScale.length; k++) wearScale[k] = T.lowWear + (1 - T.lowWear) * smoothstep(0.4 * T.summit, 0.8 * T.summit, lTarget[k])
    }
    evolve(h, lFloor, uplift, repose, fixed, n, c, steps, T, relSnow(lFloor), seed + level, wearScale)
    relief = new Float64Array(n * n)
    for (let k = 0; k < h.length; k++) relief[k] = h[k] - lFloor[k]
    fH = h
    lap(`level${c}m`)
  }

  // Match the summit heights to the crag field's: one gain on the relief over the floor.
  let topNew = 0
  for (let k = 0; k < fineCount; k++) {
    const d = fH[k] - floor[k]
    if (d > topNew) topNew = d
  }
  const restore = topNew <= 1 ? 1
    : T.glaciate ? clamp(T.summit / topNew, 0.6, 1.25)
    : Math.min(T.restoreCap, topSource * 0.97 / topNew)

  // 5. Back to the 4 m grid.
  const newRelief = new Float64Array(fineCount)
  if (T.glaciate && restore > 1) {
    // Reaching the summit height by scaling the whole range would steepen every slope with it,
    // footslopes and valley floors included. Stretch only the upper part: steep summit rock over
    // flanks and floors that stay as gentle as the processes left them.
    const lo = 0.4 * topNew
    for (let k = 0; k < fineCount; k++) {
      const r = fH[k] - floor[k]
      newRelief[k] = r * (1 + (restore - 1) * smoothstep(lo, topNew, r))
    }
  } else {
    for (let k = 0; k < fineCount; k++) newRelief[k] = (fH[k] - floor[k]) * restore
  }
  const smoothRelief = blur(newRelief, fineN, Math.max(1, Math.round(T.sharpenRadius / fineCell / 1.7)), 2, fineScratch)
  for (let k = 0; k < fineCount; k++) {
    const r = newRelief[k]
    const v = r + T.sharpen * (r - smoothRelief[k]) * smoothstep(10, 80, r)
    newRelief[k] = v > 0 ? v : 0
  }
  // The glaciated range's alps are its footslopes: it takes no painted apron.
  const apron = T.glaciate ? new Float64Array(fineCount) : apronField(newRelief, fineN, fineCell, seed + 211, T, fineScratch)
  for (let k = 0; k < fineCount; k++) if (apron[k] > newRelief[k]) newRelief[k] = apron[k]
  lap('apron')

  // Compute footprint/apron blend masks and pad/keep exclusions before the fine 4 m erosion
  // octaves so erosionFilter skips cells that compose leaves untouched (exact bit-for-bit parity).
  const apronMask = fineScratch
  for (let k = 0; k < fineCount; k++) apronMask[k] = smoothstep(0.5, 3, apron[k])
  const apronUp = upsampleToSpan(apronMask)
  // With drawn valley floors the pass shapes all the ground outside the meadow and the pads.
  if (valeBase) footprint.fill(1)
  const footprintUp = upsampleToSpan(footprint)

  const padClear = options.padClear
  const clear2 = padClear * padClear
  const ease = padClear + 80
  const ease2 = ease * ease
  const invSize = 1 / size
  const pads = options.pads
  const padCount = pads.length
  const keeps = options.keep ?? []
  const keepCount = keeps.length
  const padDz2 = new Float64Array(padCount)
  const keepDz2 = new Float64Array(keepCount)
  const keepR2 = new Float64Array(keepCount)
  const keepOuter2 = new Float64Array(keepCount)
  for (let m = 0; m < keepCount; m++) {
    const r = keeps[m].radius
    keepR2[m] = r * r
    const ro = r + 80
    keepOuter2[m] = ro * ro
  }

  const composeNeed = new Uint8Array(span * span)
  for (let j = 0; j < span; j++) {
    const z = j * cell - half
    let rowNearClear = false
    for (let m = 0; m < padCount; m++) {
      let dz = z - pads[m].z
      dz -= size * Math.round(dz * invSize)
      const dz2 = dz * dz
      padDz2[m] = dz2
      if (dz2 < clear2) rowNearClear = true
    }
    for (let m = 0; m < keepCount; m++) {
      let dz = z - keeps[m].z
      dz -= size * Math.round(dz * invSize)
      const dz2 = dz * dz
      keepDz2[m] = dz2
      if (dz2 <= keepR2[m]) rowNearClear = true
    }
    const uRow = j * span
    if (!rowNearClear) {
      for (let i = 0; i < span; i++) {
        const u = uRow + i
        if (footprintUp[u] > 0.02 || apronUp[u] > 0) composeNeed[u] = 1
      }
    } else {
      for (let i = 0; i < span; i++) {
        const u = uRow + i
        if (!(footprintUp[u] > 0.02 || apronUp[u] > 0)) continue
        const x = i * cell - half
        let excluded = false
        for (let m = 0; m < padCount; m++) {
          const dz2 = padDz2[m]
          if (dz2 >= clear2) continue
          let dx = x - pads[m].x
          dx -= size * Math.round(dx * invSize)
          if (dx * dx + dz2 < clear2) { excluded = true; break }
        }
        if (excluded) continue
        for (let m = 0; m < keepCount; m++) {
          const dz2 = keepDz2[m]
          if (dz2 > keepR2[m]) continue
          let dx = x - keeps[m].x
          dx -= size * Math.round(dx * invSize)
          if (dx * dx + dz2 <= keepR2[m]) { excluded = true; break }
        }
        if (!excluded) composeNeed[u] = 1
      }
    }
  }

  // The erosion filter's broadest octave on the 8 m lattice; the finer ones on the target grid.
  erosionFilter(newRelief, fineN, fineCell, size, seed + 101, T, T.gullySpacings.slice(0, 1))
  const reliefUp = upsampleToSpan(newRelief)
  erosionFilter(reliefUp, span, cell, size, seed + 101, T, T.gullySpacings.slice(1), composeNeed)
  lap('erosionFilter')

  const floorUp = upsampleToSpan(floor)
  const sourceUp = upsampleToSpan(source)
  const excessUp = upsampleToSpan(excess)
  const baseUp = valeBase ? upsampleToSpan(valeBase) : null
  // Seed mask for steep-pit grading: 1 on untouched valley/pad/keep/sea cells, 0 on modified mountains.
  const pitSeedMask = new Uint8Array(span * span)
  pitSeedMask.fill(1)

  for (let j = 0; j < span; j++) {
    const z = j * cell - half
    for (let m = 0; m < padCount; m++) {
      let dz = z - pads[m].z
      dz -= size * Math.round(dz * invSize)
      padDz2[m] = dz * dz
    }
    for (let m = 0; m < keepCount; m++) {
      let dz = z - keeps[m].z
      dz -= size * Math.round(dz * invSize)
      keepDz2[m] = dz * dz
    }
    const hRow = j * resolution
    const uRow = j * span
    for (let i = 0; i < span; i++) {
      const u = uRow + i
      if (!composeNeed[u]) continue
      const exU = excessUp[u], relU = reliefUp[u]
      const peak = exU > relU ? exU : relU
      if (!baseUp && peak <= 1) continue
      const foot = smoothstep(0.02, 0.2, footprintUp[u])
      const apr = apronUp[u]
      const maskW = foot > apr ? foot : apr
      if (maskW <= 0) continue

      const x = i * cell - half
      // `pad`: how far the new ground has taken over from the old, out from a pad's clearing or the
      // kept disc. `padCut` is the same over a shorter distance, for drawn valley floors that lie
      // under the old ground: see below.
      let pad = 1, padCut = 1
      for (let m = 0; m < padCount; m++) {
        const dz2 = padDz2[m]
        if (dz2 >= ease2) continue
        let dx = x - pads[m].x
        dx -= size * Math.round(dx * invSize)
        const d2 = dx * dx + dz2
        if (d2 < ease2) {
          const d = Math.sqrt(d2)
          const p = smoothstep(padClear, ease, d)
          if (p < pad) pad = p
          const c = smoothstep(padClear, padClear + 30, d)
          if (c < padCut) padCut = c
        }
      }
      if (pad <= 0) continue
      for (let m = 0; m < keepCount; m++) {
        const dz2 = keepDz2[m]
        if (dz2 >= keepOuter2[m]) continue
        let dx = x - keeps[m].x
        dx -= size * Math.round(dx * invSize)
        const d2 = dx * dx + dz2
        if (d2 < keepOuter2[m]) {
          const r = keeps[m].radius
          const d = Math.sqrt(d2)
          const p = smoothstep(r, r + 80, d)
          if (p < pad) pad = p
          const c = smoothstep(r, r + 30, d)
          if (c < padCut) padCut = c
        }
      }
      if (pad <= 0) continue
      const k = hRow + i
      const original = heights[k]
      const fineRelief = original - sourceUp[u]
      const posRel = relU > 0 ? relU : 0
      const ground = baseUp ? valeLevel + baseUp[u] : floorUp[u]
      let carved = ground + posRel + T.detail * fineRelief * smoothstep(4, 40, relU)
      // A drawn valley floor under the old ground takes over within 30 m. Over the full 80 m the old
      // crags that stood against the meadow were left half their height in a ring round the pad:
      // a bank across the mouth of every valley (seed 349433, pictured close, nothing over 15 m reached).
      const weight = baseUp ? (carved < original ? padCut : pad) : pad * smoothstep(1, 10, peak) * maskW
      if (weight <= 0) continue
      const plain = carved
      if (ledges) carved = ledges.shape(i, j, ground, carved, reliefUp, original, weight)
      const hNext = Math.fround(original + (carved - original) * weight)
      heights[k] = hNext
      if (hNext > 1) pitSeedMask[u] = 0
      if (T.troughReport && Math.abs(x - T.troughProbeX) < cell / 2 && Math.abs(z - T.troughProbeZ) < cell / 2) {
        console.error(`vale compose: ground ${ground.toFixed(1)}, relief ${relU.toFixed(1)}, fine ${fineRelief.toFixed(1)}, plain ${plain.toFixed(1)}, shaped ${carved.toFixed(1)}, old ${original.toFixed(1)}, weight ${weight.toFixed(2)}, written ${heights[k].toFixed(1)}`)
      }
    }
  }
  lap('compose')
  gradeSteepPits(heights, resolution, cell, pitSeedMask, T.pitEscapeSlope, T.pitPinchSlope)
  for (let j = 0; j < resolution; j++) heights[j * resolution + span] = heights[j * resolution]
  for (let i = 0; i < resolution; i++) heights[span * resolution + i] = heights[i]
  lap('pitGrade')
  ledges?.audit?.print()
  return {
    fineN, floor, relief: newRelief,
    /** Cirques cut into the glaciated range: centre (world metres) and radius. Empty in the eroded ranges. */
    cirques: cirques.map(c => ({ x: c.i * fineCell - size / 2, z: c.j * fineCell - size / 2, radius: c.radius })),
    sideValleys, wallHigh, shoreRoom,
  }
}
