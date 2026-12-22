# web-tests — part 1: the example sites (basic-site, fps, open-world app code)

## What this part is

This part covers the example web sites that ship inside the Web SDK repo (Ansekai-Web), folder `examples/`. Ansekai is the game backend. The Web SDK (`@ansekai/web`, built into `/dist/index.js`) is the JavaScript library a browser game uses to talk to it. The three examples show how to use that library for real:

- `basic-site` is a small "Ember Mine" site. It shows sign-in, Player Data (the keys one player keeps), plugins (Luau code that runs on the server), the Realtime Database (paths everybody shares), and Storage (files).
- `fps` is "Ridgeline Arena", a first-person shooter in Three.js. It shows rooms (a live server-side match), room state, room messages and Kumi-made Luau code (Kumi is the visual scripting tool; it writes Luau code from a graph).
- `open-world` is "Driftwood Isles", a small shared island you walk around. It shows rooms with regions and a hand-written room template.

Words used here. A **plugin** is Luau code that you paste in the panel; it runs on the server inside a sandbox and the browser calls its functions (`rpc`). A **room** is one running copy of a room template on a server; players join it and send it messages. A **room template** is the Luau code of a room. A **loop** is a timed job on the server (`ansekai.every`). **Player Data** is key/value storage per player. **Realtime Database** is a tree of shared paths that clients can subscribe to. **Game key** is the public key that tells the SDK which game it talks to. **Panel** is the admin web app of Ansekai.

The files of this part are the JavaScript and Luau code of the three examples plus their tiny static servers. The HTML, CSS and READMEs of the examples, the fps `arena.kumi.json` / `profile.kumi.json` graphs, `fps/game.js` is included here, and `open-world/world.js` is outside this part (it is in the next part). The SDK source and the `test/` folder are not in this part either.

## How it works from start to finish

Every example runs the same way:

```
node serve.mjs  ->  http://127.0.0.1:PORT/examples/<name>/
browser loads index.html -> app.js (ES module)
app.js imports  "/dist/index.js"   (the built SDK, served by serve.mjs from ../../dist)
app.js: createClient({ url, gameKey })
   -> ansekai.auth.*   sign in / guest / register
   -> ansekai.data.*   Player Data
   -> ansekai.plugins.call(name, params)   runs a Luau rpc on the server
   -> ansekai.realtime.* / ansekai.storage.* / ansekai.rooms.*
```

basic-site flow:

1. `app.js` reads the saved `{ url, gameKey }` from `localStorage` and calls `connect`, or shows the setup form.
2. `connect` creates the client, starts the other modules (`startSave`, `startRunner`, `startStorage`, `startWorld`, `startLobby`) and listens to `auth.onChange`.
3. When a player signs in, `showPlayer` runs and calls `loadSave` and `loadStorage`.
4. Buttons call the SDK. The rules (gold, prices) live in `mine.luau` on the server, never in the browser.

fps flow:

```
play() -> createClient -> auth.me or auth.guest -> findArena -> rooms.join
room.on("state")   -> onState   -> own player HUD, others into Timeline
room.on("message") -> onMessage -> tracers, hit marker, kill feed, round banner
requestAnimationFrame(frame) -> arena.move, room.input(move/shoot), arena.draw
```

The browser walks by itself and sends the position 30 times a second. The room (`arena.luau`) checks speed and bounds, checks shots against a recorded history (lag compensation), and owns hp, kills and deaths.

open-world flow: `connect` -> `pickCharacter` (also asks `rooms.nearestRegion`) -> `setSail` -> `findIsle` -> `rooms.join` -> `room.send({t:"hi"})` -> the room (`isles.luau`) answers `welcome`, then `joined`, `state`, `picked`, `chat`, `item`, `left` messages that `onMessage` turns into drawing calls on `World`.

## Files

### `Ansekai/SDKs/web/examples/basic-site/app.js` — entry point: setup, auth, connection

The main script of basic-site. It owns the client object, the setup form, the sign in/up forms, the guest and upgrade buttons, and a "roads" display (which transport each module uses). The other files of the site export small `start...` functions that it calls. It is loaded by `index.html` as a module (not in this part).

#### Imports
`createClient` from `/dist/index.js`, plus `setLobbyPlayer`/`startLobby` (lobby.js), `startRunner` (runner.js), `loadSave`/`startSave` (save.js), `loadStorage`/`startStorage` (storage.js), `busy`/`log`/`say`/`sayError` (ui.js), `startWorld` (world.js).

#### `settingsKey`, `modules`, `statusMs`
`settingsKey = "ansekai.example"` is the `localStorage` key for the saved URL and game key. `modules = ["auth","data","realtime","storage"]` are the SDK modules whose road is shown. `statusMs = 1000` is how often the road display refreshes.

#### `page`
One object holding every DOM element used. `page.roads` is built with `Object.fromEntries` from `modules` and the ids `#road-auth`, `#road-data`, `#road-realtime`, `#road-storage`. If an id is missing in `index.html`, the value is `null` and `showRoads` will throw.

#### Module state: `ansekai`, `stops`, `registering`
`ansekai` is the live client or `null`. `stops` is a list of "stop listening" functions. `registering` says whether the auth form creates an account (true) or signs in (false).

#### `showConnected(connected)`
Shows the game section and hides setup when connected, and the opposite when not. Also shows the "forget" button only when connected. Called by `connect`, the forget handler and the startup code.

#### `chooseForm(register)`
Switches the auth form between "Sign in" and "Create account": sets `registering`, the two `aria-pressed` toggles, the submit text, and clears the message. Called by the two toggle buttons and once at startup.

#### `showPlayer(player)`
Callback of `ansekai.auth.onChange`. `player` is an object (`id`, `email`, `guest`) or `null` when signed out. It shows or hides the sign-in form, the player card and the "mine" section; tells the lobby who the player is (`setLobbyPlayer`); fills email ("Guest" for guests), id and token expiry (`ansekai.auth.expiresAt`, "Never" if null). If a player exists it calls `loadSave()` and `loadStorage()` and sends their errors to `sayError`. Edge case: for a guest the upgrade form is shown.

#### `showRoads()`
For each module compares `ansekai.protocolOf(module)` (the transport in use now) with `ansekai.preferredProtocolOf(module)` (the one the SDK wants). Writes e.g. `http (wants webtransport)` when they differ, except when the wanted one is `http`. It lets you see the SDK's automatic fallback. Called by a timer every `statusMs`.

#### `disconnect()`
Runs every stop function, empties `stops`, closes the client (`ansekai.close()`) and sets it to `null`. Called by `connect` (before a new connection) and the forget handler.

#### `connect(settings)`
`settings` is `{ url, gameKey }`. Disconnects any old client, creates a new one with `createClient`, starts save, runner, storage, starts the road timer, registers `auth.onChange(showPlayer)`, `startWorld` and `startLobby` (their return values are stop functions) and the timer clear, shows the game, logs "Connected to ...". Side effects: network connections, timers.

#### Event handlers (setup form, toggles, auth form, guest, upgrade, check, logout, forget)
- Setup form submit: reads `url` and `gameKey`, saves them in `localStorage`, calls `connect`.
- Auth form submit: runs `auth.register` or `auth.login` inside `busy`, logs, resets the form, says "Welcome!".
- Guest click: `auth.guest()`; a guest is an account with no email.
- Upgrade submit: `auth.upgrade(email, password)` gives the same player an email; its id and saved data stay.
- Check click: `auth.me()` asks the server who it is (a real round trip).
- Logout click: `auth.logout()`.
- Forget click: disconnects, removes the saved settings, shows setup.

#### Startup code
Calls `chooseForm(false)`, then reads `localStorage`; if saved settings exist it calls `connect(JSON.parse(saved))`, else shows setup. Note: `JSON.parse` here is not in a try/catch, so a corrupted saved value would stop the script (unlike the fps and open-world examples).

### `Ansekai/SDKs/web/examples/basic-site/lobby.js` — a shared chat on the Realtime Database

A shared path `lobby`: each message is written by a player to its own path `lobby/<time>-<random>` and every client subscribed to `lobby` hears it at once.

#### `page`, `maxMessages`, `messages`, `ansekai`, `playerId`
Elements `#lobby` (list), `#lobby-form`, `#lobby-send`. `maxMessages = 30`. `messages` is a `Map` path to value. `playerId` is the signed-in player id (to decide which messages get a delete button).

#### `show()`
Redraws the list. Sorts entries by path with `localeCompare` (the path starts with `Date.now()`, so the path order is the time order; note this works while the time has the same number of digits) and keeps the last `maxMessages`. Each line has the name and text built with `element` (text only, so players cannot inject HTML). Own messages (`value.playerId === playerId`) get a "×" button calling `ansekai.realtime.delete(path)`. Scrolls to the bottom.

#### `hear(change)`
Subscription callback. `change` has `path`, `value`, `deleted`. Updates the map and calls `show`.

#### `startLobby(client)` (exported)
Stores the client, clears messages, shows, and returns the result of `ansekai.realtime.subscribe("lobby", hear)` which is a stop function. Called from `connect` in app.js.

#### `setLobbyPlayer(id)` (exported)
Stores the player id and redraws. Called from `showPlayer`.

#### Form submit handler
Ignores empty text. Otherwise builds the path `lobby/<Date.now()>-<8 random chars of crypto.randomUUID()>` and calls `ansekai.realtime.set(path, { from: heroName(), playerId, text })`. Needs the player to be signed in (the server decides; errors go to `sayError` through `busy`). Uses `heroName` from save.js.

### `Ansekai/SDKs/web/examples/basic-site/mine.luau` — the server rules of "Ember Mine"

A Luau plugin. You paste it in the panel as a plugin and publish it. Comment in the file: `gold` is a Server key (the clients can read it but only server code writes it).

#### `prices`
`{ torch = 10, pickaxe = 25 }`.

#### `ansekai.on("player.registered", ...)`
Event handler. When a player is registered, sets `gold` to 20 with `ansekai.data.set(event.player, "gold", 20)`. Guests who never go through a register event are (unclear: whether a guest signup also fires this event, not shown in this file).

#### `ansekai.rpc("dig", ...)`
Callable from the browser as `plugins.call("dig")`. Reads the player's `pickaxe` count (default 0) and increments `gold` by `1 + pickaxes`, returns `{ gold = newGold }`. The client cannot cheat on the pickaxe count.

#### `ansekai.rpc("buy", ...)`
Takes `params.item`. Looks up the price; `ansekai.fail("unknown_item")` if not found; `ansekai.fail("not_enough_gold")` if gold is too low; otherwise subtracts gold, increments the item count, logs `sold`, returns `{ gold = ... }`. All writes of one run are one transaction: if it fails, nothing stays. The failing code reaches the browser as `AnsekaiError.code`.

#### `ansekai.every("boss", 3600, ...)`
A loop that runs every hour. It picks a boss name from three using `os.time() / 3600` and writes it to the Realtime path `events/boss`, which `world.js` shows. Run times of loops are a server matter (unclear: exact schedule alignment).

### `Ansekai/SDKs/web/examples/basic-site/runner.js` — call any plugin function by hand

Lets you type a function name and JSON params and call `ansekai.plugins.call(name, params)` for the signed-in player. Unlike "Try it" in the panel, the changes stay.

#### `page`, `ansekai`
Elements `#run-form`, `#run-button`, `#run-result`.

#### `startRunner(client)` (exported)
Stores the client and hides the result box. Called from `connect`.

#### `show(text, failed)`
Writes the text in the result box, toggles class `failed`, shows it.

#### Submit handler
Reads `name` and `params` (default `"{}"`). If the JSON is bad, shows an error and returns. Otherwise calls the plugin; the result `null` prints "Finished, the changes are saved.", else pretty JSON. Then `loadSave()` refreshes the key list. On an `AnsekaiError` it shows `code: nothing was changed.` (the server undid the run); any other error is rethrown into `busy`, which calls `sayError`.

### `Ansekai/SDKs/web/examples/basic-site/save.js` — Player Data

Everything about one player's keys (`ansekai.data`). They follow the player to every device.

#### `page`, `ansekai`, `heroVersion`
Elements for gold, dig, buy buttons, hero form, key list, key form, and "visit" form. `heroVersion` is the version of the `hero` key last seen; 0 means the key must not exist yet.

#### `showKey(list, entry, onDelete)`
Adds a `<li>` with key, JSON value and an access tag (`entry.access`, e.g. private/public/server). If `onDelete` is given it adds a "×" button.

#### `removeKey(entry)`
`ansekai.data.delete(key)` then `loadSave()`.

#### `loadSave()` (exported)
`ansekai.data.list()` gives entries (`key`, `value`, `version`, `access`). Finds `hero` and `gold`, stores `heroVersion`, fills the hero form (default level 1), shows gold, redraws the list. Called when a player appears, after a plugin run, after a buy.

#### `heroName()` (exported)
Hero name from the form, trimmed, or "A miner". Used by lobby.js.

#### `startSave(client)` (exported)
Stores the client.

#### `dig` click, `buy(button, item)`
`dig` calls plugin `dig` and shows `answer.gold`. `buy` wires a button to plugin `buy` with `{ item }`; on success it refreshes; on `AnsekaiError` with code `not_enough_gold` it says "You need more gold." Other errors are rethrown. Used for `torch` and `pickaxe`.

#### Hero form submit
Calls `data.set("hero", {name, level}, { version: heroVersion })`. The version is optimistic locking: if another tab saved first the server refuses with `version_conflict`; the code tells the user and reloads the newer one. Level is `Number(...)`.

#### Key form submit
Parses the value as JSON (bad JSON says so and returns), then `data.set(key, value)`, resets, reloads.

#### Visit form submit
`data.list({ playerId })` lists another player's keys. Only public keys are returned; private ones look absent.

### `Ansekai/SDKs/web/examples/basic-site/serve.mjs` — tiny static server

A Node script with no dependencies. It serves the whole Web package root (`../..` from the file) from one address, because the page needs both `examples/` and `dist/`. The three examples have the same file; they differ only in the default `port` and `start` path.

#### `root`, `port`, `start`, `types`
`root` is the package folder. `port` is `PORT` env or 5173 (fps uses 5175, open-world 5174). `start` is `/examples/basic-site/`. `types` maps `.html`, `.js`, `.css` to content types; other extensions get `application/octet-stream`.

#### Request handler
`/` redirects (302) to `start`. A path ending in `/` gets `index.html`. The path is normalized and must start with `<root>/examples/` or `<root>/dist/`, else it is treated as not found (a guard against reading other files). Any read error gives 404 "Not found". It listens on `127.0.0.1` only and prints the URL. Note: files of other types (images, `.luau`) would be served as octet-stream.

### `Ansekai/SDKs/web/examples/basic-site/storage.js` — the Storage module (files)

Each file has an id for life. Player Data keeps the id; the store keeps the bytes.

#### `page`, `portraitKey`, `ansekai`, `folder`
`portraitKey = "portrait"` is the Player Data key that holds the picture's file id. `folder` is the open folder path ("" = root).

#### `size(bytes)`
Human text: B, KB, MB.

#### `showPortrait(id)`
Shows or hides the image. For an id it sets `src` to `ansekai.storage.publicUrl(id)` plus `&v=<time>` to dodge the browser cache. Public files can sit in an `<img>` forever (the link never expires).

#### `choosePortrait(file)`
Reads the saved id from `data.get("portrait")`. If there is one it calls `storage.replace(id, file, { name })` (same id, new bytes). If not, `storage.upload(file, { name, folder: "portraits", access: "public" })` then `data.set("portrait", stored.id)`. Then shows and reloads the list.

#### `openFile(file)`
Gets a signed link `storage.url(id, { expiresIn: 3600 })` (one hour) and opens it in a new tab with `noopener`.

#### `removeFile(file)`
`storage.delete(id)`; if that file was the portrait, deletes the key and clears the image; reloads.

#### `loadFiles()` (exported)
`storage.list({ folder })` returns `{ folders, files }`. Draws a ".." row when inside a folder (goes up by cutting at the last `/`), folder rows (name, file count, bytes) and file rows (name, size, access, Open, Delete). Uses a local variable named `page_` so it does not hide the `page` object. Errors from folder clicks go to `say`.

#### `loadStorage()` (exported)
Shows the portrait from the saved id, then `loadFiles`. Called when a player appears.

#### `startStorage(client)` (exported)
Stores the client and registers listeners: the portrait button clicks the hidden input; on change takes the first file, clears the input, runs `choosePortrait`. The note form uploads text as `<name>.txt` into the open folder with access `players` if the checkbox is checked, else `private`. On `AnsekaiError` code `uploads_disabled` it says the game has uploads off (Storage settings). Danger: `startStorage` adds listeners every time it runs, and `connect` can run several times (reconnect), so listeners can be added more than once (unclear: whether the page is reloaded in practice; `forget` does not reload here).

### `Ansekai/SDKs/web/examples/basic-site/ui.js` — shared helpers

#### `message`, `activity`, `maxLines`
`#message` shows status, `#activity` is a log list, `maxLines = 40`.

#### `element(tag, className, text)` (exported)
Creates an element with `textContent` set (text from other players stays text, never HTML).

#### `say(text, tone)` (exported)
Sets the message text and class (`good`, `bad` or empty).

#### `sayError(error)` (exported)
Non-SDK errors become "Something went wrong." For `AnsekaiError` it shows `error.message` and, if `error.retryAfter > 0`, adds "Try in N seconds." (rate limit).

#### `log(text)` (exported)
Prepends a line with the time to the activity list and removes lines over 40.

#### `busy(button, call)` (exported)
Disables the button, awaits `call`, sends errors to `sayError`, enables it again. Prevents double sends. Callers: nearly every handler in the site.

### `Ansekai/SDKs/web/examples/basic-site/world.js` — Realtime Database for the whole game

Shows public shared paths: `config/version`, `config/maintenance`, `config/motd`, and `events/*`. A change made in the panel lands here at once.

#### `clientVersion = "1.0.0"`
If `config/version` differs, the "update" banner shows.

#### `events`, `ansekai`, `page`
`events` is a Map of path to value.

#### `showEvents()`
Draws the events sorted; when empty prints "No events right now."

#### `hearConfig(change)`
Logs; updates version text and the update banner, the maintenance banner (only when value is `true`), and the message of the day. Handles `deleted`.

#### `hearEvent(change)`
Logs, updates the map, redraws.

#### `startWorld(client)` (exported)
Subscribes to `config` and `events` and returns a function that stops both. Works before any sign in (public paths).

#### Click handlers
`world-read` does one `realtime.get("config/version")` (null if no value). `world-all` pages through `realtime.list("", { after, limit: 50 })` with `next` until it is empty and logs the count. Note: inside the loop a local `const page` hides the outer `page` object; that is legal but easy to trip over.

### `Ansekai/SDKs/web/examples/fps/app.js` — the shooter: everything that talks to Ansekai

Ridgeline Arena. This file talks to the server; `game.js` draws and walks; `arena.js` has the map numbers.

#### Imports
`AnsekaiError`, `Timeline`, `createClient` from the SDK. `Timeline` stores snapshots of another player and answers "where was it at time T" with interpolation. `fireEvery`, `range` from arena.js, `Arena` from game.js.

#### `settingsKey`, `template`, `sendEvery`
`"ansekai.ridgeline"`; room template name `"arena"`; `sendEvery = 1/30` s between two move messages.

#### `page`
All DOM elements (front screen, form, HUD, scoreboard, marker...).

#### `problems`
Map from SDK error codes to a friendly sentence: `invalid_key`, `method_disabled` (turn on Guest in Auth), `template_not_found`, `template_not_published`, `players_cant_open`, `function_not_found` (publish profile plugin), `too_many_rooms`, `room_full`, `network_error`.

#### State variables
`ansekai`, `arena`, `room`, `me` (own player id), `timelines` (id to Timeline), `names`, `last` (last frame time), `sinceSend`, `sinceShot`, `alive`.

#### `problemOf(error)`
Friendly text from `problems`, or "Something went wrong: code", or a plain one for non-SDK errors.

#### `loadSettings()` / `saveSettings(settings)`
`localStorage` read/write, both inside try/catch (private windows keep nothing).

#### `showRecord()`
Calls plugin `profile` (from `profile.luau`) and prints kills, deaths, wins; on error prints the problem.

#### `findArena()`
`rooms.list({ template })`, takes the first with `players < maxPlayers`, else `rooms.create(template)`.

#### `nameOf(id)`
"You" for yourself, the stored name, or "Player".

#### `feed(text, tone)`
Adds a kill-feed line that removes itself after 5 s; keeps at most 5.

#### `banner(text, seconds)`
Shows or hides a centered banner; hides after `seconds` if given. The timer is stored on the function (`banner.timer`).

#### `scoreboard()`
Reads `room.state` (a Map of keys), keeps keys starting with `players/`, sorts by kills descending then deaths ascending, and rebuilds table rows (the row of `me` has class `me`).

#### `onState(change)`
Handler for room `state` events. `change.set` is an object of changed keys, `change.removed` a list of removed keys, `change.time` the server time. For own key: when it becomes alive it places the player at the spawn and clears the banner; when it dies it shows the banner; updates hp, hp bar class (over 60 normal, over 30 `low`, else `critical`) and score. For other players it pushes `(change.time, value)` into their `Timeline`. For removed keys it forgets the timeline and the avatar. Redraws the scoreboard if visible. Edge case: removed keys are cut with `slice(8)` and assume the `players/` prefix.

#### `onMessage(message)`
Room messages by `kind`: `shot` (draw others' tracer), `hit` (hit marker 160 ms, `head` style), `kill` (kill feed, with "◎" for headshot), `round` (banner for 4 s, refresh record). Marker timer stored on the function.

#### `frame(now)`
Animation loop. `dt` capped at 0.05 s. With no room it only draws. Else: moves the local player, draws others at `room.renderTime()` (a little in the past, same time a shot is checked at), sends `{ kind:"move", at, yaw, pitch }` every `sendEvery` while alive, and when firing and the pointer is locked and `fireEvery` passed sends `{ kind:"shoot", at: room.renderTime(), direction }`, plays the local effect and tracer at once (the room checks the shot later). Updates ping and the hint.

#### `play(event)`
Form submit. Saves settings, creates the client, makes a guest if `auth.me()` is null, gets own id, shows the record, finds an arena, joins (`rooms.join(info.id)`), registers `state`, `message`, `closed`, `lost`, `kicked` events, sends `{ kind:"hello", name }`, switches to the HUD and requests pointer lock. On error shows the problem and clears `room`.

#### `leave(why)`
Resets state, forgets avatars, exits pointer lock, shows the front screen with the reason, refreshes the record.

#### Key listeners and startup
Tab shows the scoreboard while held; Escape (when not locked) calls `room.leave()` then `leave`; `beforeunload` leaves the room. Startup fills the form from saved settings (default URL `http://127.0.0.1:4000`), creates the `Arena` and starts the frame loop.

### `Ansekai/SDKs/web/examples/fps/arena.js` — the shared map numbers

Constants only. The same boxes are added to the physics world by `arena.luau` in the `start` handler, so a wall here also stops a shot there. Box = `at` (center) + `size` (full size), meters, y up, floor at 0.

#### `size = 64`
Floor width; walls stand on its edges.

#### `boxes`
13 boxes: 4 walls, 1 tower, 4 cover, 2 crates, 2 pillars (the `kind` selects the color in game.js).

#### `eye = 1.6`, `radius = 0.35`, `speed = 6.5`, `bounds = 31`, `fireEvery = 0.12`, `range = 120`
Eye height; player radius; walking speed (the room allows 8 m/s with spare for a late packet); how far from the middle one may walk (room clamps to 31); seconds between shots (room refuses faster); shot length. If you change a number here, change `arena.luau` too.

### `Ansekai/SDKs/web/examples/fps/arena.luau` — the room code (generated by Kumi)

The first line says it is made by Kumi from a graph, and the file is rewritten on every save, so change the graph (`arena.kumi.json`) and not this file. Variable names like `value4`, `result95` are generated. It is a room template named `arena`.

#### Top locals
`world`, `players`, `spawns`, `fragLimit = 15`, `from`, `direction`, `reach`, `damage`, `ends`.

#### `ansekai.start`
Creates a physics world with zero gravity (`ansekai.physics.world`), adds the 13 static boxes with `addBox`, and adds 8 spawn points.

#### `ansekai.on("join")`
Puts the player in the `players` table at a random spawn with hp 100, 0 kills, 0 deaths, alive, name "Player".

#### `ansekai.on("leave")`
Removes the player, calls `ansekai.history.forget(player)` and deletes `players/<id>` from room state.

#### `ansekai.on("message")`
By `message.kind`:
- `hello`: sets the name if at most 16 characters.
- `move`: if alive and the horizontal step is at most `8 * max(dt, 0.05) + 0.75`, accepts x, y, z clamped (x, z to +-31, y to 0..2.5); always stores yaw/pitch and the move time.
- `shoot`: alive and past the cooldown (sets next shot time +0.12 s); needs a direction with length over 0.001; normalizes it; origin is the player's position with eye +1.6; raycasts the static world, and raycasts the recorded history (`ansekai.history.raycast`) at the time the client says (`message.at`) with `{ player = player }` to skip the shooter. If a player is hit before the wall, damage is 34, or 100 for `head`. It sends the shooter a `hit` message; on hp 0 marks dead, adds deaths and kills, respawn in 2.5 s, forgets the victim's history, `ansekai.data.increment` kills/deaths in Player Data, and broadcasts `kill`. Always broadcasts `shot` with the end point. At `fragLimit` kills: wins +1, broadcast `round`, reset everyone (dead, respawn after 4 s).
Edge: `message.at` and `direction` come from the client and are not type-checked here (unclear: whether the SDK/room validates the shape before this runs).

#### `ansekai.tick`
Every tick: respawns dead players when their time has come (random spawn, hp 100); for alive players records hitboxes in history (head sphere radius 0.25 at +1.6, body capsule radius 0.35 between +0.35 and +1.1); and sets room state `players/<id>` with position, yaw, pitch, hp, kills, deaths, alive, name. Clients get only the changes.

### `Ansekai/SDKs/web/examples/fps/profile.luau` — plugin from Kumi

Also generated. `ansekai.rpc("profile")` reads `kills`, `deaths`, `wins` from Player Data of `ctx.player` (default 0) and returns them. `app.js` `showRecord` calls it.

### `Ansekai/SDKs/web/examples/fps/serve.mjs` — static server

Same as the basic-site one. Port 5175, start `/examples/fps/`. The comment adds that Three.js comes from a CDN (see `import * as THREE from "three"` in game.js, resolved by an import map in `index.html`, not in this part).

### `Ansekai/SDKs/web/examples/fps/game.js` — Three.js drawing and walking

Exports class `Arena`. It only draws and moves the local player; networking is in app.js.

#### `gravity = 22`, `jump = 7.2`, `colors`, `teamColors`
Physics numbers; colors by box kind; eight avatar colors.

#### `colorOf(id)`
Hash of the id string to one of `teamColors`, so one player always has the same color.

#### `floorTexture()`
Draws a tile on a 256x256 canvas, makes a repeating `CanvasTexture` (`size/4` repeats).

#### `nameTag(text)`
A sprite with a rounded label from a canvas (name cut to 16 chars), drawn over everything (`depthTest: false`).

#### `lerpAngle(from, to, amount)`
Interpolates angles by the shortest way.

#### `class Arena`
- `constructor(host)`: renderer (pixel ratio max 2, soft shadows), scene (fog), camera (`rotation.order = "YXZ"`), solid boxes as min/max from `boxes`, `player` state (position, fall, grounded, yaw, pitch), key set, `others` map, `effects`, `alive=false`. Calls `build`, `listen`, `resize`.
- `build()`: lights (hemisphere + shadow-casting sun), floor, one mesh per box, and the gun (barrel, body, handle, muzzle light) attached to the camera.
- `listen(host)`: window listeners for resize, keys, blur, click (pointer lock), mouse move (yaw/pitch, pitch clamped to +-1.45, sensitivity 0.0022), mouse down/up (sets `firing`). Stores `host`.
- `get locked`: true when the pointer is locked on the canvas.
- `resize()`: sizes renderer and camera to the host.
- `place(at)`: puts the player at a spawn, resets fall, faces the middle.
- `move(dt)`: nothing when not alive. WASD relative to yaw, diagonal normalized, `speed` m/s, Space jumps when grounded, gravity, floor at y 0, then x and z one after the other with `blocked` so the player slides on walls.
- `blocked(position)`: true if the player circle overlaps any box that is higher than the player's feet.
- `aim()`: camera look direction (Vector3).
- `eye()`: camera position at eye height.
- `fire()`: starts recoil and muzzle flash.
- `tracer(from, to, own)`: a fading line and a spark for 0.14 s.
- `avatar(id, name)`: creates (once) or updates the other player's model and name tag.
- `show(id, moment, name)`: places an avatar from a Timeline moment `{ before, after, amount }` by linear blend; dead players lie down (rotation z); hidden when both snapshots are dead.
- `forget(id)`: removes an avatar. (Geometry is not disposed here.)
- `draw(dt)`: camera update, gun bob and recoil, fade effects and remove old ones (disposing geometry and material), render.
Edge: `this.firing` is undefined until the first mouse press, which acts as false. Also `move` uses client-side collision: the room does not do wall collision for walking, it only checks speed and bounds (see arena.luau).

### `Ansekai/SDKs/web/examples/open-world/app.js` — Driftwood Isles client logic

Everything that talks to Ansekai; `world.js` only draws (next part).

#### `settingsKey`, `characterKey`, `template`, `colors`
`"ansekai.isles"`, `"ansekai.isles.character"`, template `"isles"`, 7 color choices.

#### `page`
DOM elements. `problems` maps codes to text, including `invalid_credentials`, `email_taken`, `region_not_allowed`.

#### State
`ansekai`, `world` (the World instance, created lazily), `room`, `region`, `character` (from `loadCharacter`), `names`.

#### `show(view)`
Screens: `connect`, `sign-in`, `character`, `playing`. Hides and shows the sections accordingly.

#### `say(text)`, `problemOf(error)`, `busy(button, work)`
Message line; friendly error text; disables the button while work runs, shows the error and logs it to the console.

#### `loadCharacter()`
Reads `localStorage`, `{}` on failure.

#### `toast(text)`, `chatLine(text, note)`, `setBag(kind, count)`, `updatePeople()`
A 2.7 s popup; a chat line (max 8 kept); the bag counters with a "bump" animation (`offsetWidth` read forces a restart); the player count.

#### `connect(settings)`
Creates the client; if `auth.me()` knows a player goes to `pickCharacter`, else to sign-in.

#### `pickCharacter(player)`
Name default: saved name, email prefix or `Guest <first 4 of id>`. Random color if none. Draws colors, shows the screen, then `rooms.nearestRegion()` (pings a server of each region) and shows where you will land; error text on failure.

#### `drawColors()`
Builds the color buttons.

#### `findIsle()`
`rooms.list({ template, region })`, removes full ones, picks the fullest, else `rooms.create(template, { region, data: { seed: 7 } })`. The `data` is read in `isles.luau` as `ansekai.room.data.seed`.

#### `setSail()`
Saves the character, finds an isle, joins, creates the `World` once with callbacks `move(x,z,a)` and `pick(id)` that `room.send` messages (errors ignored), shows place and protocol (`room.protocol`), registers `message`, `closed`, `kicked`, `lost` events (each calls `leftIsle`), sends `{ t:"hi", name, color }`, shows playing.

#### `leftIsle(title, text)`
Clears room and world, shows the "gone" card.

#### `onMessage(message)`
Switch on `message.t`: `welcome` (setup, names, bag, greeting), `joined`, `left`, `state` (`message.p`), `item`, `picked` (remove item; if mine, bag and toast), `chat`. Then `updatePeople`. These are written by `isles.luau`.

#### Handlers
Connect form (connect, then save settings only on success); account form (register or login depending on `event.submitter.value`); guest; character form (`setSail`); sign out; forget (remove settings, reload); "again" button; chat focus/blur toggles `world.typing`; Enter opens chat, Escape leaves it; chat submit sends `{ t:"chat", text }`.

#### Startup
Reads saved settings (try/catch); if url and key exist, fills the form and connects, else shows the connect screen.

### `Ansekai/SDKs/web/examples/open-world/isles.luau` — the room template "isles" (hand-written)

Paste as a room template named `isles` and publish. Each room is one copy of the isles.

#### Constants
`kWorldEdge = 120`, `kMaxStep = 4`, `kReach = 3.5`, `kRespawn = { shell = 20, crystal = 60 }`, `kChatLength = 120`.

#### State
`players`, `items`, `clock`, `moved`, `seed`: `ansekai.room.data.seed` or 7.

#### `random(low, high)`
A small deterministic generator (multiplier 16807, modulus 2147483647) so the same seed gives the same item places in every copy.

#### Item creation loop
36 items: every 4th is a `crystal` at distance 8 to 34 (hills), others `shell` at 44 to 56 (beaches), rounded to 0.1.

#### `item_list()`, `player_list()`, `clean_name(text)`
Items not waiting to grow back; players as plain tables; the name with control characters and `<` `>` removed, at most 20 chars, default "Drifter".

#### `ansekai.on("message")`
- `hi`: reads saved `spot` from Player Data, checks the color with a hex pattern, creates the player (random start on the south beach if no spot), sends `welcome` (items, players, bag) to the player and broadcasts `joined`.
- Anyone not `hi`-ed is ignored.
- `move`: numbers only; a step over `kMaxStep` is ignored; clamps to the edge; marks `moved`.
- `pick`: item must exist and not be waiting; farther than `kReach` gives a `far` message; else sets `back` to `clock + respawn`, `ansekai.data.increment(player, kind, 1)` and broadcasts `picked`.
- `chat`: control chars become spaces, cut to 120, broadcast `chat`.

#### `ansekai.on("leave")`
Saves `spot` in Player Data, removes the player, broadcasts `left`.

#### `ansekai.tick`
Advances `clock`; items whose `back` time has passed come back (broadcast `item`); if someone moved, broadcasts one `state` with `p[id] = {x, z, angle}` (a quiet world sends nothing).

### `Ansekai/SDKs/web/examples/open-world/serve.mjs` — static server

Same as basic-site, port 5174, start `/examples/open-world/`.

## Settings, constants and limits

| Name | Value | Meaning |
|---|---|---|
| basic-site `settingsKey` | `ansekai.example` | localStorage key of URL + game key |
| fps `settingsKey` | `ansekai.ridgeline` | same, fps |
| isles `settingsKey` / `characterKey` | `ansekai.isles` / `ansekai.isles.character` | saved connection / character |
| `statusMs` | 1000 | road refresh |
| lobby `maxMessages` | 30 | messages shown |
| ui `maxLines` | 40 | activity log lines |
| `clientVersion` | 1.0.0 | compared with `config/version` |
| storage URL `expiresIn` | 3600 s | private file link life |
| realtime list `limit` | 50 | page size |
| serve ports | 5173 / 5175 / 5174 | basic-site / fps / open-world (env `PORT` overrides) |
| fps `sendEvery` | 1/30 s | move message rate |
| fps `fireEvery` | 0.12 s | shot cooldown (client and room) |
| fps `range` | 120 m | shot length |
| fps `speed` / room limit | 6.5 / 8 m/s (+0.75 m slack) | walking |
| fps `bounds` | 31 | clamp |
| fps `fragLimit` | 15 | kills to win a round |
| fps damage | 34 body, 100 head | per shot |
| fps respawn | 2.5 s (death), 4 s (new round) | |
| isles `kWorldEdge` / `kMaxStep` / `kReach` | 120 / 4 / 3.5 | clamp, max jump per move, pick distance |
| isles `kRespawn` | shell 20 s, crystal 60 s | items |
| isles `kChatLength` | 120 | chat text |
| isles name / chat lines | 20 chars / 8 lines | |
| mine prices | torch 10, pickaxe 25; start gold 20 | |

## Things that bite

- These examples import `/dist/index.js`. You must build the SDK first, or the page is blank. `serve.mjs` only serves `examples/` and `dist/`.
- The Luau files must be pasted and published in the panel (plugins/templates), under the exact names: `profile`, template `arena`, template `isles`. Template must allow "Players can open rooms". Guest login must be on for fps.
- `arena.luau` and `profile.luau` are generated; edit the Kumi graphs instead. And `arena.js` numbers must match the graph.
- Never trust the client: the Luau side checks speed, reach and cooldown. The JS side still moves freely; that is why the checks exist.
- Hero `version` must be 0 for a new key; a stale version gives `version_conflict`.
- All writes in one plugin run are one transaction; `ansekai.fail(code)` undoes them and the code becomes `AnsekaiError.code`.
- Always put other players' text in `textContent` (`element` helper), never `innerHTML`.
- `startStorage` and `startSave`/`startRunner` register DOM listeners at import or start; reconnecting in basic-site may duplicate the storage listeners.
- In basic-site, saved settings are parsed without try/catch.
- Loops/rooms and removed-key handling in fps assume key prefix `players/`.

## How to change it

1. **Add a plugin button to basic-site**: add a function with `ansekai.rpc("name", ...)` in `mine.luau`, publish it, add a button in `index.html`, and in `save.js` add a handler like the `dig` one calling `ansekai.plugins.call("name", params)` inside `busy`.
2. **Add a new wall to the fps arena**: add a box to `boxes` in `fps/arena.js` (and a `kind` color in `colors` in `game.js` if new), then add the same box in the Kumi graph so `arena.luau` is regenerated with another `world:addBox`.
3. **Add a new room message to open-world**: send it in `isles.luau` with `ansekai.room.broadcast({ t = "..." })`, then add a `case` in `onMessage` in `open-world/app.js` and a drawing method in `world.js`.
4. **Add a new error text**: add the code to the `problems` object of the example (`fps/app.js` or `open-world/app.js`); for basic-site, `sayError` in `ui.js` uses `error.message` from the SDK.
5. **Add a new example**: copy `serve.mjs` into a new folder, change `port` and `start`, add `index.html` and `app.js` that import `/dist/index.js`.
