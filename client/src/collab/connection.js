import { HocuspocusProvider } from '@hocuspocus/provider'
import { IndexeddbPersistence } from 'y-indexeddb'

// Reconnect with growing, randomised delays (0.5 s up to 8 s), forever.
export const RETRY = { delay: 1000, factor: 2, minDelay: 500, maxDelay: 8000, jitter: true }

// One board = one Y.Doc with two copies of its data:
//   - IndexedDB in this browser (keyed by user + board), written on every edit, works offline
//   - the server, reached through the provider, which syncs both ways after every reconnect
export function openBoard({ url, boardId, token, userKey, doc, retry = RETRY, ...callbacks }) {
  const local = new IndexeddbPersistence(`mirro:${userKey}:${boardId}`, doc)
  const provider = new HocuspocusProvider({ url, name: boardId, token, document: doc, ...retry, ...callbacks })
  return {
    provider, local,
    // skip the waiting time and try to connect right now
    retryNow: () => provider.configuration.websocketProvider.connect(),
    destroy: async () => { provider.destroy(); await local.destroy() },
  }
}
