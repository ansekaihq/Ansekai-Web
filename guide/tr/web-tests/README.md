# web-tests: modül indeksi

## Bu modül nedir

`web-tests`, Ansekai-Web deposunda (Web SDK, npm adı `@ansekai/web`) duran iki şeydir:

1. `examples/` içindeki **örnek siteler**: `basic-site` ("Ember Mine"), `fps` ("Ridgeline Arena", Three.js ile bir nişancı oyunu) ve `open-world` ("Driftwood Isles", küçük ortak bir ada). Bir tarayıcı oyununun SDK'yı nasıl kullandığını gösteren küçük gerçek programlardır.
2. `test/` içindeki **testler**: SDK'yı gerçek sunucu olmadan kontrol eden dosyalar. `createClient`'a hazır cevaplar veren sahte bir `fetch` (veya sahte bir WebSocket) verirler.

Bilmen gereken kelimeler. **Ansekai** oyun arka ucudur (game backend): bir **main** sunucu ve **node** denen başka sunucular. Her oyun bunlardan birinde yaşar, bu onun **home**'udur. **Tsunagi**, Ansekai'nin altındaki io_uring ağ motorudur. **Kura** nesne deposudur (dosyalar). **Kumi**, bir graftan Luau kodu yazan görsel betik aracıdır. **Module** (modül), arka ucun bir hizmetidir (auth, data, cache, storage, realtime, rooms, plugins, content). **Plugin**, sunucuda sandbox içinde çalışan Luau kodudur; tarayıcı fonksiyonlarını adıyla çağırır (`rpc`). **Room**, sunucunun bir **room template**'inden (Luau kodu) çalıştırdığı canlı bir maçtır. **Loop**, sunucuda zamanlanmış iştir (`ansekai.every`). **Player Data**, oyuncu başına anahtar/değer deposudur. **Realtime Database**, istemcilerin abone olabildiği ortak yollar ağacıdır. **Panel** yönetim web uygulamasıdır. **Game key**, SDK'ya hangi oyunla konuştuğunu söyleyen açık anahtardır. **Road** (yol), bir modülün çağrılarının gittiği yoldur: `http`, `websocket`, `webtransport`, Node'da `tcp`/`udp`.

## Sistemde nerede durur

```
sen (npm test / npm run example|isles|fps)
   |
   +-- test/*.test.mjs  --import-->  dist/*.js  (src/*.ts'den tsc ile derlenir)
   |        sunucu yerine sahte fetch / FakeSocket cevap verir
   |
   +-- examples/*/serve.mjs  examples/ ve dist/ klasörlerini sunar  -->  tarayıcı
            app.js /dist/index.js'i import eder -> gerçek Ansekai sunucusu (url + game key)
```

Kim çağırır: elle bir geliştirici ve CI (`npm test`, `prepublishOnly`). Neyi çağırır: `dist/` içindeki derlenmiş SDK (`src/`'yi asla import etmez). Örnekler gerçek bir Ansekai sunucusuna bağlanır. Testler bağlanmaz (istisna: ortam değişkeni isteyen `test/live.test.mjs` ve elle çalıştırılan `test/move.mjs`).

## Dosyalar

Aşağıdaki yollar bölüm dosyalarında yazıldığı gibidir. "test" satırları `test/` içinde, "examples" satırları `examples/` içindedir.

| Dosya | Ne içerir | Nerede |
|---|---|---|
| `Ansekai/SDKs/web/examples/basic-site/app.js` | kurulum formu, giriş, misafir, bağlantı, yol durumu | [part-1.md](part-1.md#ansekaisdkswebexamplesbasic-siteappjs--giriş-noktası-kurulum-kimlik-doğrulama-bağlantı) |
| `Ansekai/SDKs/web/examples/basic-site/lobby.js` | Realtime Database üzerinde ortak sohbet | [part-1.md](part-1.md#ansekaisdkswebexamplesbasic-sitelobbyjs--realtime-database-üzerinde-ortak-bir-sohbet) |
| `Ansekai/SDKs/web/examples/basic-site/mine.luau` | Ember Mine'ın sunucu kuralları (dig, buy, boss loop) | [part-1.md](part-1.md#ansekaisdkswebexamplesbasic-sitemineluau--ember-mineın-sunucu-kuralları) |
| `Ansekai/SDKs/web/examples/basic-site/runner.js` | herhangi bir plugin fonksiyonunu elle çağırma | [part-1.md](part-1.md#ansekaisdkswebexamplesbasic-siterunnerjs--herhangi-bir-plugin-fonksiyonunu-elle-çağırma) |
| `Ansekai/SDKs/web/examples/basic-site/save.js` | Player Data: kahraman, anahtarlar, ziyaret | [part-1.md](part-1.md#ansekaisdkswebexamplesbasic-sitesavejs--player-data) |
| `Ansekai/SDKs/web/examples/basic-site/serve.mjs` | küçük statik sunucu, port 5173 | [part-1.md](part-1.md#ansekaisdkswebexamplesbasic-siteservemjs--küçük-statik-sunucu) |
| `Ansekai/SDKs/web/examples/basic-site/storage.js` | Storage modülü: dosyalar ve portre | [part-1.md](part-1.md#ansekaisdkswebexamplesbasic-sitestoragejs--storage-modülü-dosyalar) |
| `Ansekai/SDKs/web/examples/basic-site/ui.js` | ortak DOM yardımcıları | [part-1.md](part-1.md#ansekaisdkswebexamplesbasic-siteuijs--ortak-yardımcılar) |
| `Ansekai/SDKs/web/examples/basic-site/world.js` | tüm oyun için Realtime Database (olaylar, config sürümü) | [part-1.md](part-1.md#ansekaisdkswebexamplesbasic-siteworldjs--tüm-oyun-için-realtime-database) |
| `Ansekai/SDKs/web/examples/fps/app.js` | nişancı istemcisi: room, state, mesajlar, kare döngüsü | [part-1.md](part-1.md#ansekaisdkswebexamplesfpsappjs--nişancı-oyunu-ansekai-ile-konuşan-her-şey) |
| `Ansekai/SDKs/web/examples/fps/arena.js` | ortak harita sayıları | [part-1.md](part-1.md#ansekaisdkswebexamplesfpsarenajs--ortak-harita-sayıları) |
| `Ansekai/SDKs/web/examples/fps/arena.luau` | Kumi'nin ürettiği room kodu (kurallar, lag compensation) | [part-1.md](part-1.md#ansekaisdkswebexamplesfpsarenaluau--room-kodu-kumi-tarafından-üretilmiş) |
| `Ansekai/SDKs/web/examples/fps/profile.luau` | Kumi'nin ürettiği plugin | [part-1.md](part-1.md#ansekaisdkswebexamplesfpsprofileluau--kumiden-plugin) |
| `Ansekai/SDKs/web/examples/fps/serve.mjs` | statik sunucu, port 5175 | [part-1.md](part-1.md#ansekaisdkswebexamplesfpsservemjs--statik-sunucu) |
| `Ansekai/SDKs/web/examples/fps/game.js` | Three.js çizimi ve yürüme (class Arena) | [part-1.md](part-1.md#ansekaisdkswebexamplesfpsgamejs--threejs-çizimi-ve-yürüme) |
| `Ansekai/SDKs/web/examples/open-world/app.js` | Driftwood Isles istemci mantığı | [part-1.md](part-1.md#ansekaisdkswebexamplesopen-worldappjs--driftwood-isles-istemci-mantığı) |
| `Ansekai/SDKs/web/examples/open-world/isles.luau` | elle yazılmış room template | [part-1.md](part-1.md#ansekaisdkswebexamplesopen-worldislesluau--isles-room-templatei-elle-yazılmış) |
| `Ansekai/SDKs/web/examples/open-world/serve.mjs` | statik sunucu, port 5174 | [part-1.md](part-1.md#ansekaisdkswebexamplesopen-worldservemjs--statik-sunucu) |
| `examples/open-world/world.js` | three.js ile ada, avatar, eşya, hareket (class World) | [part-2.md](part-2.md#examplesopen-worldworldjs--adaların-avatarların-eşyaların-threejs-ile-çizimi-ve-yerel-oyuncu-hareketi) |
| `test/auth.test.mjs` | auth modülü: giriş, oturum, hatalar, yeniden deneme, zaman aşımı, misafir, e-postayla gelen kodlar | [part-2.md](part-2.md#testauthtestmjs--auth-modülü-giriş-oturum-saklama-hatalar-yeniden-deneme-zaman-aşımı-misafir) |
| `test/browser.test.mjs` | Connection'ın webtransport, websocket veya http seçmesi | [part-2.md](part-2.md#testbrowsertestmjs--connectionın-bir-tarayıcı-yolunu-nasıl-seçtiği-webtransport--websocket--http) |
| `test/cache.test.mjs` | cache modülü | [part-2.md](part-2.md#testcachetestmjs--cache-modülü) |
| `test/content.test.mjs` | yerelleştirme metinleri ve uzak yapılandırma | [part-2.md](part-2.md#testcontenttestmjs--yerelleştirme-metinleri-ve-uzak-yapılandırma-content-modülü) |
| `test/data.test.mjs` | data ve plugins modülleri | [part-2.md](part-2.md#testdatatestmjs--data-modülü-ve-plugins-modülü) |
| `test/files.test.mjs` | storage modülü (dosyalar) | [part-2.md](part-2.md#testfilestestmjs--storage-modülü-dosyalar) |
| `test/home.test.mjs` | oyunun home sunucusunu bulma | [part-2.md](part-2.md#testhometestmjs--oyunun-home-sunucusunu-bulma) |
| `test/connection.test.mjs` | biri başarısız olduktan sonra bir modülün hangi bağlantıyı aldığı | [part-2.md](part-2.md#testconnectiontestmjs--biri-başarısız-olduktan-sonra-bir-modülün-hangi-bağlantıyı-aldığı) |
| `test/link.test.mjs` | testin sunucusuna karşı TCP ve UDP linkleri | [part-2.md](part-2.md#testlinktestmjs--testin-sunucusuna-karşı-tcp-ve-udp-linkleri) |
| `test/lost.test.mjs` | cevabı hiç gelmeyen çağrılar ve dosyalar | [part-2.md](part-2.md#testlosttestmjs--cevabı-hiç-gelmeyen-çağrılar-ve-dosyalar) |
| `test/live.test.mjs` | gerçek sunucuda testler (ortam değişkeni yoksa atlanır) | [part-2.md](part-2.md#testlivetestmjs--gerçek-bir-sunucuya-karşı-testler-ayarlanmadıkça-atlanır) |
| `test/move.mjs` | elle çalıştırılan betik, npm test çalıştırmaz | [part-2.md](part-2.md#testmovemjs--elle-çalıştırılan-bir-betik-otomatik-test-değil) |
| `test/network.test.mjs` | ağ değiştikten sonra neyin sayılmadığı | [part-2.md](part-2.md#testnetworktestmjs--başka-bir-ağ) |
| `test/realtime.test.mjs` | sahte WebSocket üzerinde realtime modülü | [part-2.md](part-2.md#testrealtimetestmjs--sahte-bir-websocket-üzerinde-realtime-modülü) |
| `test/rooms.test.mjs` | rooms modülü (eşleştirme) | [part-2.md](part-2.md#testroomstestmjs--rooms-modülü-eşleştirme) |
| `test/timeline.test.mjs` | Timeline, Room saati ve ikili tel biçimi | [part-2.md](part-2.md#testtimelinetestmjs--timeline-room-saati-ve-ikili-binary-tel-biçimi) |
| `test/swallowed.test.mjs` | bir bağlantıyı açtırıp yutan ağlar | [part-2.md](part-2.md#testswallowedtestmjs--bir-bağlantıyı-yutan-ağlar) |
| `test/websocket.test.mjs` | bir WebSocket'te ping ve bozuk mesajlar | [part-2.md](part-2.md#testwebsockettestmjs--ham-bir-sunucuya-karşı-çalışma-ortamının-websocketi) |
| `test/webtransport.test.mjs` | WebTransport üzerinden bir odanın hattı | [part-2.md](part-2.md#testwebtransporttestmjs--bellekteki-bir-oturum-üzerinden-bir-odanın-hattı) |

`examples/` içindeki diğer dosyalar (HTML, CSS, örnek README'ler, Kumi graf dosyaları `arena.kumi.json` ve `profile.kumi.json`) satır satır anlatılmaz (unclear: bölüm dosyalarının dışındalar). Tüm hikayeyi iki dosya anlatır: [part-1.md](part-1.md) (örnekler) ve [part-2.md](part-2.md) (çizici ve testler). İkisinde de "Ayarlar, sabitler ve sınırlar", "Isıran şeyler" (part-1'de "Dikkat edilecek tuzaklar") ve "Nasıl değiştirilir" bölümleri vardır.

## Temel kavramlar

- **Önce dist.** Testler ve örnekler `dist/` içinden import eder. `npm test` önce `tsc` çalıştırır, sonra `node --test "test/*.test.mjs"`. Derlemezsen eski kodu test edersin ya da boş sayfa görürsün.
- **Sahte fetch.** Sahte sunuculu her test `createClient({url, gameKey, storage: memoryStorage(), fetch})` kurar. SDK, `X-Ansekai-Key` başlığıyla (ve `Authorization: Bearer <token>` ile) `/api/<module>/<action>` adresine POST atar.
- **`alone(fetch)`.** SDK önce oyunun home sunucusunu bulmak için `GET /api/network/home` sorar. `alone` 404 döner, yani "eski sunucu, burada kal". Sadece `home.test.mjs` bunu kullanmaz.
- **Atlanan testler.** `live.test.mjs`, `ANSEKAI_URL` ve `ANSEKAI_KEY` yoksa atlanır. `move.mjs`'yi `npm test` hiç çalıştırmaz.
- **Tarayıcıya asla güvenme.** Örneklerde kurallar (altın, hız, menzil, bekleme) sunucudaki Luau'da durur.

## Yeni gelen için okuma sırası

1. Bu dosya, sonra büyük resim için [../../../test/ARCHITECTURE.tr.md](../../../test/ARCHITECTURE.tr.md).
2. [part-2.md](part-2.md), "Bu bölüm nedir" ve baştan sona nasıl çalışır bölümleri (sahte sunucu düzeni).
3. Küçük bir test dosyası, örneğin [cache](part-2.md#testcachetestmjs--cache-modülü), sonra [auth](part-2.md#testauthtestmjs--auth-modülü-giriş-oturum-saklama-hatalar-yeniden-deneme-zaman-aşımı-misafir).
4. Sonra [realtime](part-2.md#testrealtimetestmjs--sahte-bir-websocket-üzerinde-realtime-modülü) ve [timeline](part-2.md#testtimelinetestmjs--timeline-room-saati-ve-ikili-binary-tel-biçimi).
5. [part-1.md](part-1.md), baştan sona akış bölümü, sonra `basic-site` dosyaları, sonra `fps` ve `open-world`.
6. Bir şeyi değiştirmeden önce iki bölümdeki ısıran şeyler başlığını oku.
