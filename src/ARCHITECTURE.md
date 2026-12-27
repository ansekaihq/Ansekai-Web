# ARCHITECTURE: `@ansekai/web` source (`SDKs/web/src`)

This is the picture of the module. The per-function detail is in [part 1](../guide/en/web-src/part-1.md) and [part 2](../guide/en/web-src/part-2.md); the index is [README](../guide/en/web-src/README.md). Turkish: [ARCHITECTURE.tr.md](./ARCHITECTURE.tr.md).

Words: **Ansekai** is the game backend. **Tsunagi** is its io_uring network engine, **Kura** its object store (the SDK sees neither, only server answers). A **module** is a feature area (`auth`, `data`, `cache`, `storage`, `realtime`, `plugins`, `rooms`). A **road** is a protocol (HTTP, WebSocket, WebTransport, TCP, UDP). A **lane** is the road slot of one module. A **home** is the server where a game lives. A **link** is the Node-only TCP/UDP road using the **Self protocol** (sealed packets).

## 1. The parts and how they talk

```
                     client.ts  (class Ansekai, createClient)
                         | builds and wires
   +------+------+-------+--------+---------+---------+---------+
   |      |      |       |        |         |         |         |
 auth   data   cache  content  plugins   realtime   files     rooms
   |      |      |                |         |      (Storage)     |
   +------+------+----- Auth.call (token) --+          |         |
                         |                              |         |
                         v                              |         |
                  transport.ts  Connection  <-----------+         |
                    lanes: http | websocket.ts | webtransport.ts   |
                           | link.ts (Node) / link-browser.ts      |
                         |                                        |
                         v                                        v
                      http.ts  request() / locate()  <------ Rooms.call, join
                         |
                         v
                  Ansekai server (main / node)

   rooms.ts also uses: wire.ts (binary), webtransport.ts (pipe), link.ts, timeline.ts
   everything uses: errors.ts (AnsekaiError); auth + http use storage.ts
```

Roles:

- `client.ts`: builds `HttpOptions`, `Connection`, and every module; decides `reachable` roads (WebSocket if the global exists, WebTransport if available, TCP and UDP only in Node); `close()` shuts all.
- `auth.ts`: session and the door `Auth.call`. All other modules depend on it, not on `Connection` directly (except `Realtime` and `Storage`, which use `Connection` for live roads and file roads).
- `transport.ts`: `Call`, `Answer`, `Transport`, `routes` table, `httpTransport`, `Connection`.
- `http.ts`: one function `request` for every HTTP call; `locate` for the home.
- `websocket.ts`, `webtransport.ts`, `link.ts`: the live roads, each implements `Transport`.
- `network.ts`: `Quiet`, how long ago somebody was heard; a change of the network forgets it.
- `rooms.ts`: `Rooms` (HTTP calls and joining) and `Room` (the live object).
- `wire.ts`: the binary format; `timeline.ts`: interpolation; `listeners.ts`: calling listeners and reading messages; `storage.ts`: where the session is kept; `errors.ts`: the one error class; `index.ts`: the public surface.

## 2. Main data flows

### 2.1 A normal call (`client.data.get`)

```
Data.get -> Auth.call("data.get", params)
   token missing and needsPlayer?  -> throw not_signed_in
   Connection.send({method, params, token})
      lane = call.lane ?? "data"; wait for lane.moving, 250 ms at most
      lane.active.send(call)               (HTTP at first)
         httpTransport -> request():
            await locate()                 (once: GET /api/network/home of the origin, the stored home without an answer)
            fetch POST path from routes    (headers X-Ansekai-Key, Authorization)
            421         -> moveHome (only of the origin or the home), retry once
            503 busy    -> wait retryAfter * random(0.5..1.5), up to 3 times
            no answer   -> again at a new home only when it changes nothing or never left, else AnsekaiError with unsure
            error       -> AnsekaiError(code, status, retryAfter)
         <- Answer { body, protocol?, browser?, lane?, files? }
      follow(lane, ...)  -> maybe open a better road in the background
   <- body   (not_signed_in / token_expired -> Auth.finish: session gone everywhere)
```

### 2.2 A code by mail

```
forgotPassword(email)        -> auth.forgot  (no session)  <- ticket
   player types the code     -> resetPassword(ticket, code, password) -> auth.reset ; every session ends, the game calls login
verifyEmail()                -> auth.verify  (session)     <- ticket
changeEmail(email, password) -> auth.email   (session)     <- { ticket, currentCode }
   player types the code(s)  -> confirmEmail(ticket, code, currentCode?) -> auth.confirm
                                keep(): player of the session replaced, saved, listeners told; the token stays
```

The language of the mail goes along as `locale`: the one the game names or `navigator.language`. The server makes and checks tickets and codes, the SDK only carries them and saves neither.

### 2.3 Moving a lane to another road

```
server header X-Ansekai-Protocol: websocket     (hint in Answer or in AnsekaiError)
   follow(): same as active? a move running? -> stop
   roads(): wished road first if reachable; tcp/udp -> the browser list of the server (Node: WebSocket without one);
            webtransport -> WebSocket appended as fallback; what rests is left out, or last when the call has no other way
   lane.moving = openFirst(roads).then(replace).then(listener.moved); every opener asks `[]` first (answered()), no call and no limit
      replace(): close old (never the shared HTTP one), attach push/lost events
   failure -> swallowed, old road keeps working, the one that failed rests for 60 s, lane.moving cleared
   later calls wait 250 ms for lane.moving, then take the road there is
   server says wrong_connection -> send once more after the move
```

### 2.4 Realtime subscribe

```
Realtime.subscribe(path, fn)
   connect():  Connection.live("realtime", listener)   (WebSocket, WebTransport, TCP or UDP)
   watch(path): realtime.subscribe, deliver every entry (paging), deliver deletes for vanished paths
   push(text) -> parse change -> deliver(): ignore if revision not newer, call covering listeners
   ping every 20 s (5 s on UDP): revision differs -> catchUp (realtime.sync) ; reset -> refresh
   lost()/timeout -> reconnect(): wait retryMs * random(0.5..1), double up to 30 s, connect, refresh; short again after 10 s of a subscription that worked
```

### 2.5 Joining a room

```
Rooms.match(template)  -> POST /api/rooms/match, poll /api/rooms/current every 1 s
Rooms.join(roomId)     -> POST /api/rooms/join  => ticket + server url + RoomInfo + WebTransport info
   Room.attach picks the road:
     Node + keyExchange tls + known cipher -> link.ts (TCP/UDP, sealed)
     binary + WebTransport info + available -> webtransport (4 s limit; new ticket if it fails)
     otherwise                              -> WebSocket /api/socket?ticket=...
   packets: wire.ts WireWriter/WireReader (binary) or JSON text
   snapshots -> Timeline.push ; drawing -> Timeline.at(renderTime())
```

### 2.6 File bytes

```
Storage.upload/download -> Connection.transportOf("storage") + fileRoadOf("storage")
   road http         -> Storage.send / fetch with headers and range
   road websocket    -> moveFile(): one socket per file, 16 KiB pieces
   road webtransport -> ModuleTransport.file(): one stream per file, 64 KiB pieces
```

## 3. State and where it lives

| State | Where | Notes |
|---|---|---|
| Session (token, player, expiry) | `Auth` fields, saved as JSON under `ansekai.<gameKey>.session` in `SessionStorage` | `localStorage` in browsers, memory otherwise; restored once; `me` replaces the player when the server knows a newer one |
| Home | `HttpOptions.url`, key `ansekai.<gameKey>.home` as `{origin, home}` | asked at every start and after a network failure; the stored one is used while the origin gives no answer, one of another origin is dropped |
| Content bundle | key `ansekai.content.<gameKey>.<language>` | `ETag` kept; offline the kept one is used |
| Lanes (active road, wish, listener, moving) | memory in `Connection` | lost on page close |
| Realtime watches, last revision per path | memory in `Realtime` | rebuilt by `refresh` after reconnect |
| Room clock, state, synced objects, `Timeline` | memory in `Room` | about one second kept in a `Timeline` |
| Link keys and counters | memory in `Sealer` (BigInt counter) | per session |

The SDK has no database and writes no files of its own. Real data lives on the server.

## 4. Threads and locks

JavaScript is single threaded here, so there are no locks. Concurrency is by promises:

- `lane.moving` is the only "lock-like" guard: calls to a lane wait shortly for a running move, and a second move is not started. `Connection.round` goes up in `close()`, a road that opens after that is closed at once.
- `Auth.restore` caches its promise (`??=`) so it runs once; `Auth.start` awaits it so an old saved session cannot overwrite a new one.
- `locate` runs once per options object (`located` promise).
- `Realtime.connect` allows one connect at a time (`connecting`); `reconnect` does nothing if a retry is waiting. `stop` raises `round`, what waited on an `await` before it does nothing after.
- Every sign in and sign out takes a turn in `Auth`, an answer older than the session changes nothing.
- A connection another one took over from is retired, it closes when the calls on it have their answers.
- Timers (realtime ping and retry, TCP/UDP socket timers) are `unref`ed in Node. Whether WebSocket or WebTransport keep Node alive is (unclear: depends on the runtime); call `client.close()` before exit.

## 5. How it fails and recovers

- Network failure or timeout: `request` throws `network_error` or `timeout` (status 0). Status 0 errors never move a lane. When a home does not answer, the origin is asked again; a read goes to the new home once, a write only when it surely never left. Without a new one the home stays and the call fails.
- No answer to a write that left: `connection_lost` or `timeout` with `unsure`, it is never repeated by the SDK (`goesTwice` in `errors.ts` lists what may be).
- A new connection carries no call before the server answered on it once (`answered` in `transport.ts`): 2 s, up to 5 s when opening it was slow. A room tries its connections in order, each has 4 s for the answer to `hello`, the last one 10 s. A file is only given to a WebSocket when the server was heard on one in the last 40 s.
- A connection that heard nothing while a call waited its whole time counts as gone, the lane goes back to HTTP and that kind of connection rests for the lane.
- Server busy: 503 `busy` retried 3 times with random spread; after that `AnsekaiError("busy")`.
- Wrong server: 421 with a `home` that counts moves there and retries once.
- A message that can not be read is dropped alone (`readMessage`); a length above 16 MiB on TCP or WebTransport ends the connection. A listener of the game that throws is reported and stops nothing (`tell`).
- Failed road move: ignored, the old road stays.
- Lost live connection: `Connection.drop`/`lost` puts the lane back on HTTP and tells the listener; `Realtime` reconnects with back-off 1 s to 30 s and catches up by revision.
- Ended session: `not_signed_in` or `token_expired` runs `Auth.finish`, listeners hear a signed-out player.
- WebTransport not usable: it rests for a minute like every other connection, WebSocket is the fallback; a room needs a new ticket for every connection it tries, one that rests goes last.
- Why a connection failed decides who does without it (`Connection.failed`): no answer is the network, for every module; an answer that says no is for that module alone.
- Corrupt saved session: dropped on `restore`.
- A write is only given to a connection that was heard in the last 40 s on this network, or that answers a question first. One that falls silent again and again rests longer each time, up to 15 minutes (`Rests`).
- Nothing waits without an end: calls to a room have the time of a call (`Replies`), a file ends when it stands still (`watchFile`). Only an upload over HTTP has no end of its own, a browser doesn't tell how far it is.

## 6. Security boundaries

- **Trusted**: the server address given by the game and the headers of server answers (road hints). Hints are only used to pick a road among those the client can reach, never to run code.
- **Addresses of servers** (homes, rooms on another server, region probes, the stored home): `serverAddress` takes `http` and `https` without a user in them, and only `https` when the game was given `https`. Only the origin and the current home may name a home, the server of a room may not.
- **Checked**: `browserModes` keeps only `webtransport` and `websocket`; `setFileRoad` ignores invalid values; `Sealer` throws `unsupported_encryption` for an unknown cipher; link keys come only over TLS (links are used only if `keyExchange` is `tls`); the wire reader limits depth to 32 (`maxDepth`) and a number to 10 bytes; a sealed packet of the server counts once (`Sealer.accept`); times and places that are not finite numbers are never drawn; a broken body or saved JSON becomes null or is removed.
- **Not done here**: the SDK does not check the session expiry date, does not enforce data limits (value 12 KB, 100 keys, 32 subscriptions, key 1 to 128 chars; the server does) and does not dedup UDP resends (unclear: how the server dedups).
- The game key is sent as `X-Ansekai-Key` or `key=` in the URL of sockets; the token goes in `Authorization`.
- `link.ts` is Node only, loaded by dynamic import, never imported statically from browser reachable code.

## 7. Performance limits

| Setting | Value |
|---|---|
| HTTP timeout `defaultTimeoutMs` | 10000 ms |
| busy retries `maxBusyTries` | 3 |
| realtime ping / UDP ping | 20000 / 5000 ms |
| realtime reconnect | 1000 ms up to 30000 ms |
| match poll / `onAssigned` poll | 1000 / 2000 ms |
| region ping rounds | 3 |
| WebTransport open timeout | 4000 ms |
| wait for the origin at a start with a known home | 3000 ms |
| longest message on TCP or WebTransport | 16 MiB |
| late packets of a link that still count | 64 behind the newest |
| room clock smoothing / render delay | 0.2 / 0.1 s |
| Self packet header / tag | 25 / 16 bytes |
| UDP resend | 250 ms |
| first answer on a new connection | 2 to 5 s, 3 times what opening it took |
| a call waits for a move | 250 ms |
| rest of a connection that failed | 60 s |
| first question over UDP | filled to 1400 bytes |
| file piece WebSocket / ahead | 16 KiB / 1 MiB |
| file piece WebTransport | 64 KiB |
| datagram max | 1000 bytes |
| wire depth | 32 |

A connection can listen to 32 realtime paths at most. Big files are read as pieces from a `Blob` so they never sit whole in memory.

## 8. How it is tested

Tests are `test/*.test.mjs`, run by `npm test` (`tsc` then `node --test`). They use fake servers and fake sockets unless noted.

| File | What it covers |
|---|---|
| `auth.test.mjs` | login, saved and expired sessions, answers that come late, busy retries, timeout, errors, upgrade, forgotten password, proving and changing the email, road hints |
| `data.test.mjs` | Player Data, plugins, per-module wishes |
| `cache.test.mjs` | cache tier, ends, missing and taken keys |
| `content.test.mjs` | languages, ETag, offline, remote config |
| `files.test.mjs` | upload, download ranges, links, errors |
| `home.test.mjs` | home lookup, remembered home, 421 move, which addresses count |
| `link.test.mjs` | TCP and UDP against a server of the test: packets count once, broken ones are dropped, a link that ended or was forgotten is left, no link without a first answer, a write that never left |
| `swallowed.test.mjs` | networks that let a connection open and swallow what goes on it: writes arrive once, realtime, rooms and files go another way, and what dies under a file ends |
| `lost.test.mjs` | calls and files whose answer never comes: what goes again and what doesn't |
| `realtime.test.mjs` | subscribe, delivery, reconnect, ping, moves of the connection |
| `connection.test.mjs` | who does without a connection that failed, one module or all, and when it is tried again |
| `network.test.mjs` | a change of the network: what was heard before counts no more |
| `browser.test.mjs` | browser road choice: WebTransport then WebSocket, Node reaching UDP |
| `rooms.test.mjs` | current room, join, match, cancel, `onAssigned`, addresses of rooms and probes |
| `timeline.test.mjs` | `Timeline`, room clock and ping, binary format, datagram acks, broken packets |
| `websocket.test.mjs` | a quiet socket answers the ping of the server, a broken message ends nothing |
| `webtransport.test.mjs` | the pipe of a room over a session in memory |
| `live.test.mjs` | auth, data and realtime against a real server |
| `move.mjs` | helper, not run by the `*.test.mjs` glob (unclear: used by which test) |

Not covered by a named test: the module road and the file streams of `webtransport.ts`.

## 9. How to add or change

1. **New HTTP method** (for example `cache.exists`): add a line to `routes` in `transport.ts`; WebSocket and WebTransport need nothing (they send the method name). Add the method to the module class.
2. **New module** (for example `leaderboards`): new file with a class taking `Auth`, calling `auth.call("leaderboards.xxx", params)`; add it to `Ansekai` in `client.ts`; export in `index.ts`; add messages in `errors.ts`; add routes.
3. **New error message**: add the code and sentence to `messages` in `errors.ts`. A missing code shows "The server said <code>."
4. **New live road**: add the name to `Protocol` in `transport.ts`, write a `Transport` class with `listen`, an opener, wire it in the opener of `client.ts`, add to `reachable`, update `Connection.roads` for fallback order.
5. **New cipher on links**: add an entry to `ciphers` in `link.ts`; the server must offer it too.
6. **New room event**: handle it in `Room.event` (or `syncEvent` for `sync.*`), add to `Events` and the `listeners` object, export new types from `index.ts`.
7. **New room packet or wire value type**: change `packets` or `tags` in `wire.ts` only together with the server, never renumber; add `WebTransportPipe` method and handle it in `rooms.ts`.
8. **File chunking**: `filePiece` and `fileAhead` in `websocket.ts` (server limit 16 KiB per message) or the 64 KiB in `ModuleTransport.file`.
9. After any change: add a test in `test/`, add a line under Unreleased in `CHANGELOG.md`, run `npm test`.
