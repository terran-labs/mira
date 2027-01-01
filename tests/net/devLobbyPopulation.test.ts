import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DevLobbyPopulation } from '../../server/devLobbyPopulation'

const live = (today: number) => Response.json({ population: { online: 42, today } })

describe('development Players Today mirror', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 })
    vi.stubEnv('MIRA_DEV_MIRROR_PRESENCE', undefined)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('warms in the background, shares a GET and refreshes after a minute without changing online', async () => {
    const read = vi.fn<typeof fetch>().mockResolvedValueOnce(live(9)).mockResolvedValueOnce(live(1))
    const population = new DevLobbyPopulation(90_000, read)
    population.report('room', ['a', 'b'], 0)
    expect(population.snapshot(0)).toEqual({ online: 2, today: 2 })
    expect(read).toHaveBeenCalledWith('https://mira.cc/presence', {
      method: 'GET', credentials: 'omit', signal: expect.any(AbortSignal),
    })
    await vi.advanceTimersByTimeAsync(59_999)
    expect(population.snapshot(Date.now())).toEqual({ online: 2, today: 9 })
    expect(read).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(population.snapshot(Date.now()).today).toBe(9)
    population.snapshot(Date.now())
    expect(read).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(0)
    expect(population.snapshot(Date.now())).toEqual({ online: 2, today: 2 })
  })

  it('does not show an old day after the preview has been idle', async () => {
    const read = vi.fn<typeof fetch>().mockResolvedValueOnce(live(9)).mockResolvedValueOnce(live(4))
    const population = new DevLobbyPopulation(90_000, read)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(read).toHaveBeenCalledTimes(1)
    expect(population.snapshot(Date.now()).today).toBe(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(population.snapshot(Date.now()).today).toBe(4)
  })

  it.each([
    ['network failure', async () => { throw new Error('offline') }],
    ['HTTP error', async () => Response.json({ population: { today: 99 } }, { status: 503 })],
    ['invalid JSON', async () => new Response('{')],
    ['invalid count', async () => live(3.5)],
    ['missing count', async () => Response.json({ population: { online: 42 } })],
  ] as const)('drops the cached count on %s and backs off', async (_, failure) => {
    const read = vi.fn<typeof fetch>().mockResolvedValueOnce(live(9)).mockImplementationOnce(failure)
    const population = new DevLobbyPopulation(90_000, read)
    population.report('room', ['a'], 0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(population.snapshot(Date.now()).today).toBe(9)
    await vi.advanceTimersByTimeAsync(0)
    expect(population.snapshot(Date.now())).toEqual({ online: 1, today: 1 })
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('aborts a slow read, serves local snapshots throughout and can retry', async () => {
    const read = vi.fn<typeof fetch>().mockImplementationOnce((_, init) => new Promise((_, reject) => {
      init!.signal!.addEventListener('abort', () => reject(new Error('aborted')))
    })).mockResolvedValueOnce(live(9))
    const population = new DevLobbyPopulation(90_000, read)
    expect(population.snapshot(0)).toEqual({ online: 0, today: 0 })
    await vi.advanceTimersByTimeAsync(3_000)
    expect(read.mock.calls[0][1]?.signal?.aborted).toBe(true)
    expect(population.snapshot(Date.now())).toEqual({ online: 0, today: 0 })
    await vi.advanceTimersByTimeAsync(57_000)
    population.snapshot(Date.now())
    await vi.advanceTimersByTimeAsync(0)
    expect(population.snapshot(Date.now()).today).toBe(9)
  })

  it.each(['VITEST', 'NODE_ENV', 'NEXUS_PORT'])('never contacts production under %s', key => {
    vi.stubEnv('VITEST', undefined)
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('NEXUS_PORT', undefined)
    vi.stubEnv(key, key === 'NODE_ENV' ? 'test' : '1')
    const read = vi.fn()
    vi.stubGlobal('fetch', read)
    new DevLobbyPopulation(90_000).snapshot(0)
    expect(read).not.toHaveBeenCalled()
  })

  it('honors the explicit opt-out even with an injected fetcher', () => {
    vi.stubEnv('MIRA_DEV_MIRROR_PRESENCE', '0')
    const read = vi.fn<typeof fetch>()
    const population = new DevLobbyPopulation(90_000, read)
    population.report('room', ['a'], 0)
    expect(population.snapshot(0)).toEqual({ online: 1, today: 1 })
    expect(read).not.toHaveBeenCalled()
  })
})
