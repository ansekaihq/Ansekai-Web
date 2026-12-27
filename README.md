# @ansekai/web

Ansekai SDK for browser games and Node. It has no dependencies.

## Install

```sh
npm install @ansekai/web
```

A page without a bundler loads it from a CDN as a module, pin the version:

```html
<script type="module">
  import { createClient } from "https://cdn.jsdelivr.net/npm/@ansekai/web@1.4.0/+esm";
</script>
```

`https://unpkg.com/@ansekai/web@1.4.0/dist/index.js` and `https://esm.sh/@ansekai/web@1.4.0` serve the same files.

## Use

```ts
import { createClient, AnsekaiError } from "@ansekai/web";

const ansekai = createClient({
  url: "https://ansekai.dev",
  gameKey: "key from the SDK page of the panel",
});

ansekai.auth.onChange((player) => {
  console.log(player ? `Signed in as ${player.email}` : "Signed out");
});

try {
  await ansekai.auth.register("player@example.com", "a good password");
} catch (error) {
  if (error instanceof AnsekaiError && error.code === "email_taken") {
    await ansekai.auth.login("player@example.com", "a good password");
  }
}
```

The Auth module of the game must have the email and password method on.

`url` is `https://ansekai.dev`. When the game lives on another server of the network, the client asks at every start where and talks to that server; the device remembers the answer for a start that gets none. A game that is given an `https` address only goes on over `https`: a home or a room at a plain `http` address isn't used, joining such a room throws `invalid_url`.

## Connections

Every module answers on every connection. A client starts on HTTP, and when the server says that a module wants WebSocket, TCP or UDP the next calls move there by themselves. `ansekai.protocol` is the connection in use, `ansekai.preferredProtocol` is the one the module asked for.

| Runs on | HTTP | TCP | UDP |
| --- | --- | --- | --- |
| Browser | Yes | No | No |
| Node | Yes | Yes | Yes |

A browser can't open TCP or UDP sockets, so it stays on HTTP or moves to WebSocket. `realtime.subscribe` always keeps a connection open, it uses the one the module wants and WebSocket if that one is HTTP or out of reach. It reconnects by itself and only asks for what it missed. Node needs an `https` url, keys only leave over TLS. A game with AES-GCM-SIV or ML-KEM stays on HTTP in Node too, for now. A failed move never breaks a call, the client keeps the connection it has. In Node, call `ansekai.close()` when you are done. A plugin with its own settings in the panel gets its own connection the same way, the first call of its function tells the client where it goes.

## Auth

| Call | Does |
| --- | --- |
| `auth.register(email, password)` | Creates a player and signs them in |
| `auth.login(email, password)` | Signs a player in |
| `auth.guest()` | Starts a player without an account, the game must have guests on in the panel. The player has `guest: true` and no email |
| `auth.upgrade(email, password)` | Gives the guest of this device an email and a password, it keeps its id, its saves and its session. Needs email and password on too |
| `auth.google(idToken)` | Signs in with the ID token Google gave the game, like the `credential` of Google Identity Services. The game must have Google on and the client ID in the panel. A player who registered the same email gets the account |
| `auth.upgradeGoogle(idToken)` | Gives the guest of this device a Google account, it keeps its id, its saves and its session |
| `auth.forgotPassword(email, language?)` | Mails a code to a player who forgot the password and gives a ticket. The mail is in the language of the browser or the one you name, English or Turkish. The answer is the same for an email nobody has. The game needs a mail account in the panel, `mail_off` says that it has none |
| `auth.resetPassword(ticket, code, password)` | Sets a new password with the ticket and the code. Every session of the player ends, sign in with the new password after it |
| `auth.verifyEmail(language?)` | Mails a code to the signed in player and gives a ticket for `confirmEmail` |
| `auth.changeEmail(email, password, language?)` | Asks to move the account to another email and gives `{ ticket, currentCode }`. With `currentCode` the old address got a code too, both are needed |
| `auth.confirmEmail(ticket, code, currentCode?)` | Finishes either of the two and gives the player, `verified` is true then. A wrong code is `wrong_code`. After five of them, or when the ticket is too old, it is `code_expired`. The mail says that its code works for 30 minutes |
| `auth.logout()` | Signs out, the device forgets the player even if the server can't be reached |
| `auth.me()` | Asks the server who is signed in and keeps that player on the device, it throws `token_expired` when the session is over |
| `auth.expiresAt` | When the session ends, `null` if it never ends |
| `auth.currentPlayer` | The player of this device, without asking the server |
| `auth.onChange(listener)` | Calls the listener now and on every change, the result stops it |
| `data.get(key)` | Reads a key, `null` if it isn't there. `{ playerId }` reads a public key of another player |
| `data.list()` | Reads every key of the player. `{ playerId }` reads the public keys of another player |
| `data.set(key, value)` | Saves any JSON value. `{ version }` refuses the write if the key changed, `version: 0` only creates |
| `data.delete(key)` | Deletes a key, it takes `{ version }` too |
| `data.increment(key, by)` | Adds to a number in one step, two devices can't lose each other's change |
| `realtime.get(path)` | Reads a value that the whole game shares, `null` if it isn't there |
| `realtime.list(path)` | Reads the values at and under a path, `{ after, limit }` gives the next page |
| `realtime.subscribe(path, listener)` | Calls the listener with what is there now and with every change at and under the path, the result stops it |
| `realtime.set(path, value)` | Saves a value on a `shared` path, it takes `{ version }` like `data.set` |
| `realtime.delete(path)` | Deletes a value on a `shared` path |
| `plugins.call(name, params)` | Runs a function of a plugin on the server, `ansekai.fail("code")` arrives as an error with that code |

## Storage

Every file gets an id when it is uploaded, and every other call reaches it by that id. The id never changes, `replace` puts new bytes under it and `move` puts the file in another folder. Folders only help people find files, a folder exists while a file is inside it. Keep it in Player Data or the Realtime Database to find the file again.

```ts
const file = await ansekai.storage.upload(blob, { name: "avatar.png", access: "public" });

await ansekai.data.set("avatar", file.id);

const bytes = await ansekai.storage.download(file.id);
image.src = ansekai.storage.publicUrl(file.id);
```

| Call | Does |
| --- | --- |
| `storage.upload(body, { name, access, folder, contentType })` | Saves a `Blob`, `ArrayBuffer`, typed array or string as a new file of the player and gives it with its `id`, `folder` is a path like `levels/forest` |
| `storage.replace(id, body)` | Puts new bytes under the same id, `{ name }` renames it too |
| `storage.download(id)` | Reads the bytes as a `Uint8Array`, `{ range: { offset, length } }` reads a part |
| `storage.text(id)` | Reads a file as text |
| `storage.info(id)` | Reads the name, size, type and access of a file, `null` if it isn't there |
| `storage.list()` | The files of the player from the newest in every folder. `{ folder }` opens one folder and gives the folders right under it too, `""` is the root. `{ playerId }` shows what another player shares, `{ after, limit }` gives the next page |
| `storage.update(id, { name, access, folder })` | Renames a file, changes who reads it or moves it |
| `storage.move(id, folder)` | Moves a file to another folder, the id stays |
| `storage.delete(id)` | Deletes a file |
| `storage.url(id, { expiresIn })` | A link that works without a key for `expiresIn` seconds, one hour by default and a week at most |
| `storage.publicUrl(id)` | The link of a `public` file, it never expires |

Access is `private` for only its player, `players` for every signed in player and `public` for anyone with the game key. The bytes follow the connection of the storage module like its other calls: on a WebSocket every file takes a WebSocket of its own, on WebTransport a stream of its own in the session, so a big file never holds the calls up. On HTTP they go over HTTP, and so does the first file of a new client, its answer moves the next ones. The Files tab of the panel can send them on another road than the calls. Storage takes no TCP or UDP. A road that breaks hands the file to HTTP. Uploads and downloads have no timeout, pass `{ signal }` to stop one.

## Cache

Fast values that don't have to last, a restart of the server empties the cache. Every key picks a tier: `memory`, the default, is the fastest and small, `disk` keeps more and counts against the cloud saves.

```ts
await ansekai.cache.set("lobby", { players: 3 }, { ttl: 60 });
await ansekai.cache.set("level", bigLevel, { tier: "disk", ttl: 3600 });

const lobby = await ansekai.cache.get("lobby");
const leader = await ansekai.cache.get("leader", { shared: true });
```

| Call | Does |
| --- | --- |
| `cache.get(key)` | Reads a key of the player, `null` if it isn't there or ran out. `{ shared: true }` reads a key of the whole game, only server code writes those |
| `cache.set(key, value, { tier, ttl })` | Keeps a value, `ttl` is in seconds, 30 days at most, without it the key stays until the cache needs the room |
| `cache.setIfAbsent(key, value, options)` | Keeps a value only if the key isn't there, `false` when someone was first |
| `cache.delete(key)` | Deletes a key, `false` if it wasn't there |
| `cache.increment(key, by, options)` | Adds to a number in one step, a missing key starts from zero, the options only count for a new key |

A full cache throws `cache_full`. Plugins and loops reach it as `ansekai.cache` with the same calls, `{ player = id }` in the options or a player id as the last argument of `get` and `delete` names a key of a player.

## Content

Texts in every language and remote config, written and published on the Content page of the panel. The game loads them once at start, the device keeps the last version: a start with nothing new is one small request, a start offline uses what it kept.

```ts
await ansekai.content.load(); // The language of the browser, or load("tr")

title.textContent = ansekai.content.text("menu.play");
price.textContent = ansekai.content.text("shop.buy", { price: 120 });

const gems = ansekai.content.config("shop.gems", 100);
const winter = ansekai.content.config("event.winter", false);
```

| Call | Does |
| --- | --- |
| `content.load(language)` | Gets the live version in that language: the same one, then its base like `tr` for `tr-TR`, then the default language of the game. `false` when the game published nothing and has nothing kept |
| `content.text(key, params, fallback)` | A text, `{name}` in it takes `params.name`. A missing key gives `fallback`, or the key itself |
| `content.has(key)` | Whether the version has the text |
| `content.config(key, fallback)` | A value of remote config, `fallback` when it is missing or of another type |
| `content.texts`, `content.configs` | Every text and every config value of the version |
| `content.language`, `content.version` | What was loaded |

A text missing in a language already holds the one of the default language. Nothing needs a signed in player.

## Rooms

A room runs the Luau of a template on the server for a match, a lobby or a world, players join it and talk to its code. Matching puts waiting players into rooms, server code opens rooms with `ansekai.rooms.create` and sends players to them:

```ts
const info = await ansekai.rooms.match("duel");
const room = await ansekai.rooms.join(info.id);

room.on("message", (message) => draw(message));
room.on("closed", ({ reason, result }) => showResult(reason, result));

await room.send({ kind: "move", x: 3, y: 4 });
```

| Call | Does |
| --- | --- |
| `rooms.match(template, { region })` | Waits in line in the closest region of the game, or the one given, and gives the room matching opened |
| `rooms.cancel()` | Leaves the line |
| `rooms.create(template, { region, data })` | Opens a room when the template lets players do so |
| `rooms.list({ template, region })` | Open rooms the player can join |
| `rooms.regions()`, `rooms.nearestRegion()` | The regions rooms of the game open in, and the one whose server answers this device the fastest |
| `rooms.current()` | The newest open room that code, matching or the player sent the player to, `null` if there is none |
| `rooms.onAssigned(listener)` | Calls the listener when code sends the player to a room, the result stops it |
| `rooms.join(id)` | Joins an open room and opens its connection, the room hears `join` |
| `room.send(message)` | Sends anything JSON can hold, the room hears it in `ansekai.on("message")` |
| `room.on(name, listener)` | `message`, `closed` (with its reason and result), `kicked` and `lost` |
| `room.leave()` | Leaves the room, the room hears `leave` |

A room can run on a server of another region than the game, `rooms.join` connects there by itself.

The template picks the connection like the settings of a module: WebSocket, TCP or UDP with its delivery, encryption and key exchange. Node takes TCP or UDP when the template asks for it, a browser always joins with a WebSocket. `room.protocol` tells which one a room uses.

### Synced objects

An object this player moves, like its character, is the same in every client of the room. In a room whose template has a world the server checks every move against it and takes back a way through a wall, a place inside one, too much speed or a jump. Places are y up, right handed and in meters.

```ts
const hero = await room.syncSpawn({ prefab: "Hero", position: new Vector3(0, 0, 0) });

room.on("syncCorrected", (correction) => player.position.copy(correction.position)); // The room put it back
room.on("syncSpawned", (object) => scene.add(make(object.prefab, object.object))); // An object of another player or of the world

// Every frame, even when it stands still
room.syncMove(hero, new Vector3(x, y, z), [0, 0, 0, 1]);

const other = room.syncSample(object); // Where it was at renderTime(), between two snapshots
```

What a prefab is checked with, its shape, the speed it may go, stairs and skin, is set in the panel for the template of the room, under the name of the prefab; one the template doesn't name is a capsule of 0.4 and 1 m that goes 10 meters a second at most. The options `shape`, `maxSpeed`, `step` and `skin` of `syncSpawn` only count on servers up to Ansekai 1.18, a game on such a server still sends them.

An object of the world, like a ball, comes with its `key` and the authority `"server"`. A player whose object touches it holds it for a while: `syncAuthority` names this player, it moves the ball with `syncMove` until the next `syncAuthority` gives it back. Synced objects need the binary format, the default of `rooms.join`.

## Errors

Everything throws `AnsekaiError` with `code`, `status`, `retryAfter` in seconds and a `message` for people.

A call that got no answer has `status` 0. `network_error` says that the server can't be reached, `connection_lost` that the call left and the connection broke before the answer, `timeout` that no answer came in time. `unsure` is true when the server may have run it anyway: read what is there before you send a write again. The SDK repeats a call by itself only when it changes nothing, like `data.get`, or never left, so `data.increment`, a plugin call or an upload runs once. A browser doesn't say why a call over HTTP failed, so a write that ended with `network_error` is `unsure` there. A write with a `version` is safe to repeat, the server refuses the second one.

A listener that throws stops neither the others nor the connection, its error shows in the console like any other.

## Example

`examples/basic-site` is a small site with sign in, sign up and sign out, `npm run example` starts it.

## Tests

`npm test` runs without a server. `ANSEKAI_URL` and `ANSEKAI_KEY` add a run against a real one. `test/move.mjs` follows the connection setting of a real game.

## Documentation

- [Guide](guide/README.md), Turkish [guide/README.tr.md](guide/README.tr.md): every module, file and function in plain words, next to the `ARCHITECTURE.md` files
- [CONTRIBUTING.md](CONTRIBUTING.md), Turkish [CONTRIBUTING.tr.md](CONTRIBUTING.tr.md): how to change the code and send it
- [Threat model of Ansekai](https://github.com/ansekaihq/Ansekai/blob/main/THREAT_MODEL.md): what is trusted, what is attacked and what stops it
