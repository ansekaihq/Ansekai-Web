# Ansekai-Web rehberi

İngilizce: [README.md](README.md).

Bu, Ansekai-Web için okuma rehberidir: Web SDK'sı, npm'de `@ansekai/web`: tarayıcı ve Node için TypeScript; HTTP, WebSocket ve WebTransport. Her modülün bir klasörü, bir dizin sayfası (`README.md`) ve her sembolü sade sözlerle anlatan parça dosyaları vardır; İngilizce (`en/`) ve Türkçe (`tr/`). Her modülün sistem düzeyindeki görünümü kendi `ARCHITECTURE.tr.md` dosyasındadır.

## Modüller

### Modules

| Modül | İngilizce | Türkçe | Mimari | Ne olduğu |
|---|---|---|---|---|
| `web-src` | [en](en/web-src/README.md) | [tr](tr/web-src/README.md) | [EN](../src/ARCHITECTURE.md) / [TR](../src/ARCHITECTURE.tr.md) | `@ansekai/web` kaynağı. |
| `web-tests` | [en](en/web-tests/README.md) | [tr](tr/web-tests/README.md) | [EN](../test/ARCHITECTURE.md) / [TR](../test/ARCHITECTURE.tr.md) | Paketin testleri ve denetimleri. |

## Okuma sırası

1. `web-src`: buradan başla.
2. `web-tests`.
Sonra ilk değişiklikten önce kök README ve `CONTRIBUTING.tr.md` oku.

## Katkı

Bir şeyi değiştirmeden önce [CONTRIBUTING.tr.md](../CONTRIBUTING.tr.md) oku; bu rehberin nasıl güncel tutulacağını da anlatır.
