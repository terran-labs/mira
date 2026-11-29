interface CardFace {
  canvas: HTMLCanvasElement
  wantGpu: boolean
  gpu?: GPUCanvasContext
  device?: GPUDevice
  format?: GPUTextureFormat
  context?: CanvasRenderingContext2D
}

/** Keep the rendered glass inside the same native scroll layer as its label. */
export class ScrollFaces {
  private readonly faces = new Map<HTMLElement, CardFace>()

  draw(source: HTMLCanvasElement, hosts: ReadonlyMap<HTMLElement, HTMLElement>, backend?: {device?: GPUDevice; context?: GPUCanvasContext}) {
    const view = source.getBoundingClientRect()
    if (view.width < 1 || view.height < 1 || source.width < 1 || source.height < 1) {
      this.clear()
      return
    }
    const scaleX = source.width / view.width
    const scaleY = source.height / view.height
    const texture = backend?.context?.getCurrentTexture()
    const device = backend?.device
    const useGpu = Boolean(texture && device)
    let encoder: GPUCommandEncoder | undefined
    const drawn = new Set<HTMLElement>()
    for (const [card, stack] of hosts) {
      const port = stack.getBoundingClientRect()
      const rect = card.getBoundingClientRect()
      // Both shaders draw a contour up to 14 CSS pixels beyond the face.
      // Keep that part of the original material inside the scroll viewport too.
      const reach = 14
      const left = Math.max(0, Math.floor((Math.max(rect.left - reach, port.left) - view.left) * scaleX))
      const top = Math.max(0, Math.floor((Math.max(rect.top - reach, port.top) - view.top) * scaleY))
      const width = Math.min(source.width, Math.ceil((Math.min(rect.right + reach, port.right) - view.left) * scaleX)) - left
      const height = Math.min(source.height, Math.ceil((Math.min(rect.bottom + reach, port.bottom) - view.top) * scaleY)) - top
      if (width < 1 || height < 1) continue
      let face = this.faces.get(card)
      if (face && face.wantGpu !== useGpu) {
        face.gpu?.unconfigure()
        face.canvas.remove()
        this.faces.delete(card)
        face = undefined
      }
      if (!face) {
        const canvas = document.createElement("canvas")
        canvas.className = "rail-liquid-face"
        canvas.setAttribute("aria-hidden", "true")
        face = {canvas, wantGpu: useGpu}
        if (useGpu) {
          face.gpu = (canvas.getContext("webgpu") as GPUCanvasContext | null) ?? undefined
          if (face.gpu) {
            face.gpu.configure({device: device!, format: texture!.format, usage: 0x10 | 0x02, alphaMode: "opaque"})
            face.device = device
            face.format = texture!.format
          }
        }
        if (!face.gpu) face.context = canvas.getContext("2d") ?? undefined
        stack.append(canvas)
        this.faces.set(card, face)
      } else if (useGpu && face.gpu && (face.device !== device || face.format !== texture!.format)) {
        face.gpu.unconfigure()
        face.gpu.configure({device: device!, format: texture!.format, usage: 0x10 | 0x02, alphaMode: "opaque"})
        face.device = device
        face.format = texture!.format
      }
      drawn.add(card)
      if (face.canvas.parentElement !== stack) stack.append(face.canvas)
      const {canvas} = face
      if (canvas.width !== width) canvas.width = width
      if (canvas.height !== height) canvas.height = height
      canvas.style.left = (left / scaleX + view.left - port.left - stack.clientLeft + stack.scrollLeft) + "px"
      canvas.style.top = (top / scaleY + view.top - port.top - stack.clientTop + stack.scrollTop) + "px"
      canvas.style.width = width / scaleX + "px"
      canvas.style.height = height / scaleY + "px"
      if (texture && face.gpu) {
        encoder ??= device!.createCommandEncoder()
        encoder.copyTextureToTexture({texture, origin: [left, top]}, {texture: face.gpu.getCurrentTexture()}, [width, height])
      } else face.context?.drawImage(source, left, top, width, height, 0, 0, width, height)
    }
    if (encoder) device!.queue.submit([encoder.finish()])
    for (const [card, face] of this.faces) {
      if (!drawn.has(card)) {
        face.gpu?.unconfigure()
        face.canvas.remove()
        this.faces.delete(card)
      }
    }
  }

  clear() {
    for (const face of this.faces.values()) {
      face.gpu?.unconfigure()
      face.canvas.remove()
    }
    this.faces.clear()
  }
}
