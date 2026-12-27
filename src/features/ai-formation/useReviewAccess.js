import { useLayoutEffect, useState } from 'react'
import { fetchAiFormationContentVersion, fetchAiFormationReviewQueue } from './api'

const REFRESH_MS = 10_000
const MAX_AGE_MS = 15_000

export function canPublish({ content, reviewSummary }) {
  const { approvedRoles, pendingRoles } = reviewSummary
  return content.review_status === 'approved' &&
    (!content.published_at || Boolean(content.retired_at)) &&
    pendingRoles.length === 0 &&
    content.required_reviews_json.every((role) => approvedRoles.includes(role))
}

function assertSelection(queue, target, detail) {
  const row = queue.find(({ id, version }) => id === target.id && version === target.version)
  if (row?.content_sha256 !== target.content_sha256 ||
      detail.content.content_sha256 !== target.content_sha256) {
    throw new Error('Selected version changed')
  }
}

// Only the active request can replace the view. A poll runs under the previous
// deadline until BOTH reads succeed, even if the browser delays timer delivery.
export default function useReviewAccess() {
  const [view, setView] = useState({ queue: [] })
  useLayoutEffect(() => {
    let mounted = true
    let current
    let generation = 0

    function release() {
      if (!current) return
      clearTimeout(current.poll)
      clearTimeout(current.expiry)
      current.controller.abort()
      current = null
    }

    function unavailable(owner, error) {
      if (owner !== current) return
      release()
      setView({
        queue: [],
        denied: owner.protected || error?.status === 401 || error?.status === 403,
        uncertain: owner.writing,
        retry: () => {
          if (mounted && !current) load()
        },
      })
    }

    function valid(owner) {
      if (current !== owner) return false
      if (Date.now() >= owner.deadline) {
        unavailable(owner)
        return false
      }
      return true
    }

    function arm(owner, started) {
      clearTimeout(owner.expiry)
      owner.deadline = started + MAX_AGE_MS
      owner.expiry = setTimeout(() => unavailable(owner), Math.max(0, owner.deadline - Date.now()))
    }

    function open(owner, queue, target) {
      if (valid(owner)) load({ queue, target, started: owner.queueAt })
    }

    function present(owner, queue, detail, message) {
      const previous = owner.detail
      if (!previous || JSON.stringify(previous) !== JSON.stringify(detail)) generation += 1
      const version = generation
      owner.protected = true
      owner.detail = detail
      setView({
        queue, selected: detail, message, generation,
        openVersion: (item) => open(owner, queue, item),
        run: (write, confirm, success) => {
          if (valid(owner) && version === generation) {
            load({ target: detail.content, write, confirm, success })
          }
        },
      })
      owner.poll = setTimeout(() => refresh(owner), Math.max(0, owner.queueAt + REFRESH_MS - Date.now()))
    }

    async function refresh(owner, selectionOnly = null) {
      if (!valid(owner)) return
      const { target, controller: { signal } } = owner
      const started = Date.now()
      try {
        const [{ content: queue }, detail] = await Promise.all([
          selectionOnly ? { content: selectionOnly } : fetchAiFormationReviewQueue('', signal),
          target && fetchAiFormationContentVersion(target.id, target.version, signal),
        ])
        if (!valid(owner)) return
        if (target) assertSelection(queue, target, detail)
        if (!selectionOnly) {
          owner.queueAt = started
          arm(owner, started)
        }
        if (owner.writing && !owner.confirm(detail, owner.ack)) throw new Error('Write not confirmed')
        const message = owner.writing ? owner.success : ''
        owner.writing = false
        present(owner, queue, detail, message)
      } catch (error) {
        unavailable(owner, error)
      }
    }

    async function load({ queue, target, started = Date.now(), write, confirm, success } = {}) {
      release()
      const owner = {
        controller: new AbortController(), queueAt: started, target,
        protected: Boolean(target), writing: Boolean(write), confirm, success,
      }
      current = owner
      arm(owner, started)
      setView({ queue: queue || [], openVersion: (item) => open(owner, queue, item) })
      if (write) {
        try {
          owner.ack = await write()
          if (owner.ack?.ok !== true) throw new Error('Write not acknowledged')
        } catch (error) {
          unavailable(owner, error)
          return
        }
      }
      refresh(owner, queue)
    }

    load()
    return () => {
      mounted = false
      release()
    }
  }, [])
  return view
}
