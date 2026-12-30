import { describe, expect, it, vi } from 'vitest'
import { prepareSound } from './prepareSound'
import { PortVoice } from '../../audio/portVoice'
import { renderRumble } from './rumble'
import { clearPortSound, PORT_RATE, cueEngine, HOPPER_RATE, portSound } from './portSound'

describe('Rift engine sound', () => {
  it('starts synthesis only once after reveal and cancels it on departure', () => {
    const started = vi.fn(), stopped = vi.fn()
    vi.stubGlobal('Worker', class {
      constructor() { started() }
      terminate() { stopped() }
    })
    try {
      const sound = prepareSound()
      expect(started).not.toHaveBeenCalled()
      sound.revealed()
      sound.revealed()
      expect(started).toHaveBeenCalledTimes(1)
      sound.dispose()
      sound.revealed()
      expect(stopped).toHaveBeenCalledTimes(1)
      expect(started).toHaveBeenCalledTimes(1)
    } finally { vi.unstubAllGlobals() }
  })

  it('keeps each second of the approved 37 m landing and reverses it for departure', () => {
    // RMS dBFS measured in consecutive one-second blocks of the approved PCM16 WAV.
    const reference = [-39.5374, -26.7218, -21.1296, -20.2145, -20.7569, -20.3524, -19.8133, -19.8204, -19.3959, -19.0145,
      -18.6964, -19.2271, -19.113, -21.5458, -24.4781, -30.1229, -43.608, -63.8984, -81.2006, -102.9081]
    const rate = PORT_RATE, data = renderRumble()
    expect(data.length).toBe(rate * 40)
    let error = 0
    for (let s = 0; s < reference.length; s++) {
      let power = 0
      for (let i = rate * s; i < rate * (s + 1); i++) {
        power += (Math.round(32767 * data[i]) / 32768) ** 2
        error = Math.max(error, Math.abs(data[i] - data[data.length - i - 1]))
      }
      expect(10 * Math.log10(power / rate)).toBeCloseTo(reference[s], 2)
    }
    expect(error).toBe(0)
  })

  it('seeks across the seam, damps the distant voice and releases sources when quiet', () => {
    const starts: number[] = [], rates: number[] = [], gains: number[] = [], cutoffs: number[] = []
    let running = 0
    function param(values: number[]) {
      return { value: 0, cancelScheduledValues() {}, setValueAtTime() {}, setTargetAtTime(v: number) { values.push(v) } }
    }
    const node = { connect: (target: AudioNode) => target, disconnect() {} }
    const context = {
      state: 'running', sampleRate: 44100,
      createBuffer: (_channels: number, n: number) => ({ getChannelData: () => new Float32Array(n) }),
      createGain: () => ({ ...node, gain: param(gains) }),
      createStereoPanner: () => ({ ...node, pan: param([]) }),
      createBiquadFilter: () => ({ ...node, frequency: param(cutoffs), Q: param([]) }),
      createBufferSource: () => ({
        ...node, playbackRate: { value: 1 },
        start(_time: number, offset: number) { starts.push(offset); rates.push(this.playbackRate.value); running++ },
        stop() { running-- },
      }),
    }
    const voice = new PortVoice(context as unknown as AudioContext, node as unknown as AudioNode)
    const eye = { x: -1020, y: 0, z: 0 }, q = { x: 0, y: 0, z: 0, w: 1 }
    const p = { x: 991, y: 0, z: 0 }
    const step = (enabled = true) => voice.update(portSound, eye, q, enabled, 10)
    clearPortSound()
    step()
    expect(voice.nodeCount).toBe(0)
    portSound.present = true
    cueEngine(portSound.ship, -5, false, p, eye, 2048)
    expect(portSound.ship.x).toBe(-1057)
    step(false)
    expect(voice.nodeCount).toBe(0)
    step()
    expect(voice.nodeCount).toBe(0)
    portSound.samples = new Float32Array(40 * PORT_RATE)
    step()
    expect(starts).toEqual([12])
    expect(portSound.samples).toBeUndefined()
    eye.x += 686
    cueEngine(portSound.ship, -5, false, p, eye, 2048)
    expect(portSound.ship.offset).toBe(10)
    step()
    expect(gains[1]).toBeLessThan(gains[0])
    expect(cutoffs[1]).toBeLessThan(cutoffs[0])
    expect(gains[1]).toBeGreaterThan(0)
    eye.x += 250
    step()
    expect(running).toBe(0)
    eye.x = -1020
    cueEngine(portSound.ship, 2, true, p, eye, 2048)
    cueEngine(portSound.hopper, 1, true, p, eye, 2048)
    step()
    expect(rates).toEqual([1, 1, HOPPER_RATE])
    expect(starts[1]).toBe(25)
    expect(running).toBe(2)
    step(false)
    expect(running).toBe(0)
    step()
    portSound.hopper.active = false
    step()
    expect(running).toBe(1)
    clearPortSound()
    step()
    expect(voice.nodeCount).toBe(0)
    expect(running).toBe(0)
    voice.dispose()
  })
})
