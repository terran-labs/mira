import './studies.css'
import { shareStudyURL, STUDY_VIEWS, studyLink, type StudyView } from './links'
import { landingPlate, materialPlate, mountPlates, railPlate } from './plates'

const views: Record<StudyView, { label: string; caption: string; drive: string }> = {
  turn: { label: 'The bend', caption: 'Follow the outer edge through the turn. Look for a smooth ribbon where sunlight crosses the deck.', drive: 'Drive the bend' },
  landing: { label: 'Upper landing', caption: 'Trace both sides of the approach into the terrace. A clean join carries both wheels and both rails through.', drive: 'Drive the landing' },
  wheel: { label: 'Wheel height', caption: 'Look along the rail face and down at the deck. Posts and joints should give the tire a clear path.', drive: 'Drive beside the rail' },
  under: { label: 'Below the deck', caption: 'Read the slab, its supports and the open span beneath from the side of the structure.', drive: 'Drive the deck above' },
}

export function mountStudies(
  panel: HTMLElement,
  landscape: HTMLElement,
  initialView: StudyView,
  signal: AbortSignal,
  actions: { select(view: StudyView): void; reset(): void },
) {
  let view = initialView
  let query = new URLSearchParams()
  const page = document.createElement('article')
  page.className = 'sbs-page'
  page.setAttribute('aria-labelledby', 'sbs-title')
  page.innerHTML = `
    <header class="sbs-header">
      <div><p class="sbs-kicker">SolarForge / Space Bases</p><h2 id="sbs-title">Design Studies</h2></div>
      <div>
        <p>Follow the road from the shore to the upper terrace. Pick a view, then take the wheel.</p>
        <div class="sbs-header-actions">
          <a data-sbs-return data-specimen>Return to workbench</a>
          <a data-sbs-share target="_blank" rel="noopener">Open shareable view</a>
        </div>
      </div>
    </header>
    <figure class="sbs-vista">
      <div data-sbs-stage></div>
      <figcaption class="sbs-vista-tools">
        <div class="sbs-angles" role="group" aria-label="Camera study">
          ${STUDY_VIEWS.map(id => `<button type="button" data-sbs-view="${id}" aria-pressed="false">${views[id].label}</button>`).join('')}
          <button type="button" data-sbs-reset>Reset view</button>
        </div>
        <div class="sbs-vista-caption">
          <p><strong data-sbs-scene>Surveying the site</strong><span data-sbs-caption></span></p>
          <a class="sbs-drive" data-sbs-drive data-specimen></a>
        </div>
      </figcaption>
    </figure>
    <nav class="sbs-jumps" aria-label="Design study sections">
      <a href="#sbs-landing">Landing</a><a href="#sbs-rail">Rail contact</a>
      <a href="#sbs-material">Concrete</a><a href="#sbs-comparison">Mobile comparison</a>
    </nav>
    <section class="sbs-study" id="sbs-landing">
      <div>
        <p class="sbs-kicker">Geometry study</p>
        <h3>Land the whole ramp</h3>
        <p>At Star Pavilion the ramp met the bridge in exactly the right place on the map. From the side, the bridge arched 34 to 45 cm above the ramp. Imagine hitting that step at speed.</p>
        <p>We borrowed a trick from the road simulator esmini and checked the curve from above and from the side separately. Slide the ramp into the terrace. Watch how much farther it has to go after the centre touches.</p>
        <p class="sbs-sources"><a href="https://github.com/esmini/esmini/blob/master/EnvironmentSimulator/Modules/ViewerBase/roadgeom.cpp">esmini road geometry</a><a href="https://learn.microsoft.com/en-us/windows/win32/dxtecharts/common-techniques-to-improve-shadow-depth-maps">Microsoft on shadow precision</a></p>
      </div>
      <figure class="sbs-plate">${landingPlate}</figure>
    </section>
    <section class="sbs-study" id="sbs-rail">
      <div>
        <p class="sbs-kicker">Contact study</p>
        <h3>Let the tire glance off</h3>
        <p>From the Buggy, a break in the railing looked like a turnoff. It led straight over the edge. We now use the width of the adjoining road to decide where the railing opens.</p>
        <p>A solid wall closed the gap and took the view with it. The low beam puts the coast back in sight. The posts sit behind it so a tire can slide past them. The drawing shows why the height of the contact face matters.</p>
        <p class="sbs-sources"><a href="https://highways.dot.gov/sites/fhwa.dot.gov/files/FHWA-SA-98-083.pdf#page=21">FHWA bridge rail snag points</a></p>
      </div>
      <figure class="sbs-plate">${railPlate}</figure>
    </section>
    <section class="sbs-study" id="sbs-material">
      <div>
        <p class="sbs-kicker">Material study</p>
        <h3>Read concrete at wheel height</h3>
        <p>The broad stripes across Geodesic disappeared when we switched off shadows. The fine lines stayed. Those mark the joints between concrete slabs.</p>
        <p>A broom leaves grooves just 1.5 to 3 mm deep in fresh concrete. From the driver’s seat the grain softens the sunlight. From the air you should see the slabs. Try changing the viewing distance in the drawing.</p>
        <p class="sbs-sources"><a href="https://www.fhwa.dot.gov/pavement/pubs/hif17011.pdf#page=9">FHWA concrete finishing</a><a href="https://pbr-book.org/4ed/Textures_and_Materials/Texture_Coordinate_Generation">PBRT texture coordinates</a><a href="https://google.github.io/filament/main/filament.html">Filament material model</a><a href="https://www.sbp.de/en/project/fehrlesteg/">Fehrlesteg bridge</a></p>
      </div>
      <figure class="sbs-plate" data-study-material data-distance="close">${materialPlate}</figure>
    </section>
    <section class="sbs-comparison" id="sbs-comparison">
      <div><p class="sbs-kicker">Mobile comparison</p><h3>What survives the climb?</h3></div>
      <div>
        <p>Open the same view on a phone and a larger screen. At wheel height, look through the railing. Zoom out until the posts disappear. Can you still follow the bend by its top rail?</p>
        <p>The road and its markings share one mesh. The finish fades fine detail as it gets smaller than a pixel. We still need to measure the cost on a phone.</p>
      </div>
    </section>`
  page.querySelector('[data-sbs-stage]')!.append(landscape)
  panel.classList.add('sbs-active')
  signal.addEventListener('abort', () => panel.classList.remove('sbs-active'), { once: true })
  panel.prepend(page)

  const drive = page.querySelector<HTMLAnchorElement>('[data-sbs-drive]')!
  const back = page.querySelector<HTMLAnchorElement>('[data-sbs-return]')!
  const share = page.querySelector<HTMLAnchorElement>('[data-sbs-share]')!
  const caption = page.querySelector<HTMLElement>('[data-sbs-caption]')!
  const buttons = page.querySelectorAll<HTMLButtonElement>('[data-sbs-view]')
  function refresh() {
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.sbsView === view))
    caption.textContent = views[view].caption
    drive.textContent = views[view].drive + ' →'
    drive.href = studyLink(query, 'drive', view)
    back.href = studyLink(query, 'workbench', view)
    share.href = shareStudyURL(query, view, new URL(location.href)).href
  }
  for (const button of buttons) button.addEventListener('click', () => {
    view = button.dataset.sbsView as StudyView
    actions.select(view)
    refresh()
  }, { signal })
  page.querySelector('[data-sbs-reset]')!.addEventListener('click', actions.reset, { signal })
  page.querySelectorAll<HTMLAnchorElement>('.sbs-sources a').forEach(link => {
    link.target = '_blank'
    link.rel = 'noopener'
  })
  mountPlates(page, signal)
  refresh()
  return {
    updateLinks(next: URLSearchParams) {
      query = next
      refresh()
    },
    setScene(label: string, seed: number) {
      page.querySelector('[data-sbs-scene]')!.textContent = `${label} · Seed ${seed}`
    },
  }
}
