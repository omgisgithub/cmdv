export interface ImageAttachment {
  dataUrl: string
  base64: string
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp'
  fileName?: string
  width?: number
  height?: number
}

/** A file that was pasted or dropped and that ⌘V cannot read: it is named back, not ignored. */
export interface UnreadFile {
  name: string
  type: string
  size: number
}

export interface ClipPayload {
  text: string
  html?: string
  image?: ImageAttachment
  /** Set, with an empty text, when the clipboard held a file that is neither text nor a picture. */
  file?: UnreadFile
  at: number
  source: 'paste' | 'drop' | 'hash' | 'notch' | 'voice' | 'showcase'
  forceNew?: boolean
}

export interface NotchAmbientState {
  mode: 'idle' | 'focus' | 'merge'
  label: string
  sublabel?: string
}

export interface ClipboardSurface {
  readonly kind: 'web' | 'notch' | 'tauri'
  onClip(cb: (clip: ClipPayload) => void): () => void
  write(text: string): Promise<void>
  dismiss(): void
  /** Opens a link outside the app: in the browser on the web, in the default browser from the notch. */
  openUrl(url: string): void
  /** Hands a file made in the page to the person: a download in a browser, opened by the app in the notch. */
  saveFile(name: string, text: string, type: string): void
  syncAmbient?(state: NotchAmbientState): void
}
