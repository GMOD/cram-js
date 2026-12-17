import { SharedReadCache } from '@gmod/shared-read-cache'

import type { ReadOpts } from '../opts.ts'

/**
 * Memoize an async fetch, forgetting the result if it rejects.
 *
 * A slice's bytes, header and blocks are each one of these, and every one of
 * them has to drop a rejection rather than keep it. Caching the rejected
 * promise would let one transient read error poison that header, with every
 * later caller re-awaiting the same failure. `CramFile.featureCache` documents
 * the same hazard for decoded records.
 *
 * Concurrent callers still share one in-flight fetch; only a *settled*
 * rejection clears the memo, so a retry after the failure starts a new one.
 *
 * **The first caller's arguments win.** Later callers join the fetch that is
 * already running, so whatever they pass is ignored. Only pass arguments that
 * cannot change the result: here that is the `AbortSignal`, which picks *who
 * may cancel* the read rather than what it returns. A `CramSlice` is built
 * fresh per query and decodes under one signal, so every caller of its memos
 * passes that signal. A read whose callers hold different signals needs
 * {@link memoizeShared}.
 */
export function memoizeAsync<A extends unknown[], T>(
  fetch: (...args: A) => Promise<T>,
): (...args: A) => Promise<T> {
  let result: Promise<T> | undefined
  return (...args: A) => {
    if (result === undefined) {
      const pending = fetch(...args)
      result = pending
      pending.catch(() => {
        // identity-checked so a retry started after this rejection is not
        // cleared by the failure it already replaced
        if (result === pending) {
          result = undefined
        }
      })
    }
    return result
  }
}

/**
 * Memoize a read whose callers hold different signals: the file definition and
 * the SAM header, which every query shares, and a container's headers, which
 * its slices share.
 *
 * Unlike {@link memoizeAsync}, no caller owns the read: it runs under a signal
 * that aborts only once every caller waiting on it has aborted, and each caller
 * is released on its own abort. That is `CramFile.featureCache`'s rule, from
 * the same package. A caller with no signal pins the read.
 */
export function memoizeShared<T>(fetch: (opts: ReadOpts) => Promise<T>) {
  const cache = new SharedReadCache<string, T>()
  return (opts?: ReadOpts) =>
    cache.get('', opts?.signal, signal => fetch({ signal }))
}
