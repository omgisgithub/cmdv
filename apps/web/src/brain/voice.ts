/**
 * Lightweight browser Web Speech API helper ($0, zero external API keys) for
 * hold-to-speak Edit Mode tweaks inside an already-open bench.
 */

interface SpeechRecognitionAlternativeLike {
  transcript: string
}
interface SpeechRecognitionResultLike {
  isFinal: boolean
  0?: SpeechRecognitionAlternativeLike
}
interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>
}
interface SpeechRecognitionLike {
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: ((e: SpeechRecognitionEventLike) => void) | null
  onerror: ((e: { error?: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}

type SpeechCtor = new () => SpeechRecognitionLike

function getSpeechCtor(): SpeechCtor | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

export function isVoiceSupported(): boolean {
  return Boolean(getSpeechCtor())
}

export interface VoiceSession {
  stop: () => void
}

export function startVoiceCapture(opts: {
  onInterim: (text: string) => void
  onFinal: (text: string) => void
  onEnd: () => void
}): VoiceSession | null {
  const Ctor = getSpeechCtor()
  if (!Ctor) return null
  const rec = new Ctor()
  rec.continuous = false
  rec.interimResults = true
  rec.lang = navigator.language || 'en-US'

  let latest = ''
  let emitted = false

  rec.onresult = (event) => {
    let combined = ''
    let hasFinal = false
    for (let i = 0; i < event.results.length; i += 1) {
      const r = event.results[i]
      combined += r?.[0]?.transcript ?? ''
      if (r?.isFinal) hasFinal = true
    }
    latest = combined.trim()
    if (latest) opts.onInterim(latest)
    if (hasFinal && latest && !emitted) {
      emitted = true
      opts.onFinal(latest)
    }
  }

  rec.onerror = () => {
    opts.onEnd()
  }

  rec.onend = () => {
    if (latest && !emitted) {
      emitted = true
      opts.onFinal(latest)
    }
    opts.onEnd()
  }

  try {
    rec.start()
  } catch {
    opts.onEnd()
    return null
  }

  return {
    stop: () => {
      try {
        rec.stop()
      } catch {
        // ignore
      }
    },
  }
}
