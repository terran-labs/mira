/**
 * Keystone species global holiday celebration cycles (#1264).
 *
 * Pure, deterministic, zero-network multicultural calendar covering major global solar,
 * lunar, and lunisolar celebrations from 2025 through 2045. Any Keystone species across
 * Mira's worlds (Glacial Yetis, Fire tortoises & Chime, Mire capybaras & Waft, Alpine
 * herds, etc.) can query `resolveActiveCelebration()` or `keystoneCelebrationFor()` to
 * dress its cast and decorate its habitats automatically in step with real-world holidays.
 *
 * Parameter hook (`shared/faunaParams.ts` -> `fauna.celebration`):
 *   -1 = off (zero holiday clothing or props)
 *    0 = auto (default on BOTH beta and production, obeying #680 channel parity)
 *   1..14 = explicit cultural celebration preview without changing system clocks
 *
 * URL override (`applyCelebrationQuery(location.search)`):
 *   ?celebration=auto | off | winter-solstice | christmas | kwanzaa | lunar-new-year |
 *   holi | nowruz | eid-al-fitr | eid-al-adha | vesak | midsummer | obon | mid-autumn |
 *   diwali | dia-de-los-muertos | hanukkah
 */
import { CELEBRATION_PARAM_MAX, faunaCelebration } from '../../../shared/faunaParams'
import { params } from '../../../shared/params'

export type CelebrationId =
  | 'winter-solstice'
  | 'kwanzaa'
  | 'lunar-new-year'
  | 'holi'
  | 'nowruz'
  | 'eid-al-fitr'
  | 'eid-al-adha'
  | 'vesak'
  | 'midsummer'
  | 'obon'
  | 'mid-autumn'
  | 'diwali'
  | 'dia-de-los-muertos'
  | 'hanukkah'

export type CelebrationMotif =
  | 'solstice'
  | 'lantern'
  | 'marigold'
  | 'bloom'
  | 'crescent'
  | 'lotus'
  | 'sunburst'
  | 'cempasuchil'

export type CelebrationGarmentStyle =
  | 'knit-solstice'
  | 'kente-weave'
  | 'silk-brocade'
  | 'festival-dyed'
  | 'spring-embroidery'
  | 'crescent-trim'
  | 'lotus-shawl'
  | 'midsummer-wreath'
  | 'yukata-sash'
  | 'harvest-weave'
  | 'diwali-zari'
  | 'marigold-serape'
  | 'winter-lights'

export interface CelebrationPalette {
  /** Dominant garment / banner hue. */
  primary: number
  /** Contrasting stripe / sash / cloth hue. */
  secondary: number
  /** Bright decorative motif & ornament highlight. */
  accent: number
  /** Parcel ribbon & tie hue. */
  ribbon: number
  /** Emissive lantern / diya / star-charm glow colour. */
  glow: number
  /** Knit rib, border, and cream/ivory trim hue. */
  trim: number
}

export interface CelebrationCampProps {
  presents: boolean
  lanterns: boolean
  garlands: boolean
  diyas: boolean
  banners: boolean
}

export interface CelebrationCycle {
  readonly id: CelebrationId
  readonly paramIndex: number
  readonly name: string
  readonly tradition: string
  readonly palette: Readonly<CelebrationPalette>
  readonly motif: CelebrationMotif
  readonly garmentStyle: CelebrationGarmentStyle
  readonly campProps: Readonly<CelebrationCampProps>
  /** Festive richness 0..1 across the holiday window. */
  readonly intensity: number
}

export interface ActiveCelebrationState {
  readonly primary: CelebrationCycle | null
  readonly coActive: readonly CelebrationCycle[]
  readonly all: readonly CelebrationCycle[]
  readonly source: 'auto' | 'override' | 'off'
}

/** Motif index passed as a uniform to the procedural TSL festive knit shader (zero samplers). */
export const MOTIF_INDEX: Readonly<Record<CelebrationMotif, number>> = {
  solstice: 0,
  lantern: 1,
  marigold: 2,
  bloom: 3,
  crescent: 4,
  lotus: 5,
  sunburst: 6,
  cempasuchil: 7,
}

export const CELEBRATION_CYCLES: readonly CelebrationCycle[] = [
  {
    id: 'winter-solstice',
    paramIndex: 1,
    name: 'Winter Solstice & Christmas',
    tradition: 'Northern Winter Solstice, Yule, Christmas & New Year',
    palette: {
      primary: 0xb8242f,   // deep solstice crimson
      secondary: 0x247882, // spruce teal
      accent: 0xf0b440,    // hearth gold
      ribbon: 0xe6a632,    // warm gilt ribbon
      glow: 0xffb85c,      // warm hearth amber
      trim: 0xfcf2dc,      // winter fleece cream
    },
    motif: 'solstice',
    garmentStyle: 'knit-solstice',
    campProps: { presents: true, lanterns: true, garlands: true, diyas: false, banners: true },
    intensity: 1,
  },
  {
    id: 'kwanzaa',
    paramIndex: 2,
    name: 'Kwanzaa',
    tradition: 'Pan-African Harvest & Seven Principles (Nguzo Saba)',
    palette: {
      primary: 0xc42028,   // crimson (red)
      secondary: 0x1c7a42, // deep harvest green
      accent: 0xf2be38,    // kinara gold
      ribbon: 0x1e2024,    // obsidian kente accent
      glow: 0xffb84d,      // warm kinara candlelight
      trim: 0xf8ebd0,      // woven cotton cream
    },
    motif: 'sunburst',
    garmentStyle: 'kente-weave',
    campProps: { presents: true, lanterns: true, garlands: true, diyas: true, banners: true },
    intensity: 1,
  },
  {
    id: 'lunar-new-year',
    paramIndex: 3,
    name: 'Lunar New Year',
    tradition: 'East & Southeast Asian Spring Festival & Lantern Festival',
    palette: {
      primary: 0xd41c24,   // auspicious vermilion red
      secondary: 0xf2b830, // imperial gold
      accent: 0xffdf70,    // bright lantern gold
      ribbon: 0x2c8a6e,    // jade knot accent
      glow: 0xff7e30,      // warm scarlet-gold lantern glow
      trim: 0xfff0d0,      // silk ivory
    },
    motif: 'lantern',
    garmentStyle: 'silk-brocade',
    campProps: { presents: true, lanterns: true, garlands: true, diyas: false, banners: true },
    intensity: 1,
  },
  {
    id: 'holi',
    paramIndex: 4,
    name: 'Holi',
    tradition: 'South Asian Festival of Colors & Spring',
    palette: {
      primary: 0xd92678,   // gulal magenta
      secondary: 0x1aa8b8, // peacock turquoise
      accent: 0xffc41f,    // turmeric marigold yellow
      ribbon: 0x7b3fd6,    // vibrant violet
      glow: 0xff80c4,      // festive rose-gold glow
      trim: 0xfff6e5,      // crisp cotton white
    },
    motif: 'marigold',
    garmentStyle: 'festival-dyed',
    campProps: { presents: false, lanterns: true, garlands: true, diyas: true, banners: true },
    intensity: 1,
  },
  {
    id: 'nowruz',
    paramIndex: 5,
    name: 'Nowruz',
    tradition: 'Persian, Central Asian & Caucasus Vernal Equinox New Year',
    palette: {
      primary: 0x1c8a8c,   // Persian turquoise
      secondary: 0x4ca64c, // sabzeh sprout green
      accent: 0xf0be42,    // saffron gold
      ribbon: 0xd94b6a,    // pomegranate blossom
      glow: 0xffd278,      // spring sunlight gold
      trim: 0xfaf3e3,      // alabaster cream
    },
    motif: 'bloom',
    garmentStyle: 'spring-embroidery',
    campProps: { presents: true, lanterns: true, garlands: true, diyas: false, banners: true },
    intensity: 1,
  },
  {
    id: 'eid-al-fitr',
    paramIndex: 6,
    name: 'Eid al-Fitr',
    tradition: 'Islamic Festival of Breaking the Fast',
    palette: {
      primary: 0x146b54,   // emerald green
      secondary: 0x1f497d, // midnight lapis
      accent: 0xf2c64d,    // crescent gold
      ribbon: 0x3ba896,    // seafoam jade
      glow: 0xffcf6b,      // warm fanous amber
      trim: 0xfaf1dc,      // pearl ivory
    },
    motif: 'crescent',
    garmentStyle: 'crescent-trim',
    campProps: { presents: true, lanterns: true, garlands: true, diyas: false, banners: true },
    intensity: 1,
  },
  {
    id: 'eid-al-adha',
    paramIndex: 7,
    name: 'Eid al-Adha',
    tradition: 'Islamic Festival of Generosity & Pilgrimage',
    palette: {
      primary: 0x204d78,   // royal indigo
      secondary: 0x1a785e, // oasis emerald
      accent: 0xf4c44e,    // warm gold
      ribbon: 0xc97b36,    // warm copper
      glow: 0xffca68,      // warm lantern amber
      trim: 0xfaf2e1,      // ivory weave
    },
    motif: 'crescent',
    garmentStyle: 'crescent-trim',
    campProps: { presents: true, lanterns: true, garlands: true, diyas: false, banners: true },
    intensity: 1,
  },
  {
    id: 'vesak',
    paramIndex: 8,
    name: 'Vesak',
    tradition: 'Buddhist Festival of Illumination & Compassion',
    palette: {
      primary: 0xe08a1e,   // saffron ochre
      secondary: 0xd96b98, // lotus pink
      accent: 0xffd452,    // radiant gold
      ribbon: 0x2a66a8,    // serene cobalt
      glow: 0xffcf7a,      // soft lotus lantern light
      trim: 0xfff6e8,      // pure white lotus
    },
    motif: 'lotus',
    garmentStyle: 'lotus-shawl',
    campProps: { presents: false, lanterns: true, garlands: true, diyas: true, banners: true },
    intensity: 1,
  },
  {
    id: 'midsummer',
    paramIndex: 9,
    name: 'Midsummer',
    tradition: 'Summer Solstice & Nordic / Global Sun Celebrations',
    palette: {
      primary: 0x2a76b8,   // solstice sky blue
      secondary: 0x3b9952, // birch meadow green
      accent: 0xf7c936,    // bright sun gold
      ribbon: 0xe86b4f,    // wildflower coral
      glow: 0xffe06e,      // warm midnight sun
      trim: 0xfff8e6,      // linen cream
    },
    motif: 'sunburst',
    garmentStyle: 'midsummer-wreath',
    campProps: { presents: false, lanterns: true, garlands: true, diyas: false, banners: true },
    intensity: 1,
  },
  {
    id: 'obon',
    paramIndex: 10,
    name: 'Obon',
    tradition: 'Japanese Summer Lantern Festival of Remembrance',
    palette: {
      primary: 0x234278,   // aizome indigo
      secondary: 0xd95638, // chochin coral-vermilion
      accent: 0xf7c85c,    // lantern gold
      ribbon: 0x4ca69a,    // river teal
      glow: 0xffa652,      // warm paper chochin glow
      trim: 0xfaf4e8,      // washi paper cream
    },
    motif: 'lantern',
    garmentStyle: 'yukata-sash',
    campProps: { presents: false, lanterns: true, garlands: true, diyas: false, banners: true },
    intensity: 1,
  },
  {
    id: 'mid-autumn',
    paramIndex: 11,
    name: 'Mid-Autumn & Chuseok',
    tradition: 'East Asian Harvest Moon Festival & Korean Chuseok',
    palette: {
      primary: 0x2b3e73,   // autumn moonrise indigo
      secondary: 0xc94134, // persimmon lacquer
      accent: 0xf7c548,    // harvest full-moon gold
      ribbon: 0x389480,    // celadon jade
      glow: 0xffcc5e,      // luminous moon-lantern gold
      trim: 0xfcf2dc,      // mooncake cream
    },
    motif: 'lantern',
    garmentStyle: 'harvest-weave',
    campProps: { presents: true, lanterns: true, garlands: true, diyas: false, banners: true },
    intensity: 1,
  },
  {
    id: 'diwali',
    paramIndex: 12,
    name: 'Diwali',
    tradition: 'South Asian Festival of Lights (Deepavali)',
    palette: {
      primary: 0xc4246b,   // royal rani magenta
      secondary: 0xe87b1a, // marigold saffron
      accent: 0xffce3b,    // zari gold
      ribbon: 0x6b2c91,    // regal amethyst
      glow: 0xffa938,      // warm earthen diya flame
      trim: 0xfff0d4,      // warm silk ivory
    },
    motif: 'marigold',
    garmentStyle: 'diwali-zari',
    campProps: { presents: true, lanterns: true, garlands: true, diyas: true, banners: true },
    intensity: 1,
  },
  {
    id: 'dia-de-los-muertos',
    paramIndex: 13,
    name: 'Dia de los Muertos',
    tradition: 'Mexican & Mesoamerican Celebration of Memory & Marigolds',
    palette: {
      primary: 0xe67c14,   // cempasuchil marigold orange
      secondary: 0x7a268c, // papel picado purple
      accent: 0x20a8a0,    // festive turquoise
      ribbon: 0xd92662,    // rosa mexicano
      glow: 0xffaa30,      // ofrenda candle amber
      trim: 0xfff3dc,      // bone-ivory trim
    },
    motif: 'cempasuchil',
    garmentStyle: 'marigold-serape',
    campProps: { presents: false, lanterns: true, garlands: true, diyas: true, banners: true },
    intensity: 1,
  },
  {
    id: 'hanukkah',
    paramIndex: 14,
    name: 'Hanukkah',
    tradition: 'Jewish Festival of Lights',
    palette: {
      primary: 0x1e4e96,   // royal sapphire blue
      secondary: 0x4b87cc, // ice cerulean
      accent: 0xf2c952,    // menorah gold
      ribbon: 0xd4e2f2,    // spun silver
      glow: 0xffd778,      // warm candle flame
      trim: 0xf7f9fc,      // crisp snow white
    },
    motif: 'solstice',
    garmentStyle: 'winter-lights',
    campProps: { presents: true, lanterns: true, garlands: true, diyas: false, banners: true },
    intensity: 1,
  },
]

if (CELEBRATION_CYCLES.length !== CELEBRATION_PARAM_MAX) {
  throw new Error(`CELEBRATION_PARAM_MAX (${CELEBRATION_PARAM_MAX}) does not match catalog size (${CELEBRATION_CYCLES.length})`)
}

const BY_ID = new Map<CelebrationId, CelebrationCycle>(CELEBRATION_CYCLES.map(c => [c.id, c]))
const BY_PARAM = new Map<number, CelebrationCycle>(CELEBRATION_CYCLES.map(c => [c.paramIndex, c]))

/** Friendly aliases accepted by `celebrationById` and `?celebration=...`. */
const ALIASES: Readonly<Record<string, CelebrationId>> = {
  christmas: 'winter-solstice',
  xmas: 'winter-solstice',
  yule: 'winter-solstice',
  solstice: 'winter-solstice',
  'new-year': 'winter-solstice',
  'spring-festival': 'lunar-new-year',
  cny: 'lunar-new-year',
  tet: 'lunar-new-year',
  seollal: 'lunar-new-year',
  'vernal-equinox': 'nowruz',
  eid: 'eid-al-fitr',
  fitr: 'eid-al-fitr',
  adha: 'eid-al-adha',
  'buddha-day': 'vesak',
  'summer-solstice': 'midsummer',
  chuseok: 'mid-autumn',
  moon: 'mid-autumn',
  deepavali: 'diwali',
  muertos: 'dia-de-los-muertos',
  chanukah: 'hanukkah',
}

/** Exact [year, month (1-12), day (1-31)] start dates for lunar and lunisolar holidays (2025-2045). */
type YMD = readonly [year: number, month: number, day: number]

const LUNAR_NEW_YEAR_STARTS: readonly YMD[] = [
  [2025, 1, 29], [2026, 2, 17], [2027, 2, 6], [2028, 1, 26], [2029, 2, 13],
  [2030, 2, 3], [2031, 1, 23], [2032, 2, 11], [2033, 1, 31], [2034, 2, 19],
  [2035, 2, 8], [2036, 1, 28], [2037, 2, 15], [2038, 2, 4], [2039, 1, 24],
  [2040, 2, 12], [2041, 2, 1], [2042, 1, 22], [2043, 2, 10], [2044, 1, 30],
  [2045, 2, 17],
]

const HOLI_STARTS: readonly YMD[] = [
  [2025, 3, 13], [2026, 3, 3], [2027, 3, 21], [2028, 3, 10], [2029, 2, 28],
  [2030, 3, 19], [2031, 3, 8], [2032, 3, 26], [2033, 3, 15], [2034, 3, 4],
  [2035, 3, 23], [2036, 3, 11], [2037, 3, 1], [2038, 3, 20], [2039, 3, 9],
  [2040, 3, 27], [2041, 3, 16], [2042, 3, 5], [2043, 3, 24], [2044, 3, 12],
  [2045, 3, 2],
]

/** Includes years where Hijri 1 Shawwal falls twice in one Gregorian year (2033). */
const EID_AL_FITR_STARTS: readonly YMD[] = [
  [2025, 3, 30], [2026, 3, 20], [2027, 3, 9], [2028, 2, 26], [2029, 2, 14],
  [2030, 2, 4], [2031, 1, 24], [2032, 1, 14], [2033, 1, 3], [2033, 12, 23],
  [2034, 12, 12], [2035, 12, 2], [2036, 11, 20], [2037, 11, 9], [2038, 10, 29],
  [2039, 10, 19], [2040, 10, 8], [2041, 9, 27], [2042, 9, 16], [2043, 9, 5],
  [2044, 8, 24], [2045, 8, 14],
]

/** Includes years where Hijri 10 Dhu al-Hijjah falls twice in one Gregorian year (2039). */
const EID_AL_ADHA_STARTS: readonly YMD[] = [
  [2025, 6, 6], [2026, 5, 27], [2027, 5, 16], [2028, 5, 5], [2029, 4, 24],
  [2030, 4, 13], [2031, 4, 2], [2032, 3, 22], [2033, 3, 11], [2034, 3, 1],
  [2035, 2, 18], [2036, 2, 7], [2037, 1, 27], [2038, 1, 16], [2039, 1, 6],
  [2039, 12, 26], [2040, 12, 15], [2041, 12, 4], [2042, 11, 23], [2043, 11, 12],
  [2044, 11, 1], [2045, 10, 21],
]

const VESAK_STARTS: readonly YMD[] = [
  [2025, 5, 11], [2026, 5, 30], [2027, 5, 19], [2028, 5, 8], [2029, 5, 26],
  [2030, 5, 16], [2031, 5, 5], [2032, 5, 23], [2033, 5, 13], [2034, 5, 2],
  [2035, 5, 21], [2036, 5, 9], [2037, 5, 28], [2038, 5, 17], [2039, 5, 7],
  [2040, 5, 25], [2041, 5, 14], [2042, 5, 4], [2043, 5, 22], [2044, 5, 11],
  [2045, 5, 29],
]

const MID_AUTUMN_STARTS: readonly YMD[] = [
  [2025, 10, 5], [2026, 9, 24], [2027, 9, 14], [2028, 10, 2], [2029, 9, 21],
  [2030, 9, 11], [2031, 9, 30], [2032, 9, 18], [2033, 9, 7], [2034, 9, 26],
  [2035, 9, 15], [2036, 10, 3], [2037, 9, 23], [2038, 9, 12], [2039, 10, 1],
  [2040, 9, 20], [2041, 9, 9], [2042, 9, 27], [2043, 9, 16], [2044, 10, 4],
  [2045, 9, 24],
]

/** 5-day Deepavali window starting Dhanteras (2 days before Lakshmi Puja). */
const DIWALI_STARTS: readonly YMD[] = [
  [2025, 10, 18], [2026, 11, 6], [2027, 10, 27], [2028, 10, 15], [2029, 11, 3],
  [2030, 10, 24], [2031, 11, 12], [2032, 10, 31], [2033, 10, 20], [2034, 11, 8],
  [2035, 10, 28], [2036, 10, 17], [2037, 11, 5], [2038, 10, 25], [2039, 10, 15],
  [2040, 11, 2], [2041, 10, 23], [2042, 11, 10], [2043, 10, 30], [2044, 10, 18],
  [2045, 11, 6],
]

/** 8-day Festival of Lights starting on the first full day (25 Kislev). */
const HANUKKAH_STARTS: readonly YMD[] = [
  [2025, 12, 15], [2026, 12, 5], [2027, 12, 25], [2028, 12, 13], [2029, 12, 2],
  [2030, 12, 21], [2031, 12, 10], [2032, 11, 28], [2033, 12, 17], [2034, 12, 7],
  [2035, 12, 26], [2036, 12, 14], [2037, 12, 3], [2038, 12, 22], [2039, 12, 12],
  [2040, 11, 30], [2041, 12, 18], [2042, 12, 8], [2043, 12, 27], [2044, 12, 15],
  [2045, 12, 5],
]

interface CalendarRule {
  readonly id: CelebrationId
  /** Lower number wins primary when two holidays overlap on the same date. */
  readonly priority: number
  readonly fixed?: readonly [startMonth: number, startDay: number, lengthDays: number]
  readonly table?: { readonly starts: readonly YMD[]; readonly lengthDays: number }
}

const DAY_MS = 86_400_000

const RULES: readonly CalendarRule[] = [
  // Winter Solstice / Christmas / New Year: Dec 20 through Jan 1 (13 days).
  // Dec 25 always resolves cleanly to winter-solstice as primary even when Hanukkah overlaps (e.g. 2027).
  { id: 'winter-solstice', priority: 10, fixed: [12, 20, 13] },
  // Kwanzaa: Dec 26 through Jan 1 (7 days); co-active with Winter Solstice / New Year.
  { id: 'kwanzaa', priority: 15, fixed: [12, 26, 7] },
  // Lunar New Year through Lantern Festival: 15 days.
  { id: 'lunar-new-year', priority: 12, table: { starts: LUNAR_NEW_YEAR_STARTS, lengthDays: 15 } },
  // Holi: 3 days (Holika Dahan + Rangwali Holi + closing day).
  { id: 'holi', priority: 14, table: { starts: HOLI_STARTS, lengthDays: 3 } },
  // Nowruz / Vernal Equinox: Mar 20 - Mar 23 (4 days).
  { id: 'nowruz', priority: 16, fixed: [3, 20, 4] },
  // Eid al-Fitr: 3 days.
  { id: 'eid-al-fitr', priority: 13, table: { starts: EID_AL_FITR_STARTS, lengthDays: 3 } },
  // Eid al-Adha: 4 days.
  { id: 'eid-al-adha', priority: 13, table: { starts: EID_AL_ADHA_STARTS, lengthDays: 4 } },
  // Vesak / Buddha Day: 3 days around the Vaishakha full moon.
  { id: 'vesak', priority: 14, table: { starts: VESAK_STARTS, lengthDays: 3 } },
  // Midsummer / Summer Solstice: Jun 20 - Jun 24 (5 days).
  { id: 'midsummer', priority: 16, fixed: [6, 20, 5] },
  // Obon: Aug 13 - Aug 16 (4 days).
  { id: 'obon', priority: 16, fixed: [8, 13, 4] },
  // Mid-Autumn Festival / Chuseok: 3 days.
  { id: 'mid-autumn', priority: 14, table: { starts: MID_AUTUMN_STARTS, lengthDays: 3 } },
  // Diwali / Deepavali: 5 days.
  { id: 'diwali', priority: 12, table: { starts: DIWALI_STARTS, lengthDays: 5 } },
  // Dia de los Muertos: Oct 31 - Nov 2 (3 days).
  { id: 'dia-de-los-muertos', priority: 14, fixed: [10, 31, 3] },
  // Hanukkah / Festival of Lights: 8 days.
  { id: 'hanukkah', priority: 14, table: { starts: HANUKKAH_STARTS, lengthDays: 8 } },
]

function utcDayNumber(year: number, month: number, day: number): number {
  return Math.floor(Date.UTC(year, month - 1, day) / DAY_MS)
}

function localDayNumber(date: Date): { year: number; month: number; day: number; dayNum: number } {
  const year = date.getFullYear()
  const month = date.getMonth() + 1
  const day = date.getDate()
  return { year, month, day, dayNum: utcDayNumber(year, month, day) }
}

function ruleMatchesDay(rule: CalendarRule, year: number, dayNum: number): number {
  if (rule.fixed) {
    const [m, d, len] = rule.fixed
    // Check both the current year and previous year to handle year-boundary windows (Dec 20..Jan 1).
    for (const y of [year, year - 1]) {
      const start = utcDayNumber(y, m, d)
      const offset = dayNum - start
      if (offset >= 0 && offset < len) return offset
    }
    return -1
  }
  if (rule.table) {
    const { starts, lengthDays } = rule.table
    for (let i = 0; i < starts.length; i++) {
      const [y, m, d] = starts[i]
      if (y < year - 1 || y > year + 1) continue
      const start = utcDayNumber(y, m, d)
      const offset = dayNum - start
      if (offset >= 0 && offset < lengthDays) return offset
    }
  }
  return -1
}

/** Look up any celebration cycle by canonical id or common cultural alias (case-insensitive). */
export function celebrationById(raw: string): CelebrationCycle | undefined {
  const key = raw.trim().toLowerCase()
  const canonical = (ALIASES[key] ?? key) as CelebrationId
  return BY_ID.get(canonical)
}

/** Pure multi-decade calendar query for any Date (uses the Date's local calendar day). */
export function celebrationsForDate(date: Date): ActiveCelebrationState {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    return { primary: null, coActive: [], all: [], source: 'auto' }
  }
  const { year, month, day, dayNum } = localDayNumber(date)
  const hits: { cycle: CelebrationCycle; priority: number }[] = []
  for (let i = 0; i < RULES.length; i++) {
    const rule = RULES[i]
    const offset = ruleMatchesDay(rule, year, dayNum)
    if (offset < 0) continue
    const cycle = BY_ID.get(rule.id)!
    // On Dec 25, Winter Solstice / Christmas always wins primary deterministically.
    // On Dec 26-31, Kwanzaa takes a co-equal primary spotlight while Winter Solstice stays co-active.
    let priority = rule.priority
    if (rule.id === 'winter-solstice' && month === 12 && day === 25) priority = 1
    else if (rule.id === 'kwanzaa' && month === 12 && day >= 26) priority = 8
    hits.push({ cycle, priority })
  }
  if (!hits.length) return { primary: null, coActive: [], all: [], source: 'auto' }
  hits.sort((a, b) => a.priority - b.priority || a.cycle.paramIndex - b.cycle.paramIndex)
  const all = hits.map(h => h.cycle)
  return { primary: all[0], coActive: all.slice(1), all, source: 'auto' }
}

/**
 * Resolve the active global holiday celebration cycle, respecting `fauna.celebration`:
 *   -1 -> off (returns primary: null)
 *    0 -> automatic real-world date detection
 *   1..14 -> explicit holiday override
 */
export function resolveActiveCelebration(date: Date = new Date()): ActiveCelebrationState {
  const mode = Math.round(faunaCelebration.value)
  if (mode < 0) return { primary: null, coActive: [], all: [], source: 'off' }
  if (mode > 0) {
    const picked = BY_PARAM.get(mode) ?? null
    return {
      primary: picked,
      coActive: [],
      all: picked ? [picked] : [],
      source: 'override',
    }
  }
  return celebrationsForDate(date)
}

/** Convenience accessor returning the primary active celebration (or null on quiet days / off). */
export function getActiveCelebration(date?: Date): CelebrationCycle | null {
  return resolveActiveCelebration(date).primary
}

/**
 * Generic Keystone species hook: any Keystone species across Mira's worlds calls this
 * to discover whether a global celebration cycle is active and which palette/motif/props to display.
 */
export function keystoneCelebrationFor(_speciesId: string, date?: Date): CelebrationCycle | null {
  return resolveActiveCelebration(date).primary
}

/** Programmatically switch `fauna.celebration` by mode, holiday id/alias, or numeric index. */
export function setCelebrationOverride(mode: 'auto' | 'off' | CelebrationId | string | number): void {
  if (typeof mode === 'number') {
    params.set(faunaCelebration.def.id, mode)
    return
  }
  const clean = mode.trim().toLowerCase()
  if (clean === 'auto' || clean === '0') {
    params.set(faunaCelebration.def.id, 0)
    return
  }
  if (clean === 'off' || clean === 'none' || clean === '-1') {
    params.set(faunaCelebration.def.id, -1)
    return
  }
  const found = celebrationById(clean)
  if (found) {
    params.set(faunaCelebration.def.id, found.paramIndex)
    return
  }
  const asNum = Number(clean)
  if (Number.isFinite(asNum)) params.set(faunaCelebration.def.id, Math.round(asNum))
}

/**
 * Apply `?celebration=<auto|off|holiday-id>` from the visit URL (mirrors `applyWeatherQuery`).
 * Leaves the default (`0` = auto) untouched when absent.
 */
export function applyCelebrationQuery(search: string): void {
  const query = new URLSearchParams(search)
  const raw = query.get('celebration')
  if (raw === null || raw.trim() === '') return
  setCelebrationOverride(raw)
}
