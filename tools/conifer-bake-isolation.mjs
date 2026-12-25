// Browser regression for #1136. Load the same Alpine grove twice, changing
// just one spray. Install with context.addInitScript(watchBakes) before each
// entry, collect page.evaluate(readBakes) after entry, then call
// checkBakes(before, after, variant). Compare all RGBA bytes, including
// colour in the transparent gutter that reaches the next mip.
import assert from 'node:assert/strict'

export function watchBakes() {
  const maps = window.coniferBakes = new Map()
  if (window.GPUDevice) {
    const create = GPUDevice.prototype.createTexture
    GPUDevice.prototype.createTexture = function (options) {
      const texture = create.apply(this, arguments)
      const name = /^Conifer impostor (colour|normal)$/.exec(options.label)?.[1]
      if (name && texture.mipLevelCount > 1) maps.set(name, { gpu: this, texture, size: texture.width })
      return texture
    }
  }
  if (window.WebGL2RenderingContext) {
    // WebGL has no labels. The sixteen variants occupy four rows of
    // eight-view blocks, with 64 or 80 pixels to a view.
    const allocate = WebGL2RenderingContext.prototype.texStorage2D
    WebGL2RenderingContext.prototype.texStorage2D = function (target, levels, format, w, h) {
      const result = allocate.apply(this, arguments)
      if (target === this.TEXTURE_2D && levels > 1 && w === h && [64, 80].includes(w / 32)
          && [this.SRGB8_ALPHA8, this.RGBA8].includes(format)) {
        maps.set(format === this.SRGB8_ALPHA8 ? 'colour' : 'normal',
          { gl: this, texture: this.getParameter(this.TEXTURE_BINDING_2D), size: w })
      }
      return result
    }
  }
}

export async function readBakes() {
  const result = {}
  for (const [name, { gpu, gl, texture, size }] of window.coniferBakes) {
    let pixels
    if (gpu) {
      const buffer = gpu.createBuffer({ size: size * size * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
      try {
        const encoder = gpu.createCommandEncoder()
        encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: size * 4 }, [size, size, 1])
        gpu.queue.submit([encoder.finish()])
        await buffer.mapAsync(GPUMapMode.READ)
        pixels = new Uint8Array(buffer.getMappedRange()).slice()
      } finally { buffer.destroy() }
    } else {
      const previous = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), fb = gl.createFramebuffer()
      try {
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb)
        gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
        if (gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error('Incomplete bake')
        pixels = new Uint8Array(size * size * 4)
        gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
      } finally {
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previous)
        gl.deleteFramebuffer(fb)
      }
    }
    const side = size / 4, blocks = []
    for (let i = 0; i < 16; i++) {
      const block = new Uint8Array(side * side * 4)
      for (let y = 0; y < side; y++) {
        const row = Math.floor(i / 4) * side + y
        const start = 4 * ((gpu ? size - 1 - row : row) * size + i % 4 * side)
        block.set(pixels.subarray(start, start + side * 4), y * side * 4)
      }
      let filled = 0
      for (let k = 3; k < block.length; k += 4) if (block[k] >= 128) filled++
      const hash = await crypto.subtle.digest('SHA-256', block)
      blocks.push({ filled, sha: Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('') })
    }
    result[name] = { w: size, h: size, blocks }
  }
  return result
}

export function checkBakes(before, after, variant) {
  for (const name of ['colour', 'normal']) {
    const a = before[name], b = after[name]
    assert.equal(a.w, b.w)
    for (const map of [a, b]) {
      assert.equal(map.blocks.length, 16)
      assert.ok(map.blocks.every(block => block.filled > 0 && block.sha), 'Missing ' + name + ' pixels')
    }
    const changed = b.blocks.flatMap((block, i) => block.sha === a.blocks[i].sha ? [] : [i])
    assert.deepEqual(changed.filter(i => i !== variant), [], name + ' leaked into another tree')
    if (name === 'colour') assert.ok(changed.includes(variant), 'No change in the painted tree')
  }
}
