export function mountCalculator(host: HTMLElement, signal: AbortSignal) {
  host.classList.add('alpine-instrument')
  host.innerHTML = `
    <h4>Transfer cost calculator</h4>
    <div class="alpine-controls">
      <label>Example <select class="alpine-payload">
        <option value="">Custom</option>
        <option value="542260">Sierra Water small foliage atlas</option>
        <option value="1744478">Sierra Water full foliage atlas</option>
      </select></label>
      <label>Payload (KiB) <input name="size" type="number" min="0" max="1048576" step="any" value="256" required></label>
      <label>Effective Mbps <input name="rate" type="number" min="0.01" max="10000" step="any" value="8" required></label>
      <label>Request latency (ms) <input name="latency" type="number" min="0" max="60000" step="any" value="100" required></label>
      <label class="alpine-check"><input type="checkbox"> Local cache hit</label>
    </div>
    <output class="alpine-estimate" aria-label="Estimated download cost"></output>
    <p>One request plus payload transfer, with 1,024 bytes per KiB and 1,000,000 bits per megabit. A fresh local cache hit uses no network. The estimate excludes connection setup, decode and rendering. Example atlases are size references only.</p>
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

const alertRadius = 25
const clearRadius = 40
const exitGrace = 3
const heartbeatGrace = 2
const returnDelay = 4

type Player = {
  id: 'A' | 'B'
  distance: HTMLInputElement
  distanceLabel: HTMLOutputElement
  connection: HTMLSelectElement
  marker: Element
  lastHeartbeat: number
}

export function mountWildlife(host: HTMLElement, signal: AbortSignal) {
  host.classList.add('alpine-instrument', 'alpine-wildlife')
  host.innerHTML = `
    <h4>Who owns the encounter?</h4>
    <p>This illustrative model uses a 25 m entry radius and a 40 m exit radius. The target stays selected through three seconds outside the exit ring. Pause stops a player’s heartbeat. Drop removes the player immediately. Advance the model clock to see the timeout and return.</p>
    <div class="alpine-controls">
      <label>Simulation authority <select class="alpine-authority">
        <option value="room">Room-owned</option>
        <option value="lease">Proximity lease</option>
      </select></label>
    </div>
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
      <text x="200" y="202" class="alpine-map-label">Entry ring · 25 m  Exit ring · 40 m</text>
    </svg>
    <div class="alpine-players">
      <fieldset>
        <legend>Player A</legend>
        <label>Distance <output>18 m</output><input type="range" min="0" max="70" value="18"></label>
        <label>Connection <select><option value="active">Active</option><option value="paused">Paused</option><option value="dropped">Dropped</option></select></label>
      </fieldset>
      <fieldset>
        <legend>Player B</legend>
        <label>Distance <output>22 m</output><input type="range" min="0" max="70" value="22"></label>
        <label>Connection <select><option value="active">Active</option><option value="paused">Paused</option><option value="dropped">Dropped</option></select></label>
      </fieldset>
    </div>
    <p>In room mode, a new target leaves authority with the room. In lease mode, a handoff grants a new epoch. Updates from an older epoch are stale.</p>
    <dl class="alpine-encounter" aria-label="Current encounter">
      <div><dt>Authority</dt><dd data-owner></dd></div>
      <div><dt>Target</dt><dd data-target></dd></div>
      <div><dt>Epoch</dt><dd data-epoch></dd></div>
    </dl>
    <p class="alpine-model-state" role="status"></p>
    <div class="alpine-controls">
      <button type="button" class="alpine-step">Advance 1 second</button>
      <button type="button" class="alpine-reset">Reset model</button>
    </div>
  `
  const playerGroups = host.querySelectorAll('fieldset')
  const players: Player[] = (['A', 'B'] as const).map((id, index) => ({
    id,
    distance: playerGroups[index].querySelector('input')!,
    distanceLabel: playerGroups[index].querySelector('output')!,
    connection: playerGroups[index].querySelector('select')!,
    marker: host.querySelector('.alpine-player-' + id.toLowerCase())!,
    lastHeartbeat: 0,
  }))
  const authorityMode = host.querySelector<HTMLSelectElement>('.alpine-authority')!
  const animal = host.querySelector('.alpine-animal')!
  const state = host.querySelector<HTMLElement>('.alpine-model-state')!
  const ownerLabel = host.querySelector<HTMLElement>('[data-owner]')!
  const targetLabel = host.querySelector<HTMLElement>('[data-target]')!
  const epochLabel = host.querySelector<HTMLElement>('[data-epoch]')!
  let target: Player | undefined
  let owner = ''
  let epoch = 0
  let clock = 0
  let outsideSince: number | undefined
  let returningSince: number | undefined

  function update(advance = 0) {
    clock += advance
    for (const [index, player] of players.entries()) {
      const distance = player.distance.valueAsNumber
      const active = player.connection.value === 'active'
      if (active) player.lastHeartbeat = clock
      player.distance.disabled = !active
      player.distanceLabel.value = distance + ' m'
      player.marker.toggleAttribute('data-offline', !active)
      const x = 200 + distance * (index === 0 ? -2 : 2)
      player.marker.setAttribute('transform', 'translate(' + x + (index === 0 ? ' -13)' : ' 13)'))
    }
    const healthy = (player: Player) => player.connection.value !== 'dropped'
      && clock - player.lastHeartbeat < heartbeatGrace
    if (target) {
      if (target.distance.valueAsNumber > clearRadius) outsideSince ??= clock
      else outsideSince = undefined
      if (!healthy(target) || (outsideSince !== undefined && clock - outsideSince >= exitGrace)) {
        target = undefined
        outsideSince = undefined
        returningSince = clock
      }
    }
    if (!target) {
      target = players
        .filter(player => healthy(player) && player.distance.valueAsNumber <= alertRadius)
        .sort((a, b) => a.distance.valueAsNumber - b.distance.valueAsNumber || a.id.localeCompare(b.id))[0]
    }
    if (target) returningSince = undefined
    if (returningSince !== undefined && clock - returningSince >= returnDelay) returningSince = undefined

    const nextOwner = target && authorityMode.value === 'lease' ? 'Player ' + target.id : 'Room'
    if (target || returningSince !== undefined) {
      if (owner !== nextOwner) epoch++
      owner = nextOwner
    } else {
      owner = ''
    }

    ownerLabel.textContent = owner || 'Scheduled route'
    targetLabel.textContent = target ? 'Player ' + target.id : 'None'
    epochLabel.textContent = String(epoch)
    const returnProgress = returningSince === undefined ? 0 : 1 - (clock - returningSince) / returnDelay
    const offset = target ? 78 : 14 + returnProgress * 64
    animal.setAttribute('transform', 'translate(0 ' + -offset + ')')
    let phase = 'On the scheduled route.'
    if (target) {
      phase = 'Tracking player ' + target.id + '.'
      if (target.connection.value === 'paused') phase = 'Holding player ' + target.id + ' through heartbeat grace.'
      else if (outsideSince !== undefined) phase = 'Holding player ' + target.id + ' through exit grace.'
    } else if (returningSince !== undefined) {
      phase = 'Room returning to route in ' + (returnDelay - (clock - returningSince)) + ' s.'
    }
    const reading = phase + ' ' + (owner ? owner + ' owns epoch ' + epoch + '. ' : '') + 'Model time ' + clock + ' s.'
    if (state.textContent !== reading) state.textContent = reading
  }

  host.addEventListener('input', () => update(), { signal })
  host.addEventListener('change', event => {
    if (event.target instanceof HTMLSelectElement) update()
  }, { signal })
  host.querySelector('.alpine-step')!.addEventListener('click', () => update(1), { signal })
  host.querySelector('.alpine-reset')!.addEventListener('click', () => {
    for (const player of players) {
      player.distance.value = player.distance.defaultValue
      player.connection.value = 'active'
      player.lastHeartbeat = 0
    }
    authorityMode.value = 'room'
    target = undefined
    owner = ''
    epoch = 0
    clock = 0
    outsideSince = undefined
    returningSince = undefined
    update()
  }, { signal })
  update()
}
