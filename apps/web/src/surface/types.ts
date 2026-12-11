export interface ImageAttachment {
  dataUrl: string
  base64: string
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp'
  fileName?: string
  width?: number
  height?: number
}

export interface ClipPayload {
  text: string
  html?: string
  image?: ImageAttachment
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
  syncAmbient?(state: NotchAmbientState): void
}
