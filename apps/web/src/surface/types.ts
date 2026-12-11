export interface ClipPayload {
  text: string
  html?: string
  at: number
  source: 'paste' | 'hash' | 'tauri' | 'showcase'
  forceNew?: boolean
}

export interface ClipboardSurface {
  readonly kind: 'web' | 'tauri'
  onClip(cb: (clip: ClipPayload) => void): () => void
  write(text: string): Promise<void>
  dismiss(): void
}
