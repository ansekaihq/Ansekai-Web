# Changelog

## 1.4.0

- Added: `auth.forgotPassword` and `auth.resetPassword`, `auth.verifyEmail`, `auth.changeEmail` and `auth.confirmEmail`. The codes come from the mail account a game connects in the panel. The player has `verified` once the email is proven. Needs a server of 1.21.
- Changed: `auth.me` keeps the player it gets on the device, so an email that was proven on another device shows here too.

## 1.3.2

- Fixed: a new connection carries no call before the server answered on it once. On a network that lets a WebSocket, WebTransport or, in Node, a TCP or UDP port open and swallows what goes on it, no write is lost there anymore and none waits its whole time: the calls go over HTTP meanwhile. The first answer has 2 seconds, up to 5 where the way to the server is slow. The question costs one round trip and no limit, every server since 1.14 answers it before it counts anything.
- Fixed: a connection that didn't open or fell silent under a call rests for a minute. One the network swallows rests for every module and for rooms, one the server refused to a module rests for that module alone. It is tried before that only when nothing else can carry the call. One that falls silent again and again soon after it opened rests twice as long each time, up to a quarter of an hour.
- Fixed: a write isn't given to a connection that was quiet for 40 seconds, like while a page slept, or that belongs to another network, before the server answered a question on it. That costs one round trip, without an answer in 3 seconds HTTP takes the write.
- Changed: WebTransport that failed once is tried again after its minute, it was off until the page was loaded again even when only the server was away for a moment.
- Fixed: a file on a WebSocket never waits without an end. It is only given to one when the server was heard on a WebSocket in the last 40 seconds, asked with a short connection of its own otherwise, and HTTP takes it where nobody is heard. A connection that dies under a file ends it with `timeout` once nothing moved for two minutes, longer for bytes that may still be on their way, so a slow transfer or one that loses its network for a while goes on. The same for a stream of WebTransport and for a download over HTTP.
- Fixed: a call to a room ends with `timeout` like every other call when no answer comes, it waited until the connection was lost.
- Fixed: calls wait at most a quarter of a second for a connection that opens, then they take the one there is. One whose module takes nothing else waits for it within its `timeoutMs`.
- Fixed: in Node a module or a room on TCP or UDP moves to its WebSocket where the network blocks those, `realtime.subscribe` heard nothing there and joining the room failed.
- Fixed: joining a room ends with `timeout` when its last connection opens and stays silent, it waited forever. A room that refuses the player keeps no connection open.
- Fixed: a write that never left a TCP connection in Node is a `network_error` that isn't `unsure`. A write that a closing WebSocket still sends is `unsure`.
- Changed: realtime starts with a short wait again only after a connection that worked for 10 seconds, one that ends right after it opened is asked less and less.

## 1.3.1

- Security: a home, a room on another server and a region to ping only count at an `http` or `https` address without a user in it, and only at `https` when the game was given an `https` address. Joining a room at another address throws `invalid_url`, a home the client can't go to `wrong_home`.
- Security: every start asks the address the game was given where the game lives and what it says replaces the remembered home, which is only used while that address doesn't answer. The note is kept with the address it belongs to, as `ansekai.<gameKey>.home`. Only the address the game was given and the home itself can move a game, the server of a room can't.
- Security: a packet of the server over TCP or UDP counts once in Node.
- Fixed: a message that can't be read is dropped alone, it no longer ends the process in Node or the connection, and a room packet with a broken number no longer hangs the page. A length above 16 MiB over TCP or WebTransport ends the connection.
- Fixed: a time or a place of a room that is no number is never drawn, `syncSample` threw every frame after one.
- Changed: a listener that throws stops neither the others nor the call it came from, its error goes to `reportError` in a page and to `console.error` in Node.
- Synced objects: the shape, `maxSpeed`, `step` and `skin` a prefab is checked with are set in the panel for the template of the room. The ones of `syncSpawn` only count on servers up to Ansekai 1.18.
- Changed: a write whose connection broke after it left throws the new `connection_lost`, the server may have run it. `AnsekaiError` has `unsure`, true for every write without an answer that may have run. Such a write, or an upload whose last byte left, is never sent again by itself. When a home stops answering a read goes to the new one at once, a write the next time.
- Changed: a call on a connection a module leaves still gets its answer there.
- Changed: the newest sign in or sign out counts. The answer of an older sign in that comes after it throws `aborted` and signs nobody in.
- Fixed: an error that ends a session only ends the one its call was made with, a session that began meanwhile stays.
- Fixed: a `subscribe` right after its path was stopped, like an effect of React in development, hears every change and connects again after a cut.
- Fixed: a second listener on a path hears what is there now, a change that got lost comes also when another path was listened to after it, and a game whose revisions start again is heard again.
- Fixed: `rooms.match` stops at once when its `signal` does, also while a call of it is on its way, and goes on when the answer of its first call got lost. A region that never answers holds matching up for 3 seconds at most, and at most 32 regions are pinged.
- Fixed: over TCP and UDP in Node a link that was quiet for more than 4 minutes, or heard nothing while a call waited its whole time, is left and the next calls go another way. Calls on a TCP connection that ended fail at once.
- CI: the package is built and tested in a job that can't publish, the job that publishes only gets the finished file. Packages run no install scripts and the actions are named by their commit.

## 1.3.0

- Synced objects: `room.syncSpawn`, `room.syncMove` every frame, `room.syncSample` to draw others between their snapshots and `room.syncDespawn`, with the events `syncSpawned`, `syncDespawned`, `syncCorrected` and `syncAuthority` for an object of the world this player holds after a touch. Over a WebSocket, WebTransport, TCP or UDP in the binary format; a lost spawn comes with the list, a lost despawn with a full snapshot.
- CI: the workflows only read by default, a job that publishes asks for more itself, and no checkout leaves its token for the steps after it, so a script of a dependency can't take it.
- The README lists `content.texts` and `content.configs`.

## 1.2.0

- Content: `content.load(language)` gets the texts and remote config the panel published, `content.text(key, params)` and `content.config(key, fallback)` read them. The device keeps the last version, a start with nothing new is one small request and a start offline uses what it kept.

## 1.1.0

- Google sign in: `auth.google(idToken)` signs in with the ID token Google gave the game, like the `credential` of Google Identity Services. `auth.upgradeGoogle(idToken)` gives the guest of this device the Google account and keeps its id.

Earlier versions are on the releases page of GitHub.
