/**
 * The inspiration board's specimens (#630), from the sourced research taxonomy posted on the
 * issue. Each says what kind of source the idea rests on and links it. "Documented" means an
 * official record says the report exists and what it described; it never means a government
 * confirmed an exotic craft. Witness reports are stated as reports. Fiction is mood only.
 */
import type { CraftClassId, CraftStyleId } from '../../world/ufo/craft/types'

export type Basis = 'Documented' | 'Witness report' | 'Fiction' | 'Mira original'

export interface Specimen {
  readonly id: string
  readonly name: string
  readonly classId: CraftClassId
  readonly form: string
  readonly seed: number
  readonly style: CraftStyleId
  readonly basis: Basis
  /** One line: what it is and where the idea comes from. */
  readonly line: string
  readonly sources: readonly { readonly label: string; readonly href: string }[]
}

const AARO_2024 = { label: 'AARO FY2024 report', href: 'https://odni.gov/files/ODNI/documents/assessments/DOD-AARO-Consolidated-Annual-Report-on-UAP-Nov2024.pdf' }
const PENTAGON_VIDEOS = { label: 'Pentagon UFO videos (Wikipedia)', href: 'https://en.wikipedia.org/wiki/Pentagon_UFO_videos' }

export const SPECIMENS: readonly Specimen[] = [
  {
    id: 'orb', name: 'Orb', classId: 'orb', form: 'single', seed: 11, style: 'pure-light', basis: 'Documented',
    line: 'A self-lit sphere, often only a glow. Lights and orbs make up the bulk of AARO\'s recent cases; aircrew in 1944 called them foo fighters.',
    sources: [AARO_2024, { label: 'Smithsonian on foo fighters', href: 'https://www.smithsonianmag.com/air-space-magazine/what-were-mysterious-foo-fighters-sighted-ww2-night-flyers-180959847/' }],
  },
  {
    id: 'formation', name: 'Lights in formation', classId: 'orb', form: 'formation', seed: 4, style: 'pure-light', basis: 'Witness report',
    line: 'Point lights holding a rigid pattern with nothing visible between them, as described over the Hudson Valley and Phoenix.',
    sources: [{ label: 'Hudson Valley sightings (Wikipedia)', href: 'https://en.wikipedia.org/wiki/1984_Hudson_Valley_UFO_sightings' }, AARO_2024],
  },
  {
    id: 'capsule', name: 'Capsule', classId: 'capsule', form: 'tic-tac', seed: 3, style: 'pearl-liquid-metal', basis: 'Witness report',
    line: 'A smooth white pill with no wings or openings, about 12 m long by one pilot\'s estimate, off Baja California in 2004.',
    sources: [PENTAGON_VIDEOS, { label: 'History.com on the 2004 encounter', href: 'https://www.history.com/news/uss-nimitz-2004-tic-tac-ufo-encounter' }],
  },
  {
    id: 'cigar', name: 'Cigar', classId: 'cigar', form: 'cigar', seed: 9, style: 'obsidian-mirror', basis: 'Witness report',
    line: 'A long glowing body with rounded ends, reported by two airline pilots over Alabama in 1948; later judged a bright meteor.',
    sources: [{ label: 'Chiles and Whitted (Wikipedia)', href: 'https://en.wikipedia.org/wiki/Chiles-Whitted_UFO_encounter' }],
  },
  {
    id: 'saucer', name: 'Saucer', classId: 'saucer', form: 'domed', seed: 21, style: 'pearl-liquid-metal', basis: 'Witness report',
    line: 'A disc with a raised centre. The 1947 Mount Rainier report gave the press the phrase; the classic shape is mostly what illustration made of it.',
    sources: [{ label: 'Kenneth Arnold sighting (Wikipedia)', href: 'https://en.wikipedia.org/wiki/Kenneth_Arnold_UFO_sighting' }, { label: 'Smithsonian Air and Space', href: 'https://airandspace.si.edu/stories/editorial/1947-year-flying-saucer' }],
  },
  {
    id: 'lens', name: 'Lens with halo', classId: 'lens', form: 'gimbal', seed: 5, style: 'veiled-glass', basis: 'Documented',
    line: 'A flattened oval inside its own glow, from Navy infrared video released in 2020. Skeptical analysis reads the shape and its turning as camera glare.',
    sources: [{ label: 'NBC News', href: 'https://www.nbcnews.com/news/us-news/navy-confirms-videos-did-capture-ufo-sightings-it-calls-them-n1056201' }, PENTAGON_VIDEOS],
  },
  {
    id: 'black-triangle', name: 'Black triangle', classId: 'triangle', form: 'black-triangle', seed: 2, style: 'obsidian-mirror', basis: 'Witness report',
    line: 'A dark flat triangle with a light at each corner and often one at its centre, as reported in the Belgian wave of 1989 and 1990.',
    sources: [{ label: 'History.com on black triangles', href: 'https://www.history.com/articles/black-triangle-ufos-facts' }],
  },
  {
    id: 'boomerang', name: 'Boomerang', classId: 'triangle', form: 'boomerang', seed: 8, style: 'obsidian-mirror', basis: 'Witness report',
    line: 'A wide V of lights moving slowly and almost silently, from the Hudson Valley reports of the 1980s; formation flying is one explanation.',
    sources: [{ label: 'Hudson Valley sightings (Wikipedia)', href: 'https://en.wikipedia.org/wiki/1984_Hudson_Valley_UFO_sightings' }],
  },
  {
    id: 'pyramid', name: 'Pyramid', classId: 'pyramid', form: 'square', seed: 6, style: 'weathered-stone', basis: 'Documented',
    line: 'Blinking triangles over a destroyer in 2019, footage the Pentagon said was real. A strong case exists that the shape is the camera\'s aperture.',
    sources: [{ label: 'Global News', href: 'https://globalnews.ca/news/7757069/ufo-pyramid-sphere-leaked-footage-pentagon-uap' }, { label: 'Metabunk analysis', href: 'https://www.metabunk.org/goto/post?id=247422' }],
  },
  {
    id: 'jellyfish', name: 'Jellyfish', classId: 'jellyfish', form: 'bell', seed: 12, style: 'veiled-glass', basis: 'Witness report',
    line: 'A rounded bell trailing tendrils, from thermal video a filmmaker released in 2024; AARO\'s 2024 report lists a jellyfish with flashing lights.',
    sources: [{ label: 'NewsNation', href: 'https://www.newsnationnow.com/space/ufo/jellyfish-ufo-video-pentagon-response/amp/' }, AARO_2024],
  },
  {
    id: 'cube-sphere', name: 'Cube in a sphere', classId: 'cube-sphere', form: 'cube-sphere', seed: 14, style: 'obsidian-mirror', basis: 'Witness report',
    line: 'A dark cube held inside a clear sphere, described under oath to a House committee in July 2023.',
    sources: [{ label: 'Hearing transcript', href: 'https://www.govinfo.gov/content/pkg/CHRG-118hhrg53022/html/CHRG-118hhrg53022.htm' }],
  },
  {
    id: 'monolith', name: 'Monolith shell', classId: 'monolith', form: 'seed', seed: 17, style: 'weathered-stone', basis: 'Fiction',
    line: 'A vast smooth curved shell standing on end, hanging still in mist for days. The mood of films the owner loves; the forms are our own.',
    sources: [],
  },
  {
    id: 'cloudship', name: 'Cloud ship', classId: 'cloudship', form: 'cloudship', seed: 19, style: 'obsidian-mirror', basis: 'Fiction',
    line: 'A body kilometres across whose edges hide in its own lit cloud bank. Fiction; it borrows only the record\'s "stationary in winds aloft" as a mood.',
    sources: [{ label: 'ODNI preliminary assessment, 2021', href: 'https://www.intelligence.gov/assets/documents/702%20Documents/declassified/Prelimary-Assessment-UAP-20210625.pdf' }],
  },
  {
    id: 'corona', name: 'Corona', classId: 'corona', form: 'ring', seed: 23, style: 'pearl-liquid-metal', basis: 'Mira original',
    line: 'A ring hundreds of metres across whose opening holds a slow soft light of its own, a cousin of the sun at the centre of Mira\'s galaxy.',
    sources: [],
  },
]
