# Changelog

## Unreleased

- CI: the workflows only read by default, a job that publishes asks for more itself, and no checkout leaves its token for the steps after it, so a script of a dependency can't take it.
- The README lists `content.texts` and `content.configs`.

## 1.2.0

- Content: `content.load(language)` gets the texts and remote config the panel published, `content.text(key, params)` and `content.config(key, fallback)` read them. The device keeps the last version, a start with nothing new is one small request and a start offline uses what it kept.

## 1.1.0

- Google sign in: `auth.google(idToken)` signs in with the ID token Google gave the game, like the `credential` of Google Identity Services. `auth.upgradeGoogle(idToken)` gives the guest of this device the Google account and keeps its id.

Earlier versions are on the releases page of GitHub.
