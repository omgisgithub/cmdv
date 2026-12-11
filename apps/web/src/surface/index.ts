import type { ClipboardSurface } from './types'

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

function createWebSurface(): ClipboardSurface {
  return {
    kind: 'web',
    onClip(cb) {
      const onPaste = (e: ClipboardEvent) => {
        // Ignore pastes into regular editable inputs if any exist
        const target = e.target as HTMLElement | null
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
          return
        }
        const dt = e.clipboardData
        if (!dt) return
        const text = dt.getData('text/plain')
        const html = dt.getData('text/html') || undefined
        if (!text.trim()) return
        e.preventDefault()
        cb({ text, html, at: Date.now(), source: 'paste' })
      }

      const onHash = () => {
        const text = readHashClip()
        if (text) cb({ text, at: Date.now(), source: 'hash', forceNew: true })
      }

      document.addEventListener('paste', onPaste)
      window.addEventListener('hashchange', onHash)
      // Check initial #clip= bridge on mount
      const initial = readHashClip()
      if (initial) {
        queueMicrotask(() => cb({ text: initial, at: Date.now(), source: 'hash', forceNew: true }))
      }

      return () => {
        document.removeEventListener('paste', onPaste)
        window.removeEventListener('hashchange', onHash)
      }
    },
    async write(text: string) {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
      }
    },
    dismiss() {
      // no-op on web
    },
  }
}

function createTauriSurface(): ClipboardSurface {
  const web = createWebSurface()
  return {
    kind: 'tauri',
    onClip(cb) {
      const offWeb = web.onClip(cb)
      let unlisten: (() => void) | null = null
      const tauriEvent = (window as unknown as {
        __TAURI__?: { event?: { listen: (ev: string, fn: (e: { payload: string }) => void) => Promise<() => void> } }
      }).__TAURI__?.event
      if (tauriEvent) {
        void tauriEvent.listen('clip', (e) => {
          if (typeof e.payload === 'string' && e.payload.trim()) {
            cb({ text: e.payload, at: Date.now(), source: 'tauri' })
          }
        }).then((fn) => {
          unlisten = fn
        })
      }
      return () => {
        offWeb()
        unlisten?.()
      }
    },
    write: web.write,
    dismiss() {
      const tauriWin = (window as unknown as {
        __TAURI__?: { window?: { getCurrentWindow: () => { hide: () => Promise<void> } } }
      }).__TAURI__?.window
      void tauriWin?.getCurrentWindow()?.hide?.()
    },
  }
}

export const surface: ClipboardSurface =
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
    ? createTauriSurface()
    : createWebSurface()
