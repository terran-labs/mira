(function (origin, handshake) {
  if (window !== window.top || location.origin !== origin) return false
  function connect(event) {
    if (event.data !== handshake || event.ports.length !== 1 || event.source !== null) return
    window.removeEventListener('message', connect)
    const port = event.ports[0], pending = new Map()
    let sequence = 0
    function request(method, args) {
      const id = ++sequence
      return new Promise(resolve => {
        pending.set(id, resolve)
        try { port.postMessage(method + '\n' + JSON.stringify([id, ...args])) }
        catch { pending.delete(id); resolve(false) }
      })
    }
    port.onmessage = event => {
      const [id, ok] = JSON.parse(event.data)
      pending.get(id)?.(ok === true)
      pending.delete(id)
    }
    const capture = {
      openExternal: url => request('openExternal', [url]),
      saveImage: (png, name) => png.length <= 36_000_000 ? request('saveImage', [png, name]) : Promise.resolve(false),
      copyImage: png => png.length <= 36_000_000 ? request('copyImage', [png]) : Promise.resolve(false),
    }
    window.MiraNativeCapture = capture
    // Older web builds still look on the injected telemetry object.
    try { Object.assign(window.MiraNative, capture) } catch { /* Capture uses the port object above. */ }
    window.dispatchEvent(new Event('mira-native-images-ready'))
    window.addEventListener('pagehide', () => {
      port.close()
      for (const resolve of pending.values()) resolve(false)
      pending.clear()
    }, { once: true })
  }
  window.addEventListener('message', connect)
  return true
})
