import { Hocuspocus } from '@hocuspocus/server'
import { q, boardRole } from './db.js'
import { verify } from './auth.js'
import { record, flush, loadInto, maybeCompact } from './store.js'

const loading = new Set()

export const hocuspocus = new Hocuspocus({
  // Runs before any document data is sent. Throwing rejects the connection.
  async onAuthenticate({ token, documentName, connectionConfig }) {
    const userId = verify(token)
    const role = await boardRole(documentName, userId)
    if (!role) throw new Error('No access')
    // The server drops Yjs updates from read-only connections
    connectionConfig.readOnly = !['owner', 'editor'].includes(role)
    return { userId }
  },
  // Board = newest snapshot + stored updates (see store.js)
  async onLoadDocument({ document, documentName }) {
    loading.add(documentName) // don't record the stored data as if it were new edits
    try { await loadInto(document, documentName) } finally { loading.delete(documentName) }
  },
  async onChange({ documentName, update }) {
    if (!loading.has(documentName)) record(documentName, update)
  },
  async onStoreDocument({ documentName }) {
    await flush(documentName)
    maybeCompact(documentName)
  },
})

// After a role change, drop that user's live connections so they must re-authenticate
export async function kick(workspaceId, userId) {
  for (const { id } of await q('SELECT id FROM boards WHERE workspace_id=$1', [workspaceId])) {
    for (const c of hocuspocus.documents.get(id)?.getConnections() ?? []) {
      if (c.context.userId !== userId) continue
      c.readOnly = true
      c.webSocket.close(4205, 'Permissions changed')
    }
  }
}

export const notifyComments = (boardId) =>
  hocuspocus.documents.get(boardId)?.broadcastStateless('comments')
