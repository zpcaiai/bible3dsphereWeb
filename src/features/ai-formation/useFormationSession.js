import { useLayoutEffect, useState } from 'react'
import { flushSync } from 'react-dom'

// In-memory React identity only. Never include a token or use a cache value to grant access.
export function formationPrincipalKey(user) {
  return JSON.stringify([
    user?.id, user?.email, user?.tenant_id, user?.tenantId, user?.role,
    user?.is_admin, user?.lastLoginAt,
  ])
}

function available(present, online) {
  return present && online && navigator.onLine && document.visibilityState === 'visible'
}

export function useFormationSession() {
  const [phase, setPhase] = useState(() => available(true, true) ? 'active' : 'unavailable')
  useLayoutEffect(() => {
    let present = true
    let online = navigator.onLine
    let invalidated = false

    function update(event) {
      if (invalidated) return
      if (event.type === 'storage') {
        if (event.key !== null && event.key !== 'bible-sphere-user') return
        invalidated = true
      }
      if (event.type === 'pagehide') present = false
      if (event.type === 'pageshow') present = true
      if (event.type === 'offline') online = false
      if (event.type === 'online') online = true
      // Unmount before the browser freezes this document in its back-forward cache.
      const next = invalidated ? 'signedOut' : available(present, online) ? 'active' : 'unavailable'
      flushSync(() => setPhase(next))
    }
    const events = ['storage', 'pagehide', 'pageshow', 'offline', 'online']
    events.forEach((type) => window.addEventListener(type, update))
    document.addEventListener('visibilitychange', update)
    return () => {
      events.forEach((type) => window.removeEventListener(type, update))
      document.removeEventListener('visibilitychange', update)
    }
  }, [])
  return phase
}
