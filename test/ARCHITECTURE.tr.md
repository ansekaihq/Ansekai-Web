# web-tests mimarisi (Web SDK'nın testleri ve örnek siteleri)

Kelimeler için önce [../guide/tr/web-tests/README.md](../guide/tr/web-tests/README.md) dosyasını oku. Kısaca: **Ansekai** oyun arka ucudur (bir **main** sunucu ve **node**'lar; her oyun kendi **home** sunucusunda yaşar). **Tsunagi**, altındaki io_uring ağ motorudur. **Kumi**, Luau kodu üreten görsel betik aracıdır. **Module** (modül), arka ucun bir hizmetidir (auth, data, cache, storage, realtime, rooms, plugins, content). **Road** (yol), bir modülün çağrılarının gittiği yoldur (`http`, `websocket`, `webtransport`, Node'da `tcp`/`udp`). **Plugin**, istemcinin adıyla çağırdığı sunucu tarafı Luau'dur. **Room**, bir room template'inden çalışan canlı bir maçtır. Dosya dosya ayrıntı: [../guide/tr/web-tests/part-1.md](../guide/tr/web-tests/part-1.md) (örnekler) ve [../guide/tr/web-tests/part-2.md](../guide/tr/web-tests/part-2.md) (open-world çizicisi ve testler).

## 1. Parçalar ve nasıl konuşurlar

```
 src/*.ts --tsc--> dist/*.js (index, wire, transport, errors ...)
                      ^                        ^
                      | import                 | import "/dist/index.js"
  test/*.test.mjs  ---+                        |
   |  sahte fetch / FakeSocket / sahte Room    |
   |  borusu                          examples/{basic-site,fps,open-world}
   |                                     serve.mjs (statik) -> tarayıcı
   |                                     app.js -> gerçek Ansekai sunucusu
   +-- live.test.mjs, move.mjs: gerçek sunucu (ortam değişkenleri / argv)
```

- **test/**: SDK'nın her alanı için bir dosya: `auth`, `browser`, `cache`, `content`, `data`, `files`, `home`, `link`, `live`, `lost`, `realtime`, `rooms`, `timeline`, `websocket`, `webtransport`, bir de elle çalışan `move.mjs`.
- **examples/**: üç küçük site. Her birinde sadece `examples/` ve `dist/` klasörlerini sunan bir `serve.mjs` ve `/dist/index.js` import eden bir `app.js` var. Ayrıca Panel'e yapıştırdığın Luau dosyaları var (`mine.luau`, `arena.luau`, `profile.luau`, `isles.luau`); bunlar sunucuda çalışır.
- Testlerle SDK arasındaki tek bağ derlenmiş `dist/` klasörüdür. `tsconfig.json`, `src`'yi `dist`'e derler.

## 2. Ana veri akışları

Sahte sunuculu test (hemen her `*.test.mjs`):

```
test -> sahte fetch (cevaplar yola göre) -> createClient({url, gameKey, storage: memoryStorage(), fetch})
     -> ansekai.<module>.<method>()
     -> SDK: POST /api/<module>/<action>  başlıklar X-Ansekai-Key (+ Authorization: Bearer <token>)
     -> sahte, Response(status, JSON) döner
     -> test kontrol eder: dönen değer, kayıtlı çağrılar, memoryStorage içeriği
```

`alone(fetch)` sahteyi sarar ve `GET /api/network/home` isteğine 404 verir; böylece SDK kendisine verilen adreste kalır. `home.test.mjs` bu aramayı test ettiği için `alone` kullanmaz.

Realtime testi: `globalThis.WebSocket`, `FakeSocket` ile değiştirilir. SDK JSON çağrılar yollar (`{id, method, ...}`); sahte, `FakeSocket.answers[method]` içinden `{id, reply}` ile cevap verir; `socket.push(change)` sunucu olayı teslim eder. Zamanlayıcılar (`setTimeout`, `setInterval`) `t.mock.timers` ile taklit edilir.

Timeline ve Room testi: bir `Room`, elle yapılmış bir boruya (`open(format)`) bağlanır. Test sunucu olaylarını (json, `WireWriter` ile binary veya datagram) iter ve room'un ne söylediğine (`said`) bakar.

Örnek akış (fps):

```
play() -> createClient -> auth.me/guest -> findArena -> rooms.join
room.on("state")   -> onState   (kendi HUD, diğerleri Timeline'a)
room.on("message") -> onMessage (izler, vuruşlar, akış, afiş)
requestAnimationFrame(frame) -> hareket, room.input, çizim
```

Open-world çizici akışı: sunucudan `welcome` -> `World.welcome`; `state` -> `World.state`; `item`/`joined`/`left`/`chat` -> `addItem`, `addPlayer`, `removePlayer`, `say`; her `frame()` suyu oynatır, eşyaları döndürür, diğerlerini hedefe yaklaştırır, `moveMe` çalıştırır, çizer.

## 3. Durum ve nerede durur

- **Sadece bellekte.** Testler durumu closure'larda (`calls` dizileri, `FakeSocket.all`, `FakeSocket.answers`) ve `memoryStorage()` içinde tutar. Testler diske bir şey yazmaz.
- **Tarayıcı `localStorage`** (örnekler): `ansekai.example`, `ansekai.ridgeline`, `ansekai.isles`, `ansekai.isles.character` (URL, game key, karakter). SDK ise `ansekai.<key>.session`, `ansekai.<key>.content.<lang>`, `ansekai.home.<key>` tutar (adlar testlerde görüldüğü gibi).
- **Sunucu tarafı** (veritabanı, room'lar, plugin'ler) bu modülün dışındadır. `live.test.mjs` ve `move.mjs` orada gerçek veri yazar (kullanıcılar, anahtarlar, realtime yolları, modül modu).

## 4. Thread'ler ve kilitler

Her şey tek event loop üzerinde tek thread'li JavaScript'tir. Kilit yok. Sıra `await`, mikro görevler (`FakeSocket` içindeki `queueMicrotask`) ve zamanlayıcılardan gelir. `node --test` her test dosyasını kendi sürecinde çalıştırır; yani bir dosyada `globalThis.WebSocket`'i değiştirmek başka dosyayı etkilemez. Bir dosyanın testleri sırayla çalışır.

## 5. Nasıl bozulur, nasıl toparlanır (testlerin kanıtladığı)

- Sunucu hataları `code` (ve bekleme süresi) taşıyan `AnsekaiError` olur. JSON olmayan gövde de hatadır.
- 503 "dolu" cevabı sunucunun beklemesinden sonra 3 kez yeniden denenir, sonra `busy` verir (`auth.test.mjs`).
- Çok yavaş istek zaman aşımına uğrar (testte `timeoutMs: 20`).
- Ölü sunucuda bile logout cihazı temizler.
- Bozuk kayıtlı oturum atılır; süresi dolan oturum bunu bir kez söyler.
- Realtime: kopan bağlantı 1000 ms sonra yeniden bağlanır, tekrar dinler ve silinen yolları bildirir; 20000 ms'de bir ping kaçan değişikliği gösterir; cevapsız ping yeniden başlatır, ret başlatmaz.
- `http`'yi reddeden modül çağrıyı kendi bağlantısına taşır ve yeniden yollar.
- Home araması: cevap vermeyen hatırlanmış home yeniden sorulur.
- Content: çevrimdışıyken son sürüm kalır; `304` sürümü korur.

## 6. Güvenlik sınırları

- Testler gerçek hiçbir şeye güvenmez: cevapların hepsi hazırdır. SDK'nın game key'i ve token'ı doğru çağrılarda yolladığını, "oyuncu ister" çağrılarının sıfır istek yaptığını kontrol ederler.
- Örnekler tarayıcıya asla güvenmez. Kurallar Luau'da durur (`mine.luau`: fiyat ve altın; `arena.luau`: hız, sınır, bekleme, kayıtlı geçmişe göre atış kontrolü; `isles.luau`: dünya kenarı, en çok adım, erişim). JS tarafı bilerek serbest hareket eder.
- Başka oyuncuların metni `textContent` ile (`element` yardımcısı) konur, asla `innerHTML` ile değil.
- `live.test.mjs` ve `move.mjs`, komut satırından veya ortamdan Panel cookie'si ve game key alır. Önemsediğin bir sunucuya yöneltme.
- `open-world/world.js` içindeki `heightAt` açık ve deterministiktir; sunucu haritayı hiç yollamaz.

## 7. Performans sınırları

- Open-world: arazi ağı 320 x 320 (160 x 160 segment), su 900 x 900 (90 x 90), en çok 220 ağaç ve 70 taş, değişim 0.05'ten büyükse 100 ms'de bir hareket mesajı, kare farkı en çok 0.1 sn.
- fps: saniyede 30 hareket mesajı (`sendEvery`), atış beklemesi 0.12 sn, menzil 120.
- Testler: `onAssigned` ve `match` gerçek bekleme kullanır (2100 ms ve 1200 ms); yavaş makinede dalgalanabilir. Gerisi taklittir ve hızlıdır.

## 8. Nasıl test edilir

| Test dosyası | Neyi kontrol eder |
|---|---|
| `auth.test.mjs` | giriş, oturum saklama, hatalar, yeniden deneme, zaman aşımı, misafir, yükseltme, unutulan parola, e-postayı kanıtlama ve değiştirme |
| `browser.test.mjs` | tarayıcı için yol seçimi (webtransport, websocket, http) |
| `cache.test.mjs` | cache modülü |
| `content.test.mjs` | metinler, uzak yapılandırma, etag, çevrimdışı |
| `data.test.mjs` | data ve plugins modülleri |
| `files.test.mjs` | storage modülü |
| `home.test.mjs` | home sunucusu araması, hangi adreslerin sayıldığı |
| `connection.test.mjs` | biri başarısız olduktan sonra bir modülün hangi bağlantıyı aldığı, sahte bir açıcı ve sahte bir `WebTransport` ile |
| `link.test.mjs` | testin 127.0.0.1'deki küçük sunucusuna karşı TCP ve UDP linkleri |
| `lost.test.mjs` | cevabı hiç gelmeyen çağrılar ve dosyalar: ham bir sunucu ve bir dosyayı alıp kapanan bir soket |
| `network.test.mjs` | ağ değişmeden önce duyulan, bunu söyleyen bir sayfayla |
| `realtime.test.mjs` | `FakeSocket` üzerinde realtime |
| `swallowed.test.mjs` | bir bağlantıyı yutan ağlar: HTTP, WebSocket ve hiç cevap vermeyen bir UDP portu olan test sunucusu |
| `rooms.test.mjs` | rooms, eşleştirme, oda ve probe adresleri, hata fırlatan dinleyiciler |
| `timeline.test.mjs` | `Timeline`, `Room` saati, ikili tel biçimi, bozuk paketler |
| `websocket.test.mjs` | çalışma ortamının WebSocket'i ham bir sunucuya karşı: ping, bozuk mesajlar |
| `webtransport.test.mjs` | sahte bir `WebTransport` üzerinden bir odanın hattı |
| `live.test.mjs` | gerçek sunucu; `ANSEKAI_URL` / `ANSEKAI_KEY` yoksa atlanır (üçüncü test `ANSEKAI_PANEL` de ister) |
| `move.mjs` | elle yol değiştirme; `npm test` çalıştırmaz |

Komutlar (`package.json`'dan): `npm test` = `tsc && node --test "test/*.test.mjs"`; `npm run example`, `npm run isles`, `npm run fps` örnek sunucuları derleyip başlatır (portlar 5173, 5174, 5175). Örnek kodların kendi otomatik testi yok (unclear: bulunmadı).

## 9. Nasıl eklenir veya değiştirilir

- **Yeni SDK çağrısı için test.** `cache.test.mjs` başlığını kopyala (`alone`, `session`, `client(answers)`), `answers`'ı `/api/<module>/<action>` ile anahtarla, `ansekai.auth.login` ile gir, dönen değeri ve `calls.at(-1).body`'yi kontrol et, sıfır çağrılı bir "oyuncu ister" testi ekle.
- **Realtime veya room testi.** Bir `FakeSocket.answers["realtime.<method>"]` fonksiyonu ekle, sunucu olayları için `socket.push(...)`, yeniden bağlanma ve ping için `t.mock.timers.enable` kullan. Room saati veya binary durum için `WireWriter` ile `open(format)` kullan.
- **Adayı değiştirmek.** `open-world/world.js` içinde `heightAt`, `colorAt` veya `makeScenery` düzenle; saf kalsınlar.
- **Open-world'de yeni room mesajı.** `isles.luau` içinde broadcast et, `open-world/app.js` içindeki `onMessage`'a bir `case` ekle, `world.js`'e çizim metodu ekle.
- **fps'te yeni duvar.** `fps/arena.js` içindeki `boxes`'a ve Kumi grafına aynı kutuyu ekle ki `arena.luau` yeniden üretilsin. Üretilmiş Luau'yu elle düzenleme.
- **Yeni örnek.** Bir `serve.mjs` kopyala, `port` ve `start` değiştir, `/dist/index.js` import eden `index.html` ve `app.js` ekle.
- **Tuzaklar.** Önce derle. `live.test.mjs` atlanan sayısına bak. `alone`'u unutursan SDK home aramasıyla sahtene gelir.
