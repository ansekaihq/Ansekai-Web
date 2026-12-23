# Changelog

## Unreleased

- Security: a home, a room on another server and a region to ping only count at an `http` or `https` address without a user in it, and only at `https` when the game was given an `https` address. Joining a room at another address throws `invalid_url`, a home the client can't go to `wrong_home`.
- Security: every start asks the address the game was given where the game lives and what it says replaces the remembered home, which is only used while that address doesn't answer. The note is kept with the address it belongs to, as `ansekai.<gameKey>.home`. Only the address the game was given and the home itself can move a game, the server of a room can't.
- Security: a packet of the server over TCP or UDP counts once in Node.
- Fixed: a message that can't be read is dropped alone, it no longer ends the process in Node or the connection, and a room packet with a broken number no longer hangs the page. A length above 16 MiB over TCP or WebTransport ends the connection.
- Fixed: a time or a place of a room that is no number is never drawn, `syncSample` threw every frame after one.
- Changed: a listener that throws stops neither the others nor the call it came from, its error goes to `reportError` in a page and to `console.error` in Node.
- Synced objects: the shape, `maxSpeed`, `step` and `skin` a prefab is checked with are set in the panel for the template of the room. The ones of `syncSpawn` only count on servers up to Ansekai 1.18.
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
