# Mirro (M1: workspaces and permissions)

## Run (Node 22+, PostgreSQL 14+ or Docker)
    docker compose up -d                 # or point DATABASE_URL at your own Postgres
    cd server && npm install && cp .env.example .env    # then set JWT_SECRET
    npm run dev
    cd client && npm install && cp .env.example .env && npm run dev   # second terminal
Tables are created on server start. With the server running, `cd server && npm test`
tests all roles (it leaves test users in the database, so use a development one).

## Roles (set per workspace)
| Action | Owner | Editor | Commenter | Viewer |
|---|---|---|---|---|
| View board and comments | yes | yes | yes | yes |
| Add comment | yes | yes | yes | no |
| Create, edit, move, delete notes | yes | yes | no | no |
| Create boards, invite, change or remove members | yes | no | no | no |

## Manual test
Use four tabs (open new ones, don't duplicate: each keeps its own login).
1. Tab 1: sign up as owner, create a workspace and board, make 3 invite links.
2. Tabs 2 to 4: open a link, sign up with the invited email, accept.
3. Open the board everywhere. Only owner and editor can change notes; viewer has no comment box.
4. Owner changes editor to viewer: the editor's tab reconnects as read-only.

## How access is enforced
REST checks the role in PostgreSQL on each request. Hocuspocus checks the token and role
before sending data, marks commenter and viewer connections read-only, and drops a user's
connections when their role changes. Hiding buttons is only for convenience.
Comments live in PostgreSQL, so commenters never need write access to the Y.Doc.


## Evaluation hooks (EVAL_MODE)
Set `EVAL_MODE=true` in `server/.env` and restart. Never do this on a public server: anyone can then
create users. With the flag off, `POST /api/eval/session` returns 404.
`npm run test:eval` (server running with the flag on) tests the endpoints, roles, live browser sync
and 60 concurrent requests.

REST writes go through a Hocuspocus direct connection to the same Y.Doc the browsers use, so every
connected browser gets the change at once and it is saved to PostgreSQL. The doc holds one
`objects` map: id -> { type, x, y, w, h, text }. Boards made in M1 used a `notes` map and are not shown.

### curl
    S=$(curl -s -X POST localhost:1234/api/eval/session)
    B=$(echo $S | jq -r .board_id); O=$(echo $S | jq -r .owner_token); V=$(echo $S | jq -r .viewer_token)
    curl -s -X POST localhost:1234/api/boards/$B/objects -H "Authorization: Bearer $O" \
      -H 'Content-Type: application/json' -d '{"type":"sticky","x":100,"y":100,"w":200,"h":100,"text":"Example"}'
    curl -s localhost:1234/api/boards/$B/objects -H "Authorization: Bearer $V"
    curl -s -X PATCH localhost:1234/api/boards/$B/objects/<id> -H "Authorization: Bearer $O" \
      -H 'Content-Type: application/json' -d '{"x":400,"text":"Moved"}'
    # viewer or commenter token on POST/PATCH gives 403

### Postman
Import each curl above (Import > Raw text), or: POST `{{base}}/api/eval/session`, save the five values
as collection variables in a Tests script (`pm.collectionVariables.set("owner_token", pm.response.json().owner_token)`),
and use `Bearer {{owner_token}}` on the object requests.

### Live browser check
Eval users can't log in on the website, so use a normal account: sign up in the app, create a
workspace and board, open the board, then run the POST and PATCH curls with the board id from the
URL and your own token (`sessionStorage.getItem('token')` in the browser console). The note
appears and moves without refresh.

## M4: persistence and version history
    cd server && npm run test:persist   # starts its own server on port 1301, kills and restarts it
    npm run bench                       # server must be running; benchmark for 2,000 objects

How it works
- Updates: every edit is a small Yjs update. Edits are buffered and merged, then one row per save
  (about every 2 seconds of activity) goes into `board_updates`.
- Snapshots: `board_snapshots` holds the whole board at one moment. The newest snapshot plus the
  updates after it is the board. Kinds: `checkpoint` (compaction, hidden), `auto` (timer, every
  SNAPSHOT_INTERVAL_MS, only if the board changed), `manual` (Save button).
- Compaction: after COMPACT_EVERY (100) stored updates, the server rebuilds the board, saves it as
  a snapshot and deletes the updates inside it, in one database transaction. Old checkpoints and
  auto versions beyond KEEP_AUTO_VERSIONS (50) are removed. Manual versions are kept.
- Restore: Yjs history can't be rewound, so restore makes new edits that turn the live board into
  the old version (delete extra objects, bring back missing ones, reset changed fields), inside the
  live document. Connected browsers get them as normal edits. "Before restore" is saved first, so
  restoring is undoable. Owner and editor can save and restore; everyone can see the list.
- Crash safety: a hard kill can lose edits from the last ~2 seconds (up to 10 during nonstop
  typing). Stopping with SIGTERM or Ctrl+C writes everything first.
- Assumption: one server process. Several servers would need a shared lock for snapshots.

Benchmark conditions (`npm run bench`): server, PostgreSQL and the script on one machine; 2,000
objects with 5 fields and about 50 characters of text each; stored as 1 snapshot plus 90 updates;
every measured board is new and not in server memory; 1 warm-up run, then 5 runs. Target: browser
connected and synced in under 2 seconds. Network time to real users is not included.

## M2: interactive whiteboard
Tools (toolbar or key): Select V, Sticky S, Rectangle R, Ellipse E, Text T, Connector C, Frame F.
Pick a tool, then click (default size) or drag (your own size) on the canvas.
| Keys | Action |
|---|---|
| Drag empty space / scroll wheel | Pan / zoom |
| Click, Shift+click, Shift+drag | Select, add to selection, box-select |
| Drag, arrow keys (Shift = 10 px) | Move selection |
| Handles on a selected shape | Resize (connectors: drag the two end dots) |
| Double-click or Enter | Edit text (sticky, text, shapes, frame title) |
| Ctrl+D, Delete | Duplicate, delete |
| Ctrl+A, Esc | Select all, deselect |
| Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y | Undo, redo (your own edits only) |

Live cursors and names use Yjs awareness (temporary state that is never saved in the document).

Per-user undo: every edit this browser makes uses one transaction origin, and the Y.UndoManager
tracks only that origin. Edits from other browsers, REST calls and version restores arrive with
other origins, so they are never on your undo stack. By default the UndoManager also won't
overwrite a value someone else changed after you. Each browser tab has its own stack.
Test: `cd client && npm run test:collab` (server running with EVAL_MODE=true).

Manual test with several windows: sign up as owner, invite an editor and a viewer (Members and
invites), open the same board in 3 windows (new windows, not duplicated tabs).
1. Owner and editor each add shapes. Both appear everywhere with the creator's cursor and name.
2. Owner drags a shape, editor edits another one's text, then owner presses Ctrl+Z.
   Only the owner's move is undone.
3. Both move the same shape; owner's Ctrl+Z must not snap it back over the editor's move.
4. Viewer: no toolbar, can't select or move, still sees cursors and live changes.

Limits: mouse only (no touch gestures yet); moving a frame does not move what is inside it;
connectors are free arrows, not glued to shapes.

## M3: offline editing and reconnection
Test: `cd client && npm run test:offline` (server running with EVAL_MODE=true). It puts a TCP proxy
between one client and the server and really cuts it. No browser needed.

How it works
- Every board is a Y.Doc with two copies: IndexedDB in the browser (y-indexeddb, one database per
  user and board, written on every edit) and the server. Offline, you keep editing; edits land in
  the local copy. Closing the tab and opening it later still shows them.
- Disconnect and reconnect: the app watches the socket and the browser's online/offline events.
  Reconnect attempts wait 0.5 s up to 8 s with random jitter, forever. "Retry now" and the browser
  "online" event skip the wait.
- On reconnect Yjs trades "what do you have that I don't" in both directions, so offline edits go up
  and other people's edits come down. Nothing is overwritten.
- If the server stays unreachable for 8 s, a banner says so, that changes are safe on this device,
  and offers Retry now.
- If your access became read-only while you were offline, the server refuses the offline edits. They
  stay on your device, still count as unsynced, and the banner warns you instead of showing "synced".
- The board name and your role are cached, so an already-loaded app can open a board while the
  server is down. The server re-checks your role on every reconnect.
- Logging out deletes that user's offline copies from the browser (unsynced changes are lost then).

Manual test (two browsers, as in your checklist)
1. Two windows, same board (different users). In window 2, open DevTools > Network > Offline.
   The status says "Offline, saving on this device".
2. Edit in both: add notes, move the same shape, type in the same sticky note.
3. Switch window 2 back to Online. Status goes Syncing, then Connected. Both windows show all changes.
4. Optional: go offline, edit, close the tab, reopen the board while still offline, edit is there.

Not included: loading the app itself while fully offline needs a service worker (not built here).

## M6: AI facilitator (Claude API)
Setup: put `ANTHROPIC_API_KEY=...` in `server/.env` (optional `AI_MODEL`, default claude-sonnet-5-5), restart the
server. No key: the AI buttons answer "AI is not configured". `AI_PROVIDER=mock` gives fake but realistic
answers for demos and tests (no network). Test: `cd server && npm run test:ai` (starts its own server, mock mode).
The real Claude API has not been called from this repository's tests.

Use: open a board, press **AI** in the top bar.
- Group notes: select 2+ sticky notes (click, Shift+click or Shift+drag), press "Group N selected notes".
  The AI finds themes and labels them; each theme becomes a labelled frame with its notes inside.
- Draw diagram: type e.g. "architecture of a URL shortener", press "Draw diagram". Boxes (rectangles, ellipses
  for databases), arrows (connectors) and text labels appear centred where you are looking.
- Summarize the board: summary, decisions, action items and pending questions, from the board and its comments.

How a task runs
1. The browser asks the server to start a job and gets a job id; it polls progress (reading, asking the AI,
   checking, updating) and shows a progress bar. Only one AI job runs per board at a time.
2. The server sends the AI only what it needs, as data. The AI must answer by calling a "tool" with a JSON
   shape. The server checks every field (types, lengths, known ids, no dangling arrows, 25 boxes / 40 arrows max).
   Anything unusable fails with a clear message and the board is untouched.
3. The AI never picks coordinates. The server's layout code does (grid inside frames; layered left-to-right
   diagram; arrows end on box edges). Every object also passes the same validation as the REST API.
4. The server applies everything in ONE Yjs transaction on the live document, then Hocuspocus broadcasts it.

Permissions: grouping and diagrams need owner or editor. Summaries are allowed for everyone who can see the
board; an editor's summary is saved in the shared document, a commenter's or viewer's stays private to them.
Each user gets 10 AI requests per minute (AI_RATE_LIMIT_PER_MIN).

Undo: AI changes come from the server, so nobody's Ctrl+Z (which only covers your own edits) touches them.
Instead every AI change is listed in the panel, visible to all, with an Undo button for any owner or editor.
Undo deletes what the AI created and moves notes back, except notes someone moved since. It is itself a normal
transaction. There is no redo; run the AI again.

Safety: board text is treated as untrusted data (the AI is told not to follow instructions inside it), and the
AI can only return the three JSON shapes above, so a malicious note cannot make it do anything else.
Limits: connectors are not glued to boxes, so moving a box does not move its arrows; clustering places frames
starting at the top-left of the selected notes and can overlap other objects.

## M5: comments and mentions
Select an object (or nothing, for a board-level comment), open **Comments**, write. Type `@` to pick a
teammate. Replies attach to the first comment of a thread; a reply to a resolved thread reopens it.
Objects show a badge with their thread count (blue = something still open). The bell shows unread
notifications (mention, reply, resolved) and links to the thread. Roles: owner, editor and commenter can
write; viewers read. The owner or whoever started a thread can resolve it; the owner or the author can
delete. Notifications are only shown for boards you can still open. Test: `cd server && npm run test:comments`.

## Testing everything (Playwright, real browsers)
    cd client && npm run build
    cd ../e2e && npm install && npx playwright install chromium && npx playwright test
`playwright.config.js` starts the API server (mock AI, EVAL_MODE) and `vite preview` itself. If the browser
download is blocked: `npm i --no-save @sparticuz/chromium` and run with `USE_SPARTICUZ=1`.
Stop other copies of the server first (the tests reuse a running one). Files: `collab.spec.js` (7 tests),
`perf.spec.js` (2,000 objects; set PERF_OBJECTS to change). The page exposes `window.__mirro` only when the
URL contains `?e2e`.

| Requirement | Test |
|---|---|
| Six browsers editing at once, nothing lost | six browsers create 18 notes, drag them, and change one object together |
| Simultaneous creation / movement / concurrent updates | same test, three phases, checked in every browser and through the REST API |
| 10+ concurrent editors | 6 browsers + 6 headless editors (12), plus 12 headless editors (800 updates/s) |
| Offline reconnection | cut network, edit, reload offline, reconnect; both sides kept |
| Role permissions | four browsers; forged edits from read-only roles refused; comments and notifications |
| AI-generated updates | diagram through the UI reaches all browsers, is editable, undone by another editor |
| Board restoration | save a version, change things, restore; every browser matches |
| 2,000-object performance | `perf.spec.js` |

Measured here (headless Chromium, software rendering, ONE shared CPU core, so pessimistic):
| | before fixes | after fixes |
|---|---|---|
| 2,000 objects: data arrived | 0.65 s | 0.7 to 1.0 s |
| first paint with all data | 1.6 s | 0.8 to 1.0 s (best 0.5 s) |
| main-thread blocking while loading | 657 ms | 100 to 250 ms |
| zoom: frames per second, p95 frame | 15 fps, 350 ms | 38 to 54 fps, 33 to 83 ms |
| pan: frames per second, p95 frame | 28 fps, 366 ms | 30 to 62 fps, 50 to 83 ms |
| zoomed out, all 2,000 visible | 19 fps, 300 ms | 47 to 59 fps, 17 to 50 ms |
Sync latency, 12 headless editors: median 8 to 10 ms, p95 81 to 101 ms, max 250 ms.
Sync latency with 6 real browsers on one core: median about 480 ms, p95 about 660 ms (CPU-starved).
Known gap: about one run in six had a severe stall while zoomed far out (suspected hit-canvas readback);
smoothness is not guaranteed.

Found and fixed while testing
1. Typing in a sticky note could lose characters (the text box was controlled by React state, which lagged
   behind Yjs). The box is now bound directly to the Y.Text (`TextEditor.jsx`).
2. Every pan or zoom event re-rendered all 2,000 objects: pan and zoom now go straight to the Konva stage,
   only objects near the viewport are drawn, objects are memoised, far-out views draw plain shapes, and
   Konva's hit canvas is paused while the view moves.
3. Every change rebuilt all 2,000 objects (toJSON); now only changed objects are rebuilt, batched per 16 ms.

## Not included yet
Email sending (copy the invite link), password reset, logout on all devices, HTTPS
(needed before putting this online).

## Yjs and CRDT, simply
A CRDT is shared data that every device can change on its own, and all copies still end up the same.
Example: the note says "Hi". You add " Sanjay" at the end while your friend adds "Oh! " at the start.
Both are kept: "Oh! Hi Sanjay" on both screens.
Yjs gives every character its own ID and remembers its neighbours, so merging needs no "who wins" fight.
(If both insert at the exact same spot, Yjs picks one order, the same for everyone.)
Yjs is the library that does this (Y.Map, Y.Text). Hocuspocus is the post office that
carries the changes between browsers.

Here: Y.Doc (one board) -> Y.Map "notes" -> id -> Y.Map { x, y, text: Y.Text }
