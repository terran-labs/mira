/**
 * AGENTS.md, "generate it, do not ship it", and the owner's instruction of 14 November 2026:
 * "eliminate all remaining bitmap textures from the project". This fails when a tracked image
 * file exists that is not on the list below. The list is what was left once the vehicle effect images had gone that night. It only
 * shrinks: delete an entry when its file is replaced by a shader, a vector or a build step,
 * and never add one. The test also fails for an entry whose file is gone, so the list cannot
 * go stale.
 *
 * Files that platforms insist are raster (the share card, install icons) are generated at
 * export time from the vector logo. Existing platform fallbacks remain checked in until
 * a browser-free build path is available. Screenshots and captures belong in /tmp
 * or a release artefact, not in the repository.
 */
import { execFileSync } from 'node:child_process'
import { expect, it } from 'vitest'

const IMAGE = /\.(png|jpe?g|webp|gif|bmp|ico|avif|tga|tiff?|ktx2?|hdr|exr|dds|basis)$/i

/** Each line: path, then who removes it. */
const ALLOWED = new Map<string, string>([
  // Orchestrator: dashboard marks, to become traced vector marks. (The game's mark is
  // dashboard/assets/mira-logo.svg since the rename, from tools/brand/generate.ts.)
  ['dashboard/assets/terran-labs-logo.png', 'Orchestrator'],
  ['dashboard/assets/terran-labs-wordmark.png', 'Orchestrator'],
  // UX: explicit vector exports retained as platform fallbacks. Ordinary builds
  // must not require Chrome; remove these once a browser-free export path exists.
  ['public/brand/apple-touch-icon.png', 'UX'],
  ['public/brand/icon-192.png', 'UX'],
  ['public/brand/icon-512.png', 'UX'],
  ['public/brand/share.png', 'UX'],
  // The Mira icons and share card. The four above keep the Syn3h bytes at their old names,
  // which every frozen version loads from the same address (tools/frozen-versions.mjs prepare);
  // they leave when frozen pages get their brand files elsewhere.
  ['public/brand/mira-apple-touch-icon.png', 'UX'],
  ['public/brand/mira-icon-192.png', 'UX'],
  ['public/brand/mira-icon-512.png', 'UX'],
  ['public/brand/mira-share.png', 'UX'],
  // The mira2 set (the wordmark and icon approved on 23 November 2026). The sets above stay for
  // the frozen versions that load them; tools/brand/README.md proposes how they could leave.
  ['public/brand/mira2-apple-touch-icon.png', 'UX'],
  ['public/brand/mira2-icon-192.png', 'UX'],
  ['public/brand/mira2-icon-512.png', 'UX'],
  ['public/brand/mira2-icon-maskable-512.png', 'UX'],
  ['public/brand/mira2-share.png', 'UX'],
  // The mira3 set: the icon redrawn on 23 November 2026 with every ring and world inside the
  // square (the mira2 icon was cut at the right edge). Its share card is the same picture as mira2's.
  ['public/brand/mira3-apple-touch-icon.png', 'UX'],
  ['public/brand/mira3-icon-192.png', 'UX'],
  ['public/brand/mira3-icon-512.png', 'UX'],
  ['public/brand/mira3-icon-maskable-512.png', 'UX'],
  ['public/brand/mira3-share.png', 'UX'],
])
/** The list may never be longer than it was on the day it was written. */
const CEILING = 20

/**
 * Not part of the shrinking list: the owner's one content exception (AGENTS.md, "Curated About
 * images may load only after deliberate About entry"). The Welcome guide's alternating animated
 * clips and stills are kept as originals in art/welcome/ and encoded by tools/welcome-images.mjs
 * to WebP in four poster/still widths plus looping animated WebP. Exactly these names pass, matching
 * tools/check-shipped-assets.mjs ABOUT_PICTURES; the about-in-play and discoverability checks and
 * tools/runtime-assets-check.mjs prove none loads before the player opens the guide.
 */
const ABOUT_STILLS = ['canyon-convoy-v2', 'lobby-galaxy', 'lagoon-splash', 'jet-formation-clean']
const ABOUT_CLIPS = ['jet-formation-anim', 'grapple-zorb-anim', 'water-splash-anim', 'lava-splash-anim']
const ABOUT_PICTURES = [...ABOUT_STILLS, ...ABOUT_CLIPS]
const aboutPicture = (f: string) =>
  ABOUT_STILLS.some((id) => f === `art/welcome/${id}.jpg`) ||
  ABOUT_PICTURES.some((id) => new RegExp(`^public/welcome/${id}-(640|960|1280|1920|anim)\\.webp$`).test(f))

const tracked = (): string[] =>
  execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter((f) => IMAGE.test(f))

const trackedAll = (): string[] =>
  execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean)

it('no tracked image file exists outside the shrinking allow list', () => {
  const extra = tracked().filter((f) => !ALLOWED.has(f) && !aboutPicture(f))
  expect(extra, `New image files are not allowed. Generate them (shader, vector path, seeded generator or build step) instead:\n${extra.join('\n')}`).toEqual([])
})

it('the allow list only shrinks and names only files that still exist', () => {
  expect(ALLOWED.size, 'the allow list grew').toBeLessThanOrEqual(CEILING)
  const present = new Set(tracked())
  const gone = [...ALLOWED.keys()].filter((f) => !present.has(f))
  expect(gone, `These files are gone. Delete their lines from the allow list and lower CEILING to match:\n${gone.join('\n')}`).toEqual([])
})

it('the About picture exception names only pictures that still exist', () => {
  const present = new Set(trackedAll())
  const gone = [
    ...ABOUT_STILLS.map((id) => `art/welcome/${id}.jpg`),
    ...ABOUT_CLIPS.map((id) => `art/welcome/${id}.mp4`),
  ].filter((f) => !present.has(f))
  expect(gone, `These Welcome originals are gone. Delete them from ABOUT_STILLS / ABOUT_CLIPS:\n${gone.join('\n')}`).toEqual([])
})

it('image data is not embedded in source either', () => {
  let sources: string[] = []
  try {
    sources = execFileSync('git', ['grep', '-lIE', 'data:image/(png|jpe?g|webp|gif|bmp|avif);base64,', '--', 'src', 'shared', 'server', 'index.html', 'dashboard'], { encoding: 'utf8' }).split('\n').filter(Boolean)
  } catch (error) {
    // git grep exits 1 when nothing matches, which is the passing case.
    if ((error as { status?: number }).status !== 1) throw error
  }
  expect(sources, 'embedded raster data URIs').toEqual([])
})
