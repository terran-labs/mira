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
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const IMAGE = /\.(png|jpe?g|webp|gif|bmp|ico|avif|tga|tiff?|ktx2?|hdr|exr|dds|basis)$/i

/** Each line: path, then who removes it. */
const ALLOWED = new Map<string, string>([
  // Orchestrator: dashboard marks, to become traced vector marks. (The game's mark is
  // dashboard/assets/mira-logo.svg since the rename, from tools/brand/generate.ts.)
  ['dashboard/assets/terran-labs-logo.png', 'Orchestrator'],
  ['dashboard/assets/terran-labs-wordmark.png', 'Orchestrator'],
  // Original reference renders for the platform icons and native desktop builds.
  ['tools/brand/originals/mira3-apple-touch-icon.png', 'UX'],
  ['tools/brand/originals/mira3-icon-192.png', 'UX'],
  ['tools/brand/originals/mira3-icon-512.png', 'UX'],
  ['tools/brand/originals/mira3-icon-maskable-512.png', 'UX'],
])
/** The list may never be longer than it was on the day it was written. */
const CEILING = 6

/**
 * Not part of the shrinking list: the owner's one content exception (AGENTS.md, "Curated About
 * images may load only after deliberate About entry"). The Welcome guide and invite link previews
 * keep only lightweight 1280w WebP stills in public/welcome/ (no embedded videos or animated WebP);
 * source originals remain in art/welcome/ (outside dist/).
 */
const ABOUT_STILLS = ['canyon-convoy-v2', 'lobby-galaxy', 'lagoon-splash', 'jet-formation-clean']
const ABOUT_CLIPS = ['jet-formation-anim', 'grapple-zorb-anim', 'water-splash-anim', 'lava-splash-anim']
const ACTIVE_WELCOME_WEBP = [
  'canyon-convoy-v2', 'jet-formation-clean',
  'jet-formation-anim', 'grapple-zorb-anim', 'water-splash-anim', 'lava-splash-anim',
]
const aboutPicture = (f: string) =>
  f === 'art/welcome/lagoon-splash-1280.webp' ||
  ABOUT_STILLS.some((id) => f === `art/welcome/${id}.jpg`) ||
  ACTIVE_WELCOME_WEBP.some((id) => f === `public/welcome/${id}-1280.webp`)

/**
 * Biome KTX2 PBR terrain packs (#762, ops/DECISIONS.md): compiled compressed texture arrays
 * imported via Vite ?url from src/assets/terrain/, lazy-loaded only when entering a biome that
 * declares them. Validated by tools/check-shipped-assets.mjs and tools/build-size-check.mjs.
 *
 * art/terrain/cliffs/alpine-cliff-maps.ktx2 is the retired hero cliff kit's normal and AO array
 * (#957), kept as source material beside its four GLBs. Nothing imports that folder and the build
 * does not copy it, so it never ships.
 */
const terrainPbrPack = (f: string) =>
  /^src\/assets\/terrain\/[a-z0-9-]+\.ktx2$/.test(f) || f === 'art/terrain/cliffs/alpine-cliff-maps.ktx2'

const tracked = (): string[] =>
  execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter((f) => IMAGE.test(f))

const trackedAll = (): string[] =>
  execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean)

it('keeps vehicle models texture-free, including the unmounted Cyber review export', () => {
  const models = trackedAll().filter(path =>
    /^(src\/vehicles\/[^/]+\/meshes|tools\/models\/class-a)\/.*\.glb$/i.test(path))
  for (const path of models) {
    const bytes = readFileSync(path)
    const document = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)))
    expect(document.images ?? [], path).toEqual([])
    expect(document.textures ?? [], path).toEqual([])
  }
})

it('no tracked image file exists outside the shrinking allow list', () => {
  const extra = tracked().filter((f) => !ALLOWED.has(f) && !aboutPicture(f) && !terrainPbrPack(f))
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
