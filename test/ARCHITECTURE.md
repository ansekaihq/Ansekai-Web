# Architecture of web-tests (the tests and the example sites of the Web SDK)

Read [../guide/en/web-tests/README.md](../guide/en/web-tests/README.md) first for the words. Short version: **Ansekai** is the game backend (one **main** server plus **nodes**; each game lives on its **home** server). **Tsunagi** is its io_uring network engine. **Kumi** is the visual scripting tool that makes Luau code. A **module** is one backend service (auth, data, cache, storage, realtime, rooms, plugins, content). A **road** is how a module's calls travel (`http`, `websocket`, `webtransport`, in Node `tcp`/`udp`). A **plugin** is server-side Luau a client calls by name. A **room** is a live match run from a room template. Details per file are in [../guide/en/web-tests/part-1.md](../guide/en/web-tests/part-1.md) (examples) and [../guide/en/web-tests/part-2.md](../guide/en/web-tests/part-2.md) (open-world renderer and tests).

## 1. The parts and how they talk

```
 src/*.ts --tsc--> dist/*.js (index, wire, transport, errors ...)
                      ^                        ^
                      | import                 | import "/dist/index.js"
  test/*.test.mjs  ---+                        |
   |  fake fetch / FakeSocket / fake Room pipe |
   |                                  examples/{basic-site,fps,open-world}
   |                                     serve.mjs (static) -> browser
   |                                     app.js -> real Ansekai server
   +-- live.test.mjs, move.mjs: real server (env variables / argv)
```

- **test/** holds one file per SDK area: `auth`, `browser`, `cache`, `content`, `data`, `files`, `home`, `link`, `live`, `lost`, `realtime`, `rooms`, `timeline`, `websocket`, `webtransport`, plus the by-hand script `move.mjs`.
- **examples/** holds three small sites. Each has a `serve.mjs` that serves only `examples/` and `dist/`, and an `app.js` that imports `/dist/index.js`. They also carry Luau files (`mine.luau`, `arena.luau`, `profile.luau`, `isles.luau`) that you paste into the Panel; those run on the server.
- The only link between tests and the SDK is the compiled `dist/` folder. `tsconfig.json` compiles `src` into `dist`.

## 2. Main data flows

Fake-server test (almost every `*.test.mjs`):

```
test -> fake fetch (answers keyed by path) -> createClient({url, gameKey, storage: memoryStorage(), fetch})
     -> ansekai.<module>.<method>()
     -> SDK: POST /api/<module>/<action>  headers X-Ansekai-Key (+ Authorization: Bearer <token>)
     -> fake returns Response(status, JSON)
     -> test asserts: return value, recorded calls, memoryStorage contents
```

`alone(fetch)` wraps the fake and answers 404 to `GET /api/network/home`, so the SDK stays on the address it was given. `home.test.mjs` skips `alone` because it tests that lookup.

Realtime test: `globalThis.WebSocket` is replaced by `FakeSocket`. The SDK sends JSON calls (`{id, method, ...}`); the fake answers `{id, reply}` from `FakeSocket.answers[method]`; `socket.push(change)` delivers a server event. Timers (`setTimeout`, `setInterval`) are mocked with `t.mock.timers`.

Timeline and Room test: a `Room` is attached to a hand-made pipe (`open(format)`), the test pushes server events (json, binary with `WireWriter`, or datagrams) and checks what the room said (`said`).

Example flow (fps):

```
play() -> createClient -> auth.me/guest -> findArena -> rooms.join
room.on("state")   -> onState   (own HUD, others into Timeline)
room.on("message") -> onMessage (tracers, hits, feed, banner)
requestAnimationFrame(frame) -> move, room.input, draw
```

Open-world renderer flow: server `welcome` -> `World.welcome`; `state` -> `World.state`; `item`/`joined`/`left`/`chat` -> `addItem`, `addPlayer`, `removePlayer`, `say`; each `frame()` moves water, spins items, eases others, runs `moveMe`, renders.

## 3. State and where it lives

- **Memory only.** Tests keep state in closures (`calls` arrays, `FakeSocket.all`, `FakeSocket.answers`) and in `memoryStorage()`. Nothing is written to disk by the tests.
- **Browser `localStorage`** (examples): `ansekai.example`, `ansekai.ridgeline`, `ansekai.isles`, `ansekai.isles.character` (URL, game key, character). The SDK keeps `ansekai.<key>.session`, `ansekai.<key>.content.<lang>`, `ansekai.home.<key>` (names as seen in the tests).
- **Server side** (database, rooms, plugins) is outside this module. `live.test.mjs` and `move.mjs` write real data there (users, keys, realtime paths, module mode).

## 4. Threads and locks

Everything is single-threaded JavaScript on one event loop. There are no locks. Order comes from `await`, microtasks (`queueMicrotask` in `FakeSocket`) and timers. `node --test` runs each test file in its own process, so files do not share globals (so replacing `globalThis.WebSocket` in one file cannot hit another file). Tests inside one file run one after the other.

## 5. How it fails and recovers (what the tests prove)

- Server errors become `AnsekaiError` with `code` (and wait time). A body that is not JSON is still an error.
- 503 "full" is retried 3 times after the server's wait, then gives `busy` (`auth.test.mjs`).
- A request that is too slow times out (`timeoutMs: 20` in the test).
- A dead server on logout still clears the device.
- A broken saved session is dropped; an expired one says so once.
- Realtime: a lost connection reconnects after 1000 ms, listens again and reports deleted paths; a ping every 20000 ms shows a missed change; a ping with no answer restarts, a refusal does not.
- A module that refuses `http` moves the call to its own connection and sends it again.
- Home lookup: a remembered home that does not answer is asked about again.
- Content: offline keeps the last version; `304` keeps the version.

## 6. Security boundaries

- The tests trust nothing real: all answers are canned. They check that the SDK sends the game key and the token on the right calls, and that "needs a player" calls make zero requests.
- Examples never trust the browser. Rules live in Luau (`mine.luau`: prices and gold; `arena.luau`: speed, bounds, cooldown, shots checked against recorded history; `isles.luau`: world edge, max step, reach). The JS side moves freely on purpose.
- Other players' text is put in `textContent` (the `element` helper), never `innerHTML`.
- `live.test.mjs` and `move.mjs` use a Panel cookie and game key from the command line or env. Do not point them at a server you care about.
- `heightAt` in `open-world/world.js` is public and deterministic; the server never sends the map.

## 7. Performance limits

- Open-world: terrain mesh 320 x 320 (160 x 160 segments), water 900 x 900 (90 x 90), up to 220 trees and 70 stones, move message every 100 ms when the change is over 0.05, frame delta capped at 0.1 s.
- fps: move message 30 times a second (`sendEvery`), shot cooldown 0.12 s, range 120.
- Tests: `onAssigned` and `match` use real waits (2100 ms and 1200 ms); a slow machine may flake. Everything else is mocked and fast.

## 8. How it is tested

| Test file | Checks |
|---|---|
| `auth.test.mjs` | login, session store, errors, retry, timeout, guest, upgrade, forgotten password, proving and changing the email |
| `browser.test.mjs` | road choice for a browser (webtransport, websocket, http) |
| `cache.test.mjs` | cache module |
| `content.test.mjs` | texts, remote config, etag, offline |
| `data.test.mjs` | data and plugins modules |
| `files.test.mjs` | storage module |
| `home.test.mjs` | home server lookup, which addresses count |
| `connection.test.mjs` | which connection a module gets after one failed, with a fake opener and a fake `WebTransport` |
| `link.test.mjs` | TCP and UDP links against a small server of the test on 127.0.0.1 |
| `lost.test.mjs` | calls and files whose answer never comes: a raw server and a socket that takes a file and closes |
| `network.test.mjs` | what was heard before a change of the network, with a page that tells about one |
| `realtime.test.mjs` | realtime over `FakeSocket` |
| `swallowed.test.mjs` | networks that swallow a connection: a server of the test with HTTP, WebSocket and a UDP port that answers nothing |
| `rooms.test.mjs` | rooms, matching, addresses of rooms and probes, listeners that throw |
| `timeline.test.mjs` | `Timeline`, `Room` clock, binary wire format, broken packets |
| `websocket.test.mjs` | the WebSocket of the runtime against a raw server: ping, broken messages |
| `webtransport.test.mjs` | the pipe of a room over a fake `WebTransport` |
| `live.test.mjs` | real server; skipped without `ANSEKAI_URL` / `ANSEKAI_KEY` (the third test also needs `ANSEKAI_PANEL`) |
| `move.mjs` | by-hand road switching; not run by `npm test` |

Commands (from `package.json`): `npm test` = `tsc && node --test "test/*.test.mjs"`; `npm run example`, `npm run isles`, `npm run fps` build and start the example servers (ports 5173, 5174, 5175). The example code itself has no automated test (unclear: none was found).

## 9. How to add or change

- **Test for a new SDK call.** Copy the header of `cache.test.mjs` (`alone`, `session`, `client(answers)`), key `answers` by `/api/<module>/<action>`, log in with `ansekai.auth.login`, assert the return value and `calls.at(-1).body`, and add one "needs a player" test with zero calls.
- **Realtime or room test.** Add a `FakeSocket.answers["realtime.<method>"]` function, use `socket.push(...)` for server events and `t.mock.timers.enable` for reconnect and ping. For a room clock or binary state use `open(format)` with `WireWriter`.
- **Change the island.** Edit `heightAt`, `colorAt` or `makeScenery` in `open-world/world.js`; keep them pure.
- **New room message in open-world.** Broadcast it in `isles.luau`, add a `case` in `onMessage` in `open-world/app.js`, add a drawing method in `world.js`.
- **New wall in fps.** Add a box to `boxes` in `fps/arena.js` and the same box in the Kumi graph so `arena.luau` is regenerated. Do not edit the generated Luau.
- **New example.** Copy a `serve.mjs`, change `port` and `start`, add `index.html` and `app.js` importing `/dist/index.js`.
- **Pitfalls.** Build first. Check the skip count of `live.test.mjs`. Forgetting `alone` makes the SDK hit your fake with the home lookup.
