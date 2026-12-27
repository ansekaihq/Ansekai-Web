# web-src — part 1: package.json and the first 17 source files (auth to timeline)

## What this part is

This is the first half of the source of `@ansekai/web`, the JavaScript/TypeScript SDK (a SDK is a library you put into your game so it can talk to a server). It lives in the repo `Ansekai-Web` under `SDKs/web`. **Ansekai** is the game backend: a server that gives a game player accounts, saved data, files, a shared live database, rooms for matches, server-side scripts and more. **Tsunagi** is the io_uring network engine under the server. **Main** is the main server of a network, a **node** is another server of the same network, and a game's **home** is the one server where that game lives for life. A **room** is a live match that runs on a server; its code is Luau (a small scripting language) and is called a **plugin** when it is a server function a game can call. A **module** is one feature area of the server (auth, data, cache, storage, realtime, plugins, rooms). A **link** is a TCP or UDP connection that uses the **Self protocol**, Ansekai's own sealed packet format, which only Node can open because a browser has no raw TCP or UDP sockets.

This part holds `package.json`, the entry client (`client.ts`), every feature module (`auth.ts`, `data.ts`, `cache.ts`, `content.ts`, `files.ts`, `plugins.ts`, `realtime.ts`, `rooms.ts`), the HTTP helper (`http.ts`), the errors (`errors.ts`), the session storage (`storage.ts`), the Node-only link (`link.ts`) and its empty browser twin (`link-browser.ts`), the public exports (`index.ts`) and the small interpolation helper (`timeline.ts`). The files `transport.ts`, `websocket.ts`, `webtransport.ts` and `wire.ts` are not in this part; they are imported here and described in part 2. Where this part needs them I say what they give and mark details as "(see part 2)".

The SDK is built so that you call plain async methods (`client.auth.login(...)`) and the SDK picks the best road to the server: HTTP, WebSocket, WebTransport, TCP or UDP. The server tells the client which road each module wants through response headers.

## How it works from start to finish

```
new Ansekai({url, gameKey})            client.ts
   |- picks SessionStorage             storage.ts (localStorage or memory)
   |- builds HttpOptions               http.ts
   |- builds Connection(httpTransport, open, reachable)   (transport.ts, part 2)
   |- Auth, Data, Realtime, Plugins, Storage, Cache, Content, Rooms
 
client.auth.login(...)
   -> Connection.send({method:"auth.login"})  -> HTTP request()  -> http.ts
        -> locate(): ask /api/network/home at every start, remember home
        -> fetch POST, headers X-Ansekai-Key / Authorization
        -> reads X-Ansekai-Protocol etc. to learn the best road
   <- {token, player, expiresAt}  Auth saves it in SessionStorage

client.data.set(...)   -> Auth.call("data.set") -> adds token -> Connection.send
client.realtime.subscribe(path) -> Connection.live("realtime") -> push events
client.rooms.match(t)  -> HTTP polling /api/rooms/match + /current
client.rooms.join(id)  -> ticket -> link (Node) | WebTransport | WebSocket -> Room
```

Order that matters: the client is created, then `auth` signs a player in (modules that need a player read the token from `Auth`), then the other modules call through `Auth.call`. Every HTTP call first awaits `locate`, so the first call finds the game's home server.

## Files

### `package.json` — npm package description

Name `@ansekai/web`, version `1.4.0`, MIT license, `"type": "module"` (ES modules only). `main`/`types`/`exports["."]` point to `dist/index.js` and `dist/index.d.ts`. The `browser` field replaces `./dist/link.js` with `./dist/link-browser.js`, so bundlers never pull `node:` modules into a browser bundle. `sideEffects: false` lets bundlers drop unused code. `files: ["dist"]` means only the build output is published. `engines.node >= 22`. The `jsdelivr` and `unpkg` fields point to `dist/index.js` so CDNs serve the same file. `publishConfig.access` is `public`. Dev dependencies: `@types/node` and `typescript`.

#### Scripts
- `build`: removes `dist` then runs `tsc`.
- `test`: `tsc` then `node --test "test/*.test.mjs"`.
- `prepublishOnly`: build plus tests before `npm publish`.
- `example`, `isles`, `fps`: build, then run the example servers in `examples/basic-site`, `examples/open-world`, `examples/fps`.

### `src/auth.ts` — sign in, sessions, and the one door every other module calls through

Each game has one `Auth`. It keeps the session (token + player + expiry) in memory and in `SessionStorage` under the key `ansekai.<gameKey>.session`. Other modules never touch the token; they call `Auth.call`.

#### `Player` (type)
`{ id, email, guest, verified? }`. `email` is null for a guest. `verified` is true once the player proved the email with a code; a server before 1.21 doesn't send it, so it can be missing.

#### `EmailChange` (type)
`{ ticket, currentCode }`, what `changeEmail` gives. `currentCode` true means that the address the account has now got a code of its own too, and `confirmEmail` needs both.

#### `Session`, `SignedIn`, `AuthListener` (private types)
`Session` is `{ token, player, expiresAt }` (`expiresAt` null means it never ends). `SignedIn` is the same shape (what the server answers to a sign in). `AuthListener` is a function that gets the player or null.

#### `here()` (private function)
The language of the browser (`navigator.language`), or an empty text where there is none. It is the default language of the three calls that send a mail.

#### `Auth` (class)
Created by `Ansekai` in `client.ts`; also used by `Data`, `Cache`, `Plugins`, `Storage`, `Realtime`, `Rooms`. Fields: `connection`, `storage`, `storageKey`, `listeners` (a Set), `session`, and `restoring` (a promise so the saved session is read only once).

#### `Auth.constructor(connection, gameKey, storage)`
Stores the three and builds the storage key. No network.

#### `Auth.register(email, password)`
Sends `auth.register`, then `start`. Returns the `Player`. The server can refuse with `invalid_email`, `invalid_password`, `email_taken`, `method_disabled`.

#### `Auth.login(email, password)`
Sends `auth.login`. Wrong data gives `invalid_credentials`.

#### `Auth.guest()`
Sends `auth.guest`, a player with no account. The game must allow guests (`method_disabled` if not). Saved like any session.

#### `Auth.google(idToken)`
Sends `auth.google` with a Google Identity Services token. A new Google account becomes a player; a player who already registered that email gets it.

#### `Auth.upgrade(email, password)`
Calls `auth.upgrade` (needs a session) and then `keep`. A guest becomes a full account and keeps its id and saved data.

#### `Auth.upgradeGoogle(idToken)`
Same but with a Google token.

#### `Auth.forgotPassword(email, language = here())`
For a player who forgot the password. Sends `auth.forgot` with `{ email, locale }` straight through the `Connection`, no session is needed. Returns the ticket, a text the game keeps until the player typed the code of the mail. The server answers the same for an address nobody has, so a game can't tell the player whether the account exists. `language` is one like `tr` or `en-US`: a text that starts with `tr` gives a Turkish mail, everything else an English one. Errors: `mail_off` when the game has no mail account in the panel that can send now, `method_disabled` when email and password is off, `invalid_email`, `rate_limited`.

#### `Auth.resetPassword(ticket, code, password)`
Sends `auth.reset` with the ticket and the code of the mail and sets the new password. It returns nothing and signs nobody in: every session of the player ends, the game calls `login` with the new password. The code counts in small or large letters and with spaces. Errors: `wrong_code`, `code_expired` (after five wrong codes, when the ticket is too old or was used), `invalid_password` (8 to 128 characters, this one costs no try).

#### `Auth.verifyEmail(language = here())`
Sends `auth.verify` through `call`, so it needs a session. The server mails a code to the email of the player and the call returns the ticket for `confirmEmail`. Errors: `no_email` for a guest, `already_verified`, `invalid_email` when no mail can go to the address, `mail_off`, `rate_limited`.

#### `Auth.changeEmail(email, password, language = here())`
Asks to move the account to another email. Sends `auth.email` through `call` and returns an `EmailChange`. The password proves who asks, a session alone is not enough. The new address gets a code. When the player proved the old address before, that one gets a code too and `currentCode` is true. Nothing changes until `confirmEmail`. Errors: `invalid_credentials`, `invalid_email` (also for the address the account has already), `email_taken`, `verify_first` (an account without a password proves its email first), `no_email` for a guest, `mail_off`, `rate_limited`.

#### `Auth.confirmEmail(ticket, code, currentCode?)`
Finishes `verifyEmail` or `changeEmail`. It goes through `keep` with the method `auth.confirm`: the player of the session is replaced by the one of the answer (`verified` is true, after a change `email` is the new one), the session is saved and the listeners hear it. This session goes on; after a change of the email every other session of the player ends. `currentCode` is the code of the old address and is left out when nothing asked for it. Errors: `wrong_code`, `code_expired`, `email_taken` when somebody took the new address meanwhile.

#### `Auth.keep(params, method = "auth.upgrade")` (private)
For calls after which the player is another one and the session goes on. Calls `method` through `call`, then puts the new player into the session that asked for it, saves it and announces. When the game signed someone else in meanwhile that session stays as it is. Returns the player of the answer. Used by `upgrade` and `upgradeGoogle` with `auth.upgrade` and by `confirmEmail` with `auth.confirm`.

#### `Auth.logout()`
Signs out: the player is gone from this device at once, then `auth.logout` tells the server. It takes a turn like a sign in, so the answer of a sign in the game asked for before it signs nobody in. Without a session no call goes out.

#### `Auth.me()`
Asks `auth.me` and returns the player or null. On `not_signed_in` or `token_expired` it calls `finish`; `not_signed_in` returns null, `token_expired` is rethrown once. Other errors are rethrown.
When the player of the answer is another one than the saved one, for example with an email that was proven on another device, it is put into the session and saved. The listeners hear nothing of it, because nobody signed in or out here.
Only the session it asked about ends with `not_signed_in` or `token_expired`, one that came meanwhile stays.

#### `Auth.currentPlayer` (getter)
The player without asking the server. It is null until a saved session has been read (call `token()`/`onChange` first).

#### `Auth.expiresAt` (getter)
A `Date` or null.

#### `Auth.token()`
Waits for `restore`, returns the token or null. Used by `Storage`, `Rooms`, and `Auth.call`.

#### `Auth.call(method, params, needsPlayer = true, road = {})`
The door for other modules. Gets the token; if there is none and `needsPlayer`, throws `not_signed_in`. Then `connection.send({method, params, token, ...road})`. `road` is `lane`/`onLane`, used by `Plugins`. If the server answers `not_signed_in` or `token_expired`, `finish` runs so the session is gone everywhere, then the error is rethrown. Callers: all modules. Modules pass `needsPlayer=false` for calls a guest-less client may make (realtime reads, storage info/url, plugins).
An error that ends a session ends the one whose token the call carried. When it comes late and a newer session is here, that one stays.

#### `Auth.onChange(listener)`
Adds the listener, and after `restore` calls it once with the current player. Returns a function that removes it. Used by `Realtime` (to refresh subscriptions on sign in/out).

#### `Auth.start(method, params)` (private)
Sends a sign in (`register`, `login`, `guest`, `google`) and keeps its answer as the session. Every sign in and sign out takes a turn (`turns`), the session remembers the one it comes from (`turn`): an answer whose turn is older than that comes too late and throws `aborted`. It awaits `restore` first so an old saved session cannot overwrite the new one. Saves, announces, returns the player.

#### `Auth.finish(token)` (private)
Ends the session with this token: clears the field, removes the saved one, announces. Nothing happens when the session here has another token.

#### `Auth.announce()` (private)
Calls every listener with `currentPlayer`, through `tell`.

#### `Auth.restore()` (private)
Runs once (the `??=` caches the promise). Reads the saved JSON; broken JSON is removed. It does not check the expiry date; the server decides.

### `src/cache.ts` — fast key/value cache of the game

Nothing here survives a server restart; keep important data in Player Data.

#### `CacheTier` (type)
`"memory"` or `"disk"`. Memory is fastest; disk keeps more and counts against the cloud saves.

#### `CacheEntry<Value>` (type)
`{ key, value, tier, expiresAt }`; `expiresAt` null means it stays until the cache needs room.

#### `Target`, `Options` (private types)
`Target = { shared?: boolean }`: a game-wide key that server code writes and players only read. `Options = { tier?, ttl? }`; `ttl` is seconds, up to 30 days (limit enforced by the server).

#### `Cache` (class)
Holds `Auth`. Created in `client.ts`.

#### `Cache.get(key, options)`
Calls `cache.get`. `key_not_found` becomes `null`.

#### `Cache.set(key, value, options)`
Calls `cache.set`, returns the entry. Value must be JSON.

#### `Cache.setIfAbsent(key, value, options)`
Calls `cache.set` with `onlyIfAbsent: true`. Returns true if written, false on `key_exists`. Good for "first one wins" locks.

#### `Cache.delete(key)`
Calls `cache.delete`. `key_not_found` gives false.

#### `Cache.increment(key, by = 1, options)`
Calls `cache.increment`. A missing key starts at 0; the options matter only for a new key.

#### `Cache.entry(method, params)` (private)
Calls through `Auth.call` and unwraps `answer.entry`.

### `src/client.ts` — the `Ansekai` object, where everything is wired

#### `ClientOptions` (type)
`url` (your server), `gameKey` (from the SDK page of the panel), optional `storage`, `timeoutMs`, `fetch`.

#### `defaultTimeoutMs`
10000.

#### `Ansekai` (class)
Public fields: `auth`, `data`, `realtime`, `plugins`, `storage`, `cache`, `content`, `rooms`; private `connection`.

#### `Ansekai.constructor(options)`
1. Throws `invalid_key` if `url` or `gameKey` is empty.
2. Chooses storage: given one, else `browserStorage()` if `localStorage` exists, else `memoryStorage()`.
3. Removes trailing slashes from the url. Builds `HttpOptions` (`url` and `origin` both the given address, timeout, fetch bound to `globalThis`, storage).
4. Detects Node (`process.versions.node`).
5. Defines `open(protocol, module)`: awaits `locate`; for `"websocket"` calls `openSocket` (websocket.ts); for `"webtransport"` calls `openModules`; otherwise it lazily imports `./link.js` (the `webpackIgnore`/`vite-ignore` comments keep bundlers from following it) and calls `openLink`.
6. Builds `reachable`: `websocket` if `WebSocket` exists; `webtransport` if available; `tcp` and `udp` in Node only.
7. Builds `Connection(httpTransport(http), open, reachable)` and every module.
Side effects: none on the network until a call is made.

#### `Ansekai.protocol`, `preferredProtocol` (getters)
The connection `auth` uses now / asked for. They call `protocolOf("auth")` and `preferredProtocolOf("auth")`.

#### `Ansekai.protocolOf(module)`, `preferredProtocolOf(module)`
Same for any module; each module has its own connection. They ask `Connection`.

#### `Ansekai.close()`
Closes `realtime`, `storage` file session, and the connection. Call it so Node can exit.

#### `createClient(options)`
Same as `new Ansekai(options)`.

### `src/content.ts` — texts in many languages and remote config

Published by the panel. The device remembers the last version with its ETag (a version tag from the server), so a start with nothing new is one small request and a start offline works.

#### `Bundle`, `Kept` (private types)
`Bundle = { version, language, texts, config }`. `Kept = { etag, bundle }`.

#### `Content` (class)
Holds `http` and the current `bundle`.

#### `Content.language`, `Content.version` (getters)
Language of the loaded texts (empty before load) and live version (0 before load).

#### `Content.load(language = navigator.language)`
Reads the saved copy from storage key `ansekai.content.<gameKey>.<language>`, uses it, then calls `fetch` with its etag. A new answer replaces the bundle and is saved. Errors `network_error`, `timeout` and `no_content` are swallowed: with `no_content` the bundle and saved copy are removed (the server has nothing published). Any other error is thrown. Returns true if there is a bundle after all that, false means "show your own texts".

#### `Content.text(key, params = {}, fallback?)`
Returns the text, else `fallback`, else the key itself. `{name}` is replaced from `params`; an unknown `{name}` stays as is.
Example: text `"Hello {name}"` with `{name:"Ada"}` gives `Hello Ada`.

#### `Content.has(key)`
True if the loaded version has that text.

#### `Content.config(key, fallback)`
Returns the value if it exists and has the same type as `fallback` (a null fallback accepts any type); otherwise `fallback`.

#### `Content.texts`, `Content.configs` (getters)
All texts / all config values (empty objects before load).

#### `Content.read(text)` (private)
Parses the saved JSON; returns it only if it has an etag and a bundle with texts, else null (also on parse errors).

#### `Content.fetch(language, etag, retried = false)` (private)
`locate`, then GET `/api/content?language=...` with header `X-Ansekai-Key` and `If-None-Match` when it has an etag, `cache: "no-store"`, a timeout. Network failure becomes `timeout` or `network_error`. 304 returns null. On 421 it calls `moveHome` and retries once if that says so. Not ok gives `AnsekaiError(body.error ?? "server_error", status)`. Success returns `{etag, bundle}` with the weak-prefix `W/` and quotes removed from the ETag header.

### `src/data.ts` — Player Data, private per-player key/value store

#### `DataAccess` (type)
`"private" | "public" | "server"`. Another player can read only public keys; `server` keys only the server can write.

#### `DataEntry<Value>` (type)
`{ key, value, version, updatedAt, access }`; `version` goes up on every write.

#### `Target`, `Check` (private types)
`Target = { playerId? }` reads another player. `Check = { version? }` refuses the write if the key changed; zero means "must not exist". Failure gives `version_conflict`.

#### `Data` (class)
Holds `Auth`.

#### `Data.get(key, options)`
`data.get`; `key_not_found` gives null.

#### `Data.list(options)`
`data.list`, returns the entries.

#### `Data.set(key, value, options)`
`data.set`. Limits are in the error messages: 12 KB per value, 100 keys per player, key names 1 to 128 characters.

#### `Data.delete(key, options)`
`data.delete`; throws `key_not_found` if absent.

#### `Data.increment(key, by = 1)`
`data.increment`; a missing key starts from 0; `not_a_number` if the value is not a number.

#### `Data.entry(method, params)` (private)
Calls through `Auth.call`, unwraps `entry`.

### `src/errors.ts` — every error the SDK throws

#### `messages` (constant)
A map from error code to a human sentence (for example `invalid_key`, `email_taken`, `wrong_code`, `code_expired`, `token_expired`, `rate_limited`, `busy`, `version_conflict`, `file_not_found`, `link_expired`, `network_error`, `timeout`, `wrong_home` for a home this client can not go to, `invalid_url` for a room at an address that does not count). A code that is not listed gets `The server said <code>.` Not every code the server can send is in the map; rooms codes such as `room_not_found` use the fallback sentence. Note: the code `unsupported_encryption` thrown in `link.ts` is also not in the map.

#### `AnsekaiError` (class, extends `Error`)
Fields: `code` (for programs), `status` (HTTP status, 0 if none), `retryAfter` (seconds, 0 if none), and optional `protocol`, `browser`, `lane` (hints the server may attach to a refused call: the connection the module wants, what a browser takes for TCP/UDP, a road of its own). `name` is `"AnsekaiError"`. The `message` is for people. Thrown by every module; check `error.code`.
`unsure` is true when no answer came and the server may have run the call: with `connection_lost`, with a `timeout`, and with a `network_error` of a write over HTTP in a browser, which doesn't say whether it left. A read is never unsure.

#### `goesTwice(method)`, `unanswered(code, method, left = true)`
`goesTwice` says whether a method changes nothing, or nothing more the second time, like `data.get`. Only those are sent again by themselves. A new method that only reads goes into its list, one that writes never does.

`unanswered` makes the error of a call without an answer: a write that left gives `connection_lost` (or `timeout`) with `unsure` set, a read and a call that never left give the plain code.

### `src/files.ts` — the `Storage` module (cloud files)

Files have an id for life. The bytes travel on the road the server names for files: a WebSocket of their own, a WebTransport stream, or plain HTTP.

#### `FileAccess` (type)
`"private" | "players" | "public"`.

#### `StoredFile`, `StoredFolder`, `FilePage` (types)
`StoredFile` has id, name, contentType, size, etag (SHA-256 of the bytes), access, folder (like `avatars/2026`), ownerId (null for a file of the panel or a plugin), createdAt, updatedAt. `StoredFolder` has name, path, files (at any depth) and bytes. `FilePage` has files, folders (only on the first page) and `next` (pass as `after`).

#### `FileBody` (type)
`Blob | ArrayBuffer | ArrayBufferView | string`.

#### `UploadOptions`, `ReplaceOptions`, `Transfer` (private types)
`Transfer = { signal? }`: bytes take as long as they take, only an `AbortSignal` stops them (error `aborted`).

#### `Storage` (class)
Fields: `http`, `auth`, `connection`, `files` (a cached WebTransport session for files), `asking` (the question whether anybody is heard on a WebSocket is on its way), `sockets` (a `Quiet`: how long ago somebody was).

#### `Storage.upload(body, options)`
Builds the query (`name`, optional `access`, `folder`) and calls `send`. Needs a signed in player. Returns the `StoredFile`. Errors include `file_too_large`, `too_many_files`, `uploads_disabled`, `invalid_file_name`.

#### `Storage.replace(id, body, options)`
Same id, new bytes (`name` defaults to an empty string if not given); links and saved ids keep working. Only the owner (`not_your_file` otherwise).

#### `Storage.download(id, options)`
First tries `overRoad` with a `download` head (token is optional). If that returns null, HTTP GET `/api/storage/file?id=...`, with a `Range: bytes=a-b` header when `range` is given, read piece by piece so that one that stands still ends (`watchFile`). Returns a `Uint8Array`.

#### `Storage.text(id, options)`
`download` then UTF-8 decode.

#### `Storage.info(id)`
`storage.info`, no player needed; `file_not_found` gives null.

#### `Storage.list(options)`
`storage.list`: `folder`, `playerId`, `after`, `limit`. Newest first. Without `folder`, every folder counts.

#### `Storage.update(id, changes)`
`storage.update`: rename, change access, move folder.

#### `Storage.move(id, folder)`
`update(id, {folder})`.

#### `Storage.delete(id)`
`storage.delete`. The id never returns.

#### `Storage.url(id, options)`
`storage.url`: a link that works without a key until it expires (`expiresIn` from 1 second to 7 days). Returns the server url plus the path. Good for `<img>`.

#### `Storage.publicUrl(id)`
No network: builds the link `/api/storage/file?id=...&key=<gameKey>` for a public file. Never expires.

#### `Storage.overRoad(head, body, signal)` (private)
Asks `connection.transportOf("storage")` and `fileRoadOf("storage")`. Builds a list of attempts: the lane's own `file` function if it is WebTransport; else a separate WebTransport session via `session()` (when allowed); then the WebSocket `moveFile`. What rests in `Connection` is left out. A file only goes on a WebSocket when the server was heard on one in the last 40 seconds (`heardOnSocket`, on the one of the module or with `askForFiles`): on one that a network swallows it would wait for nothing, and an upload may be a file already. What failed without an answer is told to `Connection.failed`. Each failure that is not `aborted` and has status 0 moves to the next attempt; a server answer (status not 0) or abort is thrown. A reply with an error status becomes an error via `fileError`. Returns null when HTTP must take it.
An upload that ends `unsure` left whole and may be a file already: its error is thrown instead of trying the next road, which would make a second file.

#### `Storage.session()` (private)
Opens (once) a WebTransport session for files only with `openModules(http, "storage")`. A lost session clears the cache so it opens again next time. A failure lets WebTransport rest for a minute, the files use the WebSocket meanwhile.
One that ended only forgets itself, never the session opened after it.

#### `Storage.close()`
Closes that session.

#### `Storage.send(query, body, contentType, signal, fields)` (private)
Builds headers, picks the content type (given, else text/plain for strings, else the Blob type, else octet-stream), requires a token (`not_signed_in`), makes a Blob, builds an `upload` head with size and the defined fields, tries `overRoad`, and falls back to HTTP POST `/api/storage/upload`.

#### `Storage.headers()` (private)
`X-Ansekai-Key` and, if signed in, `Authorization: Bearer`.

#### `Storage.fetch(path, init, retried)` (private)
`locate`, fetch. A failure is `aborted` (AbortError) or `network_error`. Reads `X-Ansekai-Files` (`setFileRoad`) and `X-Ansekai-Protocol`/`X-Ansekai-Browser` (`hint`). On 421 it retries once if `moveHome` says so, unless the body is a stream (it cannot be sent twice). Not ok becomes `AnsekaiError`.
A fetch that failed becomes an error through `fetchFailed`.

### `src/http.ts` — HTTP plumbing, home lookup and retries

#### `HttpOptions` (type)
`url` (current server; the home once known), `origin` (address the game was given), `gameKey`, `timeoutMs`, `fetch`, optional `storage`, optional `located` (the promise of the lookup) and `asking` (the origin is being asked again), `fixed` (the server of one room, the calls stay on it).

#### `homeKey(options)`, `oldHomeKey(options)` (private)
`ansekai.<gameKey>.home`, the note `{origin, home}`. The old key `ansekai.home.<gameKey>` held an address alone; it is removed and never read.

#### `serverAddress(options, value)`
The rule for every address that a server or the device names: homes, rooms on another server, region probes. It must parse as `http` or `https` without a user or password in it, and as `https` when the game was given an `https` address. Returns it without its query, hash and trailing slashes, or null when it does not count.

#### `locate(options)`
Runs `ask` once per options object and is awaited before every HTTP call.

#### `ask(options)` (private)
GET `<origin>/api/network/home` (`cache: "no-store"`). An address that `serverAddress` takes becomes the home; an empty `home` or a 404 (a server from before networks) means the address the game was given. Without an answer that counts, the home that was known stays: the one in use, or the remembered one at a start. When a home is known it waits 3 seconds at most (`knownHomeWaitMs`), so an address that is down does not hold a start up.

#### `remembered(options)`, `remember(options)` (private)
Read and write the note. A note of another origin, or with an address that does not count, is removed.

#### `moveHome(options, server, home)`
Called when `server` answered 421. Returns true when the call has another server to go to. Only the origin and the current home are listened to; if the home changed while the call was on its way, the call goes to the new one. The server of a single room (`fixed`) never names a home.

#### `askAgain(options, silent)` (private)
When the home `silent` does not answer, the origin is asked again (one question at a time). Returns true when the game lives elsewhere now, the call then goes there once. If the origin says the same home or does not answer either, the home and its note stay and the call fails.

#### `maxBusyTries`
3.

#### `wait(ms)` (private)
A promise that resolves after a timer.

#### `fetchFailed(error, repeatable)`
Why a fetch failed: `timeout`, `network_error`, or `connection_lost` when Node says that an open connection broke. `unsure` stays false for a read and when Node says that no connection opened (`neverOpened`). A browser tells no reason, a write is unsure there.

#### `RequestOptions` (private type)
`{ method: "GET"|"POST", token?, body? }`.
`name` is the method of a module it carries, like `data.set`, so `goesTwice` can tell what may go again.

#### `browserModes(value)`
Keeps only `"webtransport"` and `"websocket"` from a list; undefined if not an array or nothing is left. Used by `files.ts` and `request`.

#### `request(options, path, call, onProtocol?, onLane?, onFiles?, retried = false, busyTries = 0)`
The single door for HTTP. Steps: `locate`; headers `X-Ansekai-Key`, JSON content type if there is a body, bearer token; fetch with timeout. On a thrown fetch error: if not yet retried and `askAgain` found another home, retry once there; else `timeout` or `network_error`. Reads headers: `X-Ansekai-Protocol` (calls `onProtocol` if one of websocket/webtransport/tcp/udp, with `X-Ansekai-Browser`), `X-Ansekai-Lane`, `X-Ansekai-Files`. Parses the JSON body (null on failure). 421: retry once if `moveHome` says there is another server to go to. 503 with error `busy`: wait the `retryAfter` (or 1 second) times a random 0.5 to 1.5, then retry, up to 3 times (the random spread keeps a crowd from coming back all together). `retryAfter` is `body.retryAfter`, else the `Retry-After` header as a number, else 0. Not ok: throws `AnsekaiError(body.error ?? "server_error", status, retryAfter)`. Otherwise returns the body. Callers: `httpTransport` (part 2), `Rooms.call`, `link.ts openSession`.
When the home doesn't answer, the origin is asked where the game lives now in any case, so the next call goes to the right place. This one goes there only when it isn't `unsure`.

### `src/index.ts` — public exports

Re-exports: `Auth`, `Player`, `EmailChange`; `Cache` and types; `Content`; `Room`, `Rooms` and room types (`MatchOptions`, `RoomClosed`, `RoomConnection`, `RoomFormat`, `RoomInfo`, `RoomRegion`, `Rotation`, `StateChange`, `SyncAuthority`, `SyncOptions`, `SyncPose`, `SyncSpawned`); `Vector3` (wire.ts); `WebTransportInfo` type; `Ansekai`, `createClient`, `ClientOptions`; `Data` and types; `AnsekaiError`; `Timeline`, `lerp`, `Moment`; `Storage` and file types; `Plugins`; `Realtime` and its types; `browserStorage`, `memoryStorage`, `SessionStorage`; the `Protocol` type. Anything not listed (like `Connection`, `request`, `locate`) is internal.

### `src/link-browser.ts` — empty stand-in for `link.ts` in browsers

Chosen by the `browser` field of `package.json`. A browser has no TCP/UDP, so it is never really called; it keeps `node:` modules out of bundles.

#### `openLink(_http, _protocol, _module)`
Rejects with `AnsekaiError("wrong_connection")`.

#### `linkCipher(_encryption)`
Returns false (no cipher is spoken).

#### `openSession(_http, _protocol, _path, _body)`
Rejects with `wrong_connection`.

### `src/link.ts` — Node-only Self protocol over TCP and UDP

Each packet is sealed (encrypted and authenticated) with a key the server handed out over TLS (HTTPS). Only Node loads this file (a dynamic import in `client.ts` and `rooms.ts`).

#### `Session` (private type)
`{ sessionId (hex), key (hex), encryption, tcpPort, udpPort }`, the answer of the session route.

#### Constants
`headerSize` 25 (packet header), `tagSize` 16 (auth tag), `requestKind` 1, `responseKind` 2, `pushKind` 3, `resendMs` 250 (UDP resend interval).

#### `ciphers` (constant)
Names the four ciphers: `chacha20_poly1305` (key 32), `aes_256_gcm` (32), `aes_128_gcm` (16), `aria_256_gcm` (32). Mapped to Node cipher names.

#### `Pending` (private type)
An open call: `resolve`, optional `raw` (for the binary room format), `reject`, `timer`, optional `resend` interval.

#### `Sealer` (class)
Encrypts and decrypts packets for one session.

#### `Sealer.constructor(session)`
Looks up the cipher (throws `unsupported_encryption` if unknown), turns the id and key from hex, cuts the key to the cipher size. Keeps a counter (BigInt) for what it sends, and the newest counter of the server with one bit for each of the 64 packets behind it.

#### `Sealer.seal(id, text)`
Header: byte 1 (version), 16 byte session id, 8 byte counter (increments each packet). Nonce is 4 zero bytes plus the counter. The message is the request kind, the call id (4 bytes) and the payload; the header is authenticated data (AAD). Output: header, ciphertext, tag.

#### `Sealer.open(packet)`
Too short gives null. Uses nonce with first byte 1 (so the two directions never share a nonce, server packets use 1 in the first nonce byte while client ones use 0). Checks the tag; any failure gives null (silently dropped). Then `accept(counter)`: every counter of the server counts once, and one that comes late over UDP still counts while it is less than 64 behind the newest. Returns `{kind, id, body}`.

#### `LinkTransport` (abstract class, implements `Transport`)
Common part of TCP and UDP. Has `pending` (map by call id), `events`, a counter `nextId` from 1.
It remembers when it was used and when the server was last heard, `closed` once it ended, and `left`, what to do when no call waits anymore.

#### `LinkTransport.constructor(session, timeoutMs)`
Builds the `Sealer` and keeps the per-call timeout (the HTTP `timeoutMs` of the client).

#### `LinkTransport.write`, `shut` (abstract)
Provided by the subclasses: send a packet, close the socket.

#### `LinkTransport.resends`
False by default; UDP sets it true (UDP can lose a message, TCP cannot).

#### `LinkTransport.listen(events)`
Sets who gets pushes and the lost event.

#### `LinkTransport.send(call)`
JSON `{method, params, token}` goes as a request; returns a promise of `Answer`.

#### `LinkTransport.sendBytes(data)`
For the binary room format; the reply comes back as bytes.

#### `LinkTransport.request(data, entry)` (private)
Creates the pending entry with a timeout (`AnsekaiError("timeout")`), for UDP a resend interval that re-seals and writes the same call every 250 ms until it settles (note that each resend seals again with a new counter), then writes the sealed packet.
A link that ended refuses the call at once with `network_error`, it never left. When a call waited its whole time and nothing at all was heard since, the link is gone (a router or the server forgot it): its owner hears `lost` and it closes once the other calls ended.

#### `LinkTransport.take(packet)`
Opens the packet; one that can not be read is dropped (`readMessage`). A push (kind 3): payload whose first byte is 0x80 or more is binary room data to `pushBytes`, otherwise text to `push`. A response (kind 2) finds the pending entry; unknown id is ignored (a resend can answer twice). Settles with bytes (`raw`) or `toAnswer(text)`.

#### `LinkTransport.settle(id, finish)` (private)
Clears timers, deletes the entry, runs the finish; does nothing if already settled.

#### `LinkTransport.close()`
Ends the link: every waiting call is rejected (`ended`: a write with `connection_lost`, a read with `network_error`) and the socket is closed.

#### `LinkTransport.stale()`, `LinkTransport.retire()`, `LinkTransport.ended()`
`stale` is true for a link that ended or was quiet for more than 4 minutes, the server forgets one after five. `Connection` doesn't give it a call. `retire` closes it once no call waits. `ended` rejects what waits, the TCP socket calls it when it closes by itself.

#### `UdpTransport` (class)
Constructor `(session, host, timeoutMs)`. Creates a connected UDP socket (udp6 if the host has a colon), listens for messages, ignores errors, `unref`s the socket so it does not keep Node alive. `write` sends and swallows errors (the resend covers the first packet while the socket connects). `shut` closes.

#### `TcpTransport` (class)
Constructor `(session, host, timeoutMs)`. Connects to the TCP port. Frames are a 4 byte big-endian length and then the packet. `gather` collects chunks and cuts complete frames to `take`; a frame longer than `maxMessage` (16 MiB) destroys the socket. `write` prepends the length. A socket close calls `events.lost()`. `shut` destroys the socket. Socket is `unref`ed.

#### `openLink(http, protocol, module)`
Calls `openSession` with `/api/link/session` and `{module}`, then `answered` (`transport.ts`): the link is only given out once the server answered on it. Over UDP the question is as big as a packet gets, a network that only lets small ones through would answer a small one and lose the calls. A comment says AES-GCM-SIV and ML-KEM need more than Node 22 has, so those games stay on HTTP.

#### `linkCipher(encryption)`
True if the cipher is in `ciphers`. `Rooms.join` uses it to decide whether a room can use a link.

#### `openSession(http, protocol, path, body)`
POSTs to `path` through `request` (so this runs over TLS), reads the host (brackets removed from IPv6), and builds a TCP or UDP transport. Rooms call it with `/api/rooms/link` and a ticket.

### `src/listeners.ts` — calling the code of the game, reading what came

#### `tell(listeners, ...args)`
Calls every listener. One that throws stops neither the others nor the connection: its error goes to `reportError` in a page and to `console.error` elsewhere. Used for every event of `Auth`, `Realtime` and `Room`.

#### `readMessage(read)`
Runs `read` and drops the message when it throws, because it can not be read. Every connection reads through it, so a broken message never ends the process in Node. The errors of listeners do not end here, `tell` reported them already.

### `src/plugins.ts` — call server plugins

#### `Plugins` (class)
Holds `Auth` and a map `lanes` (plugin function name to lane): a function of a plugin with its own settings keeps to its own connection.

#### `Plugins.call(name, params = {})`
Calls `plugins.call` with `needsPlayer = false`, passes the remembered lane and an `onLane` callback that stores or clears the lane the server names. Returns `answer.result`. Errors: `rpc_not_found`, `plugin_error`, `plugin_timeout`, `plugin_out_of_memory`.

### `src/realtime.ts` — Realtime Database, values the whole game shares

Paths look like `a/b/c`. You can read, write (only "shared" paths from a client) and subscribe. Subscriptions use a live connection (WebSocket, WebTransport, TCP or UDP) and survive drops.

#### `RealtimeAccess`, `RealtimeNode`, `RealtimeChange` (types)
Access is `public | players | shared | server`. A node has path, value, version, updatedAt, access. A change has path, value (null if deleted), deleted, revision.

#### `Listener`, `Check`, `Page`, `Snapshot`, `Missed` (private types)
`Page = {entries, next}`; `Snapshot` is a page with `revision`; `Missed = {revision, reset, changes}`.
`Watch` is one listener with what it heard: for every path the newest revision, and whether it was deleted.

#### Constants
`module = "realtime"`, `pingMs` 20000, `udpPingMs` 5000 (a lost change has no other way to show up, and a router forgets a quiet road), `firstRetryMs` 1000, `lastRetryMs` 30000, `steadyMs` 10000.

#### `covers(watched, path)`
True if the path equals the watched one or is under it; the empty path watches everything.

#### `Realtime` (class)
Fields: `connection`, `auth`, `watches` (path to its `Watch`es), `known` (for each watched path the revision up to which nothing of it is missing), `round` (goes up when everything stops, so an answer from before says nothing about what is heard after), `pinger`, `retry`, `retryMs`, `workedAt` (when the first path of this connection was heard), `connecting`, and `listener`, what `Connection.live` calls.

#### `Realtime.constructor(connection, auth)`
Registers `auth.onChange`: after a sign in or out (what this client may hear changes) it refreshes subscriptions if a ping timer is running.

#### `Realtime.get(path)`
`realtime.get` (no player needed); `path_not_found` gives null.

#### `Realtime.list(path = "", options)`
`realtime.list` (no player needed) with `after` and `limit`; returns a page.

#### `Realtime.set(path, value, options)`
`realtime.set` (needs a signed in player); only shared paths take it from a client (`read_only_path` otherwise). `version` check as in Data.

#### `Realtime.delete(path, options)`
`realtime.delete` (needs a signed in player); throws `path_not_found` if absent.

#### `Realtime.subscribe(path, listener)`
Adds the listener and starts the live connection and the watch. Returns an unsubscribe function; when the last listener of a path leaves, `forget(path)` runs. A connection can listen to 32 paths at most (`too_many_subscriptions`). The listener first receives what is there now, then every change.
Another listener on the same path hears what is there now too, and the first one hears nothing twice.

#### `Realtime.close()`
Clears watches and seen, stops the ping, retry and releases the connection.

#### `Realtime.start(path)` (private)
Connects, then watches the path. What the game stopped while the connection opened isn't asked for. A failure reconnects, unless everything stopped meanwhile.

#### `Realtime.connect()` (private)
One connect at a time: `connecting` is the running one. A stop lets go of it, so a listen that starts right after a stop makes its own; `Connection.live` gives both the same connection.

#### `Realtime.startPing()` (private)
One interval (20 s, or 5 s for UDP); `unref`ed so it does not keep Node alive.

#### `Realtime.ping()` (private)
Asks `realtime.ping` for the revision of the game. The oldest in `known` counts: a path that was asked for later knows more than an older one may have missed, and when it is behind, `catchUp` asks from there. A revision below what a path knew when the ping left means that the game started counting again: what the listeners heard is forgotten and every path is asked for again. No answer (`timeout`, `network_error`) drops the connection, a refusal doesn't.

#### `Realtime.catchUp(since)` (private)
Calls `realtime.sync` with `since`. `reset` (too much was missed) refreshes every path. Otherwise it delivers the changes and every path knows the new revision.

#### `Realtime.refresh()` (private)
Watches every path again one by one (shows what changed meanwhile).

#### `Realtime.watch(path, round)` (private)
Tells the server to send the changes of a path (`realtime.subscribe`) and delivers what is there, page by page. What a listener knew under the path and the pages don't have was deleted meanwhile and is delivered as deleted, once. Then `known` has the revision of the page. It stops in the middle when the path or everything was stopped (`round`).

#### `Realtime.deliver(change)` (private)
Gives a change to every listener whose path covers it and that didn't hear this revision yet. One that stopped while another heard the change hears nothing more.

#### `Realtime.forget(path)` (private)
If nothing is watched anymore, clears and stops; else sends `realtime.unsubscribe` (errors ignored).

#### `Realtime.stop()` (private)
Clears ping and retry timers and releases the connection.
`round` goes up and `connecting` and `known` are let go, so nothing from before touches a listen that starts after it.

#### `Realtime.reconnect()` (private)
Only when there are watches and no retry is waiting. Waits `retryMs` times a random 0.5 to 1 (so clients do not all hit a returning server together), doubles `retryMs` up to 30 s, then connects and refreshes, retrying on failure. Only a connection that carried a watched path for `steadyMs` (`workedAt`) starts the wait over: one that opens and ends at once is asked less and less.

### `src/rooms.ts` — rooms: matching, joining, live play, and synced objects

#### Types
`RoomInfo` (id, template, region, tickRate, players, maxPlayers, closesIn seconds, url of the server the room runs on (empty if the home), connection). `RoomRegion = {name, probe}` (probe is a server to ping; empty string means the home; null means no probe). `MatchOptions = {region?, signal?}`. `RoomClosed = {reason, result}`. `StateChange = {set, removed, full, time}`. `RoomFormat = "binary" | "json"`. `Rotation` = `[x,y,z,w]`. `SyncOptions` (prefab, data up to 1 KB, shape capsule/sphere/box with radius/height/size/center, maxSpeed, step 0.3, skin 0.08, position, rotation; the template of the room decides what a prefab is checked with, the values here only count on servers up to Ansekai 1.18); places are y up, right handed, in meters. `SyncPose`, `SyncSpawned`, `SyncAuthority`. `Events<Message>` lists room events: `message`, `state`, `closed`, `kicked`, `lost`, `syncSpawned`, `syncDespawned`, `syncCorrected`, `syncAuthority`. `RoomConnection = {mode, delivery, encryption, keyExchange}`. `Pipe` is the private line type (protocol, format, `ack?`, `say`, `input`, `raw?`, `pong`, `close`). `PipeEvents = {push, packet, lost}`. `Waiting` holds a pending call.

#### Constants
`assignedPollMs` 2000, `matchPollMs` 1000, `pingRounds` 3, `webTransportTimeoutMs` 4000 (a network that blocks UDP takes the WebSocket after this), `clockSmoothing` 0.2, `defaultDelay` 0.1 seconds (how far behind the server others are drawn; the server allows a shot this far back), `inNode`.

#### `triple(value)` (private)
A Vector3 or array to `[x,y,z]` (missing numbers are 0).

#### `pose(data)` (private)
Builds a `SyncPose` from an event body (arrays to `Vector3`, rotation default `[0,0,0,1]`).

#### `shortest(from, to, amount)` (private)
Blends two rotations the short way (flips the sign if the dot product is negative) and normalizes.

#### `localSeconds()` (private)
A clock that never jumps back: `performance.timeOrigin + performance.now()` in seconds.

#### `socketPipe(socket, events)` (private)
JSON WebSocket line. Each call has an id; the reply `{id, reply:{status, body}}` settles it (status 400 or more gives `AnsekaiError(body.error ?? "room_error", status)`). Messages without a reply go to `events.push`, one that can not be read is dropped. The calls wait in `Replies` (`transport.ts`), each ends with `timeout` after `timeoutMs`. On close, pending calls fail with `network_error` and `events.lost()`. `say` on a closed socket rejects with `room_not_found`. `input` and `pong` are fire-and-forget through `say`.

#### `readReply(bytes)` (private)
Reads a binary reply: skips one byte, then varint id, varint status, a value body.

#### `binarySocketPipe(socket, events)` (private)
Same WebSocket with binary frames (`binaryType = "arraybuffer"`). Text frames go to `push`; frames that are not a reply go to `events.packet`. Writes call, input, move/raw and pong packets with `WireWriter`. Sends only when the socket is open.

#### `linkPipe(link, events, format)` (private)
A pipe over a TCP/UDP link. In binary format (and the link supports `sendBytes`) it behaves like the binary pipe, otherwise it uses JSON calls where the type is the method (`{data}` as params). The link's pushes go to `events`.

#### `Room<Message>` (class)
One room this player is in. Public: `info`, `players` (list of ids), `state` (a Map of what the room code wrote with `ansekai.room.state`). Private: `pipe`, listener sets, `ended`, `me` (function giving own player id), `own` (our synced objects: epoch and seq), `others` (a `Timeline` of snapshots per other object, one second kept), `listedAt`, `fullTime`, `fullSeen`, `offset` (room clock minus local clock), `rtt`, `names` (state key by number, binary sends a key once), `stateSeq`.

#### `Room.constructor(info, me = () => null)`
Stores the `RoomInfo` and the function that gives this player's id (from `Rooms.join`: `auth.currentPlayer?.id`). `me` is used to tell our own synced objects from others'. No network.

#### `Room.id`, `Room.protocol`, `Room.format` (getters)
Id, the real connection used (a browser stays on WebSocket), format (default `json` before attach).

#### `Room.serverTime()`
Local seconds plus the offset (the room's clock, seconds since 1970).

#### `Room.renderTime(delay = 0.1)`
`serverTime() - delay`. Draw at this time; send it with a shot.

#### `Room.ping` (getter)
Round trip in seconds, null before measured.

#### `Room.on(name, listener)`
Adds a listener, returns a remove function.

#### `Room.send(message)`
Sends `message` (waits for the room to take it); the room code hears `ansekai.on("message")`. A Vector3 can travel in binary format.

#### `Room.input(message)`
Same without waiting, for inputs every frame; ignored if the room ended.

#### `Room.syncSpawn(options)`
Binary format only. What the server checks a prefab with (shape, `maxSpeed`, `step`, `skin`) is set in the panel for the template of the room; what the client sends for them only counts on servers up to Ansekai 1.18. Calls `sync.spawn` with defaults (capsule 0.4 radius, 1 height, maxSpeed 0 meaning no speed check, step 0.3, skin 0.08, position zero, rotation identity). Stores `{epoch:0, seq:0}` for the returned object number. Other clients hear `syncSpawned`.

#### `Room.syncDespawn(object)`
`sync.despawn`, forgets it locally.

#### `Room.syncMove(object, position, rotation, velocity)`
Sends a move packet (object, epoch, incremented seq, server time, 10 floats) without waiting. Returns false if the object is not ours, the room ended, or the pipe has no raw sending (JSON format). After `syncCorrected` put the object where the event says and go on; moves sent before are dropped by the room because the epoch changed.

#### `Room.syncSample(object, time = renderTime())`
Blends two snapshots around `time` (positions and velocity by lerp, rotation by `shortest`). Null before the first snapshot.

#### `Room.leave()`
Says `leave` (errors ignored) and ends the room locally.

#### `Room.attach(...ways)`
Called by `Rooms.join` with the connections to try, in order. Opens each pipe with event callbacks (`push`, `packet`, `lost`; a loss sets `ended` and fires `lost` once), says `hello` and stores `players`. A connection counts once the room answered on it: a network that blocks TCP, UDP or WebTransport may let it open and swallow the rest. Without an answer in 4 seconds the next one takes its place, nothing is heard of the first one and its `silent` lets it rest for the next rooms. The last one has 10 seconds. An answer that refuses the player ends the join, and its connection is closed.
A connection that broke under the first message is a `network_error`: the player isn't in the room without it.

#### `Room.say(type, data)` (private)
Rejects with `room_not_found` if ended or no pipe.

#### `Room.clock(time, rtt)` (private)
Ignores a time that is not a finite number and takes such an rtt as null. On a ping from the room, computes `sample = time + rtt/2 - local`; the first sample is taken as is, later ones move the offset by 20 percent (smoothing). Stores rtt and answers `pong` at once so the room can measure the next ping.

#### `Room.changeState(change)` (private)
A full change clears the Map; removes keys; sets values; fires `state` listeners.

#### `Room.adopt(data)` (private)
Starts tracking an object of another player or the world. Returns false if it is ours (owner equals me, or in `own`) or already known. Creates a Timeline with the first snapshot.

#### `Room.list()` (private)
Asks `sync.list` (at most once a second) when a snapshot names an unknown object (its spawn event got lost); adopts and fires `syncSpawned`.

#### `Room.gone(object)` (private)
Forgets an object and fires `syncDespawned` if it was known.

#### `Room.syncEvent(name, data)` (private)
Handles `sync.spawned`, `sync.despawned`, `sync.correction` (sets the epoch and fires `syncCorrected` for our object) and `sync.authority` (an owner equal to me moves the object from `others` to `own` with the event's epoch and seq 0; otherwise it goes back to `others`; fires `syncAuthority`). Returns true if handled.

#### `Room.event(name, data, reason, result)` (private)
Tries sync events first. `room.message` fires `message`; `room.kicked` ends and fires `kicked` (the player can join again); `room.closed` ends and fires `closed` with reason and result.

#### `Room.receivePacket(bytes)` (private)
Binary packets: `event` (name, value), `sync` snapshots, `ping` (time and rtt, NaN rtt means unknown), and `state`. For state: sequence is checked (a datagram that arrives late has an older seq and is ignored), then full flag, time, new key names (number to name), set values, removed ids; fires `changeState` and acks the seq with `pipe.ack`.

#### `Room.snapshot(reader)` (private)
Reads time, full flag, total, then objects with 10 floats each into each Timeline. Unknown objects trigger `list()`. When a full snapshot has come completely (all parts seen), objects we draw that were not in it are removed (their despawn was lost).

#### `Room.end()` (private)
Marks ended and closes the pipe.

#### `Room.receive(text)` (private)
JSON events: `room.ping`, `room.state`, anything else to `event`.

#### `Rooms` (class)
Holds `http` and `auth`. Rooms calls use `request` (HTTP) with the player's token.

#### `Rooms.current()`
The newest open room that code, matching or the player sent this player to; null if none.

#### `Rooms.match(template, options)`
Waits in line for a room. Region: the given one or the nearest. It remembers the room the player was in, asks `rooms.match`, then looks every second at `rooms.current`: a room with another id ends the wait, and a line that forgot the player is taken again. When the answer of `rooms.match` got lost (`unsure`) the player may be in line, so the wait goes on.

`signal` stops it at any moment: a question on its way is left as it is, only the call that takes the place in line is waited for, so the `rooms.cancel` after it finds the player there. A stop before the first place asks for none. When a newer wait began, no cancel goes out: a player has one place in line and it belongs to the newest.

#### `Rooms.cancel()`
`/api/rooms/cancel`; true if the player was waiting.

#### `Rooms.create(template, options)`
`/api/rooms/create` with `{template, region?, data?}` (`data` is any JSON handed to the room); only if the template lets players open rooms (`players_cant_open` otherwise). Returns the `RoomInfo`; then join it.

#### `Rooms.list(options)`
`/api/rooms/list` by template or region.

#### `Rooms.regions()`
`/api/rooms/regions`, returns regions and the default.

#### `Rooms.nearestRegion()`
Pings each region's probe (`this.http.url` when the probe is an empty string; skipped when null or when `serverAddress` refuses it) and returns the fastest; the default when nothing answers. With fewer than two regions it does no pinging and returns the name of the first region (or the default if the list is empty).
At most the first 32 regions are pinged, one that needs longer than 3 seconds for an answer is no close one.

#### `Rooms.join(roomId, options)`
Format defaults to binary. POST `/api/rooms/join` gives a ticket, server url, room info and WebTransport info. For a room on another server its address goes through the rule of `serverAddress` (`invalid_url` when it does not count, the ticket goes nowhere) and the target options point there (`fixed`, that server names no home). `room.attach` then gets the roads in order: TCP/UDP link in Node if `keyExchange` is `tls` and `linkCipher` accepts the cipher; WebTransport when the mode asks for it, format is binary, info is present and available, with a 4 second timeout; and always a WebSocket at `/api/socket?ticket=...` with the binary or JSON pipe behind them. Each one after the first gets a new ticket because the first was used. One that rests goes behind the WebSocket, so a network that blocks it costs its 4 seconds once and not at every join; a room on another server rests with its host, that server alone may be out of reach. Returns the `Room`. The `/api/rooms/join` call itself always goes to the SDK's current server (`this.http`); only the link, WebTransport and WebSocket connections use the room's own server.

#### `Rooms.onAssigned(listener)`
Polls `current()` every 2 seconds; calls the listener when a new room id shows up. Failed checks are ignored, a listener that throws is reported and the polling goes on. Returns a stop function.
An answer that comes after another player signed in is dropped.

#### `Rooms.state()` (private)
`/api/rooms/current`, `{room, waiting}`.

#### `Rooms.call(path, body)` (private)
`request` POST with the player token.

#### `Rooms.ping(server)` (private)
One warm-up GET then 3 timed GETs of `/api/network/ping`; the best time in ms; null on any failure.
Every ping waits `pingWaitMs` at most, or `timeoutMs` when that is less.

#### `Rooms.playerToken()` (private)
Token or throws `not_signed_in`.

### `src/storage.ts` — where the session is saved (not the files module)

#### `SessionStorage` (type)
`get`, `set`, `remove`; each may be sync or async.

#### `memoryStorage()`
A Map; lost on restart. Default in Node.

#### `browserStorage()`
Probes `localStorage` by writing and removing a key. If that fails (private windows can refuse it) returns the memory storage.

### `src/timeline.ts` — smooth drawing between snapshots

#### `Moment<Value>` (type)
`{ before, after, amount }`.

#### `defaultKept`
1 second.

#### `Timeline<Value>` (class)
A list of `{time, value}` kept sorted.

#### `Timeline.constructor(keptSeconds = 1)`
How long history stays.

#### `Timeline.push(time, value)`
Drops a snapshot whose time is not a finite number. Inserts in order (an older snapshot is placed in its place), then drops entries older than newest minus the kept time, but always keeps at least 2.

#### `Timeline.at(time)`
Null when empty. Before the first or after the last, both sides are that one (amount 0 or 1); a time that is not a number gives the last. Otherwise the two around it and the fraction between.

#### `Timeline.latest()`
Newest value or null.

#### `Timeline.clear()`
Empties.

#### `lerp(from, to, amount)`
`from + (to - from) * amount`.

## Settings, constants and limits

| Name | Value | Meaning |
|---|---|---|
| `defaultTimeoutMs` (client.ts) | 10000 | HTTP timeout |
| `maxBusyTries` (http.ts) | 3 | retries on 503 `busy` |
| `pingMs` / `udpPingMs` (realtime.ts) | 20000 / 5000 | realtime keep-alive |
| `firstRetryMs` / `lastRetryMs` | 1000 / 30000 | realtime reconnect back-off |
| `steadyMs` | 10000 | how long a connection has to work before the back-off starts over |
| `helloMs` / `lastHelloMs` | 4000 / 10000 | the answer to the hello of a room, on the last connection |
| `assignedPollMs` | 2000 | `onAssigned` polling |
| `matchPollMs` | 1000 | `match` polling |
| `pingRounds` | 3 | timed region pings |
| `pingWaitMs` | 3000 | longest wait for one ping of a region |
| `maxRegions` | 32 | regions that are pinged |
| `webTransportTimeoutMs` | 4000 | give up on WebTransport |
| `clockSmoothing` | 0.2 | room clock smoothing |
| `defaultDelay` | 0.1 s | render delay |
| `headerSize`/`tagSize` (link.ts) | 25 / 16 | Self packet header/tag |
| `resendMs` | 250 | UDP resend |
| `forgottenMs` (link.ts) | 4 min | a link quiet for longer isn't used |
| Session key | `ansekai.<gameKey>.session` | saved session |
| Home key | `ansekai.<gameKey>.home` | `{origin, home}`: the remembered home and the address it belongs to |
| Content key | `ansekai.content.<gameKey>.<language>` | saved content |
| default language of a mail | `navigator.language`, else empty (English) | `forgotPassword`, `verifyEmail`, `changeEmail` |
| Limits in messages | value 12 KB, 100 keys, 32 subscriptions, key 1 to 128 chars, link life 1 s to 7 days | enforced by the server |

## Things that bite

- `Auth.currentPlayer` is null until the saved session has been read. Call `await client.auth.token()` or use `onChange` first.
- A ticket of `forgotPassword`, `verifyEmail` or `changeEmail` is not saved by the SDK. A game that wants the player to go on after a restart keeps it, or asks for a new code.
- `resetPassword` signs nobody in and ends every session of the player, also the one of this device. Call `login` after it.
- A expired session shows up only when the server says so (`token_expired`); `restore` does not check dates.
- `locate` runs once per client and asks the address the game was given every time, so a wrong note lives until the next start at most. While the game runs, a 421 or a home that stops answering moves it.
- `Rooms.join` tickets are single use; that is why the WebTransport fallback asks for a new one.
- `link.ts` must never be imported statically from code that a browser bundle reaches; keep the dynamic import with the ignore comments.
- Do not call `Room.syncMove` in the JSON format; it returns false.
- Unsubscribing the last listener of the last path stops the whole live connection.
- Error codes missing from the `messages` map give the generic "The server said <code>." text.
- Timers in realtime and the TCP/UDP link sockets are `unref`ed, so they alone do not keep Node alive. Whether a WebSocket or WebTransport connection keeps Node alive is (unclear: depends on the runtime); call `client.close()` before exit anyway.
- UDP resends re-seal the same call with new counters; the server must ignore duplicates (unclear: how the server dedups).
- Never send a write again after an error with `unsure`, it may have run. `goesTwice` says what may go again by itself.
- After every `await` in `realtime.ts` compare `round`: the game may have stopped everything and started again.

## How to change it

1. **Add a new module** (for example `leaderboards`): make `src/leaderboards.ts` with a class that takes `Auth` and calls `auth.call("leaderboards.xxx", params)`; add it as a field and in the constructor of `Ansekai` in `client.ts`; export it from `index.ts`; add error codes to `messages` in `errors.ts`.
2. **Add an error message**: add the code and sentence to `messages` in `errors.ts`.
3. **Add a Player Data or Cache method**: add a method to `data.ts` or `cache.ts` that calls `this.entry("data.newmethod", {...})` or `auth.call`, and map expected not-found codes to null as the others do.
4. **Support a new cipher on links**: add an entry to `ciphers` in `link.ts` with the Node cipher name and key size; `linkCipher` will then accept it. The server side must offer it too.
5. **Add a room event**: handle the event name in `Room.event` (or `syncEvent` for `sync.*`), add the key to `Events` and to the `listeners` object in `Room`, and export any new type from `index.ts`.
