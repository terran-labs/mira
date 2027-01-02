import './alpine.css'
import { waitForLabRelease } from '../lifetime'
import { ALPINE_PLAYABLE_ENTRIES, alpinePlayableURL } from './entry'
import { mountCalculator, mountWildlife } from './models'
import references from './references.json'
import systems from './systems.json'
import terrain from './terrain.json'
import climb from './climb.json'

type Quality = 'auto' | 'low' | 'high'
type Stats = Record<string, string | number>
interface Scene {
  setLook(index: number): void
  setView(index: number): void
  setQuality(quality: Quality): void
  setHaze(multiplier: number): void
  setTravel(fraction: number): void
  setSharedShelf(enabled: boolean): void
  getTraverseProfile(): readonly number[]
  dispose(): void
}
interface Note {
  id: string
  title: string
  lead: string
  sections: { title: string; paragraphs: string[]; links: { title: string; url: string }[] }[]
}

const notes: readonly Note[] = [...references, ...systems, terrain]
const formatReading = (value: Stats[string]) => typeof value === 'number'
  ? Number.isFinite(value) ? value.toLocaleString(undefined, { maximumFractionDigits: 2 }) : 'Unavailable'
  : value

const looks = [
  { name: 'Sierra gold', color: '#b08653', description: 'Warm light rakes pale granite. Open pine stands give the shoreline room to breathe.' },
  { name: 'Blue glacial high country', color: '#648899', description: 'Blue water and snow shelves pick out the cold, exposed faces above the tree line.' },
  { name: 'Misty old growth', color: '#637866', description: 'Low mist separates the darker forest into layers. Rock and lake appear through gaps in the canopy.' },
]

function climbProfile() {
  const { raw, graded, length } = climb
  const bottom = Math.floor(Math.min(...raw, ...graded))
  const top = Math.ceil(Math.max(...raw, ...graded))
  // Equal scales on both axes preserve the actual grade of the climb.
  const scale = 360 / length
  const height = Math.ceil((top - bottom) * scale)
  const x = (metres: number) => 44 + metres * scale
  const y = (elevation: number) => 16 + (top - elevation) * scale
  function line(samples: number[]) {
    return samples.map((v, i) =>
      x(length * i / (samples.length - 1)).toFixed(2) + ',' + y(v).toFixed(2)
    ).join(' ')
  }
  return `
    <div class="alpine-climb">
      <svg viewBox="0 0 426 ${height + 54}" role="img" aria-label="Centreline elevation over distance. The graded route connects the two ends through the steep hump of the original shelf.">
        ${[bottom, top].map(h => `<path d="M44 ${y(h)}h360" stroke="#aac0b5"/>
          <text x="38" y="${y(h) + 4}" text-anchor="end">${h} m</text>`).join('')}
        <polygon points="44,${y(bottom)} ${line(raw)} 404,${y(bottom)}" fill="#d5e2d6"/>
        <polyline points="${line(raw)}" stroke="#2b624e" stroke-width="2.5" fill="none"/>
        <polyline points="${line(graded)}" stroke="#984a23" stroke-width="2.5" stroke-dasharray="7 3" fill="none"/>
        ${[0,10,20,30].map(m => `<text x="${x(m)}" y="${height + 36}" text-anchor="middle">${m} m</text>`).join('')}
      </svg>
      <p>Height above the lake along the route. The solid line follows the original rock. The dashed line shows the experimental grade. Both axes use the same scale.</p>
    </div>`
}

function addNotes(host: HTMLElement, id: string) {
  const note = notes.find(item => item.id === id)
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
    const chapter = document.createElement('div')
    chapter.className = 'alpine-chapter'
    const copy = document.createElement('div')
    appendText(copy, 'h5', section.title)
    for (const paragraph of section.paragraphs) appendText(copy, 'p', paragraph)
    chapter.append(copy)
    prose.append(chapter)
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
    if (links.childElementCount) chapter.append(links)
  }
  host.append(prose)
}

export function mountAlpine(panel: HTMLElement, signal: AbortSignal) {
  const page = document.createElement('article')
  page.id = 'alpine-study'
  page.setAttribute('aria-labelledby', 'alpine-title')
  page.innerHTML = `
    <header class="alpine-head">
      <div><p class="alpine-label">Solar Laboratory · Field study</p><h2 id="alpine-title" tabindex="-1">Alpine</h2></div>
      <p>Play Sierra Light to explore the glacial valley in morning light. New Alpine worlds use the same landscape and follow the sun through the day. The vista below is an earlier field study.</p>
    </header>
    <div class="alpine-viewer">
    <div class="alpine-vista" id="alpine-vista" tabindex="-1" aria-label="Alpine vista">
      <div class="alpine-canvas" role="group" aria-label="Procedurally rendered Alpine vista"></div>
      <p class="alpine-loading" role="status">Preparing the live vista…</p>
      <div class="alpine-vista-label" hidden><span>Live vista</span><strong></strong></div>
    </div>
    <div class="alpine-vista-tools">
      <div class="alpine-controls">
        <label>Look <select id="alpine-look"></select></label>
        <label>View <select id="alpine-view"><option value="0">Lake</option><option value="1">Forest</option><option value="2">Granite</option><option value="3">Traverse</option></select></label>
        <label>Quality <select id="alpine-quality"><option value="auto">Auto</option><option value="low">Low</option><option value="high">High</option></select></label>
        <label class="alpine-haze"><span>Haze <output for="alpine-haze">55%</output></span>
          <input id="alpine-haze" type="range" min="0" max="150" step="5" value="55">
        </label>
        <button type="button" data-compare>Try 100%</button>
      </div>
      <p class="alpine-stat-summary" aria-label="Live renderer summary">Waiting for the renderer.</p>
    </div>
    <section data-survey hidden aria-label="Terrain survey">
      <div class="alpine-transect">
        <label for="alpine-travel">Along the shelf <output for="alpine-travel">0%</output></label>
        <svg viewBox="0 0 500 50" preserveAspectRatio="none" aria-hidden="true">
          <path data-profile></path><line data-cursor x1="0" y1="0" x2="0" y2="50"></line>
        </svg>
        <input id="alpine-travel" type="range" min="0" max="100" value="0">
        <div class="alpine-survey-actions">
          <label class="alpine-match"><input id="alpine-shared" type="checkbox"> Share shelf geometry</label>
          <button type="button" data-rim>To rim</button>
        </div>
      </div>
      <div>
        <dl class="alpine-encounter">
          <div><dt>Slope</dt><dd data-slope>…</dd></div>
          <div><dt>Wheel gap here</dt><dd data-gap>…</dd></div>
          <div><dt>Route peak</dt><dd data-peak>…</dd></div>
          <div><dt>Extra Low triangles</dt><dd data-cost>…</dd></div>
        </dl>
        <p>Scrub the route. Peaks mark where Low and High disagree most under a wheel. This compares visible triangles, without vehicle physics.</p>
      </div>
    </section>
    </div>
    <p class="alpine-vista-help">Drag or use the arrow keys to look around. Zoom with Shift + wheel or the + and − keys. Compare the high ridges at 55% and 100% of each look’s haze.</p>
    <nav class="alpine-jumps" aria-label="Alpine study sections">
      ${ALPINE_PLAYABLE_ENTRIES.map(launch => `<a ${launch.attribute}>${launch.label}</a>`).join('')}
      <a href="#alpine-looks-title">Looks</a>
      <a href="#alpine-terrain-title">Terrain</a>
      <a href="#alpine-field-title">References</a>
      <a href="#alpine-performance-title">Performance</a>
      <a href="#alpine-delivery-title">Delivery</a>
      <a href="#alpine-wildlife-title">Wildlife</a>
    </nav>
    <aside class="alpine-takeaway" aria-labelledby="alpine-takeaway-title">
      <h3 id="alpine-takeaway-title">What to carry forward</h3>
      <p>Keep the high walls clear and the mist low over the lake. Give every driver the same rock ledges, even on Low. Test a small download for the closest branches. Let the room take control when two players can touch the same animal.</p>
    </aside>
    <section class="alpine-section" aria-labelledby="alpine-looks-title">
      <h3 id="alpine-looks-title" tabindex="-1">Compare the three looks</h3>
      <p>Keep the view fixed as you switch looks to compare colour, light and depth.</p>
      <div class="alpine-looks" role="group" aria-label="Landscape look"></div>
    </section>
    <section class="alpine-section" aria-labelledby="alpine-terrain-title">
      <h3 id="alpine-terrain-title" tabindex="-1">From cliff face to tyre contact</h3>
      <p>Select <strong>Traverse</strong> in the vista and drag the slider along the shelf. At a peak in the graph, switch between Low and High. Then turn on <strong>Share shelf geometry</strong>. Watch the wheel gap and count the extra triangles it takes to close it.</p>
      <div class="alpine-columns">
        <div><h4>Forest structure</h4><p>Read the skyline first. Vary age, crown width and spacing in clusters, with gaps around exposed rock. Keep individual branches near the camera and preserve the canopy outline at a distance.</p></div>
        <div><h4>Granite relief</h4><p>Group broad, curved exfoliation sheets. Break some against oblique joints and leave lighter faces between the groups. Set snow on sheltered shelves and hold the big ledges in the far silhouette.</p></div>
      </div>
      <div class="alpine-columns alpine-instrument">
        <div>
          <h4>Can the Buggy climb it?</h4>
          <p>The original shelf rises sharply, then drops towards the rim. At 55% throttle the Buggy got as far as <strong>15.37 m in 20 seconds</strong>. The steepest slope under the four probes measured 50.7°.</p>
          <p>On a second surface we connected the same endpoints at about 20°. The Buggy reached the <strong>29.73 m target in 13.72 seconds</strong> with all four wheels supported throughout.</p>
          <p>I would try a bend around the hump first. Going straight cost up to 7.83 m of excavation and 1.84 m of fill. A short switchback could keep that rock intact.</p>
        </div>
        ${climbProfile()}
      </div>
      <details class="alpine-method">
        <summary>How we tested the climb</summary>
        <p>These are recorded offline runs of Mira’s standard Buggy on isolated Rapier surfaces, without scenery obstacles. The live Traverse camera follows the original shelf. Sharing its geometry changes how Low draws it. The separate graded experiment changed the physical shape.</p>
        <p>We used the High mesh for the original collision surface. For the second run we graded a 5.6 m strip along the same centreline, tapering the change to zero at 7.2 m either side of the line and easing back into the original terrain over 6 m at the ends. That experimental mesh added 13,440 triangles. The 304 triangles in the vista belong to the separate Low detail comparison.</p>
        <p>Both runs used 50 physics steps per second, one second to settle on the brake, then fixed throttle and steering towards a point about 2.6 m ahead. The finish was at 98% of the 30.33 m route. We stopped at the finish, at 20 seconds, or if the Buggy tipped, strayed over 4 m from the line or returned invalid coordinates. The chart uses 62 centreline samples per surface.</p>
      </details>
      <div data-notes="terrain"></div>
    </section>
    <section class="alpine-section" aria-labelledby="alpine-field-title">
      <h3 id="alpine-field-title" tabindex="-1">Field references</h3>
      <p>The references inform the landforms, forest structure and light. The vista is generated locally.</p>
      <div data-notes="field"></div>
    </section>
    <section class="alpine-section" aria-labelledby="alpine-performance-title">
      <h3 id="alpine-performance-title" tabindex="-1">What a frame can afford</h3>
      <div class="alpine-columns">
        <div class="alpine-instrument">
          <h4>Live renderer stats</h4>
          <p>Last sample from this device. Rendering pauses while the vista is offscreen.</p>
          <p class="alpine-stats-empty">Waiting for the renderer.</p>
          <dl class="alpine-stats"></dl>
        </div>
        <div>
          <h4>Mira game budgets</h4>
          <p>Levels 0 and 1 target 30 fps. Levels 2 through 5 target 60 fps. Sustained phone performance depends on heat and the device’s settled clocks. At 60 fps, the game allows 16.7 ms for the whole frame and about 14 ms for GPU work. At 120 fps those budgets are 8.3 ms and about 6.5 ms. The release gate caps deployed files at 21.0 MiB raw and 8.2 MiB gzip.</p>
          <p>This scene uses WebGL 2. Its Low and High controls change detail and resolution independently of the game. Frame intervals include browser scheduling. First submit measures scene construction through the first render call. It excludes the page download and the wait for pixels on screen.</p>
          <p><a href="https://github.com/terran-labs/mira/blob/0b62fd9da3bd462047f6e55ec16e81b67c312d2d/docs/PERFORMANCE-STANDARDS.md" target="_blank" rel="noopener noreferrer">Mira performance standards</a></p>
        </div>
      </div>
      <h4>Pixel 11 Pro · Revised cliffs · 17 December 2026</h4>
      <p>Chrome 158 on Android 17 held 60 fps at the lake with 55% haze. After a minute of warmup the median and 95th percentile were both 16.7 ms across 901 frame intervals in 15 seconds. Auto selected Low, with 36 draw calls and 207,265 triangles. Android reported no thermal throttling. Dragging the camera and switching to Forest worked in separate checks.</p>
      <p>The landscape layout used a 509 × 203 drawing buffer. That is smaller than the first study, so these runs cannot establish a speedup. The USB development page showed the scene and stats after 1.66 seconds on the first visit and 1.45 seconds on reload. First submit took 596 and 313 ms respectively. The browser reported 7,766,698 and 12,600 bytes including the page. This was a stationary view with the browser cache intact.</p>
      <h4>Pixel 11 Pro · First study · 17 December 2026</h4>
      <p>These measurements predate the revised cliffs, haze and Traverse view.</p>
      <p>Chrome 158 on Android 17 held 60 fps in the Sierra gold lake view. After a minute of warmup, both the median and the 95th percentile were 16.7 ms across 901 frame intervals in 15 seconds. Auto chose Low, with 38 draws and 205,871 triangles. Android reported no thermal throttling during this sample.</p>
      <p>The USB test used a 723 × 300 buffer in landscape. The header left 227 pixels of the view visible, so this page now fits the vista beneath it on short screens. The timing covers a stationary camera. We checked the drag and Forest switch separately. A drive with vehicles, physics and other players still needs its own test.</p>
      <table class="alpine-cost">
        <caption>Development page over USB, with the browser cache left intact</caption>
        <thead><tr><th scope="col">Measurement</th><th scope="col">First visit</th><th scope="col">Reload</th></tr></thead>
        <tbody>
          <tr><th scope="row">Page and resources</th><td>7,624,050 B</td><td>11,700 B</td></tr>
          <tr><th scope="row">Scene start to first submit</th><td>338 ms</td><td>326 ms</td></tr>
          <tr><th scope="row">Page start to vista and stats</th><td>1.41 s</td><td>1.45 s</td></tr>
        </tbody>
      </table>
      <p>The private preview hostname did not resolve on the Pixel. We used the same scene over USB. These transfer figures include development code and do not predict release size or load time over a mobile network.</p>
      <h4>How to test the Alpine drive next</h4>
      <ol>
        <li>On a real phone, open Alpine in Chrome with remote DevTools. Record phone model, OS, browser version and viewport. With cache disabled, record transfer bytes and time from navigation to the first presented vista. Enable cache, prime it once and repeat.</li>
        <li>Capture desktop and phone pairs at the same seed, view and quality. Switch through Lake, Forest and Granite at Low and High. Check canopy shimmer, granite legibility and shoreline transitions, and confirm the controls work by touch.</li>
        <li>For steady-state cost, let the phone run the vista for one minute before each sample. Repeat matched Low and High runs in ABBA order and record median, 90th- and 99th-percentile frame times, GPU time where supported, draw calls, triangles and render resolution. Use a quiet desktop for the matching desktop run.</li>
      </ol>
      <p>For the game decision, repeat the climb on seed 373048 with the same vehicle, weather and camera. Compare the treeless drive, generated forest and enhanced forest. Count how often Auto drops resolution or detail. A steady frame rate can hide a blurrier road.</p>
    </section>
    <section class="alpine-section" aria-labelledby="alpine-delivery-title">
      <h3 id="alpine-delivery-title" tabindex="-1">Optional delivery</h3>
      <p>The base vista generates locally. Use the calculator to explore what an optional payload could cost a visitor.</p>
      <table class="alpine-cost">
        <caption>Extra payload time at 5 Mbit/s, before latency</caption>
        <thead><tr><th scope="col">Art source</th><th scope="col">Transfer</th><th scope="col">Main cost</th></tr></thead>
        <tbody>
          <tr><th scope="row">Local generator</th><td>0 s</td><td>CPU work and uploads</td></tr>
          <tr><th scope="row">80 KiB recipe</th><td>0.13 s</td><td>Still builds locally</td></tr>
          <tr><th scope="row">512 KiB branches</th><td>0.84 s</td><td>Decode and GPU memory</td></tr>
          <tr><th scope="row">Full Sierra atlas</th><td>2.79 s</td><td>Texture memory and overdraw</td></tr>
        </tbody>
      </table>
      <div data-model="delivery"></div>
      <div data-notes="delivery"></div>
    </section>
    <section class="alpine-section" aria-labelledby="alpine-wildlife-title">
      <h3 id="alpine-wildlife-title" tabindex="-1">Wildlife encounters</h3>
      <p>Move two players along the trail and compare who simulates the encounter. Pause or drop the current owner to see how each approach recovers.</p>
      <div data-model="wildlife"></div>
      <div data-notes="wildlife"></div>
    </section>
    <a class="alpine-back" href="#alpine-vista">Return to vista ↑</a>
  `
  panel.append(page)
  const entry = new URL(location.href)
  for (const launch of ALPINE_PLAYABLE_ENTRIES) {
    const drive = page.querySelector<HTMLAnchorElement>(`[${launch.attribute}]`)!
    drive.href = alpinePlayableURL(entry, launch).href
    drive.addEventListener('click', event => {
      drive.href = alpinePlayableURL(entry, launch).href
      if (entry.searchParams.get('portal') !== '1' || window.parent === window) return
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      window.parent.postMessage({ type: 'mira-lab-playtest', href: drive.href }, entry.origin)
    }, { signal })
  }
  for (const host of page.querySelectorAll<HTMLElement>('[data-notes]')) {
    addNotes(host, host.dataset.notes!)
  }
  mountCalculator(page.querySelector('[data-model="delivery"]')!, signal)
  mountWildlife(page.querySelector('[data-model="wildlife"]')!, signal)

  const lookSelect = page.querySelector<HTMLSelectElement>('#alpine-look')!
  const view = page.querySelector<HTMLSelectElement>('#alpine-view')!
  const quality = page.querySelector<HTMLSelectElement>('#alpine-quality')!
  const haze = page.querySelector<HTMLInputElement>('#alpine-haze')!
  const hazeValue = page.querySelector<HTMLOutputElement>('output[for="alpine-haze"]')!
  const compare = page.querySelector<HTMLButtonElement>('[data-compare]')!
  const survey = page.querySelector<HTMLElement>('[data-survey]')!
  const travel = survey.querySelector<HTMLInputElement>('#alpine-travel')!
  const shared = survey.querySelector<HTMLInputElement>('#alpine-shared')!
  const rim = survey.querySelector<HTMLButtonElement>('[data-rim]')!
  const station = survey.querySelector<HTMLOutputElement>('output')!
  const profile = survey.querySelector<SVGPathElement>('[data-profile]')!
  const cursor = survey.querySelector<SVGLineElement>('[data-cursor]')!
  const lookControls = page.querySelector('.alpine-looks')!
  const caption = page.querySelector<HTMLElement>('.alpine-vista-label')!
  const status = page.querySelector<HTMLElement>('.alpine-loading')!
  const statSummary = page.querySelector<HTMLElement>('.alpine-stat-summary')!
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
  function updateHaze() {
    hazeValue.value = haze.value + '%'
    compare.textContent = haze.value === '55' ? 'Try 100%' : 'Try 55%'
    scene?.setHaze(haze.valueAsNumber / 100)
  }
  haze.addEventListener('input', updateHaze, { signal })
  compare.addEventListener('click', () => {
    haze.value = haze.value === '55' ? '100' : '55'
    updateHaze()
  }, { signal })

  function showView() {
    survey.hidden = view.value !== '3'
    if (survey.hidden) shared.checked = false
    scene?.setView(Number(view.value))
    if (!survey.hidden) {
      scene?.setTravel(travel.valueAsNumber / 100)
      if (shared.checked) scene?.setSharedShelf(true)
    }
    updateCaption()
  }
  view.addEventListener('change', showView, { signal })
  function moveAlongShelf() {
    rim.textContent = travel.value === '100' ? 'To start' : 'To rim'
    scene?.setTravel(travel.valueAsNumber / 100)
  }
  travel.addEventListener('input', moveAlongShelf, { signal })
  rim.addEventListener('click', () => {
    travel.value = travel.value === '100' ? '0' : '100'
    moveAlongShelf()
  }, { signal })
  shared.addEventListener('change', () => scene?.setSharedShelf(shared.checked), { signal })
  let plotted: readonly number[] | undefined
  function updateSurvey(r: Stats) {
    if (survey.hidden || typeof r.traverseDistanceM !== 'number') return
    const distances = scene?.getTraverseProfile()
    if (distances && distances.length > 1 && plotted !== distances) {
      plotted = distances
      // Keep the vertical scale identical when switching grids.
      const points = distances.map((gap, i) => {
        const x = 500 * i / (distances.length - 1)
        return x.toFixed(2) + ',' + (48 - gap * 46).toFixed(2)
      })
      profile.setAttribute('d', 'M0,50 L' + points.join(' ') + ' L500,50 Z')
    }
    const x = String(5 * travel.valueAsNumber)
    cursor.setAttribute('x1', x)
    cursor.setAttribute('x2', x)
    station.value = r.traverseDistanceM.toFixed(1) + ' / ' + Number(r.traverseLengthM).toFixed(1) + ' m'
    const gap = (value: Stats[string]) => (Number(value) * 100).toFixed(1) + ' cm'
    survey.querySelector('[data-slope]')!.textContent = Number(r.traverseSlopeDeg).toFixed(1) + '°'
    survey.querySelector('[data-gap]')!.textContent = gap(r.traverseWheelDeltaM)
    survey.querySelector('[data-peak]')!.textContent = gap(r.traverseRouteWheelDeltaM)
    survey.querySelector('[data-cost]')!.textContent = formatReading(r.traverseExtraTriangles)
  }
  quality.addEventListener('change', () => scene?.setQuality(quality.value as Quality), { signal })
  const statRows = new Map<string, HTMLElement>()
  function updateStats(readings: Stats) {
    if (signal.aborted) return
    if (typeof readings.status === 'string') {
      status.textContent = readings.status + '.'
      status.hidden = false
      caption.hidden = true
      statSummary.textContent = readings.status + '.'
      statsEmpty.textContent = readings.error ? 'Renderer unavailable.' : readings.status + '.'
      statsEmpty.hidden = false
      stats.hidden = true
      if (readings.error) console.error(readings.error)
      return
    }
    if (!Object.keys(readings).length) return
    status.hidden = true
    caption.hidden = false
    stats.hidden = false
    updateSurvey(readings)
    for (const [name, value] of Object.entries(readings)) {
      if (name.startsWith('traverse')) continue
      let row = statRows.get(name)
      if (!row) {
        row = document.createElement('div')
        const term = document.createElement('dt')
        term.textContent = name.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ')
        row.append(term, document.createElement('dd'))
        statRows.set(name, row)
        stats.append(row)
      }
      row.lastElementChild!.textContent = formatReading(value)
    }
    statsEmpty.hidden = statRows.size > 0
    const summary = [
      ['fps', 'fps'],
      ['drawCalls', 'draw calls'],
      ['triangles', 'triangles'],
    ].flatMap(([key, unit]) => {
      const value = readings[key]
      return value === undefined ? [] : [formatReading(value) + ' ' + unit]
    })
    const reading = summary.length ? summary.join(' · ') : 'Renderer active'
    if (statSummary.textContent !== reading) statSummary.textContent = reading
  }

  async function start() {
    if (!import.meta.env.DEV) {
      status.textContent = 'The archived WebGL 2 field study runs in local dev only. Use Play Sierra Light below for the live WebGPU valley.'
      status.hidden = false
      caption.hidden = true
      statSummary.textContent = 'Archived WebGL 2 study (local dev only).'
      statsEmpty.textContent = 'Use Play Sierra Light below for the live WebGPU valley.'
      statsEmpty.hidden = false
      stats.hidden = true
      return
    }
    try {
      const { mountScene } = await import('./scene/index')
      if (signal.aborted) return
      const mounted = await mountScene(page.querySelector('.alpine-canvas')!, updateStats)
      if (signal.aborted) {
        mounted.dispose()
        return
      }
      scene = mounted
      if (look !== 0) scene.setLook(look)
      if (haze.value !== '55') updateHaze()
      if (view.value !== '0') showView()
      if (quality.value !== 'auto') scene.setQuality(quality.value as Quality)
      updateCaption()
    } catch (error) {
      scene?.dispose()
      scene = undefined
      if (signal.aborted) return
      status.textContent = 'The live vista could not start on this device.'
      status.hidden = false
      caption.hidden = true
      statsEmpty.textContent = 'Renderer unavailable.'
      statSummary.textContent = 'Renderer unavailable.'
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
