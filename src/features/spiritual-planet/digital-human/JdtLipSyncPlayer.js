import { loadReviewedModel, toMono16k } from './JdtLipSyncMedia'
import { JdtLipSyncSession } from './JdtLipSyncSession'

export class JdtLipSyncPlayer {
  constructor({ host, requestSession }) {
    if (!host?.appendChild || typeof requestSession !== 'function') throw new Error('Avatar playback requires host and authenticated session provider')
    this.host = host; this.requestSession = requestSession
  }
  async play(audioBuffer, signal, { onState = () => {} } = {}) {
    this.stop()
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
    const op = { controller: new AbortController(), onState, samples: null, session: null, response: null }
    this.operation = op
    const abort = () => { op.controller.abort(); op.session?.stop() }
    signal?.addEventListener('abort', abort, { once: true })
    op.timer = setTimeout(() => { op.timedOut = true; abort() }, 30000)
    onState('PREPARING_AUDIO')
    try {
      op.samples = await toMono16k(audioBuffer, op.controller.signal)
      op.response = await this.requestSession(op.controller.signal)
      if (op.controller.signal.aborted || this.operation !== op) throw new DOMException('Cancelled', 'AbortError')
      const proof = await loadReviewedModel(op.response?.runtime?.asset, op.controller.signal)
      if (op.controller.signal.aborted || this.operation !== op) throw new DOMException('Cancelled', 'AbortError')
      clearTimeout(op.timer)
      op.session = new JdtLipSyncSession({ host: this.host, onState: (next) => { if (this.operation === op) onState(next) } })
      await op.session.play({ samples: op.samples, session: op.response, assetProof: proof }, op.controller.signal)
    } catch (error) {
      if (op.timedOut) throw new Error('口型播放准备超时，可切回普通语音或保留文字。')
      throw error
    } finally {
      clearTimeout(op.timer); signal?.removeEventListener('abort', abort)
      op.samples?.fill(0); if (op.response) op.response.accessToken = ''
      op.session?.stop()
      if (this.operation === op) { this.operation = null; onState('IDLE') }
    }
  }
  stop() {
    const op = this.operation; if (!op) return
    this.operation = null; clearTimeout(op.timer); op.controller.abort(); op.session?.stop()
    op.samples?.fill(0); if (op.response) op.response.accessToken = ''
    op.onState('IDLE')
  }
}
