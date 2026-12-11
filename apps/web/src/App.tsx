import { useCallback, useEffect, useRef, useState } from 'react'
import { prewarmApi } from '@/brain/api'
import { SHOWCASES, type ExtraExample, type ShowcaseSpec } from '@/brain/showcases'
import { isVoiceSupported, startVoiceCapture, type VoiceSession } from '@/brain/voice'
import type { BenchRecord } from '@/core/types'
import { useCmdvStore } from '@/store/useCmdvStore'
import { surface } from '@/surface'
import { BenchScreen } from '@/ui/BenchScreen'
import { EmptyScreen } from '@/ui/EmptyScreen'
import { InkDefs } from '@/ui/Marker'

function detectShowcaseForBench(bench: BenchRecord): ShowcaseSpec | null {
  if (bench.parents || bench.clipIds.length > 1) return null
  if (bench.digest.kind === 'issue' && bench.digest.keys.includes('repo:thesysdev/openui')) {
    return SHOWCASES[0]
  }
  if (bench.digest.kind === 'timesheet') {
    return SHOWCASES[1]
  }
  if (bench.digest.kind === 'airlock') {
    return SHOWCASES[2]
  }
  return null
}

/** After an example link is used, Enter should go to the bench (accept a suggestion), not repeat the link. */
function releaseFocus() {
  const el = document.activeElement
  if (el instanceof HTMLElement && el !== document.body) el.blur()
}

export function App() {
  const store = useCmdvStore()
  const [metaHeld, setMetaHeld] = useState(false)
  const [vPressed, setVPressed] = useState(false)
  const [langOpen, setLangOpen] = useState(false)
  const [draggingOver, setDraggingOver] = useState(false)
  const [voiceListening, setVoiceListening] = useState(false)
  const [voiceInterim, setVoiceInterim] = useState('')
  const voiceSessionRef = useRef<VoiceSession | null>(null)
  const voiceAvailable = isVoiceSupported()

  useEffect(() => {
    let depth = 0
    const onEnter = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes('Files') || e.dataTransfer?.types?.includes('text/plain')) {
        depth += 1
        setDraggingOver(true)
      }
    }
    const onLeave = () => {
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDraggingOver(false)
    }
    const onDropDone = () => {
      depth = 0
      setDraggingOver(false)
    }
    window.addEventListener('dragenter', onEnter)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('drop', onDropDone)
    return () => {
      window.removeEventListener('dragenter', onEnter)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('drop', onDropDone)
    }
  }, [])

  const toggleVoiceEdit = useCallback(() => {
    if (voiceListening) {
      voiceSessionRef.current?.stop()
      voiceSessionRef.current = null
      setVoiceListening(false)
      setVoiceInterim('')
      return
    }
    setVoiceListening(true)
    setVoiceInterim('')
    voiceSessionRef.current = startVoiceCapture({
      onInterim: (t) => setVoiceInterim(t),
      onFinal: (spoken) => {
        setVoiceListening(false)
        setVoiceInterim('')
        store.handlePaste({ text: spoken, at: Date.now(), source: 'voice', forceNew: false })
      },
      onEnd: () => {
        setVoiceListening(false)
        setVoiceInterim('')
        voiceSessionRef.current = null
      },
    })
  }, [voiceListening, store.handlePaste])

  const activeBench =
    store.benches.find((b) => b.id === store.focusedId) ?? store.benches[store.benches.length - 1] ?? null

  // Bind ClipboardSurface (document paste + drop + #clip= hash + native notch bridge)
  useEffect(() => {
    return surface.onClip((clip) => {
      store.handlePaste(clip)
    })
  }, [store.handlePaste])

  // Keys: ⌘ prewarms, ⌘⇧V opens a new bench, ⌘Z undoes, 1–5 switch benches, ↵ accepts a suggestion, Esc dismisses
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const inInput = Boolean(
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable),
      )
      const onControl = Boolean(target && (target.tagName === 'BUTTON' || target.tagName === 'A'))

      if (e.key === 'Meta' || e.key === 'Control') {
        setMetaHeld(true)
        prewarmApi()
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'v') {
        setVPressed(true)
        window.setTimeout(() => setVPressed(false), 320)
        // If Shift held, force a new bench on paste (read clipboard if browser allows)
        if (e.shiftKey && navigator.clipboard?.readText) {
          e.preventDefault()
          void navigator.clipboard.readText().then((text) => {
            if (text.trim()) {
              store.handlePaste({ text, at: Date.now(), source: 'paste', forceNew: true })
            }
          }).catch(() => {})
        }
        return
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !e.shiftKey && !inInput) {
        e.preventDefault()
        store.undo()
        return
      }

      if (e.key === 'Escape') {
        if (store.proposal) {
          store.dismissProposal()
        } else if (langOpen) {
          setLangOpen(false)
        } else {
          surface.dismiss()
        }
        return
      }

      if (e.key === 'Enter' && store.proposal && !onControl && (!inInput || e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        store.acceptProposal()
        return
      }

      // On the empty screen the number keys pick an example instead.
      if (store.benches.length > 0 && !inInput && !e.metaKey && !e.ctrlKey && !e.altKey && /^[1-5]$/.test(e.key)) {
        const idx = Number(e.key) - 1
        const hit = store.benches[idx]
        if (hit) store.setFocusedId(hit.id)
      }
    }

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Meta' || e.key === 'Control') setMetaHeld(false)
    }
    const onBlur = () => {
      setMetaHeld(false)
      setVPressed(false)
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [store.benches, store.proposal, store.acceptProposal, store.dismissProposal, store.undo, store.handlePaste, store.setFocusedId, langOpen])

  const handleCopyText = useCallback(
    (text: string, label?: string) => {
      void surface.write(text).then(() => {
        store.showToast(label ? `Copied ${label}.` : 'Copied.')
      })
    },
    [store.showToast],
  )

  const triggerShowcase = useCallback(
    (spec: ShowcaseSpec | ExtraExample) => {
      releaseFocus()
      setVPressed(true)
      window.setTimeout(() => setVPressed(false), 320)
      store.handlePaste({
        text: spec.getPaste1(),
        at: Date.now(),
        source: 'showcase',
        forceNew: true,
      })
    },
    [store.handlePaste],
  )

  const triggerFollowUp = useCallback(
    (spec: ShowcaseSpec) => {
      releaseFocus()
      store.handlePaste({
        text: spec.getPaste2(),
        at: Date.now(),
        source: 'showcase',
        forceNew: false,
      })
    },
    [store.handlePaste],
  )

  const clearAll = useCallback(() => {
    setLangOpen(false)
    store.clearAll()
  }, [store.clearAll])

  return (
    <>
      <InkDefs />

      {draggingOver && (
        <div className="drop-veil" aria-hidden>
          <span className="frame" />
          <div>
            <h2>Drop it here.</h2>
            <p>A screenshot, a receipt, a file of rows.</p>
          </div>
        </div>
      )}

      {activeBench ? (
        <BenchScreen
          benches={store.benches}
          activeId={activeBench.id}
          proposal={store.proposal}
          linking={store.consolidatorStatus === 'flying'}
          toast={store.toast}
          toastTone={store.toastTone}
          undoDepth={store.undoDepth}
          langOpen={langOpen}
          followUp={detectShowcaseForBench(activeBench)}
          voice={{
            available: voiceAvailable,
            listening: voiceListening,
            interim: voiceInterim,
            toggle: toggleVoiceEdit,
          }}
          onFocus={store.setFocusedId}
          onClose={store.closeBench}
          onClear={clearAll}
          onAccept={store.acceptProposal}
          onDismiss={store.dismissProposal}
          onUndo={store.undo}
          onToggleLang={() => setLangOpen((v) => !v)}
          onExample={triggerShowcase}
          onFollowUp={triggerFollowUp}
          onCopyText={handleCopyText}
          onDataArrived={store.recordDataLatency}
          onRevertMerged={store.revertMergedOnError}
        />
      ) : (
        <EmptyScreen press={vPressed ? 2 : metaHeld ? 1 : 0} onTry={triggerShowcase} toast={store.toast} />
      )}
    </>
  )
}

export default App
