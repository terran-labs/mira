// Device defaults that keep the audio thread cheap on phones (src/audio/params.ts). Bug it
// catches: 32 kHz reaching a browser that cannot resample voice chat into it, or the panning
// switch not choosing the model it names.
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { defaultSampleRate, hrtf, panningModel } from '../../src/audio/params'

const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 16; SM-F976B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36'
const ANDROID_SAMSUNG = 'Mozilla/5.0 (Linux; Android 16; SM-F976B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/29.0 Chrome/150.0.0.0 Mobile Safari/537.36'
const ANDROID_FIREFOX = 'Mozilla/5.0 (Android 16; Mobile; rv:150.0) Gecko/150.0 Firefox/150.0'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1'
const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'

describe('audio device defaults', () => {
  afterEach(() => params.set(hrtf.def.id, hrtf.def.default))

  it('runs Chromium on Android at 32 kHz and everything else at the device rate', () => {
    expect(defaultSampleRate(ANDROID_CHROME)).toBe(32000)
    expect(defaultSampleRate(ANDROID_SAMSUNG)).toBe(32000)
    expect(defaultSampleRate(ANDROID_FIREFOX)).toBe(0)
    expect(defaultSampleRate(IPHONE)).toBe(0)
    expect(defaultSampleRate(MAC_CHROME)).toBe(0)
    expect(defaultSampleRate('')).toBe(0)
  })

  it('pans with HRTF only while audio.hrtf is on', () => {
    params.set(hrtf.def.id, true)
    expect(panningModel()).toBe('HRTF')
    params.set(hrtf.def.id, false)
    expect(panningModel()).toBe('equalpower')
  })
})
