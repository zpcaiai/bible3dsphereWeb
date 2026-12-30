import { useLayoutEffect, useState } from 'react'
import { subscribeFormationInvalidation } from './api'

const REFRESH_MS = 10000
const MAX_AGE_MS = 15000

// A read may renew visibility only before the previous deadline. Writes are
// never replayed. Their late completion cannot publish into a different view.
export default function useLearnerAccess(batchId, readBatch) {
  const [view, setView] = useState({ phase: 'loading' })

  useLayoutEffect(() => {
    let mounted = true
    let present = true
    let online = navigator.onLine
    let accountChanged = false
    let current
    let sequence = 0
    const available = () => present && online && !accountChanged &&
      document.visibilityState === 'visible' && navigator.onLine

    function clear(phase) {
      if (current) {
        clearTimeout(current.poll)
        clearTimeout(current.expiry)
        clearTimeout(current.actionDeadline)
        current.controller.abort()
        current = null
      }
      if (mounted) setView({ phase, retry: open })
    }

    function valid(owner) {
      if (owner !== current) return false
      if (!available() || Date.now() >= owner.expires) {
        clear('unavailable')
        return false
      }
      return true
    }

    function render(owner) {
      const generation = owner.generation
      setView({
        phase: 'ready',
        generation,
        data: owner.data,
        pending: owner.pending,
        reload: open,
        run: async (request, accept, onInvalid) => {
          if (!valid(owner) || generation !== owner.generation || owner.pending) return
          owner.pending = true
          owner.actionDeadline = setTimeout(() => clear('unavailable'), MAX_AGE_MS)
          render(owner)
          const active = () => valid(owner) && generation === owner.generation
          try {
            const result = await request()
            if (!active()) return
            if (result?.ok !== true) {
              clear('unavailable')
              return
            }
            accept(result)
          } catch (error) {
            if (!active()) return
            if (error?.status === 422 && onInvalid) onInvalid()
            else clear('unavailable')
          } finally {
            if (active()) {
              clearTimeout(owner.actionDeadline)
              owner.pending = false
              render(owner)
            }
          }
        },
      })
    }

    function armExpiry(owner, started) {
      clearTimeout(owner.expiry)
      owner.expires = started + MAX_AGE_MS
      owner.expiry = setTimeout(() => clear('unavailable'), owner.expires - Date.now())
    }

    async function read(owner) {
      const started = Date.now()
      try {
        const data = await readBatch(batchId, owner.controller.signal, owner.data)
        if (!valid(owner)) return
        if (owner.data && data.scope !== owner.data.scope) {
          clearTimeout(owner.actionDeadline)
          owner.generation = ++sequence
          owner.pending = false
        }
        owner.data = data
        armExpiry(owner, started)
        render(owner)
        owner.poll = setTimeout(() => {
          if (valid(owner)) read(owner)
        }, Math.max(0, started + REFRESH_MS - Date.now()))
      } catch {
        if (owner === current) clear('unavailable')
      }
    }

    function open() {
      if (!mounted || accountChanged) return
      if (!available()) {
        clear('unavailable')
        return
      }
      clear('loading')
      current = { generation: ++sequence, controller: new AbortController(), pending: false }
      armExpiry(current, Date.now())
      read(current)
    }

    function onStorage(event) {
      if (event.key === null || event.key === 'bible-sphere-user') {
        accountChanged = true
        clear('signedOut')
      }
    }
    function onLifecycle(event) {
      if (accountChanged) return
      if (event.type === 'offline') online = false
      if (event.type === 'online') online = true
      if (event.type === 'pagehide') present = false
      if (event.type === 'pageshow') present = true
      if (!available()) clear('unavailable')
      else if (!current) open()
    }
    const events = ['pagehide', 'pageshow', 'online', 'offline']
    events.forEach((type) => window.addEventListener(type, onLifecycle))
    document.addEventListener('visibilitychange', onLifecycle)
    window.addEventListener('storage', onStorage)
    const unsubscribe = subscribeFormationInvalidation(open)
    open()
    return () => {
      mounted = false
      unsubscribe?.()
      clear()
      events.forEach((type) => window.removeEventListener(type, onLifecycle))
      document.removeEventListener('visibilitychange', onLifecycle)
      window.removeEventListener('storage', onStorage)
    }
  }, [batchId, readBatch])

  return view
}
