import './alpine.css'
import { waitForLabRelease } from '../lifetime'
import { mountCalculator, mountWildlife } from './models'

type Quality = 'auto' | 'low' | 'high'
type Stats = Record<string, string | number>
interface Scene {
  setLook(index: number): void
  setView(index: number): void
  setQuality(quality: Quality): void
  dispose(): void
}
interface SceneModule {
  mountScene(host: HTMLElement, onStats: (stats: Stats) => void): Scene | Promise<Scene>
}
interface Note {
  id: string
  title: string
  lead: string
  sections: { title: string; paragraphs: string[]; links: { title: string; url: string }[] }[]
}

// The page branch can be inspected before its companion study branches are integrated.
const scenes = import.meta.glob<SceneModule>('./scene/index.ts')
const notes = import.meta.glob<Note[]>(['./references.json', './systems.json'], { import: 'default', eager: true })

const looks = [
  { name: 'Sierra gold', color: '#b08653', description: 'Warm light rakes pale granite. Open pine stands give the shoreline room to breathe.' },
  { name: 'Blue glacial high country', color: '#648899', description: 'Blue water and snow shelves pick out the cold, exposed faces above the tree line.' },
  { name: 'Misty old growth', color: '#637866', description: 'Low mist separates the darker forest into layers. Rock and lake appear through gaps in the canopy.' },
]

function addNotes(host: HTMLElement, id: string) {
  const note = Object.values(notes).flat().find(item => item.id === id)
  if (!note) return
  const prose = document.createElement('div')
  prose.className = 'alpine-source'
  const appendText = (parent: HTMLElement, tag: string, content: string) => {
    const element = document.createElement(tag)
    element.textContent = content
    parent.append(element)
  }
  appendText(prose, 'h4', note.title)
  appendText(prose, 'p', note.lead)
  for (const section of note.sections) {
    appendText(prose, 'h5', section.title)
    for (const paragraph of section.paragraphs) appendText(prose, 'p', paragraph)
    const links = document.createElement('ul')
    for (const link of section.links) {
      let url: URL
      try { url = new URL(link.url) } catch { continue }
      if (url.protocol !== 'https:' && url.protocol !== 'http:') continue
      const item = document.createElement('li')
      const anchor = document.createElement('a')
      anchor.textContent = link.title
      anchor.href = url.href
      anchor.target = '_blank'
      anchor.rel = 'noopener noreferrer'
      item.append(anchor)
      links.append(item)
    }
    if (links.childElementCount) prose.append(links)
  }
  host.append(prose)
}

export function mountAlpine(main: HTMLElement, signal: AbortSignal) {
  const page = document.createElement('article')
  page.id = 'alpine-study'
  page.setAttribute('aria-labelledby', 'alpine-title')
  page.innerHTML = `
    <header class="alpine-head">
      <div><p class="alpine-label">Solar Laboratory · Field study</p><h2 id="alpine-title">Alpine</h2></div>
      <p>Follow the forest up to the tree line, then read the fractures in the granite above it. Three looks for the same high country.</p>
    </header>
    <div class="alpine-vista">
      <div class="alpine-canvas" role="group" aria-label="Procedurally rendered Alpine vista"></div>
      <p class="alpine-loading" role="status">Preparing the live vista…</p>
      <div class="alpine-vista-label" hidden><span>Live vista</span><strong></strong></div>
    </div>
    <div class="alpine-controls">
      <label>Look <select id="alpine-look"></select></label>
      <label>View <select id="alpine-view"><option value="0">Lake</option><option value="1">Forest</option><option value="2">Granite</option></select></label>
      <label>Quality <select id="alpine-quality"><option value="auto">Auto</option><option value="low">Low</option><option value="high">High</option></select></label>
    </div>
    <section class="alpine-section" aria-labelledby="alpine-looks-title">
      <h3 id="alpine-looks-title">Compare the three looks</h3>
      <p>Keep the view fixed as you switch looks to compare colour, light and depth.</p>
      <div class="alpine-looks" role="group" aria-label="Landscape look"></div>
    </section>
    <section class="alpine-section" aria-labelledby="alpine-terrain-title">
      <h3 id="alpine-terrain-title">Forest below, granite above</h3>
      <div class="alpine-columns">
        <div><h4>Forest structure</h4><p>Read the skyline first. Vary age, crown width and spacing in clusters, with gaps around exposed rock. Keep individual branches near the camera and preserve the canopy outline at a distance.</p></div>
        <div><h4>Granite relief</h4><p>Group broad, curved exfoliation sheets. Break some against oblique joints and leave lighter faces between the groups. Set snow on sheltered shelves and hold the big ledges in the far silhouette.</p></div>
      </div>
    </section>
    <section class="alpine-section" aria-labelledby="alpine-field-title">
      <h3 id="alpine-field-title">Field references</h3>
      <p>The references inform the landforms, forest structure and light. The vista is generated locally.</p>
      <div data-notes="field"></div>
    </section>
    <section class="alpine-section" aria-labelledby="alpine-performance-title">
      <h3 id="alpine-performance-title">What a frame can afford</h3>
      <div class="alpine-columns">
        <div class="alpine-instrument">
          <h4>Live renderer stats</h4>
          <p>Readings from this vista on this device.</p>
          <p class="alpine-stats-empty">Waiting for the renderer.</p>
          <dl class="alpine-stats"></dl>
        </div>
        <div>
          <h4>Mira game budgets</h4>
          <p>At 60 fps, the game allows 16.7 ms for the whole frame and about 14 ms for GPU work. At 120 fps those budgets are 8.3 ms and about 6.5 ms. The release gate caps deployed files at 21.0 MiB raw and 8.2 MiB gzip.</p>
          <p><a href="https://github.com/terran-labs/mira/blob/main/docs/PERFORMANCE-STANDARDS.md" target="_blank" rel="noopener noreferrer">Mira performance standards</a></p>
        </div>
      </div>
      <h4>Proposed benchmark</h4>
      <ol>
        <li>On a real phone, open Alpine in Chrome with remote DevTools. Record phone model, OS, browser version and viewport. With cache disabled, record transfer bytes and time from navigation to the first presented vista. Enable cache, prime it once and repeat.</li>
        <li>Capture desktop and phone pairs at the same seed, view and quality. Switch through Lake, Forest and Granite at Low and High. Check canopy shimmer, granite legibility and shoreline transitions, and confirm the controls work by touch.</li>
        <li>For steady-state cost, let the phone run the vista for one minute before each sample. Repeat matched Low and High runs in ABBA order and record median and 95th-percentile frame times, GPU time where supported, draw calls, triangles and render resolution. Use a quiet desktop for the matching desktop run.</li>
      </ol>
    </section>
    <section class="alpine-section" aria-labelledby="alpine-delivery-title">
      <h3 id="alpine-delivery-title">Optional delivery</h3>
      <p>The base vista generates locally. Use the calculator to explore what an optional payload could cost a visitor.</p>
      <div data-model="delivery"></div>
      <div data-notes="delivery"></div>
    </section>
    <section class="alpine-section" aria-labelledby="alpine-wildlife-title">
      <h3 id="alpine-wildlife-title">Wildlife encounters</h3>
      <p>Move both players along the trail. The model lets the animal start its return once both players have cleared the outer boundary.</p>
      <div data-model="wildlife"></div>
      <div data-notes="wildlife"></div>
    </section>
  `
  main.prepend(page)
  for (const host of page.querySelectorAll<HTMLElement>('[data-notes]')) {
    addNotes(host, host.dataset.notes!)
    if (!host.childElementCount && host.dataset.notes === 'field') host.textContent = 'Reference notes are pending integration.'
  }
  mountCalculator(page.querySelector('[data-model="delivery"]')!, signal)
  mountWildlife(page.querySelector('[data-model="wildlife"]')!, signal)

  const lookSelect = page.querySelector<HTMLSelectElement>('#alpine-look')!
  const view = page.querySelector<HTMLSelectElement>('#alpine-view')!
  const quality = page.querySelector<HTMLSelectElement>('#alpine-quality')!
  const lookControls = page.querySelector('.alpine-looks')!
  const caption = page.querySelector<HTMLElement>('.alpine-vista-label')!
  const status = page.querySelector<HTMLElement>('.alpine-loading')!
  const stats = page.querySelector<HTMLElement>('.alpine-stats')!
  const statsEmpty = page.querySelector<HTMLElement>('.alpine-stats-empty')!
  let look = 0
  let scene: Scene | undefined
  const buttons = looks.map((preset, index) => {
    lookSelect.add(new Option(preset.name, String(index)))
    const button = document.createElement('button')
    button.type = 'button'
    button.style.setProperty('--alpine-swatch', preset.color)
    button.setAttribute('aria-pressed', String(index === look))
    const title = document.createElement('strong')
    title.textContent = preset.name
    const description = document.createElement('span')
    description.textContent = preset.description
    button.append(title, description)
    button.addEventListener('click', () => selectLook(index), { signal })
    lookControls.append(button)
    return button
  })

  function selectLook(index: number) {
    look = index
    lookSelect.value = String(look)
    buttons.forEach((control, i) => control.setAttribute('aria-pressed', String(i === look)))
    scene?.setLook(look)
    updateCaption()
  }

  lookSelect.addEventListener('change', () => selectLook(Number(lookSelect.value)), { signal })
  function updateCaption() {
    caption.querySelector('strong')!.textContent = view.selectedOptions[0].text + ' · ' + looks[look].name
  }
  view.addEventListener('change', () => { scene?.setView(Number(view.value)); updateCaption() }, { signal })
  quality.addEventListener('change', () => scene?.setQuality(quality.value as Quality), { signal })
  const statRows = new Map<string, HTMLElement>()
  function updateStats(readings: Stats) {
    if (signal.aborted) return
    for (const [name, value] of Object.entries(readings)) {
      let row = statRows.get(name)
      if (!row) {
        row = document.createElement('div')
        const term = document.createElement('dt')
        term.textContent = name.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ')
        row.append(term, document.createElement('dd'))
        statRows.set(name, row)
        stats.append(row)
      }
      row.lastElementChild!.textContent = typeof value === 'number'
        ? Number.isFinite(value) ? value.toLocaleString(undefined, { maximumFractionDigits: 2 }) : 'Unavailable'
        : value
    }
    statsEmpty.hidden = statRows.size > 0
  }

  async function start() {
    const load = scenes['./scene/index.ts']
    if (!load) {
      status.textContent = 'The live vista is pending integration.'
      statsEmpty.textContent = 'Renderer pending integration.'
      return
    }
    try {
      const { mountScene } = await load()
      if (signal.aborted) return
      const mounted = await mountScene(page.querySelector('.alpine-canvas')!, updateStats)
      if (signal.aborted) {
        mounted.dispose()
        return
      }
      scene = mounted
      if (look !== 0) scene.setLook(look)
      if (view.value !== '0') scene.setView(Number(view.value))
      if (quality.value !== 'auto') scene.setQuality(quality.value as Quality)
      updateCaption()
      caption.hidden = false
      status.hidden = true
    } catch (error) {
      scene?.dispose()
      scene = undefined
      if (signal.aborted) return
      status.textContent = 'The live vista could not start on this device.'
      statsEmpty.textContent = 'Renderer unavailable.'
      statsEmpty.hidden = false
      stats.hidden = true
      console.error(error)
    }
  }
  const starting = start()
  signal.addEventListener('abort', () => {
    waitForLabRelease(signal, starting)
    scene?.dispose()
    scene = undefined
  }, { once: true })
}
