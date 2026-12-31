/**
 * What a wheel leaves on each kind of ground: the tyre mark, and the dust it throws. Plain
 * numbers, so tests can hold the tables to the owner's rules.
 *
 * Marks (15 to 17 November 2026): they differ by surface and overall they are something you
 * notice on a second look, never the strongest thing in the frame: a shade of the ground
 * itself (groundTone.ts markRatio, multiplied into the lit ground), darker and a little greyer
 * on soil and grass, a pale frosty scuff on ice and snow, faint on hard ground, and stronger
 * where the tyre slides, spins or brakes. Mud, the Mire's whole floor, is only a little
 * stronger than other soft ground. `roll` and `slip` are the alpha when rolling and when
 * sliding, before the strength setting (markParams.ts) scales them: the share of the way from
 * the ground to the mark's tone. On soft ground rolling darkens the ground by about 15 per
 * cent (linear), sliding by about 35 to 40.
 *
 * Dust: its colour is the ground's, toned; ice and snow throw a little fine pale spray that
 * settles quickly, sand a lot that hangs, grass a few flecks, rock sparse grit.
 */
import type {SurfaceKind} from '../../world/terrain/surface'
import type {Tone} from './groundTone'
import {LOOK_MARS,MARS_WHEEL} from '../../world/terrain/marsRegolith'

export interface TreadStyle extends Tone {
  /** Alpha when the wheel simply rolls. */
  roll:number
  /** Alpha when the wheel spins or slides under full throttle or brakes. */
  slip:number
  /** 0 a smooth scuff on hard ground; 1 a deep print with ribs and lug blocks. */
  tread:number
  /** Width relative to the tyre: soft ground spreads the print. */
  width:number
  /** Seconds before the mark has faded, before the lifetime setting scales it. */
  life:number
  /**
   * 0 (unset) the mark darkens the ground evenly by its contrast, as every mark did before
   * issue 511. 1 it darkens each channel by its own ratio (a cool cast darkens red and green
   * more than blue), shadows the rut's inner wall at a low sun, sharpens fresh and softens with
   * age, and keeps the tread pattern unbroken. Never brighter than the ground either way.
   */
  tint?:number
  /** How much wider a heavier tyre's rut is: 0 (unset) none; the share added at twice a buggy tyre's load or more. */
  sink?:number
}

export const TREADS:Readonly<Record<SurfaceKind,TreadStyle>>={
  // Wet swamp mud: the Mire's whole floor. A little darker and longer lasting than other soft
  // ground, and still a disturbance of the ground, not a rut painted on it.
  mud:{shade:.22,sat:.8,frost:0,roll:.24,slip:.5,tread:1,width:1.15,life:90},
  // Dry soil, ash and clay: a clear pressed print a shade darker than the ground.
  dust:{shade:.32,sat:.8,frost:0,roll:.22,slip:.46,tread:.6,width:1,life:60},
  // Loose sand: a wide soft trough darker than the sand, soon filled.
  sand:{shade:.3,sat:.85,frost:0,roll:.21,slip:.46,tread:.5,width:1.15,life:40},
  // Turf: flattened grass, a darker green; earth shows only where a wheel tears it.
  grass:{shade:.34,sat:.7,frost:0,earth:.25,roll:.24,slip:.5,tread:.35,width:1,life:50},
  // Snow: packed paler and a little blue, never brown, and no dark tread.
  snow:{shade:1,sat:.6,frost:.6,roll:.4,slip:.65,tread:0,width:1.1,life:90},
  // Ice: a faint pale scratch of frost rolling, a scuff sliding.
  ice:{shade:1,sat:.5,frost:.7,roll:.1,slip:.55,tread:0,width:.8,life:40},
  // Obsidian glass: a faint pale smear, almost nothing unless the wheel slides.
  glass:{shade:2.2,sat:.4,frost:0,roll:.05,slip:.3,tread:.1,width:.85,life:40},
  // Moon powder: crisp lug prints, and no wind to wear them away.
  regolith:{shade:.36,sat:1,frost:0,roll:.23,slip:.48,tread:.8,width:1,life:120},
  // Bare rock and lava crust: barely anything rolling, a grey scuff when sliding.
  rock:{shade:.55,sat:.25,frost:0,roll:.04,slip:.35,tread:0,width:.9,life:30},
  // A made road: rubber only when the tyre lets go.
  road:{shade:.35,sat:.2,frost:0,roll:.03,slip:.4,tread:.1,width:.9,life:45},
  // A worn dirt track is already packed: a lighter print on top.
  track:{shade:.42,sat:.8,frost:0,roll:.18,slip:.45,tread:.4,width:1,life:50},
}

/**
 * Pressed snow (issue 511, the beta preview `gfx.tyreMarks.pressedSnow`): a tyre packs snow into
 * a rut a little darker and bluer than fresh snow in the sun, with the tread printed unbroken
 * along it and an undarkened rim of pushed-up snow either side. A heavier tyre sinks wider.
 * TREADS.snow is the look as shipped, kept while the preview is off.
 */
export const PRESSED_SNOW:TreadStyle={shade:.86,sat:.6,frost:0,cool:.75,roll:.72,slip:.85,tread:.55,width:1.1,life:210,tint:1,sink:.35}

/** Used where a terrain cannot say what it is made of (stand-in terrains in tests and demos). */
export const DEFAULT_TREAD:TreadStyle=TREADS.dust

/** Resolve tread style, applying calibrated compacted iron-oxide regolith tracks on Mars (#486), and pressed snow ruts in preview (#511). */
export function treadStyleFor(look:number,kind:SurfaceKind,marsRealism=false,pressedSnow=false):TreadStyle {
  if(marsRealism&&look===LOOK_MARS&&(kind==='dust'||kind==='track'))return MARS_WHEEL.tread
  if(pressedSnow&&kind==='snow')return PRESSED_SNOW
  return TREADS[kind]
}

/** markRatio's cache variant for a style: 1 Mars regolith, 2 pressed snow, 0 every other. */
export function markVariant(style:TreadStyle):number {
  return style===MARS_WHEEL.tread?1:style===PRESSED_SNOW?2:0
}

/** A buggy tyre's load, kg: its mass over its four wheels. */
export const REF_TYRE_LOAD=7.5

/**
 * Width of the mark one tyre lays, metres, from its real width and the mass it carries: the
 * style's spread, widened on ground that gives (`sink`) by up to that share as the load per tyre
 * climbs to twice a buggy's. Any wheel count: the load is the vehicle's mass over its tyres.
 */
export function rutWidth(style:TreadStyle,tyreWidth:number,load:number):number {
  const w=Number.isFinite(tyreWidth)&&tyreWidth>0?tyreWidth:1
  const sink=style.sink??0
  if(!sink)return style.width*w
  const l=Number.isFinite(load)&&load>0?load:REF_TYRE_LOAD
  const extra=Math.min(1,Math.max(0,Math.sqrt(l/REF_TYRE_LOAD)-1))
  return style.width*w*(1+sink*extra)
}

/** The effects width is a scale. The wheel contract gives the actual tread in metres.
 * A loaded tyre presses to its shoulders. A light one leaves the outer edge loose. */
export function snowContactWidth(metres:number,load:number):number {
  const w=Number.isFinite(metres)&&metres>0?metres:.49
  const fill=rutWidth(PRESSED_SNOW,1,load)/rutWidth(PRESSED_SNOW,1,4*REF_TYRE_LOAD)
  return w*(.75+.25*fill)
}

/** Resolve dust plume style, applying billowing low-gravity Martian iron-oxide dust on Mars (#486). */
export function dustStyleFor(look:number,kind:SurfaceKind,marsRealism=false):DustStyle {
  if(marsRealism&&look===LOOK_MARS&&(kind==='dust'||kind==='track'||kind==='sand'))return MARS_WHEEL.dust
  return DUSTS[kind]
}

export interface DustStyle extends Tone {
  /**
   * Reference emission relative to dry soil. The live amount per surface is the registry table
   * fx.dustAmount.* (dustSource.ts, #725); this only sets the Mars realism plume's share over it.
   */
  amount:number
  /** Seconds a particle lives. */
  life:number
  /** Size at birth, metres. */
  size:number
  /** Upward speed at birth, m/s, before the random share. */
  rise:number
}

export const DUSTS:Readonly<Record<SurfaceKind,DustStyle>>={
  // Wet swamp peat: heavier earthy spray that hangs briefly and stays close to the ground hue.
  mud:{shade:.90,sat:.94,frost:0,amount:.12,life:2.0,size:.30,rise:.55},
  // Dry soil, ash, clay and highland dust: restrained wake plumes matching terrain albedo.
  dust:{shade:.98,sat:.96,frost:0,amount:.65,life:3.6,size:.36,rise:.90},
  // Sand hangs longest in the air and forms cohesive sunlit wake plumes.
  sand:{shade:1.0,sat:.95,frost:0,amount:.85,life:4.2,size:.38,rise:.96},
  // Turf kickup: dark meadow turf and damp soil, compact and short-lived (#725, #794).
  grass:{shade:.88,sat:.88,frost:0,earth:.08,amount:.12,life:1.8,size:.24,rise:.55},
  // Fine pale powder spray: lifts cleanly and drifts smoothly in winter air.
  snow:{shade:1.02,sat:.45,frost:.82,amount:.45,life:2.4,size:.32,rise:.82},
  ice:{shade:1.0,sat:.35,frost:.86,amount:.25,life:1.8,size:.26,rise:.65},
  // Obsidian glass ash: the glass's own charcoal-violet, a little lighter as fine ash is (#725).
  glass:{shade:1.18,sat:.92,frost:0,amount:.2,life:2.3,size:.30,rise:.76},
  // Fine lunar regolith powder hanging smoothly in wide wakes.
  regolith:{shade:1.0,sat:1,frost:0,amount:.8,life:4.0,size:.38,rise:.88},
  // Mineral rock grit retaining the cliff/bedrock hue.
  rock:{shade:.98,sat:.92,frost:0,amount:.2,life:2.0,size:.28,rise:.68},
  road:{shade:.96,sat:.92,frost:0,amount:.1,life:1.8,size:.26,rise:.60},
  track:{shade:.98,sat:.96,frost:0,amount:.65,life:3.5,size:.36,rise:.88},
}

/**
 * A wheel on ground with water over it (issue 331; the owner, 5 December 2026: "Your underwater
 * tread marks suck"). The wet shoreline rule (a darker, firmer print within SHORE.reach of the
 * waterline) was also applied to a bed metres under the sea, where it made the heaviest, blackest
 * marks in the game. A bed is the opposite case: the vehicle is partly floating, water fills the
 * sand, and a trough is a soft shade of the bed that the current soon settles.
 */
export const SHORE={
  /** Metres above the waterline that still count as wet ground. */
  reach:.6,
  /** A wet print's alpha and tone against the dry one. */
  alpha:1.15,dim:.85,
}
export const SEABED={
  /** Metres of water over the ground by which a mark is wholly a seabed mark; eased from the waterline. */
  depth:.5,
  /** Alpha against the dry mark: a floating vehicle presses lightly. */
  alpha:.9,
  /** Share of the dry mark's darkening kept: a trough in the bed's own tone, never charcoal. */
  keep:.8,
  /** Extra darkening of a sliding wheel (.3 on dry ground). */
  slide:.12,
  /** Width against the dry mark: wet sand slumps outward, which also softens the edges. */
  width:1.3,
  /** Lifetime against the dry mark: the current washes the sand back. */
  life:.4,
  /** Tread depth against the dry mark: lugs print softer in saturated sand. */
  tread:.7,
}

/** What one wheel lays this frame: how `TREADS` is applied where the wheel is. */
export interface WheelMark {
  alpha:number
  /** Multiplies each darkening channel of the mark's tone ratio (groundTone.markRatio). */
  dim:number
  /** Share of the darkening kept after `dim`: 1 on land. */
  keep:number
  width:number
  life:number
  tread:number
  /** 0 on land and at the waterline, 1 on a bed under SEABED.depth of water or more. */
  seabed:number
  /** The style's `tint`, 0 unset: how the shader applies the ratio (RibbonBatch). */
  tint:number
  /** Wet ground at a shore, as before: within SHORE.reach of the waterline, never rock. */
  wet:boolean
}

const INV_SEABED_DEPTH = 1 / SEABED.depth
const SEABED_KEEP_DELTA = SEABED.keep - 1
const SEABED_WIDTH_DELTA = SEABED.width - 1
const SEABED_LIFE_DELTA = SEABED.life - 1
const SEABED_TREAD_DELTA = SEABED.tread - 1

/** 0 at and above the waterline, 1 under SEABED.depth of water or more, eased. */
export function seabedShare(water:number):number {
  if(!(water>0))return 0
  if(water>=SEABED.depth)return 1
  const t=water*INV_SEABED_DEPTH
  return t*t*(3-2*t)
}

/**
 * The mark a wheel lays on `kind` with `water` metres of water over the ground there (negative
 * above the waterline, -Infinity with no water) while it slides by `slide` (0 rolling, 1 sliding
 * or braking). Writes into `out`. Eased from the shoreline's wet print to the bed's soft trough,
 * so a track that wades in changes along its length, not at a line.
 */
export function wheelMark(style:TreadStyle,kind:SurfaceKind,water:number,slide:number,out:WheelMark):WheelMark {
  const wet=kind!=='rock'&&water>-SHORE.reach
  const bed=seabedShare(water)
  const baseAlpha=style.roll+(style.slip-style.roll)*slide
  // A sliding wheel churns soil darker; frost stays pale and churned snow stays snow.
  const dryDim=(wet?SHORE.dim:1)*(style.frost||style.tint?1:1-.3*slide)
  out.wet=wet;out.seabed=bed;out.tint=style.tint??0
  if(bed===0){
    out.alpha=baseAlpha*(wet?SHORE.alpha:1)
    out.dim=dryDim
    out.keep=1
    out.width=style.width
    out.life=style.life
    out.tread=style.tread
    return out
  }
  const wetAlpha=wet?SHORE.alpha:1
  const bedDim=style.frost||style.tint?1:1-SEABED.slide*slide
  out.alpha=baseAlpha*(wetAlpha+(SEABED.alpha-wetAlpha)*bed)
  // A sliding or braking wheel churns the ground darker still; frost stays pale.
  out.dim=dryDim+(bedDim-dryDim)*bed
  out.keep=1+SEABED_KEEP_DELTA*bed
  out.width=style.width*(1+SEABED_WIDTH_DELTA*bed)
  out.life=style.life*(1+SEABED_LIFE_DELTA*bed)
  out.tread=style.tread*(1+SEABED_TREAD_DELTA*bed)
  return out
}

/** One channel of a mark's tone ratio as the wheel lays it: darkening dimmed, then eased toward the ground. */
export function markChannel(ratio:number,m:WheelMark):number {
  return ratio<1?1-(1-ratio*m.dim)*m.keep:ratio
}

/**
 * Silt a submerged wheel stirs from a soft bed: slow, wide, bed coloured clouds that hang and
 * drift. Before issue 331 only mud and soil raised any, and sand, the bed of the Desert's and
 * the Archipelago's seas, raised none. Share of the dust emission ticks that raise a cloud
 * (25 a second per wheel at full quality), so the particle budget is the dust's own.
 */
export const SILT={
  kinds:['mud','dust','sand'] as readonly SurfaceKind[],
  /** Chance per tick when rolling, and the most when sliding or fast. */
  roll:.4,most:.8,
  /**
   * Seconds a cloud hangs, its size at birth (m) and growth (m/s), its rise (m/s) and the
   * sideways push it is born with (m/s either way). Silt is heavy and the water holds it: a
   * cloud blooms to about 2.5 m over six seconds and barely lifts (issue 392: at 1.3 m/s of
   * growth and up to 0.6 m/s of rise it ballooned to 4 m and shot upward like dust in air).
   */
  life:6.5,size:.45,grow:.3,rise:.04,kick:.06,
  /**
   * Brightness against dry dust of the same ground. An unlit sprite under dimmed light, and a
   * cloud the bed's own tone cannot be seen against the bed: at .85 it was there and invisible.
   */
  shade:.7,
}

/** Chance that a submerged wheel raises a silt cloud this tick; 0 on hard beds and at the waterline. */
export function siltChance(kind:SurfaceKind,water:number,slide:number,speed:number):number {
  if(kind!=='mud'&&kind!=='dust'&&kind!=='sand')return 0
  const bed=seabedShare(water)
  if(bed===0)return 0
  const rate=SILT.roll+.2*slide+speed*.008
  return bed*(rate<SILT.most?rate:SILT.most)
}
