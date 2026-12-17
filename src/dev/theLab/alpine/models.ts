export function mountCalculator(host: HTMLElement, signal: AbortSignal) {
  host.classList.add('alpine-instrument')
  host.innerHTML = `
    <h4>Transfer cost calculator</h4>
    <div class="alpine-controls">
      <label>Example <select class="alpine-payload">
        <option value="">Custom</option>
        <option value="542260">Sierra Water small still</option>
        <option value="1744478">Sierra Water full still</option>
      </select></label>
      <label>Payload (KiB) <input name="size" type="number" min="0" max="1048576" step="any" value="256" required></label>
      <label>Effective Mbps <input name="rate" type="number" min="0.01" max="10000" step="any" value="8" required></label>
      <label>Request latency (ms) <input name="latency" type="number" min="0" max="60000" step="any" value="100" required></label>
      <label class="alpine-check"><input type="checkbox"> Local cache hit</label>
    </div>
    <output class="alpine-estimate" aria-label="Estimated download cost"></output>
    <p>One request plus payload transfer, with 1,024 bytes per KiB and 1,000,000 bits per megabit. A fresh local cache hit uses no network. The estimate excludes connection setup, decode and rendering. Example stills are size references only.</p>
  `
  const preset = host.querySelector<HTMLSelectElement>('select')!
  const size = host.querySelector<HTMLInputElement>('[name="size"]')!
  const rate = host.querySelector<HTMLInputElement>('[name="rate"]')!
  const latency = host.querySelector<HTMLInputElement>('[name="latency"]')!
  const cache = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  const output = host.querySelector<HTMLOutputElement>('output')!
  const decimal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })

  function calculate() {
    if (![size, rate, latency].every(input => input.validity.valid)) {
      output.value = 'Enter a valid payload, rate and latency.'
      return
    }
    const bytes = Math.round(size.valueAsNumber * 1024)
    const transferred = cache.checked ? 0 : bytes
    const ms = cache.checked ? 0 : latency.valueAsNumber + (bytes * 8) / (rate.valueAsNumber * 1000)
    const time = ms < 1000 ? decimal.format(ms) + ' ms' : decimal.format(ms / 1000) + ' s'
    output.value = time + ' · ' + decimal.format(transferred / 1024) + ' KiB transferred'
  }

  preset.addEventListener('change', () => {
    if (preset.value) size.value = String(Number(preset.value) / 1024)
    calculate()
  }, { signal })
  host.addEventListener('input', event => {
    if (event.target === size) preset.value = ''
    calculate()
  }, { signal })
  calculate()
}

const alertRadius = 24
const clearRadius = 36
const returnDelay = 4

export function mountWildlife(host: HTMLElement, signal: AbortSignal) {
  host.classList.add('alpine-instrument', 'alpine-wildlife')
  host.innerHTML = `
    <h4>Proximity and return model</h4>
    <p>Illustrative two-player model. One player within 24 m can start an encounter. Both must stay at least 36 m away for four model seconds before the animal returns. Positions are distances from its home.</p>
    <svg viewBox="0 0 400 214" aria-hidden="true" class="alpine-map">
      <path d="M18 165 Q98 107 200 118 T382 74 M18 178 Q116 128 200 135 T382 99 M18 191 Q122 149 200 152 T382 120" class="alpine-contours"/>
      <circle cx="200" cy="101" r="${clearRadius * 2}" class="alpine-clear"/>
      <circle cx="200" cy="101" r="${alertRadius * 2}" class="alpine-alert"/>
      <path d="M52 101H348" class="alpine-trail"/>
      <path d="M200 96l5 5-5 5-5-5z" class="alpine-home"/>
      <g class="alpine-player-a"><circle cy="101" r="10"/><text y="105">A</text></g>
      <g class="alpine-player-b"><circle cy="101" r="10"/><text y="105">B</text></g>
      <g class="alpine-animal">
        <path d="M191 100q3-6 10-6l4-5 4 1 2 5-5 2-2 5v6h-2l-1-5h-5l-2 5h-2z"/>
      </g>
      <text x="200" y="202" class="alpine-map-label">Alert ring · 24 m  Clear ring · 36 m</text>
    </svg>
    <div class="alpine-players">
      <label>Player A <output>60 m</output><input type="range" min="0" max="70" value="60"></label>
      <label>Player B <output>60 m</output><input type="range" min="0" max="70" value="60"></label>
    </div>
    <p class="alpine-model-state" role="status"></p>
    <div class="alpine-controls">
      <button type="button" class="alpine-step">Advance 1 second</button>
      <button type="button" class="alpine-reset">Reset model</button>
    </div>
  `
  const [playerA, playerB] = host.querySelectorAll<HTMLInputElement>('input')
  const [distanceA, distanceB] = host.querySelectorAll<HTMLOutputElement>('output')
  const markerA = host.querySelector('.alpine-player-a')!
  const markerB = host.querySelector('.alpine-player-b')!
  const animal = host.querySelector('.alpine-animal')!
  const state = host.querySelector<HTMLElement>('.alpine-model-state')!
  let away = false
  let clearSeconds = 0
  let clock = 0

  function update(advance = 0) {
    const a = playerA.valueAsNumber
    const b = playerB.valueAsNumber
    const clear = Math.min(a, b) >= clearRadius
    clock += advance
    if (Math.min(a, b) <= alertRadius) away = true
    clearSeconds = away && clear ? clearSeconds + advance : 0
    const returned = clearSeconds >= returnDelay
    if (returned) {
      away = false
      clearSeconds = 0
    }
    distanceA.value = a + ' m'
    distanceB.value = b + ' m'
    markerA.setAttribute('transform', 'translate(' + (200 - a * 2) + ' -13)')
    markerB.setAttribute('transform', 'translate(' + (200 + b * 2) + ' 13)')
    animal.setAttribute('transform', away ? 'translate(0 -78)' : 'translate(0 -14)')
    let label = returned ? 'Returned home.' : 'At home.'
    if (away) label = clear ? 'Returning in ' + (returnDelay - clearSeconds) + ' s.' : 'In cover. Waiting for both players to clear.'
    const reading = label + ' Model time ' + clock + ' s.'
    if (state.textContent !== reading) state.textContent = reading
  }

  host.addEventListener('input', () => update(), { signal })
  host.querySelector('.alpine-step')!.addEventListener('click', () => update(1), { signal })
  host.querySelector('.alpine-reset')!.addEventListener('click', () => {
    playerA.value = playerA.defaultValue
    playerB.value = playerB.defaultValue
    away = false
    clearSeconds = 0
    clock = 0
    update()
  }, { signal })
  update()
}
