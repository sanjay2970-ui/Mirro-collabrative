import * as Y from 'yjs'

export const ORIGIN = Symbol('local board edit')

export const createUndoManager = (map) =>
  new Y.UndoManager(map, { trackedOrigins: new Set([ORIGIN]) })

export function addObject(map, fields) {
  const id = crypto.randomUUID()
  const { text = '', ...geometry } = fields
  const object = new Y.Map(Object.entries(geometry))
  object.set('text', new Y.Text(text))
  map.doc.transact(() => map.set(id, object), ORIGIN)
  return id
}

export function patchObjects(map, patches) {
  map.doc.transact(() => {
    for (const [id, fields] of Object.entries(patches)) {
      const object = map.get(id)
      if (!object) continue
      for (const [key, value] of Object.entries(fields)) object.set(key, value)
    }
  }, ORIGIN)
}

export function deleteObjects(map, ids) {
  map.doc.transact(() => {
    for (const id of ids) map.delete(id)
  }, ORIGIN)
}

export function duplicateObjects(map, ids, dx, dy) {
  const copies = []
  map.doc.transact(() => {
    for (const id of ids) {
      const object = map.get(id)
      if (!object) continue
      const copy = object.clone()
      copy.set('x', (object.get('x') ?? 0) + dx)
      copy.set('y', (object.get('y') ?? 0) + dy)
      const copyId = crypto.randomUUID()
      map.set(copyId, copy)
      copies.push(copyId)
    }
  }, ORIGIN)
  return copies
}

export function setObjectText(map, id, value) {
  const object = map.get(id)
  if (!object) return
  const text = object.get('text')
  if (!(text instanceof Y.Text)) {
    map.doc.transact(() => object.set('text', new Y.Text(value)), ORIGIN)
    return
  }

  // Keep unchanged characters in the shared text so concurrent edits can merge.
  const previous = Array.from(text.toString())
  const next = Array.from(value)
  let start = 0
  while (start < previous.length && start < next.length && previous[start] === next[start]) start++

  let oldEnd = previous.length
  let newEnd = next.length
  while (oldEnd > start && newEnd > start && previous[oldEnd - 1] === next[newEnd - 1]) {
    oldEnd--
    newEnd--
  }

  const offset = previous.slice(0, start).join('').length
  const deletedLength = previous.slice(start, oldEnd).join('').length
  const insertion = next.slice(start, newEnd).join('')
  map.doc.transact(() => {
    if (deletedLength) text.delete(offset, deletedLength)
    if (insertion) text.insert(offset, insertion)
  }, ORIGIN)
}
