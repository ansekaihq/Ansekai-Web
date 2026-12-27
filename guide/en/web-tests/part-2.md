# web-tests — part 2: the open-world renderer and the SDK test files

## What this part is

Some words first. **Ansekai** is the game backend: one server (the **main**) plus other servers called **nodes**. Each game lives on one of them, its **home**. **Tsunagi** is the io_uring network engine under Ansekai. A **module** is one service of the backend (auth, data, cache, storage, realtime, rooms, plugins, content). A **room** is a small live match run by the server. A **plugin** is a Luau script on the server that a client can call by name. The **Web SDK** (`@ansekai/web`, repo Ansekai-Web) is the JavaScript client library. `createClient` builds a client. A **connection** is the road a module's calls travel on: plain `http`, `websocket`, `webtransport`, or in Node `tcp`/`udp`.

This part has two kinds of files. First, `examples/open-world/world.js`: the three.js drawing half of the "Isles" demo (a small multiplayer island game). It draws only. Everything that talks to Ansekai is in `app.js` next to it. Second, the test files in `test/`, in alphabetical order: `auth`, `browser`, `cache`, `content`, `data`, `files`, `home`, `link`, `live`, `move.mjs`, `realtime`, `rooms`, `timeline`, `websocket`, `webtransport`. They check the SDK without a real server by handing `createClient` a fake `fetch` (or a fake WebSocket) that returns canned answers.

All test files import from `../dist/index.js` (or `dist/wire.js`, `dist/transport.js`, `dist/errors.js`). That is the compiled output, so you must build first. `npm test` runs `tsc && node --test "test/*.test.mjs"`. Note that `move.mjs` does not end in `.test.mjs`, so it is never picked up by `npm test`.

## How it works from start to finish

The fake-server tests all follow one shape:

```
test -> build fake fetch (answers by path) -> createClient({url, gameKey, storage: memoryStorage(), fetch})
     -> call ansekai.<module>.<method>()
     -> SDK calls fake fetch with POST /api/<module>/<action>, headers X-Ansekai-Key (+ Authorization: Bearer <token>)
     -> fake returns Response(status, JSON)
     -> test asserts on the return value, on the recorded calls, and on memoryStorage contents
```

Almost every file wraps the fake fetch with `alone(fetch)`. The SDK first asks `GET /api/network/home` to learn where the game's home server is. `alone` answers 404 to that, which means "old server, stay where you were pointed". `home.test.mjs` does not use `alone`, because it tests exactly that lookup.

The open-world renderer flow:

```
app.js: new World(canvas, {move, pick})  -> World builds scene, terrain, scenery, water, starts the animation loop
server "welcome" message -> world.welcome(state, me)   (clears, adds me, items, players)
server "state" message   -> world.state(players)       (sets targets for others, corrects me if far off)
server item/player/chat  -> addItem/removeItem/addPlayer/removePlayer/say
each frame: frame() -> moveWater, spin items, ease others to targets, moveMe (input, move events, camera), render
```

## Files

### `examples/open-world/world.js` — three.js drawing of the isles, avatars, items and the local player movement

The only file here that is not a test. It imports `three` and exports `heightAt` and the class `World`. Terrain and trees come from a pure height function plus a hash, so every screen draws the same land without the server sending any map. Callers: `examples/open-world/app.js` imports `World` and uses `playerCount`, `welcome`, `state`, `say` and the constructor (grep confirmed). The `heightAt` export is not used by `app.js` (only by `world.js` itself).

#### Constants `walk`, `run`, `gravity`, `jumpSpeed`, `deepWater`, `pickReach`
Movement numbers: walking speed 7, running 12, gravity 28, jump speed 9, the lowest ground height a player may step onto (-1.4), and how far a pick reaches (2.6). `pickReach` is on purpose shorter than the room allows, "so a pick never fails because of lag" (comment in code). See the table below.

#### `hash(x, z)`
Cheap pseudo-random number between 0 and 1 from two numbers: `sin(x*127.1 + z*311.7) * 43758.5453`, keep the fraction. Same input always gives the same output. Used by `noise`, by `makeScenery` (where to put things) and by `place` (rotation). No side effects.

#### `noise(x, z)`
Value noise: take the hash at the four corners of the grid square around the point and blend them with a smooth curve (`fx*fx*(3-2*fx)`). Returns a soft number 0..1. Called by `heightAt` for hills.

#### `smoothstep(low, high, value)`
Clamps `(value-low)/(high-low)` into 0..1 and applies `t*t*(3-2t)`. Gives a smooth 0 to 1 step. Used by `heightAt`. Edge case: if `low == high` it divides by zero (not used that way here).

#### `islets`
A list of three small islands as `[centerX, centerZ, radius]`: `[92,-40,16]`, `[-88,-62,13]`, `[-30,96,11]`.

#### `heightAt(x, z)` (exported)
Ground height under a point; the sea is at 0. Steps: distance from the middle; hills = two noise octaves (0.65 at scale 0.035, 0.35 at scale 0.09); `land` fades from 1 to 0 between distance 42 and 76; the main island height is `land * (1.8 + hills*9 + 11*exp(-d^2/500))` minus `(1-land)*7` (seabed). Then each islet may raise the height with `max`. Returns a number, below 0 is sea floor. Pure function, no side effects. Called by the terrain, scenery, items, avatars, movement and camera code in this file. Because the server never sends the map, any other code that wants to match must use the same function.

#### Colors `sand`, `grass`, `deep`, `rock`, `snow`, `seabed`
`THREE.Color` objects: `#ecd3a0`, `#7fbf6a`, `#5e9f58`, `#a49a8c`, `#f4f1ea`, `#d9c08c`.

#### `colorAt(height, color)`
Writes into `color` the terrain color for a height: below 0.2 seabed; below 1.6 sand; below 7 grass blending to deep green; below 12.5 deep green blending to rock; above, rock blending to snow over 2 units. Returns the same `color` object (it mutates it to avoid allocating). Called by `makeTerrain`.

#### `makeTerrain()`
Builds a 320 x 320 plane with 160 x 160 segments, turns it flat, sets every vertex height with `heightAt`, fills a per-vertex color attribute with `colorAt`, computes normals, converts to non-indexed (so flat shading shows facets) and returns a `Mesh` with a `MeshStandardMaterial` (vertexColors, flatShading, roughness 0.95) that receives shadows. Called once in the `World` constructor.

#### `makeScenery()`
Returns a `Group` of three `InstancedMesh` sets: tree trunks, tree crowns (cones), stones. It tries 900 candidate points from `hash(index, 1)` and `hash(index, 2)` over a 300-wide square. A point becomes a tree if its height is between 2 and 9.5 and it is more than 6 away from `(0, 46)` (the landing spot, so no tree stands on the spawn). Trees stop at 220. Otherwise, above 0.4 and with `hash(index,4) > 0.7`, it may become a stone (max 70). The inner `place(mesh, list, lift)` writes one matrix per item (random yaw, scale, lifted by `lift*size`), turns on shadows and adds the mesh to the group. Same result on every screen because all inputs are hashes. Once per `World`.

#### `makeWater()`
A 900 x 900 plane with 90 x 90 segments, a see-through blue material (opacity 0.82). It stores a copy of the original vertex positions in `mesh.userData.base` for `moveWater`.

#### `moveWater(water, time)`
Sets each vertex height to a sum of a sine and a cosine of position and time (amplitude 0.12 each) and flags `needsUpdate`. Only visual. Called every frame from `frame`. Cost grows with vertex count (91 x 91 vertices) per frame.

#### `nameTag(name, color)`
Draws a rounded label on a 256 x 64 canvas (a dot in the player's color plus the name, text squeezed to fit 240 wide) and returns a `Sprite` using it as a texture, scaled 4 x 1, 3.1 above the avatar. Creates a canvas and a texture each call. Called by `makeAvatar`.

#### `bubble(text)`
Same idea for a chat bubble: 512 x 96 canvas, text cut to 33 characters plus an ellipsis when longer than 34, white rounded box with a little tail, sprite scaled 6 x 1.125 at height 4.3. Called by `World.say`.

#### `makeAvatar(name, color)`
A `Group` with a capsule body, a torus scarf and a cone hat in the player's color, a dark box for the eyes, and the name tag. Body and hat cast shadows. Called for me in `welcome` and for others in `addPlayer`.

#### `makeItem(kind)`
Returns a mesh for a pickable: `"crystal"` is a glowing cyan octahedron; any other kind is a pink open cone (used as the other item kind, a shell). (unclear: the name of that other kind is not in this file.) Casts shadows. Called by `addItem`.

#### class `World`
Owns the renderer, scene, camera, all avatars and items, input and the local movement.

##### `constructor(canvas, events)`
`events` is an object with `move(x, z, angle)` and `pick(id)` that `app.js` supplies. It makes a `WebGLRenderer` (pixel ratio capped at 2, soft shadows), a scene with background and fog `#9fd3e6`, a perspective camera (fov 55, far 600), a sun (directional light with 2048 shadow map, shadow box +-60) and a hemisphere light, then adds terrain, scenery, water. State fields: `me`, `myId`, `others` (Map id to avatar), `items` (Map id to mesh), `keys` (Set of key codes), `yaw`, `pitch` 0.42, `distance` 13, `velocityY`, `lastSent`, `asked` (Map of item id to last pick time), `clock`, `typing`. Then calls `listen`, `resize` and starts `renderer.setAnimationLoop` calling `frame`. Side effect: needs a browser (`window`, `document`, WebGL).

##### `listen(canvas)`
Adds listeners. `resize` resizes. `keydown` is ignored while `this.typing` is true (so typing a chat message does not move you), otherwise adds the key code; key `E` calls `pickNearest(Infinity)`. `keyup` removes the key; `blur` clears all keys so nothing sticks. Pointer drag on the canvas turns the camera: yaw by 0.006 per pixel, pitch by 0.004 per pixel clamped 0.12..1.2 (uses pointer capture). Wheel changes `distance`, clamped 6..30. Listeners on `window` are never removed (one World per page is assumed).

##### `resize()`
Sets renderer size to the window (without touching CSS), updates camera aspect and projection.

##### `welcome(state, me)`
Called when the room sends the whole world (`app.js`, on its welcome message). Calls `clear()`, remembers `state.you` as `myId`, builds my avatar from `me.name`, `me.color`, puts it at `state.x`, `state.z` on the ground, faces it toward the land, sets `placed = false` so the camera jumps instead of sliding, then adds every item in `state.items` and every player in `state.players` (each only if it is an array).

##### `clear()`
Removes all other avatars, items and mine from the scene and empties the maps; `me` becomes null. Note: it does not clear `myId`, bubble timers or `asked`.

##### `addPlayer(player)`
Ignores me and ones already known. Makes an avatar at the player's position, rotation `player.a ?? 0`, and stores `userData.target` for smoothing. Called from `welcome` (and from `app.js` when someone joins, unclear: not read in this task).

##### `removePlayer(id)`
Removes that avatar from scene and map if it exists.

##### `state(players)`
`players` maps id to `[x, z, a]`. For me: if my local position is more than 6 away from the server's, snap to the server (the room did not accept my moves); otherwise leave my local prediction alone. For others: set the smoothing target. Unknown ids are ignored.

##### `addItem(item)`
Makes the item mesh at `item.x, item.z` 0.6 above the ground, stores `id`, `kind`, base height and a random phase for bobbing, adds it to `items` and the scene.

##### `removeItem(id)`
Removes the mesh and also forgets the pick request in `asked`.

##### `say(id, text)`
Shows a bubble above me or another player for 5 seconds. A previous bubble and its timer are removed first. If the avatar is unknown, does nothing. Edge case: if the avatar is removed meanwhile, the timer still fires but is harmless.

##### getter `playerCount`
Others plus one if I exist. `app.js` shows it.

##### `pickNearest(reach)`
Finds the item closest to me (flat distance). If it is within `min(reach, pickReach)` and was not asked in the last 1000 ms, records the time and calls `events.pick(id)`. So a pick message goes at most once a second per item. `E` passes `Infinity` (then only `pickReach` limits); walking passes 1.6 (auto pickup).

##### `frame()`
Per-frame callback. Delta time capped at 0.1 s (so a hidden tab does not jump). Moves the water, spins items (crystal 1.6 rad/s, others 0.6) and bobs them, eases each other avatar toward its target with `blend = 1 - exp(-delta*12)` (frame-rate independent), turning by the shortest angle, and sets its height from `heightAt` but never below -0.9. Calls `moveMe` if I exist, then renders.

##### `moveMe(delta)`
Reads WASD/arrows into forward/side, builds the walking angle from camera yaw, speed `run` with Shift else `walk`. The step is taken only if the target is above `deepWater` and within 118 of the center. Rotates smoothly. Jump on Space only when on the ground, gravity each frame, never below ground (min -0.9). Calls `pickNearest(1.6)`. Sends a move through `events.move` at most every 100 ms and only if I moved more than 0.05 or turned more than 0.05, values rounded to 2 decimals. Finally places the camera behind me (kept 1 above ground, at least 0.8), smoothed except on the first frame, aims at me and moves the sun with me so shadows stay near. Side effect: network call via `events.move`.

### `test/auth.test.mjs` — the auth module: login, session storage, errors, retry, timeout, guest

Helpers first: `alone`, `player`, `fakeServer(answers, headers)` (records each call as `{path, ...init, headers}`; an answer that is an `Error` is thrown, so it simulates a network failure; otherwise returns the answer's body and status with the given headers) and `client(answers, storage)`. Session storage key is `ansekai.key.session` (`ansekai.<gameKey>.session`).

#### `login keeps the session and sends the key`
Login returns the player, sets `currentPlayer`, token is available, call has header `X-Ansekai-Key` and body `{email, password}` to `/api/players/login`.

#### `a saved session comes back and goes with the token`
Register on one client, then a new client with the same storage: `currentPlayer` starts null, `me()` sends `Authorization: Bearer t` and fills `currentPlayer`.

#### `an unknown session ends without an error`
Server answers 401 `not_signed_in`: `me()` returns null and the stored session is deleted.

#### `an expired session says so once and signs out`
401 `token_expired`: `me()` rejects with that code and status, session and `expiresAt` cleared, storage cleared, listener told null, and a second `me()` returns null quietly (no more error).

#### `login tells when the session ends`
`expiresAt` from the server becomes a `Date`.

#### `a session without an end has no date`
`expiresAt: null` gives `null`.

#### `a server problem doesn't sign the player out`
A 500 rejects with `server_error` but the token stays.

#### `a broken saved session is dropped`
Storage holds `not json`: `me()` returns null and the entry is removed.

#### `logout clears the device even if the server is gone`
Fetch throws `TypeError`: `logout()` rejects with code `network_error` but the local player and storage are cleared anyway.

#### `errors carry the code and the wait`
429 with `retryAfter: 30` gives an `AnsekaiError` with `code`, `status`, `retryAfter`, and a message matching `/Too many/`.

#### `a body that isn't JSON is still an error`
502 with `<html>` rejects with code `server_error`.

#### `a full server is asked again after its wait...`
Two 503 `busy` answers with `Retry-After: 0.01` then success: `guest()` succeeds after 3 requests. So the SDK retries on 503 using the header.

#### `a server that stays full gives busy after a few tries`
Always 503: rejects with `busy` after exactly 4 requests (one try plus three retries).

#### `a slow server times out`
The fake never answers but rejects on abort. `timeoutMs: 20` gives code `timeout`. A `setInterval` keeps Node alive during the wait (no socket is open, so Node would otherwise exit before the timer fires); it is cleared afterwards.

#### `listeners hear every change and can leave`
`onChange` is called at once with the current value (null), then on login and logout; after calling the returned stop function it hears nothing more. Expected list: null, email, null.

#### `the url can end with a slash`
`http://game.test/` still calls `/api/players/login` (no double slash).

#### `a client needs a url and a key`
Empty url makes `createClient` throw `AnsekaiError`.

#### `a client that can't move stays on http and remembers the wish`
Response header `X-Ansekai-Protocol: udp`: `preferredProtocol` becomes `udp` but `protocol` stays `http` (in this test the move fails) and the login is not broken.

#### `no header means http is the right road`
Both `preferredProtocol` and `protocol` are `http`.

#### `a refused call still says where the module wants the client`
Even a 401 carries the header, so `preferredProtocol` is `udp`. Calls `close()` at the end.

#### `a guest becomes an account and stays signed in`
`guest()` (201) then `upgrade(email, password)` sends the guest's bearer token to `/api/players/upgrade`, the player becomes the account, the token stays `g`, listeners see the account.

#### `an upgrade needs a player`
`upgrade` without a session rejects `not_signed_in` and sends no request.

#### `an error that comes late from the session before leaves the new one alone`
`me` and a call of data are answered with `token_expired` after another guest signed in: the call fails and the new session stays.

#### `a sign in that a sign out or a newer one overtook signs nobody in`
The answer comes after a `logout`, then after another `guest`: it throws `aborted`.

#### `an upgrade that ends late doesn't rename the player who is here now`
The answer of the old guest changes nothing of the new one.

#### `a forgotten password is set anew with a ticket and a code, without a session`
`forgotPassword("hero@example.com", "tr")` sends `{ email, locale: "tr" }` to `/api/players/forgot` and gives the ticket. `resetPassword` sends ticket, code and password to `/api/players/reset` and returns nothing. Nobody is signed in after it.

#### `a code that is wrong is an error with its name`
400 with `wrong_code` rejects with an `AnsekaiError` of that code.

#### `a proven email changes the player and keeps the session`
`verifyEmail` without a session rejects `not_signed_in`. After a login it gives the ticket, `changeEmail` gives `{ ticket, currentCode }` and sends the language of the runtime as `locale`. `confirmEmail` sends ticket, code and `currentCode` with the token of the session; the player is the new one, the saved token stays, and the listener hears the new email.

#### `me brings what changed on another device and tells no listener`
The answer of `me` has `verified: true`: `currentPlayer` and the saved session have it too, and the listener heard only the player from before.

### `test/browser.test.mjs` — how `Connection` picks a browser road (webtransport / websocket / http)

Uses `Connection` from `dist/transport.js` directly. Idea: a module set to TCP or UDP names the roads a browser may use instead (the "browser" list); the connection tries them in order. Helpers: `settle()` waits 10 ms (the move to another road happens in the background after the first call); `road(protocol, answer)` makes a fake road with `send` and `close`; `opener(failing)` returns `{asked, open}` where `open(protocol)` records the protocol and throws `AnsekaiError("network_error")` if it is in `failing`. The third `Connection` argument is the list of roads this runtime can open.

#### `a browser takes webtransport for a udp module and falls back to the websocket`
Webtransport fails, so asked order is `["webtransport","websocket"]`, `protocolOf("data")` is `websocket`, `preferredProtocolOf("data")` stays `udp`.

#### `only the websocket when the module names only that`
Only `["websocket"]` is opened.

#### `a browser without webtransport skips it`
If the runtime cannot open webtransport, only websocket is asked.

#### `a server that names nothing for browsers leaves them on http`
No `browser` list: nothing opened, still `http`.

#### `node reaches udp itself and ignores the browser list`
A runtime that can open `udp` opens `udp` and does not use the browser list.

#### `a module that only takes udp lets the browser in on its fallback and the call goes again there`
The http road throws an `AnsekaiError("wrong_connection", 403)` carrying `protocol` and `browser`. The connection opens websocket and re-sends the call there; the result comes from the websocket and `protocolOf("data")` is `websocket`.

### `test/cache.test.mjs` — the cache module

Helpers: `alone`, `session`, `entry`, `client(answers)`. Login is answered automatically by the fake, other paths come from `answers`.

#### `the cache needs a player`
`cache.get` without login rejects `not_signed_in` and makes no request.

#### `the tier and the end go to the server`
`set(key, value, {tier, ttl})` posts `{key, value, tier, ttl}` to `/api/cache/set` and returns the entry; `increment("hits", 2, {tier})` posts `{key, by, tier}` to `/api/cache/increment`.

#### `missing keys and taken keys are answers, not errors`
`get` on 404 `key_not_found` returns null (and the `shared: true` option goes in the body); `delete` on 404 returns `false`; `setIfAbsent` on 409 `key_exists` returns `false` and sends `onlyIfAbsent: true`.

### `test/content.test.mjs` — localization texts and remote config (content module)

Helpers: `bundle` (version 3, language `tr`, texts with `{price}` placeholder, config values), `client(answer, storage)` where `answer(count, headers)` decides each response, `fresh()` (200 with `ETag: "abc"`). Storage key seen: `ansekai.content.key.tr` (`ansekai.content.<gameKey>.<language>`).

#### `texts and config of the language`
`load("tr-TR")` returns true, calls `/api/content?language=tr-TR` with the key header; `language` is `tr` (server's answer), `version` 3. `text(key, vars, fallback)` substitutes `{price}`, returns the key itself if missing, or the fallback. `has`, `config(key, default)`: returns the server value only when its type matches the default's type (a number default and a text value falls back to the default); missing returns default.

#### `the next start sends the etag and keeps the version on 304`
A second client with the same storage sends `If-None-Match: "abc"`; on 304 the kept bundle is still used and `load` returns true.

#### `offline the kept version stays, with nothing kept the game shows its own texts`
Network error: with a stored bundle `load` returns true and texts work; with none it returns false and the fallback text is used.

#### `nothing published is no error and forgets an old version`
404 `no_content`: `load` returns false and the stored bundle is deleted.

#### `a wrong key fails`
401 `invalid_key` rejects with that code.

#### `a game on another server is asked there`
421 `wrong_home` with a `home` URL: the call is repeated on `home.test` and succeeds.

### `test/data.test.mjs` — the data module and the plugins module

Helpers as above; the fake also returns the answer's `headers`.

#### `data needs a player`
No request is made before sign-in.

#### `a read sends the token and gives the entry`
`data.get("gold")` posts `{key}` with `Authorization: Bearer abc`.

#### `a missing key is null, other errors stay errors`
404 `key_not_found` gives null; 409 `version_conflict` on `set(..., {version: 1})` rejects.

#### `the version and the other player go to the server`
`set` sends `{key, value, version}`, `list({playerId})` sends `{playerId}` and returns the entries array, `increment("gold")` sends `{key, by: 1}` (default step 1).

#### `a session that the server ended signs the player out`
401 `token_expired` on `data.list` rejects with `AnsekaiError` and `auth.currentPlayer` becomes null.

#### `every module keeps its own wish`
`X-Ansekai-Protocol: udp` on the data answer: `preferredProtocolOf("data")` is `udp` while `"auth"` stays `http`.

#### `a plugin call sends the token and gives the result`
`plugins.call("buy", {item})` posts `{name, params}` to `/api/plugins/call` and returns the `result` field.

#### `a fail of a plugin arrives as an error with its code`
422 `not_enough_gold` rejects with that code and status.

#### `a public plugin works without a player`
`plugins.call` does not need sign-in; no `Authorization` header is sent.

#### `a plugin with its own settings gets its own road`
Header `X-Ansekai-Lane: plugin:1` plus a protocol makes that plugin its own lane: `preferredProtocolOf("plugin:1")` is `websocket` while `"plugins"` stays `http`. (A "lane" here is the name the SDK keeps a road under.)

### `test/files.test.mjs` — the storage module (files)

The fake records `method`, `query` (search params), `headers` and raw `body`; an answer can be `raw` text.

#### `an upload needs a player and sends the bytes as they are`
Without login, rejects `not_signed_in`. With login: `upload(bytes, {name, access})` goes to `/api/storage/upload` with query `{name, access}`, raw body, and `Content-Type` `application/octet-stream` for bytes, `text/plain; charset=utf-8` for a string, the blob's own type for a `Blob`. `replace(id, blob)` uses query `{id, name: ""}`.

#### `a download gives bytes and asks for a range`
`text(id)` returns the body; the id is in the query; without a player no `Authorization` header is sent (public files). With `range: {offset: 10, length: 5}` the header is `Range: bytes=10-14`.

#### `errors keep their codes, a missing file is null`
`download` of a 404 rejects `file_not_found`; `info` of a 404 returns null.

#### `links carry the address of the server`
`url(id, {expiresIn: 60})` posts to `/api/storage/url` and returns the full address `http://game.test/...` (the trailing slash of the base is handled). `publicUrl("abc")` builds `.../api/storage/file?id=abc&key=key` locally with no request.

#### `changes need a player`
`delete` without login rejects; `update(id, {access})` posts `{id, access}`; `list({limit})` returns `{files, next}`; `move(id, folder)` posts `{id, folder}`; `upload` with `folder` puts it in the query.

### `test/home.test.mjs` — finding the game's home server

Does not use `alone`; `network(servers)` is a fake of several servers keyed by origin and records `origin+path` of every call. A server missing from the map throws `TypeError("fetch failed")` (like a dead server).

#### `the client asks where its game lives and goes there`
First `GET /api/network/home` on the given address, then login on the returned home; home is saved in storage under `ansekai.key.home` (`ansekai.<gameKey>.home`) with the address the game was given, without a trailing slash.

#### `a remembered home works while the address the game was given is down`
The lookup fails, the call goes to the saved home and the note stays.

#### `a new start asks again and what the address the game was given says replaces the remembered home`
A saved home is replaced by the one of the answer; an empty `home` or a 404 sends the calls to the given address and the note goes.

#### `a note of another address, of an older version or of another shape isn't used`
Such notes are removed and the calls stay on the given address.

#### `an address counts only as http or https without a user, and as https when the game was given https`
`serverAddress` with good and bad values.

#### `a home over plain http doesn't count for a game that was given https`
In the lookup, in the 421 of a call and in the one of content: no request leaves for it, the error is `wrong_home`.

#### `the server of a room names no home`
A 421 of options with `fixed` moves nothing.

#### `a server that says the game is elsewhere sends the call there once`
Lookup is 404, then the login gets 421 `wrong_home` with `home`; the call is repeated once on that home.

#### `a home that stops answering is asked about again, a read goes to the new one at once and a write the next time`
The home dies while the game runs. The client asks the original address for the home and saves the new one. A read goes there at once; a write fails with `unsure`, because a browser doesn't say whether it reached the server that went away, and the next one goes to the new home.

#### `a home that misses one call is kept while the address the game was given is down`
Neither answers once: the error is `network_error`, the note stays and the next call goes to the home.

#### `a game of the main stays on the address it was given`
An empty `home` means the game lives on main: the client stays on the given address.

### `test/link.test.mjs` — TCP and UDP links against a server of the test

`Peer` is the server side of a session: `seal(counter, kind, id, body)` makes a packet with any counter, `open` reads one of the client, `alive(packet)` answers what a new link asks first, `http(ports)` gives the options whose fetch hands the session out.

#### `a packet of the server counts once over udp, a late one still counts`
Counters 1, 4, 3, 2, 3, 2, 1, 0, 70, 7, 6, 7, 71: each counts once, 6 is 64 behind 70 and too late.

#### `a message that can't be read ends neither the link nor the process, a length no packet has ends the link`
Broken JSON, noise and a reply without a body over TCP: the next change still arrives. A frame of 4 GiB closes the link and `lost` is called.

#### `a link over tcp that ends lets its calls go at once, a write says that it may have run`
The server closes under a write and a read: `connection_lost` with `unsure`, and `network_error`. A call after that is refused at once.

#### `a link the server forgot is left: after five quiet minutes, and after a call that heard nothing at all`
The clock goes five minutes on and the link is `stale`. A server that answers nothing but the first question: the call times out and the owner hears `lost`.

#### `a link takes no call before the server answered on it: not where every packet is swallowed, and not where only the big ones are`
Two UDP ports and a TCP server that answer nothing: `openLink` ends with `no_answer` in a few seconds, no call was sent.

#### `a slow way to the server gets longer for the first answer`
The session takes a second and the answer 2.3 seconds: the link is there.

#### `a write that never left over tcp says so`
The server reads nothing, 30 MB wait in front of a write and the connection breaks: both are a `network_error` that isn't `unsure`.

### `test/connection.test.mjs` — which connection a module gets after one failed

`modules(open)` is a `Connection` with an opener of the test, `browser(t, slow, info)` a client with a fake `WebTransport`, `skip(t)` moves its clock. The tests: an answer that refuses one module leaves the connection to the others, one the network swallows is tried for no module until a minute is over, a connection that falls silent again and again rests longer each time, a first answer that comes too late once and a server that was away for a moment don't turn WebTransport off, and a second file doesn't cut the first one off a session whose line is full.

### `test/network.test.mjs` — another network

The test is the page: it puts `addEventListener` and `navigator.connection` there before it loads the SDK. `offline`, `online` and another `type` forget what was heard, a new guess of the speed doesn't, and an upload after a change asks again.

### `test/lost.test.mjs` — calls and files whose answer never comes
Calls and files whose answer never comes, against a raw server of the test and a `FileSocket` that takes bytes and closes.

#### `over http a write that reached the server goes once and says so, one that never left says that too`
The server takes the request and closes: `connection_lost`, `unsure`, and it came once. With the server gone the next one is a `network_error` that isn't `unsure`, Node knows that no connection opened.

#### `a file that left whole goes once, one that didn't goes over http`
The socket closes after the last byte: `connection_lost` and no second upload. It closes after the first piece: the file goes over HTTP.

### `test/live.test.mjs` — tests against a real server (skipped unless set)

Reads env vars `ANSEKAI_URL` and `ANSEKAI_KEY`; every test has `skip` unless they are set. No fake `alone` here.

#### `the whole auth flow on a real server`
Register (unique email from `Date.now()`), `me`, duplicate register gives `email_taken` 409, logout then `me` is null, wrong password `invalid_credentials`, login again, wrong game key gives `invalid_key` 401.

#### `the whole data flow on a real server`
Register, `get` missing is null, `set` with `version: 0` makes version 1, a second `version: 0` gives `version_conflict`, `increment` gives 5 then 7, `list` gives keys `coins`, `hero`, `delete`, `close()`.

#### `a change reaches a listener on a real server`
Also needs `ANSEKAI_PANEL` = `"<panelUrl> <gameId> <cookie>"` (space separated). The helper `write(path, value)` posts to the panel `/api/game/realtime/set`. The test writes `root/one`, subscribes, expects `[1]` within 200 ms and `protocolOf("realtime")` to be `websocket`, writes `root/two`, expects `[1, 2]`, and `realtime.get` returns 2. The small helper `later(ms)` is a sleep. `t.after` closes the client. Side effect: writes real data on the target server.

### `test/move.mjs` — a by-hand script, not an automatic test

Run: `node move.mjs url panel-cookie game-id key` (the code reads argv as url, panel base address, cookie, game id, game key; the header comment says "url panel-cookie game-id key", so a panel address argument exists in the code but is not in the comment). It registers a player, then flips the `auth` module's mode in the panel (`setMode` posts to `/api/game/module` with delivery `reliable`, encryption `chacha20_poly1305`, key exchange `tls`) through `udp`, `tcp`, `udp`, `http`, and checks after each that `preferredProtocol` equals the mode and `protocol` follows (the client must move roads by itself). Then it checks that errors (`invalid_credentials`) and logout still work on udp, calls `close()` and checks the protocol goes back to `http`. Prints progress lines and `ok`. Writes data on a real server. Not run by `npm test`.

### `test/realtime.test.mjs` — the realtime module over a fake WebSocket

#### class `FakeSocket`
Stands for the server side of a WebSocket. Static `all` (every socket opened) and `answers` (per method, a function from the call to a reply, or the string `"silent"` to not reply). Constructor records the URL and fires `open` in a microtask. `send(text)` records the JSON call, finds the reply (default `{status: 200, body: {}}`) and replies with `{id, reply}`. `push(change)` delivers a server event `realtime` (with `deleted: false` unless overridden). `close()` sets `readyState` 3 and fires `close`. The question of a new connection (`[]`) is answered and not recorded.

Other helpers: `node(path, value, version)`, `wait(ms)`, `client(fetch)`, and `beforeEach` (resets sockets, sets a default `realtime.subscribe` answer with revision 1, installs `FakeSocket` as `globalThis.WebSocket`) and `afterEach` (restores the real one).

#### `get works without a player and a missing path is null`
`realtime.get` calls `/api/realtime/get` with no `Authorization`; 404 `path_not_found` returns null.

#### `set needs a player`
Rejects `not_signed_in`.

#### `subscribe opens a socket with the key in the address and shows what is there`
Subscribing opens `ws://game.test/api/socket?key=the+key&module=realtime`; `protocolOf("realtime")` is `websocket`, `"auth"` stays `http`; the current entries from the subscribe reply are given to the listener as `{path, value, deleted:false, revision}`.

#### `changes reach the right listeners once and old ones are dropped`
Listeners are by path prefix (`config` hears `config/version` and `config/other`, not `configs`). A repeat of the same revision and an older revision are dropped. Only one socket is used.

#### `the last stop closes the socket, a listener that left hears nothing`
Calling the stop function of the last subscription closes the socket (readyState 3) and the protocol goes back to `http`.

#### `one of two stops only asks the server to forget that path`
Sends `realtime.unsubscribe` with `params.path` and keeps the socket open.

#### `a lost connection comes back, listens again and reports what was deleted`
Mocks `setTimeout`. After a close, the protocol drops to `http`, and after 1000 ms (tick) a new socket opens and subscribes again. The new snapshot is compared with the old: changed `a/1` is reported, and `a/2` that is gone is reported as `deleted: true` with null value.

#### `a ping shows a change that went missing`
Mocks `setInterval`; after 20000 ms the client sends `realtime.ping`; if the revision is ahead it sends `realtime.sync` with `since` = its own revision (1) and delivers the returned changes.

#### `a listen that stops and starts again at once hears every change and comes back after a cut`
One listener stops before its connection is there and another starts at once, like an effect of React in development: one socket stays, changes arrive, and a cut is followed by a new connection.

#### `a listen that stops before its connection is there leaves none open`
The socket that opens for nobody is closed and nothing is asked on it.

#### `another listener on a path starts with what is there now, the first one hears nothing twice`
Two listeners on one path, then a change both hear.

#### `a change that got lost comes although another path was asked for after it`
Nobody tells of a change under `a`, then `b` is listened to and knows the newer revision: the next ping still asks `realtime.sync` from where `a` stood, once.

#### `a game that counts from the beginning again is heard again`
The revision goes from 90 to 2: every path is asked for again and small revisions count.

#### `a call on the connection a module leaves still gets its answer`
An answer moves the module to HTTP while a write waits on the socket: the write gets its answer there, isn't sent over HTTP, and the socket closes after it.

#### `a write whose connection broke says that the server may have done it, a read doesn't`
The socket closes under both.

#### `a ping that gets no answer starts over, a refusal doesn't`
A ping refused with `sdk_disabled` (403) leaves the socket open (it is an answer, not silence). (The title also says a missing answer restarts the connection; that half is not asserted here.)

#### `a server that wants http doesn't end a live connection`
A reply carrying `protocol: "http"` changes `preferredProtocolOf` to `http` but the live socket stays open and `protocolOf` stays `websocket`.

#### `a module that refuses http moves the call to its connection and sends it again`
HTTP gives 403 `wrong_connection` with header `X-Ansekai-Protocol: websocket`; the SDK opens the websocket and re-sends the call there; only one HTTP request was made.

#### `a connection that can't be reached gives the error once`
Same refusal naming `udp`, which a Node client cannot reach here: the call is not sent twice and the error `wrong_connection` surfaces.

### `test/rooms.test.mjs` — the rooms module (matching)

#### `rooms need a player`
`current` and `join` reject `not_signed_in`, no request.

#### `the current room comes from the server`
`rooms.current()` returns `room`, with the bearer token.

#### `a join that is refused gives its code`
409 `room_full`.

#### `a room on an address that doesn't count isn't joined, its ticket goes nowhere`
`http`, a user in the address and `wss` for a game on `https`: `invalid_url`, and no request to that host.

#### `a region is only measured at an address that counts`
A probe over plain `http` is skipped, the region with an `https` probe wins.

#### `a listener that throws stops neither the others nor the wait for a room`
`auth.onChange` and `onAssigned` with a listener that throws: the login and the other listener work, the errors go to `console.error`.

#### `onAssigned tells about a room once`
It polls `/api/rooms/current` (the test waits 2100 ms, so the poll gap is at most about 2 seconds, unclear: exact value is in the SDK source). When a room appears, the callback hears it once; stop ends it.

#### `match waits in the closest region until a room opens`
`match("arena")` asks `/api/rooms/regions`, picks the default region (`Europe`, since the probe is empty), posts `{template: "arena", region: "Europe"}` to `/api/rooms/match`, then polls `current` until a room shows up; returns the room.

#### `a stopped match leaves the line`
Aborting the `signal` rejects `aborted` and the SDK posts `/api/rooms/cancel`.

#### `a wait in line stops while a call of it is on its way`
The question for the room never gets an answer: the abort ends the wait at once and leaves the line.

#### `a wait that is stopped before it asked for a place asks for none`
No `rooms.match` and no `rooms.cancel` goes out.

#### `a region that never answers doesn't hold the others up`
One region hangs, the other one is chosen after the wait of a ping.

### `test/timeline.test.mjs` — `Timeline`, `Room` clock and the binary wire format

Imports `Room`, `Timeline`, `Vector3`, `lerp` and, from `dist/wire.js`, `WireReader`, `WireWriter`, `packets`. `info` is a fake room description. `open(format)` builds a `Room`, attaches a fake pipe (`say`, `input`, `pong`, and `ack` only for `datagrams`) and returns `{room, said, push, packet}`: `push` sends a JSON event, `packet` a binary packet.

#### `a timeline gives the two snapshots around a time`
`at(t)` returns null when empty; snapshots can be pushed out of order (they are kept sorted); `at(10.15)` gives `before`, `after` and `amount` so that `lerp` gives 3; before the first time it returns the first, after the last the last; `latest()` is the newest.

#### `a time that is no number has no place in a timeline`
`NaN` and `Infinity` are not kept, `at(NaN)` gives the last snapshot.

#### `a timeline keeps a second`
Pushing times 0..3 in steps of 0.5 leaves `at(0).before` equal to 2: old snapshots older than about one second are dropped.

#### `a room learns its clock and its ping from the pings and answers them`
A `room.ping` event with the server time sets `serverTime()` (here 100 s ahead) and the client answers with a pong carrying the same time; a ping with `rtt` sets `room.ping`; `renderTime()` is `serverTime()` minus 0.1 by default (others are drawn a tenth of a second behind) or minus the given delay.

#### `the binary format carries every value and a vector`
`WireWriter().value(...)` then `WireReader.value()` round-trips text (with non-ASCII), negative ints, floats, a big number, an array with booleans and null, and a `Vector3` (still an instance).

#### `a number of the binary format that never ends, or is longer than the packet, is refused`
Varints of more than 10 bytes throw, so does a text longer than the packet; whole numbers up to 2^53 still pass.

#### `a broken packet of the state changes nothing and the next one counts`
A broken change throws, the same change sent again is taken.

#### `a ping without a number moves no clock`
A ping whose time is `NaN` is ignored and gets no pong.

#### `a snapshot with a place that is no number isn't drawn`
The object stays where it was until a good snapshot comes.

#### `a listener of a room that throws stops no other`
Both messages reach the second listener.

#### `a room keeps its state from binary changes, a key comes once and then as a number`
In binary format the first state packet defines key names (`varint` index plus text) and later packets use only the number. Full state sets the map; a delta set/remove updates it; the `state` event gives `{set, removed, full, time}`. A JSON room gets the same with names.

#### `binary events and pings reach the room`
`room.message` event delivers its value; a binary ping with `NaN` rtt leaves `ping` null and still sets the clock and answers; `room.input` sends an `input`; `room.format` is `binary`; a `room.closed` event gives `{reason, result}`.

#### `over datagrams a late change is dropped and every change is acked`
Sequence 1, 3, 2: state keeps 80 (the late seq 2 is ignored) and acks are sent for 1 and 3 only.

### `test/swallowed.test.mjs` — networks that swallow a connection

`serve(t, on)` is a real server of the test with HTTP, WebSocket and a UDP port that answers nothing. `on.wish` is the connection every module asks for, `on.strict` refuses HTTP, `on.socket: "silent"` opens a WebSocket and says nothing on it. `came` counts the calls, sessions, sockets and joins that arrived. The tests: six writes arrive once and none waits long, a module that takes nothing but UDP and six calls to it without any way, realtime, a room that needs a second ticket and the next one that doesn't wait, a room whose last connection is silent, a call to a room that fell silent, an upload and a download, files whose connection dies under them, files that go on after a minute without a network, a slow file that is never cut, an empty one whose socket never opened, the first write after a sleep, and a client that closes while a connection opens. `on.file(socket)` is what the socket of a file does, `hurry(t, times)` lets the clock of the client run faster.

### `test/websocket.test.mjs` — the WebSocket of the runtime against a raw server

#### `a quiet socket answers the ping of the server, and a message that can't be read doesn't end it`
A small HTTP server upgrades by hand and sends a ping frame: the `WebSocket` of Node answers with a pong of the same bytes, without any call of the SDK. Broken JSON and `null` are dropped, the change after them arrives.

### `test/webtransport.test.mjs` — the pipe of a room over a session in memory

`Session` stands in for `WebTransport`; the test writes on its stream and in its datagrams.

#### `a packet that can't be read drops alone, on the stream and in datagrams`
Two broken packets on the stream and one datagram, the good ones after them arrive and the session stays.

#### `a length no packet has ends the session`
A length of 2^62 closes the session and calls `lost` once.

## Settings, constants and limits

| Name | Value | Meaning |
|---|---|---|
| `walk` / `run` | 7 / 12 | Local player speed (Shift = run) |
| `gravity` / `jumpSpeed` | 28 / 9 | Vertical physics of the local avatar |
| `deepWater` | -1.4 | Lowest ground height you may walk onto |
| `pickReach` | 2.6 | Max pick distance, below the room's own limit |
| Terrain mesh | 320 x 320, 160 x 160 segments | Land size |
| Water mesh | 900 x 900, 90 x 90 segments | Sea size |
| Walk limit | distance < 118 from center | Invisible wall |
| Scenery | 900 tries, up to 220 trees, 70 stones | Hash-placed |
| Move rate | every 100 ms, change > 0.05 | Move messages |
| Pick repeat | 1000 ms per item | Avoids duplicate picks |
| Bubble | 5 s, 34 chars | Chat bubble |
| Camera distance | 6 to 30 (start 13) | Wheel zoom |
| Camera pitch | 0.12 to 1.2 (start 0.42) | Drag |
| Frame delta cap | 0.1 s | Avoids jumps |
| `timeoutMs: 20` | test option | Makes timeout fast |
| Retries on 503 | 3 retries (4 requests) | Seen in `auth.test.mjs` |
| Realtime ping | 20000 ms | Seen with mocked `setInterval` |
| Realtime reconnect | 1000 ms | Seen with mocked `setTimeout` |
| Timeline | about 1 second | Seen in `timeline.test.mjs` |
| Env vars | `ANSEKAI_URL`, `ANSEKAI_KEY`, `ANSEKAI_PANEL` | Turn on `live.test.mjs` |
| Storage keys | `ansekai.<key>.session`, `ansekai.<key>.content.<lang>` shown as `ansekai.content.key.tr`, `ansekai.home.<key>` | What the SDK keeps |

## Things that bite

- Tests import `dist/`. Without `tsc` first you test old code or nothing. `npm test` builds first.
- `test/move.mjs` is not run by `npm test` (name has no `.test.`), and it writes on a real server.
- `live.test.mjs` tests silently skip when env vars are missing: a green run may mean nothing ran. Always check the skip count.
- Forget `alone(...)` in a new test and the SDK's `/api/network/home` lookup hits your fake with a surprise (an empty `{}` 200 or your path table).
- `realtime.test.mjs` replaces `globalThis.WebSocket` and mocks timers; the `afterEach` restores only the socket, so keep timers mocking inside `t.mock` (it is undone per test).
- Timing tests (`onAssigned`, `match`) use real waits (2100 ms, 1200 ms). A slow machine can flake them.
- In `world.js`, `welcome` after `clear` does not reset `myId` timers or `asked`; and window listeners are never removed.
- `heightAt` must stay identical wherever terrain is used, because the server never sends the map. Changing a number changes the land for everyone, including `app.js` spawn assumptions (the `(0, 46)` landing spot).
- `typing` on `World` must be set by `app.js` while a chat box has focus, otherwise typing "w" walks the avatar (unclear: where `app.js` sets it was not read here).

## How to change it

- **Add a test for a new SDK module call:** copy the header of `test/cache.test.mjs` (the `alone` wrapper, `session`, `client(answers)`), key `answers` by the path `/api/<module>/<action>`, log in with `ansekai.auth.login`, and assert both the return value and `calls.at(-1).body`. Include one "needs a player" test with zero calls.
- **Add a realtime or room behavior test:** in `test/realtime.test.mjs`, add a `FakeSocket.answers["realtime.<method>"]` function, subscribe, use `socket.push(...)` for server events, and mock timers with `t.mock.timers.enable` for reconnects and pings. For room clock or binary state use `open(format)` in `test/timeline.test.mjs` with `WireWriter`.
- **Change the island look:** in `examples/open-world/world.js` edit `heightAt` (shape), `colorAt` (colors by height), `makeScenery` (tree rules). Keep it pure and deterministic.
- **Add a new pickable kind:** extend `makeItem(kind)` with a new mesh, and make the server (`isles.luau`, unclear: not read here) send that kind; `addItem` and `frame` already handle any kind (spin speed differs only for `crystal`).
- **Add a new controllable action:** add the key to `listen`/`moveMe` in `world.js` and a new callback in the `events` object passed by `app.js`.
