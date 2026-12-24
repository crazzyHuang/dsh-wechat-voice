window.__ModuleLoader__.load({
  id: '@crazzyhuang/dsh-wechat-voice',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    const React = require('react')
    const { useState, useEffect, useRef, useMemo, useId } = React
    const h = React.createElement

    /**
     * The browser half of the WeChat-style voice-message plugin.
     *
     * Recording, transcription, upload and prompt admission all go through the
     * public remote services already used by DSH. The only custom transport is
     * the authenticated WAV playback route registered by lib/index.js.
     */
    const inject = ['slots', 'sessions', 'fileUpload', 'remote', 'remote.speech', 'shortcuts']
    const VOICE_ROUTE = '/api/plugins/crazzyhuang-wechat-voice/audio'
    const VOICE_NAME = /^dsh-voice-([1-9][0-9]{0,2})s\.wav$/
    const SHORTCUT_ID = 'wechat-voice.toggle'
    const SHORTCUT_DEFAULTS = {
      'desktop:macos': { code: 'Space', modifiers: ['primary', 'shift'] },
      'desktop:windows': { code: 'Space', modifiers: ['primary', 'shift'] },
    }
    const MAX_RECORDING_MS = 60_000
    const MIN_RECORDING_MS = 350
    const MAX_AUDIO_BYTES = 15 * 1024 * 1024
    const STYLE_ID = 'dsh-wv-style'
    const BAR_COUNT = 30

    /** Assigned in apply(): the live browser Cordis context. */
    let clientContext = null

    /**
     * Voice buttons currently mounted in visible composers. The shortcut is a
     * global command, so it uses this small registry to find its live target.
     */
    const voiceInputRegistry = new Set()

    function makeError(code, detail) {
      const error = new Error(detail || code)
      error.code = code
      if (detail !== undefined && detail !== null && detail !== '') error.detail = String(detail)
      return error
    }

    function bytesToBase64(bytes) {
      let binary = ''
      const chunk = 0x8000
      for (let offset = 0; offset < bytes.length; offset += chunk) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk))
      }
      return btoa(binary)
    }

    function formatClock(ms) {
      const total = Math.max(0, Math.floor(ms / 1000))
      const minutes = Math.floor(total / 60)
      const seconds = total % 60
      return `${minutes}:${String(seconds).padStart(2, '0')}`
    }

    function formatMessageTime(time) {
      if (typeof time !== 'number' || !Number.isFinite(time)) return ''
      const date = new Date(time)
      if (Number.isNaN(date.getTime())) return ''
      const now = new Date()
      const timeText = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(date)
      if (date.toDateString() === now.toDateString()) return timeText
      const dateText = date.getFullYear() === now.getFullYear()
        ? `${date.getMonth() + 1}/${date.getDate()}`
        : `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`
      return `${dateText} ${timeText}`
    }

    async function copyToClipboard(text) {
      try {
        if (navigator.clipboard !== undefined && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text)
          return true
        }
      } catch {
        // Fall through to the textarea fallback (Electron and older WebViews).
      }
      try {
        const area = document.createElement('textarea')
        area.value = text
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.top = '-1000px'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        const ok = document.execCommand('copy')
        area.remove()
        return ok
      } catch {
        return false
      }
    }

    const ICON_SHAPES = {
      mic: [
        ['path', { d: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z' }],
        ['path', { d: 'M5 11a7 7 0 0 0 14 0' }],
        ['path', { d: 'M12 18v3' }],
        ['path', { d: 'M8.5 21h7' }],
      ],
      send: [
        ['path', { d: 'M12 19V5' }],
        ['path', { d: 'M5 12l7-7 7 7' }],
      ],
      close: [
        ['path', { d: 'M6 6l12 12' }],
        ['path', { d: 'M18 6L6 18' }],
      ],
      check: [['path', { d: 'M5 12.5l4.4 4.4L19 7.5' }]],
      copy: [
        ['rect', { x: 8.5, y: 8.5, width: 11, height: 11, rx: 2.5 }],
        ['path', { d: 'M15.5 8.5V6a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2.5' }],
      ],
      play: [['path', { d: 'M8 5v14l11-7z', fill: 'currentColor', stroke: 'none' }]],
      pause: [
        ['rect', { x: 7, y: 5, width: 3.5, height: 14, rx: 1, fill: 'currentColor', stroke: 'none' }],
        ['rect', { x: 13.5, y: 5, width: 3.5, height: 14, rx: 1, fill: 'currentColor', stroke: 'none' }],
      ],
    }

    function Icon({ name, size = 18 }) {
      const shapes = ICON_SHAPES[name] || []
      return h(
        'svg',
        {
          className: 'dsh-wv-icon',
          viewBox: '0 0 24 24',
          width: size,
          height: size,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        shapes.map(([tag, attrs], index) => h(tag, { key: index, ...attrs })),
      )
    }

    const CSS_TEXT = `
.dsh-wv-input { display:inline-flex; align-items:center; gap:4px; min-height:32px; min-width:0; }
.dsh-wv-icon { display:block; flex:none; }
.dsh-wv-btn { appearance:none; border:0; background:transparent; color:inherit; font:inherit; cursor:pointer; padding:0; display:inline-flex; align-items:center; justify-content:center; }
.dsh-wv-btn:disabled { opacity:.45; cursor:default; }
.dsh-wv-btn:focus-visible { outline:2px solid var(--dsw-alias-brand-primary, #4d8dff); outline-offset:2px; }
.dsh-wv-mic { width:32px; height:32px; border-radius:var(--dsw-radius-sm, 8px); color:var(--dsw-alias-label-secondary, #8a8f98); touch-action:none; user-select:none; -webkit-user-select:none; -webkit-touch-callout:none; }
.dsh-wv-mic:hover { background:var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.16)); color:var(--dsw-alias-label-primary, #f2f2f2); }
.dsh-wv-mic:active { background:var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.22)); }
.dsh-wv-recording { background:var(--dsw-alias-bg-l3, rgba(127,127,127,.14)); border-radius:999px; padding:2px 5px 2px 10px; gap:6px; }
.dsh-wv-rec-dot { width:8px; height:8px; flex:none; border-radius:50%; background:#ff4d4f; animation:dsh-wv-pulse 1.2s ease-in-out infinite; }
.dsh-wv-rec-time { font-size:12px; line-height:20px; min-width:34px; font-variant-numeric:tabular-nums; color:var(--dsw-alias-label-primary, #f2f2f2); }
.dsh-wv-rec-hint { font-size:12px; line-height:20px; color:var(--dsw-alias-label-secondary, #a2a8b3); white-space:nowrap; }
.dsh-wv-cancel { width:24px; height:24px; border-radius:50%; color:var(--dsw-alias-label-secondary, #a2a8b3); flex:none; }
.dsh-wv-cancel:hover { background:var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.18)); color:var(--dsw-alias-label-primary, #f2f2f2); }
.dsh-wv-status { display:inline-flex; align-items:center; gap:6px; font-size:12px; line-height:20px; color:var(--dsw-alias-label-secondary, #a2a8b3); white-space:nowrap; padding:0 4px; }
.dsh-wv-spinner { width:13px; height:13px; flex:none; box-sizing:border-box; border-radius:50%; border:2px solid currentColor; border-right-color:transparent; animation:dsh-wv-spin .8s linear infinite; }
.dsh-wv-row { display:flex; flex-direction:column; align-items:flex-end; gap:6px; min-width:0; }
.dsh-wv-bubble { box-sizing:border-box; display:flex; flex-direction:column; gap:7px; padding:10px 14px 9px; border-radius:var(--dsw-radius-xl, 18px); background:var(--dsw-specific-bubble, #3a4252); color:var(--dsw-alias-label-primary, #f2f2f2); font-size:var(--dsh-content-font-size, 14px); line-height:calc(22px + var(--dsh-content-font-delta, 0px)); overflow-wrap:anywhere; }
.dsh-wv-main { display:flex; align-items:center; gap:10px; min-width:0; }
.dsh-wv-play { flex:none; width:30px; height:30px; border-radius:50%; color:var(--dsw-alias-label-primary, #f2f2f2); background:var(--dsw-alias-bg-l3, rgba(127,127,127,.18)); }
.dsh-wv-play:hover { background:var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.28)); }
.dsh-wv-wave { flex:1 1 auto; min-width:0; height:26px; display:flex; align-items:center; gap:2px; overflow:hidden; color:var(--dsw-alias-label-primary, #f2f2f2); }
.dsh-wv-bar { flex:1 1 0; min-width:1px; max-width:3px; border-radius:99px; background:currentColor; opacity:.32; }
.dsh-wv-bar.is-played { opacity:1; }
.dsh-wv-duration { flex:none; min-width:26px; text-align:right; font-size:12px; line-height:18px; color:var(--dsw-alias-label-secondary, rgba(242,242,242,.7)); font-variant-numeric:tabular-nums; }
.dsh-wv-tools { display:flex; align-items:center; justify-content:flex-start; padding-top:1px; }
.dsh-wv-toggle { appearance:none; border:0; border-radius:999px; background:transparent; color:var(--dsw-alias-label-secondary, rgba(242,242,242,.72)); font:inherit; font-size:12px; line-height:20px; padding:2px 7px; margin-left:-7px; cursor:pointer; }
.dsh-wv-toggle:hover { background:var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.18)); color:var(--dsw-alias-label-primary, #f2f2f2); }
.dsh-wv-toggle:focus-visible { outline:2px solid var(--dsw-alias-brand-primary, #4d8dff); outline-offset:2px; }
.dsh-wv-transcript { padding-top:7px; border-top:1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.28)); white-space:pre-wrap; overflow-wrap:anywhere; max-height:190px; overflow-y:auto; }
.dsh-wv-inlineError { font-size:12px; line-height:18px; color:var(--dsw-alias-label-danger, var(--dsw-alias-label-primary, #ff8a8a)); }
.dsh-wv-actions { display:flex; align-items:center; gap:5px; height:28px; }
.dsh-wv-time { padding-right:3px; font-size:var(--dsh-content-font-size-secondary, 13px); line-height:18px; color:var(--dsw-alias-label-tertiary, #8a8f98); white-space:nowrap; }
.dsh-wv-action { width:28px; height:28px; border-radius:var(--dsw-radius-sm, 6px); color:var(--dsw-alias-label-tertiary, #8a8f98); }
.dsh-wv-action:hover { background:var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.16)); color:var(--dsw-alias-label-secondary, #a2a8b3); }
.dsh-wv-toast { position:fixed; z-index:2400; left:50%; bottom:108px; transform:translateX(-50%); box-sizing:border-box; max-width:min(520px, 86vw); padding:10px 14px; border-radius:12px; background:#262a31; color:#f4f6f9; box-shadow:0 6px 24px rgba(0,0,0,.28); border:1px solid rgba(255,255,255,.12); font-size:13px; line-height:20px; text-align:center; pointer-events:none; }
.dsh-wv-sr { position:absolute; width:1px; height:1px; padding:0; margin:-1px; overflow:hidden; clip:rect(0,0,0,0); white-space:nowrap; border:0; }
@keyframes dsh-wv-spin { to { transform:rotate(360deg); } }
@keyframes dsh-wv-pulse { 50% { opacity:.35; } }
@media (max-width: 520px) { .dsh-wv-rec-hint { display:none; } .dsh-wv-toast { bottom:96px; } }
@media (prefers-reduced-motion: reduce) { .dsh-wv-spinner, .dsh-wv-rec-dot { animation:none; } }
`

    function releaseStream(stream) {
      try {
        for (const track of stream.getTracks()) track.stop()
      } catch {
        // The browser may have already released the device.
      }
    }

    function mediaError(error) {
      const name = error && error.name
      if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
        return makeError('permission-denied', error && error.message)
      }
      if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
        return makeError('no-device', error && error.message)
      }
      if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
        return makeError('device-busy', error && error.message)
      }
      return makeError('microphone-failed', error && error.message)
    }

    function writeAscii(view, offset, text) {
      for (let index = 0; index < text.length; index += 1) view.setUint8(offset + index, text.charCodeAt(index))
    }

    function encodePcm16(samples) {
      const dataBytes = samples.length * 2
      const bytes = new Uint8Array(44 + dataBytes)
      const view = new DataView(bytes.buffer)
      writeAscii(view, 0, 'RIFF')
      view.setUint32(4, 36 + dataBytes, true)
      writeAscii(view, 8, 'WAVE')
      writeAscii(view, 12, 'fmt ')
      view.setUint32(16, 16, true)
      view.setUint16(20, 1, true) // PCM
      view.setUint16(22, 1, true) // mono
      view.setUint32(24, 16000, true)
      view.setUint32(28, 32000, true)
      view.setUint16(32, 2, true)
      view.setUint16(34, 16, true)
      writeAscii(view, 36, 'data')
      view.setUint32(40, dataBytes, true)
      for (let index = 0; index < samples.length; index += 1) {
        const sample = Math.max(-1, Math.min(1, samples[index]))
        view.setInt16(44 + index * 2, sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff), true)
      }
      return bytes
    }

    /**
     * Start one microphone capture. stop() returns a mono 16 kHz PCM WAV and the
     * actual decoded duration; cancel() releases the device without doing work.
     */
    async function createCapture() {
      if (
        typeof navigator === 'undefined'
        || !navigator.mediaDevices
        || typeof navigator.mediaDevices.getUserMedia !== 'function'
        || typeof MediaRecorder === 'undefined'
        || typeof OfflineAudioContext === 'undefined'
      ) {
        throw makeError('not-supported')
      }

      let stream
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        })
      } catch (error) {
        throw mediaError(error)
      }

      let recorder
      try {
        recorder = new MediaRecorder(stream)
      } catch (error) {
        releaseStream(stream)
        throw makeError('recorder-error', error && error.message)
      }

      const chunks = []
      let elapsed = 0
      let startedAt = 0
      let stopped = false
      let recorderError = null
      let sourceEnded = false

      recorder.addEventListener('dataavailable', (event) => {
        if (event.data && event.data.size > 0) chunks.push(event.data)
      })
      recorder.addEventListener('error', (event) => {
        recorderError = (event && event.error) || new Error('recorder error')
      })
      for (const track of stream.getAudioTracks()) {
        track.addEventListener('ended', () => {
          if (!stopped) sourceEnded = true
        })
      }

      startedAt = performance.now()
      try {
        recorder.start()
      } catch (error) {
        releaseStream(stream)
        throw makeError('recorder-error', error && error.message)
      }

      return {
        elapsed() {
          if (!startedAt) return elapsed
          elapsed = Math.max(0, performance.now() - startedAt)
          return elapsed
        },

        async stop() {
          if (stopped) throw makeError('recorder-error')
          stopped = true
          elapsed = startedAt ? Math.max(elapsed, performance.now() - startedAt) : elapsed
          if (recorder.state !== 'inactive') {
            await new Promise((resolve) => {
              let settled = false
              const finish = () => {
                if (settled) return
                settled = true
                clearTimeout(timer)
                resolve()
              }
              const timer = setTimeout(finish, 1200)
              recorder.addEventListener('stop', finish, { once: true })
              recorder.addEventListener('error', finish, { once: true })
              try {
                recorder.stop()
              } catch {
                finish()
              }
            })
          }
          releaseStream(stream)
          if (recorderError) throw makeError('recorder-error', recorderError.message)
          if (sourceEnded) throw makeError('recorder-error', 'microphone track ended unexpectedly')
          if (chunks.length === 0) throw makeError('too-short')

          const blob = new Blob(chunks, { type: recorder.mimeType || chunks[0].type || 'audio/webm' })
          let audioBuffer
          try {
            const decoder = new OfflineAudioContext(1, 1, 16000)
            audioBuffer = await decoder.decodeAudioData(await blob.arrayBuffer())
          } catch (error) {
            throw makeError('decode-failed', error && error.message)
          }

          const durationMs = Math.max(0, Math.min(MAX_RECORDING_MS, Math.round(audioBuffer.duration * 1000)))
          if (durationMs < MIN_RECORDING_MS) throw makeError('too-short')

          let rendered
          try {
            const frames = Math.max(1, Math.round(audioBuffer.duration * 16000))
            const resampler = new OfflineAudioContext(1, frames, 16000)
            const source = resampler.createBufferSource()
            source.buffer = audioBuffer
            source.connect(resampler.destination)
            source.start(0)
            rendered = await resampler.startRendering()
          } catch (error) {
            throw makeError('decode-failed', error && error.message)
          }
          const wav = encodePcm16(rendered.getChannelData(0))
          if (wav.byteLength > MAX_AUDIO_BYTES) throw makeError('too-large')
          return { wav, durationMs }
        },

        cancel() {
          if (stopped) return
          stopped = true
          try {
            if (recorder.state !== 'inactive') recorder.stop()
          } catch {
            // Device release below is still required.
          }
          releaseStream(stream)
        },
      }
    }

    function errorMessage(error) {
      const code = error && error.code
      if (code === 'permission-denied') return '没有麦克风权限，请在地址栏允许后重试。'
      if (code === 'no-device') return '没有找到可用的麦克风。'
      if (code === 'device-busy') return '麦克风正被其他应用占用，请稍后再试。'
      if (code === 'not-supported') return '当前环境不支持录音，请使用新版 Chrome 或 Edge。'
      if (code === 'too-short') return '录音太短，请按住多说一会儿再发送。'
      if (code === 'too-large') return '语音太长了，请控制在 60 秒以内。'
      if (code === 'empty-transcript') return '没有识别到语音内容，请再说一次。'
      if (code === 'transcribe-failed') {
        const detail = error.detail ? `：${String(error.detail).slice(0, 100)}` : '，请稍后再试。'
        return `语音识别失败${detail}`
      }
      if (code === 'upload-failed') return '语音上传失败，请稍后再试。'
      if (code === 'submit-failed') return '语音消息发送失败，请稍后再试。'
      if (code === 'recorder-error') return '录音中断了，请再试一次。'
      if (code === 'decode-failed') return '语音处理失败，请再试一次。'
      if (code === 'microphone-failed') return '无法使用麦克风，请再试一次。'
      return '语音消息发送失败，请稍后再试。'
    }

    function shortcutKeysFromCatalog() {
      const shortcuts = clientContext && clientContext.shortcuts
      const catalog = shortcuts && shortcuts.catalog
      if (!catalog || typeof catalog.getSnapshot !== 'function') return ''
      const entry = catalog.getSnapshot().find((row) => row.id === SHORTCUT_ID)
      return entry && Array.isArray(entry.keys) ? entry.keys.join('') : ''
    }

    function visibleVoiceInput() {
      const live = []
      for (const input of voiceInputRegistry) {
        if (input.isLive()) live.push(input)
      }
      return live.length > 0 ? live[live.length - 1] : null
    }

    function VoiceInputButton({ sessionId }) {
      const [phase, setPhase] = useState('idle')
      const [elapsedMs, setElapsedMs] = useState(0)
      const [error, setError] = useState(null)
      const [source, setSource] = useState('button')
      const [shortcutKeys, setShortcutKeys] = useState('')
      const phaseRef = useRef('idle')
      const captureRef = useRef(null)
      const abortRef = useRef(null)
      const opRef = useRef(0)
      const mountedRef = useRef(true)
      const pressRef = useRef(false)
      const keyboardRef = useRef(false)
      const finishRef = useRef(null)
      const cancelRef = useRef(null)
      const beginRef = useRef(null)
      const rootRef = useRef(null)
      const shortcutApiRef = useRef(null)

      function changePhase(next) {
        phaseRef.current = next
        setPhase(next)
      }

      function cancelAttempt() {
        opRef.current += 1
        keyboardRef.current = false
        pressRef.current = false
        const abort = abortRef.current
        abortRef.current = null
        if (abort) abort.abort()
        const capture = captureRef.current
        captureRef.current = null
        if (capture) capture.cancel()
        if (mountedRef.current) {
          changePhase('idle')
          setElapsedMs(0)
        }
      }

      async function begin() {
        if (phaseRef.current !== 'idle') return
        const op = opRef.current + 1
        opRef.current = op
        const abort = new AbortController()
        abortRef.current = abort
        setError(null)
        changePhase('requesting')
        try {
          const capture = await createCapture()
          if (!mountedRef.current || op !== opRef.current) {
            capture.cancel()
            return
          }
          captureRef.current = capture
          setElapsedMs(0)
          changePhase('recording')
        } catch (failure) {
          if (op !== opRef.current) return
          abortRef.current = null
          if (!mountedRef.current) return
          changePhase('idle')
          console.error('[dsh-wechat-voice] microphone failed:', failure)
          setError(errorMessage(failure))
        }
      }

      async function finish() {
        if (phaseRef.current !== 'recording') return
        const capture = captureRef.current
        if (!capture) return
        captureRef.current = null
        const op = opRef.current
        const abort = abortRef.current
        changePhase('transcribing')
        setElapsedMs(0)
        try {
          const audio = await capture.stop()
          if (!mountedRef.current || op !== opRef.current) return
          if (audio.durationMs < MIN_RECORDING_MS || audio.wav.byteLength < 44) throw makeError('too-short')
          if (audio.wav.byteLength > MAX_AUDIO_BYTES) throw makeError('too-large')
          const seconds = Math.max(1, Math.min(60, Math.round(audio.durationMs / 1000)))
          const name = `dsh-voice-${seconds}s.wav`

          const recognized = await clientContext.remote.speech.transcribe(
            { audioBase64: bytesToBase64(audio.wav) },
            abort.signal,
          )
          if (!mountedRef.current || op !== opRef.current) return
          if (!recognized || recognized.ok !== true) {
            throw makeError('transcribe-failed', recognized && recognized.error && recognized.error.message)
          }
          const transcript = recognized.value && typeof recognized.value.text === 'string'
            ? recognized.value.text.trim()
            : ''
          if (transcript === '') throw makeError('empty-transcript')

          changePhase('sending')
          const uploaded = await clientContext.fileUpload.upload(
            sessionId,
            new Blob([audio.wav], { type: 'audio/wav' }),
            name,
            abort.signal,
          )
          if (!mountedRef.current || op !== opRef.current) return
          if (!uploaded || uploaded.ok !== true) {
            throw makeError('upload-failed', uploaded && uploaded.error && uploaded.error.message)
          }

          const binding = clientContext.sessions.binding(sessionId)
          const session = binding && binding.session
          if (!session || typeof session.prompt !== 'function') {
            throw makeError('submit-failed', 'session is not available')
          }
          const sent = await session.prompt(
            [
              { type: 'text', text: transcript },
              { type: 'file', receiptId: uploaded.value.receiptId },
            ],
            'queue',
            abort.signal,
          )
          if (!mountedRef.current || op !== opRef.current) return
          if (!sent || sent.ok !== true) {
            throw makeError('submit-failed', sent && sent.error && sent.error.message)
          }
          abortRef.current = null
          changePhase('idle')
        } catch (failure) {
          if (abortRef.current === abort) abortRef.current = null
          if (failure && failure.name === 'AbortError') return
          if (op !== opRef.current) return
          console.error('[dsh-wechat-voice] voice message failed:', failure)
          if (!mountedRef.current) return
          changePhase('idle')
          setError(errorMessage(failure))
        }
      }

      beginRef.current = begin
      finishRef.current = finish
      cancelRef.current = cancelAttempt

      if (!shortcutApiRef.current) shortcutApiRef.current = {}
      const shortcutApi = shortcutApiRef.current
      shortcutApi.isLive = () => {
        const node = rootRef.current
        return Boolean(node && node.isConnected && node.getClientRects().length > 0)
      }
      shortcutApi.phase = () => phaseRef.current
      shortcutApi.toggle = () => {
        const current = phaseRef.current
        if (current === 'idle') {
          keyboardRef.current = false
          pressRef.current = false
          setSource('shortcut')
          void beginRef.current()
        } else if (current === 'recording') {
          keyboardRef.current = false
          pressRef.current = false
          void finishRef.current()
        } else if (current === 'requesting') {
          cancelRef.current()
        }
      }

      useEffect(() => {
        mountedRef.current = true
        return () => {
          mountedRef.current = false
          opRef.current += 1
          const abort = abortRef.current
          abortRef.current = null
          if (abort) abort.abort()
          const capture = captureRef.current
          captureRef.current = null
          if (capture) capture.cancel()
        }
      }, [])

      useEffect(() => {
        const api = shortcutApiRef.current
        voiceInputRegistry.add(api)
        return () => {
          voiceInputRegistry.delete(api)
        }
      }, [])

      useEffect(() => {
        const shortcuts = clientContext && clientContext.shortcuts
        const catalog = shortcuts && shortcuts.catalog
        if (!catalog || typeof catalog.subscribe !== 'function') return undefined
        const sync = () => setShortcutKeys(shortcutKeysFromCatalog())
        sync()
        const dispose = catalog.subscribe(sync)
        return typeof dispose === 'function' ? dispose : undefined
      }, [])

      useEffect(() => {
        const onUp = () => {
          if (!pressRef.current || keyboardRef.current) return
          pressRef.current = false
          if (phaseRef.current === 'recording') void finishRef.current()
          else if (phaseRef.current === 'requesting') cancelRef.current()
        }
        const onCancel = () => {
          if (!pressRef.current) return
          pressRef.current = false
          cancelRef.current()
        }
        const onBlur = () => {
          if (!pressRef.current && phaseRef.current !== 'requesting' && phaseRef.current !== 'recording') return
          pressRef.current = false
          cancelRef.current()
        }
        const onKeyUp = (event) => {
          if (!keyboardRef.current || (event.key !== ' ' && event.key !== 'Enter')) return
          keyboardRef.current = false
          pressRef.current = false
          if (phaseRef.current === 'recording') void finishRef.current()
          else if (phaseRef.current === 'requesting') cancelRef.current()
        }
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          if (phaseRef.current !== 'requesting' && phaseRef.current !== 'recording') return
          pressRef.current = false
          cancelRef.current()
        }
        window.addEventListener('pointerup', onUp, true)
        window.addEventListener('pointercancel', onCancel, true)
        window.addEventListener('keyup', onKeyUp, true)
        window.addEventListener('blur', onBlur)
        window.addEventListener('keydown', onKey, true)
        return () => {
          window.removeEventListener('pointerup', onUp, true)
          window.removeEventListener('pointercancel', onCancel, true)
          window.removeEventListener('keyup', onKeyUp, true)
          window.removeEventListener('blur', onBlur)
          window.removeEventListener('keydown', onKey, true)
        }
      }, [])

      useEffect(() => {
        if (phase !== 'recording') return
        const tick = () => {
          const capture = captureRef.current
          if (capture) setElapsedMs(Math.min(MAX_RECORDING_MS, capture.elapsed()))
        }
        tick()
        const interval = setInterval(tick, 200)
        const timeout = setTimeout(() => { void finishRef.current() }, MAX_RECORDING_MS)
        return () => {
          clearInterval(interval)
          clearTimeout(timeout)
        }
      }, [phase])

      useEffect(() => {
        if (!error) return
        const timer = setTimeout(() => setError(null), 8000)
        return () => clearTimeout(timer)
      }, [error])

      function onPointerDown(event) {
        if (event.button !== 0) return
        if (phaseRef.current !== 'idle') return
        event.preventDefault()
        keyboardRef.current = false
        pressRef.current = true
        setSource('pointer')
        void beginRef.current()
      }

      function onKeyDown(event) {
        if (event.repeat || (event.key !== 'Enter' && event.key !== ' ')) return
        if (event.ctrlKey || event.metaKey || event.altKey) return
        event.preventDefault()
        if (phaseRef.current !== 'idle') return
        keyboardRef.current = true
        pressRef.current = true
        setSource('buttonKey')
        void beginRef.current()
      }

      function onContextMenu(event) {
        if (pressRef.current || phaseRef.current === 'recording') event.preventDefault()
      }

      const shortcutTitle = shortcutKeys ? `；${shortcutKeys} 也可开始或发送` : ''
      let body
      if (phase === 'idle') {
        body = h(
          'button',
          {
            type: 'button',
            className: 'dsh-wv-btn dsh-wv-mic',
            'aria-label': '按住说话，松开发送',
            title: `按住说话，松开发送（也可以按住空格键或回车键录音${shortcutTitle}）`,
            onPointerDown,
            onKeyDown,
            onContextMenu,
          },
          h(Icon, { name: 'mic', size: 20 }),
        )
      } else if (phase === 'requesting') {
        body = [
          h('span', { key: 'status', className: 'dsh-wv-status' }, h('span', { className: 'dsh-wv-spinner' }), '正在打开麦克风…'),
          h(
            'button',
            { key: 'cancel', type: 'button', className: 'dsh-wv-btn dsh-wv-cancel', title: '取消', 'aria-label': '取消录音', onClick: cancelAttempt },
            h(Icon, { name: 'close', size: 15 }),
          ),
        ]
      } else if (phase === 'recording') {
        body = [
          h('span', { key: 'dot', className: 'dsh-wv-rec-dot', 'aria-hidden': 'true' }),
          h('span', { key: 'time', className: 'dsh-wv-rec-time', 'aria-label': `已录音 ${formatClock(elapsedMs)}` }, formatClock(elapsedMs)),
          h(
            'span',
            { key: 'hint', className: 'dsh-wv-rec-hint' },
            source === 'shortcut'
              ? (shortcutKeys ? `再按 ${shortcutKeys} 发送` : '再按快捷键发送')
              : '松开发送',
          ),
          h(
            'button',
            { key: 'cancel', type: 'button', className: 'dsh-wv-btn dsh-wv-cancel', title: '取消', 'aria-label': '取消录音', onClick: cancelAttempt },
            h(Icon, { name: 'close', size: 15 }),
          ),
        ]
      } else {
        body = [
          h(
            'span',
            { key: 'status', className: 'dsh-wv-status', role: 'status' },
            h('span', { className: 'dsh-wv-spinner' }),
            phase === 'transcribing' ? '正在识别语音…' : '正在发送…',
          ),
          h(
            'button',
            { key: 'cancel', type: 'button', className: 'dsh-wv-btn dsh-wv-cancel', title: '取消发送', 'aria-label': '取消发送', onClick: cancelAttempt },
            h(Icon, { name: 'close', size: 15 }),
          ),
        ]
      }

      return h(
        'div',
        { ref: rootRef, className: phase === 'recording' ? 'dsh-wv-input dsh-wv-recording' : 'dsh-wv-input' },
        body,
        error ? h('div', { className: 'dsh-wv-toast', role: 'alert' }, error) : null,
      )
    }

    function contentParts(content) {
      const texts = []
      const attachments = []
      const rest = []
      for (const block of content) {
        const item = block || {}
        if (item.type === 'text' && typeof item.text === 'string') texts.push(item.text)
        else if (item.type === 'image' && item.attachment !== undefined) {
          attachments.push({ type: 'image', image: { attachment: item.attachment } })
        } else if (item.type === 'file' && item.attachment !== undefined) {
          attachments.push({ type: 'file', file: item.attachment })
        } else rest.push(block)
      }
      return { text: texts.join(''), attachments, rest }
    }

    function parseVoice(node) {
      const raw = node && node.data && Array.isArray(node.data.content) ? node.data.content : []
      const index = raw.findIndex((block) => block && block.type === 'file' && block.attachment)
      if (index < 0) return null
      const ref = raw[index].attachment
      const match = ref && typeof ref.name === 'string' ? VOICE_NAME.exec(ref.name) : null
      if (!match || typeof ref.attachmentId !== 'string' || !Number.isFinite(ref.bytes)) return null
      if (ref.bytes < 44 || ref.bytes > 16 * 1024 * 1024) return null
      const others = raw.filter((_, itemIndex) => itemIndex !== index)
      if (others.some((block) => !block || block.type !== 'text' || typeof block.text !== 'string')) return null
      const transcript = others.map((block) => block.text).join('').trim()
      if (transcript === '') return null
      const seconds = Number(match[1])
      return {
        ref: { attachmentId: ref.attachmentId, name: ref.name, bytes: ref.bytes },
        seconds,
        transcript,
        url: `${VOICE_ROUTE}?id=${encodeURIComponent(ref.attachmentId)}&name=${encodeURIComponent(ref.name)}&bytes=${ref.bytes}`,
      }
    }

    function waveform(seedText, count) {
      let seed = 2166136261
      for (let index = 0; index < seedText.length; index += 1) {
        seed ^= seedText.charCodeAt(index)
        seed = Math.imul(seed, 16777619)
      }
      const bars = []
      for (let index = 0; index < count; index += 1) {
        seed ^= seed << 13
        seed ^= seed >>> 17
        seed ^= seed << 5
        const noise = ((seed >>> 0) % 1000) / 1000
        const position = (index + 0.5) / count
        const envelope = 0.55 + 0.45 * Math.sin(Math.PI * position)
        const height = Math.max(4, Math.min(22, Math.round(4 + 18 * (0.35 + 0.65 * noise) * envelope)))
        bars.push(height)
      }
      return bars
    }

    function RowActions({ text, time }) {
      const [copyState, setCopyState] = useState('idle')
      const timerRef = useRef(null)
      useEffect(() => () => {
        if (timerRef.current) clearTimeout(timerRef.current)
      }, [])
      if (!text) return null
      const label = copyState === 'copied' ? '已复制' : copyState === 'failed' ? '复制失败' : '复制文字'
      async function onCopy() {
        const ok = await copyToClipboard(text)
        setCopyState(ok ? 'copied' : 'failed')
        if (timerRef.current) clearTimeout(timerRef.current)
        timerRef.current = setTimeout(() => setCopyState('idle'), 1800)
      }
      const clock = formatMessageTime(time)
      return h(
        'div',
        { className: 'dsh-wv-actions' },
        clock ? h('span', { key: 'time', className: 'dsh-wv-time' }, clock) : null,
        h(
          'button',
          {
            key: 'copy',
            type: 'button',
            className: 'dsh-wv-btn dsh-wv-action',
            title: label,
            'aria-label': label,
            onClick: onCopy,
          },
          h(Icon, { name: copyState === 'copied' ? 'check' : 'copy', size: 16 }),
        ),
      )
    }

    function StandardUserRow({ node, renderFactorySlot, loadImage }) {
      const data = node.data || {}
      const content = Array.isArray(data.content) ? data.content : []
      const parts = contentParts(content)
      const prepared = {
        text: parts.text,
        attachments: parts.attachments,
        extraBlocks: parts.rest,
        ...(data.referenceLabels === undefined ? {} : { referenceLabels: data.referenceLabels }),
      }
      const facts = {
        ...(data.referenceLabels === undefined ? {} : { sessionLabels: data.referenceLabels }),
        ...(data.skillNames === undefined ? {} : { skillNames: data.skillNames }),
      }
      const batchStart = node.kind === 'steering' && data.batchStart === true
      return h(
        'div',
        { className: 'dsh-wv-row', 'data-chat-steering-batch': batchStart ? 'start' : undefined },
        h(
          React.Fragment,
          null,
          renderFactorySlot('conversation.chat.user.content', {
            content: prepared,
            loadImage,
            facts,
            interactive: true,
          }),
        ),
        h(RowActions, { text: prepared.text, time: data.time }),
      )
    }

    function VoiceMessageRow({ node, meta }) {
      const [expanded, setExpanded] = useState(false)
      const [playing, setPlaying] = useState(false)
      const [progress, setProgress] = useState(0)
      const [playError, setPlayError] = useState(null)
      const audioRef = useRef(null)
      const transcriptId = useId()
      const bars = useMemo(() => waveform(meta.url, BAR_COUNT), [meta.url])
      const data = node.data || {}

      useEffect(() => {
        setPlaying(false)
        setProgress(0)
        setPlayError(null)
        return () => {
          if (audioRef.current) audioRef.current.pause()
        }
      }, [meta.url])

      async function togglePlay() {
        const audio = audioRef.current
        if (!audio) return
        if (!audio.paused) {
          audio.pause()
          return
        }
        setPlayError(null)
        try {
          await audio.play()
        } catch (error) {
          console.error('[dsh-wechat-voice] audio playback failed:', error)
          setPlaying(false)
          setPlayError('播放失败，请重试。')
        }
      }

      function onTimeUpdate(event) {
        const audio = event.currentTarget
        const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : meta.seconds
        setProgress(Math.max(0, Math.min(1, audio.currentTime / duration)))
      }

      const playedBars = Math.round(progress * bars.length)
      const bubbleWidth = Math.round(196 + Math.min(1, meta.seconds / 30) * 144)
      const batchStart = node.kind === 'steering' && data.batchStart === true

      return h(
        'div',
        { className: 'dsh-wv-row', 'data-chat-steering-batch': batchStart ? 'start' : undefined },
        h(
          'div',
          {
            className: 'dsh-wv-bubble',
            role: 'group',
            'aria-label': `语音消息，${meta.seconds} 秒`,
            style: { width: `${bubbleWidth}px`, maxWidth: '82%' },
          },
          h(
            'div',
            { className: 'dsh-wv-main' },
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-wv-btn dsh-wv-play',
                title: playing ? '暂停' : '播放语音',
                'aria-label': playing ? '暂停语音' : '播放语音',
                onClick: togglePlay,
              },
              h(Icon, { name: playing ? 'pause' : 'play', size: 16 }),
            ),
            h(
              'div',
              { className: 'dsh-wv-wave', 'aria-hidden': 'true' },
              bars.map((height, index) => h('span', {
                key: index,
                className: index < playedBars ? 'dsh-wv-bar is-played' : 'dsh-wv-bar',
                style: { height: `${height}px` },
              })),
            ),
            h('span', { className: 'dsh-wv-duration' }, `${meta.seconds}″`),
          ),
          expanded
            ? h(
              'div',
              { id: transcriptId, className: 'dsh-wv-transcript', role: 'region', 'aria-label': '语音转写文字' },
              meta.transcript,
            )
            : null,
          playError ? h('div', { className: 'dsh-wv-inlineError', role: 'alert' }, playError) : null,
          h(
            'div',
            { className: 'dsh-wv-tools' },
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-wv-toggle',
                'aria-expanded': expanded,
                'aria-controls': transcriptId,
                title: expanded ? '收起转写文字' : '展开转写文字',
                onClick: () => setExpanded((value) => !value),
              },
              expanded ? '收起文字' : '转文字',
            ),
          ),
          h('audio', {
            ref: audioRef,
            src: meta.url,
            preload: 'metadata',
            className: 'dsh-wv-sr',
            onPlay: () => setPlaying(true),
            onPause: () => setPlaying(false),
            onEnded: () => {
              setPlaying(false)
              setProgress(0)
            },
            onTimeUpdate,
            onError: () => {
              setPlaying(false)
              setPlayError('语音加载失败，可能已不在本机。')
            },
          }),
        ),
        h(RowActions, { text: meta.transcript, time: data.time }),
      )
    }

    function WechatUserNode(props) {
      const meta = useMemo(() => parseVoice(props.node), [props.node])
      if (!meta) return h(StandardUserRow, props)
      return h(VoiceMessageRow, { node: props.node, meta })
    }

    function applyStyles(ctx) {
      ctx.effect(() => {
        const old = document.getElementById(STYLE_ID)
        if (old) old.remove()
        const style = document.createElement('style')
        style.id = STYLE_ID
        style.textContent = CSS_TEXT
        document.head.appendChild(style)
        return () => {
          if (style.parentNode) style.parentNode.removeChild(style)
        }
      }, 'wechat-voice: styles')
    }

    function apply(ctx) {
      clientContext = ctx
      applyStyles(ctx)
      ctx.effect(() => ctx.shortcuts.register({
        id: SHORTCUT_ID,
        label: () => '语音消息输入（按一下开始／结束）',
        aliases: ['语音输入', '语音消息', '微信语音', 'voice input', 'voice message', 'wechat voice'],
        defaults: SHORTCUT_DEFAULTS,
        regions: ['page', 'editable', 'terminal'],
        modals: [],
        resolve: (context) => {
          if (context && context.modal !== null) return { status: 'pass' }
          const target = visibleVoiceInput()
          if (!target) return { status: 'pass' }
          const current = target.phase()
          if (current === 'transcribing' || current === 'sending') {
            return { status: 'blocked', reason: '语音消息正在处理中' }
          }
          return { status: 'handled', run: () => target.toggle() }
        },
      }), 'wechat-voice: shortcut')
      ctx.slots.inject('conversation.chat.node', () =>
        ctx.slots.register(
          { name: 'conversation.chat.node', key: 'user', priority: -1 },
          WechatUserNode,
        ),
      )
      ctx.slots.inject('conversation.chat.node', () =>
        ctx.slots.register(
          { name: 'conversation.chat.node', key: 'steering', priority: -1 },
          WechatUserNode,
        ),
      )
      ctx.slots.inject('conversation.input.right', () =>
        ctx.slots.register(
          { name: 'conversation.input.right', id: 'wechat-voice-mic' },
          VoiceInputButton,
        ),
      )
    }

    exports.inject = inject
    exports.apply = apply
    return module.exports
  },
})
