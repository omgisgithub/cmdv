import type { ClipboardSurface, ImageAttachment, NotchAmbientState } from './types'

function readHashClip(): string | null {
  if (typeof window === 'undefined') return null
  const hash = window.location.hash
  if (!hash.startsWith('#clip=')) return null
  try {
    const decoded = decodeURIComponent(hash.slice('#clip='.length)).trim()
    window.history.replaceState(null, '', window.location.pathname + window.location.search)
    return decoded || null
  } catch {
    return null
  }
}

/**
 * Downscales large screenshots/photos client-side to max 1280px JPEG/PNG so Haiku Vision responds fast (~1s).
 */
export async function fileToImageAttachment(file: File | Blob, fileName?: string): Promise<ImageAttachment | null> {
  const mime = file.type || 'image/png'
  if (!/^image\/(png|jpeg|jpg|webp)$/i.test(mime)) return null

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('Failed reading image'))
    reader.readAsDataURL(file)
  })

  // In jsdom / environments without full canvas decoding, return raw base64 directly
  if (typeof Image === 'undefined' || typeof document === 'undefined') {
    const comma = rawDataUrl.indexOf(',')
    const base64 = comma >= 0 ? rawDataUrl.slice(comma + 1) : rawDataUrl
    const mediaType = mime === 'image/webp' ? 'image/webp' : mime === 'image/jpeg' || mime === 'image/jpg' ? 'image/jpeg' : 'image/png'
    return { dataUrl: rawDataUrl, base64, mediaType, fileName }
  }

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('Image decode failed'))
      el.src = rawDataUrl
    })
    const maxDim = 1280
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1))
    const w = Math.max(1, Math.round((img.naturalWidth || 800) * scale))
    const h = Math.max(1, Math.round((img.naturalHeight || 600) * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('No 2d context')
    ctx.drawImage(img, 0, 0, w, h)
    const outMime: 'image/jpeg' | 'image/png' = mime === 'image/png' && w * h < 450_000 ? 'image/png' : 'image/jpeg'
    const compressed = canvas.toDataURL(outMime, 0.84)
    const base64 = compressed.slice(compressed.indexOf(',') + 1)
    return { dataUrl: compressed, base64, mediaType: outMime, fileName, width: w, height: h }
  } catch {
    const comma = rawDataUrl.indexOf(',')
    const base64 = comma >= 0 ? rawDataUrl.slice(comma + 1) : rawDataUrl
    const mediaType = mime === 'image/webp' ? 'image/webp' : mime === 'image/jpeg' || mime === 'image/jpg' ? 'image/jpeg' : 'image/png'
    return { dataUrl: rawDataUrl, base64, mediaType, fileName }
  }
}

type WebKitBridge = {
  messageHandlers?: {
    cmdv?: { postMessage: (msg: Record<string, unknown>) => void }
  }
}

function getNotchBridge(): WebKitBridge['messageHandlers'] | null {
  if (typeof window === 'undefined') return null
  const wk = (window as unknown as { webkit?: WebKitBridge }).webkit
  return wk?.messageHandlers?.cmdv ? wk.messageHandlers : null
}

function createWebAndNotchSurface(): ClipboardSurface {
  const isNotch =
    typeof window !== 'undefined' &&
    (Boolean(getNotchBridge()) || new URLSearchParams(window.location.search).get('surface') === 'notch')

  return {
    kind: isNotch ? 'notch' : 'web',
    onClip(cb) {
      const onPaste = (e: ClipboardEvent) => {
        const target = e.target as HTMLElement | null
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
          return
        }
        const dt = e.clipboardData
        if (!dt) return

        // Check for pasted image screenshot first
        const imgItem = Array.from(dt.items ?? []).find((it) => it.kind === 'file' && it.type.startsWith('image/'))
        if (imgItem) {
          const file = imgItem.getAsFile()
          if (file) {
            e.preventDefault()
            void fileToImageAttachment(file, file.name || 'screenshot.png').then((image) => {
              if (image) {
                cb({ text: `[Image: ${image.fileName ?? 'screenshot.png'}]`, image, at: Date.now(), source: 'paste', forceNew: true })
              }
            })
            return
          }
        }

        const text = dt.getData('text/plain')
        const html = dt.getData('text/html') || undefined
        if (!text.trim()) return
        e.preventDefault()
        cb({ text, html, at: Date.now(), source: 'paste' })
      }

      const onDragOver = (e: DragEvent) => {
        if (e.dataTransfer?.types?.includes('Files') || e.dataTransfer?.types?.includes('text/plain')) {
          e.preventDefault()
        }
      }

      const onDrop = (e: DragEvent) => {
        const dt = e.dataTransfer
        if (!dt) return
        const files = Array.from(dt.files ?? [])
        const imgFile = files.find((f) => f.type.startsWith('image/'))
        if (imgFile) {
          e.preventDefault()
          void fileToImageAttachment(imgFile, imgFile.name).then((image) => {
            if (image) {
              cb({ text: `[Image: ${imgFile.name}]`, image, at: Date.now(), source: 'drop', forceNew: true })
            }
          })
          return
        }
        const textFile = files.find((f) => /\.(txt|md|csv|tsv|json|log)$/i.test(f.name) || f.type.startsWith('text/'))
        if (textFile) {
          e.preventDefault()
          void textFile.text().then((text) => {
            if (text.trim()) cb({ text, at: Date.now(), source: 'drop', forceNew: true })
          })
          return
        }
        const droppedText = dt.getData('text/plain')
        if (droppedText?.trim()) {
          e.preventDefault()
          cb({ text: droppedText, html: dt.getData('text/html') || undefined, at: Date.now(), source: 'drop' })
        }
      }

      const onHash = () => {
        const text = readHashClip()
        if (text) cb({ text, at: Date.now(), source: 'hash', forceNew: true })
      }

      // Expose clean native macOS Notch injection hooks
      const win = window as unknown as {
        __cmdvInjectClip?: (payload: { text?: string; html?: string; imageDataUrl?: string; mediaType?: string; fileName?: string; forceNew?: boolean }) => void
      }
      win.__cmdvInjectClip = (p) => {
        if (p.imageDataUrl) {
          const comma = p.imageDataUrl.indexOf(',')
          const base64 = comma >= 0 ? p.imageDataUrl.slice(comma + 1) : p.imageDataUrl
          const mt = (p.mediaType === 'image/png' || p.mediaType === 'image/webp' ? p.mediaType : 'image/jpeg') as ImageAttachment['mediaType']
          cb({
            text: `[Image: ${p.fileName ?? 'drop.jpg'}]`,
            image: { dataUrl: p.imageDataUrl, base64, mediaType: mt, fileName: p.fileName },
            at: Date.now(),
            source: 'notch',
            forceNew: p.forceNew ?? true,
          })
        } else if (p.text?.trim()) {
          cb({ text: p.text, html: p.html, at: Date.now(), source: 'notch', forceNew: p.forceNew })
        }
      }

      document.addEventListener('paste', onPaste)
      window.addEventListener('dragover', onDragOver)
      window.addEventListener('drop', onDrop)
      window.addEventListener('hashchange', onHash)

      const initial = readHashClip()
      if (initial) {
        queueMicrotask(() => cb({ text: initial, at: Date.now(), source: 'hash', forceNew: true }))
      }

      return () => {
        document.removeEventListener('paste', onPaste)
        window.removeEventListener('dragover', onDragOver)
        window.removeEventListener('drop', onDrop)
        window.removeEventListener('hashchange', onHash)
        delete win.__cmdvInjectClip
      }
    },
    async write(text: string) {
      const bridge = getNotchBridge()
      if (bridge?.cmdv) {
        bridge.cmdv.postMessage({ type: 'copy', text })
        return
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
      }
    },
    dismiss() {
      getNotchBridge()?.cmdv?.postMessage({ type: 'dismiss' })
    },
    syncAmbient(state: NotchAmbientState) {
      getNotchBridge()?.cmdv?.postMessage({ type: 'ambient', ...state })
    },
  }
}

export const surface: ClipboardSurface = createWebAndNotchSurface()
