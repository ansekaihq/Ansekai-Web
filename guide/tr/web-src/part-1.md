# web-src — bölüm 1: package.json ve ilk 17 kaynak dosya (auth'tan timeline'a)

## Bu bölüm ne

Bu bölüm, JavaScript/TypeScript SDK'sı olan `@ansekai/web` paketinin kaynak kodunun ilk yarısıdır (SDK, oyununuza koyduğunuz ve oyunun bir sunucuyla konuşmasını sağlayan kütüphanedir). Paket `Ansekai-Web` reposunda, `SDKs/web` altında durur. **Ansekai** oyun backend'idir: oyuncuya hesap, kayıtlı veri, dosya, paylaşılan canlı veritabanı, maç odaları, sunucu tarafı betikler ve daha fazlasını veren bir sunucudur. **Tsunagi**, sunucunun altındaki io_uring ağ motorudur. **Main** bir ağın ana sunucusudur, **node** aynı ağın başka bir sunucusudur, bir oyunun **home**'u (ev sunucusu) ise o oyunun ömür boyu yaşadığı tek sunucudur. **Room** (oda), bir sunucuda çalışan canlı bir maçtır; kodu Luau'dur (küçük bir betik dili) ve bir oyunun çağırabildiği bir sunucu fonksiyonu olduğunda **plugin** adını alır. **Module** (modül), sunucunun bir özellik alanıdır (auth, data, cache, storage, realtime, plugins, rooms). **Link**, **Self protocol** kullanan bir TCP veya UDP bağlantısıdır. Self protocol, Ansekai'nin kendi mühürlü paket formatıdır ve yalnızca Node açabilir, çünkü tarayıcıda ham TCP veya UDP soketi yoktur.

Bu bölümde şunlar var: `package.json`, giriş istemcisi (`client.ts`), tüm özellik modülleri (`auth.ts`, `data.ts`, `cache.ts`, `content.ts`, `files.ts`, `plugins.ts`, `realtime.ts`, `rooms.ts`), HTTP yardımcısı (`http.ts`), hatalar (`errors.ts`), oturum depolaması (`storage.ts`), yalnızca Node'da çalışan link (`link.ts`) ve onun boş tarayıcı ikizi (`link-browser.ts`), herkese açık dışa aktarımlar (`index.ts`) ve küçük ara değerleme (interpolation) yardımcısı (`timeline.ts`). `transport.ts`, `websocket.ts`, `webtransport.ts` ve `wire.ts` dosyaları bu bölümde değildir; burada içe aktarılırlar ve bölüm 2'de anlatılırlar. Bu bölümün onlara ihtiyaç duyduğu yerlerde ne verdiklerini söylüyorum ve ayrıntıları "(bkz. bölüm 2)" diye işaretliyorum.

SDK, düz async metotlar çağıracak (`client.auth.login(...)`) ve SDK sunucuya giden en iyi yolu seçecek şekilde kurulmuştur: HTTP, WebSocket, WebTransport, TCP veya UDP. Sunucu, her modülün hangi yolu istediğini istemciye cevap başlıkları (response headers) üzerinden söyler.

## Baştan sona nasıl çalışır

```
new Ansekai({url, gameKey})            client.ts
   |- picks SessionStorage             storage.ts (localStorage or memory)
   |- builds HttpOptions               http.ts
   |- builds Connection(httpTransport, open, reachable)   (transport.ts, part 2)
   |- Auth, Data, Realtime, Plugins, Storage, Cache, Content, Rooms
 
client.auth.login(...)
   -> Connection.send({method:"auth.login"})  -> HTTP request()  -> http.ts
        -> locate(): her açılışta /api/network/home'a sor, home'u hatırla
        -> fetch POST, headers X-Ansekai-Key / Authorization
        -> reads X-Ansekai-Protocol etc. to learn the best road
   <- {token, player, expiresAt}  Auth saves it in SessionStorage

client.data.set(...)   -> Auth.call("data.set") -> adds token -> Connection.send
client.realtime.subscribe(path) -> Connection.live("realtime") -> push events
client.rooms.match(t)  -> HTTP polling /api/rooms/match + /current
client.rooms.join(id)  -> ticket -> link (Node) | WebTransport | WebSocket -> Room
```

Önemli olan sıra: önce istemci oluşturulur, sonra `auth` bir oyuncuyu oturum açtırır (oyuncu gerektiren modüller token'ı `Auth`'tan okur), sonra diğer modüller `Auth.call` üzerinden çağrı yapar. Her HTTP çağrısı önce `locate`'i bekler; bu yüzden ilk çağrı oyunun home sunucusunu bulur.

## Dosyalar

### `package.json` — npm paketi açıklaması

Ad `@ansekai/web`, sürüm `1.3.0`, MIT lisansı, `"type": "module"` (yalnızca ES modülleri). `main`/`types`/`exports["."]` alanları `dist/index.js` ve `dist/index.d.ts` dosyalarına işaret eder. `browser` alanı `./dist/link.js` dosyasını `./dist/link-browser.js` ile değiştirir; böylece paketleyiciler (bundler) bir tarayıcı paketine hiçbir zaman `node:` modülleri çekmez. `sideEffects: false`, paketleyicilerin kullanılmayan kodu atmasına izin verir. `files: ["dist"]` yalnızca derleme çıktısının yayımlandığı anlamına gelir. `engines.node >= 22`. `jsdelivr` ve `unpkg` alanları `dist/index.js` dosyasına işaret eder; böylece CDN'ler aynı dosyayı sunar. `publishConfig.access` `public`'tir. Geliştirme bağımlılıkları: `@types/node` ve `typescript`.

#### Scripts
- `build`: `dist` klasörünü siler, sonra `tsc` çalıştırır.
- `test`: `tsc`, ardından `node --test "test/*.test.mjs"`.
- `prepublishOnly`: `npm publish` öncesinde derleme ve testler.
- `example`, `isles`, `fps`: derler, sonra `examples/basic-site`, `examples/open-world`, `examples/fps` içindeki örnek sunucuları çalıştırır.

### `src/auth.ts` — oturum açma, oturumlar ve diğer tüm modüllerin çağrı yaptığı tek kapı

Her oyunun bir `Auth`'u vardır. Oturumu (token + oyuncu + son kullanma zamanı) bellekte ve `SessionStorage` içinde `ansekai.<gameKey>.session` anahtarıyla tutar. Diğer modüller token'a hiç dokunmaz; `Auth.call`'u çağırırlar.

#### `Player` (tip)
`{ id, email, guest }`. Misafir (guest) için `email` null'dır.

#### `Session`, `SignedIn`, `AuthListener` (özel tipler)
`Session`, `{ token, player, expiresAt }` biçimindedir (`expiresAt` null ise hiç bitmez). `SignedIn` aynı şekle sahiptir (sunucunun oturum açmaya verdiği cevap). `AuthListener`, oyuncuyu veya null'ı alan bir fonksiyondur.

#### `Auth` (sınıf)
`client.ts` içinde `Ansekai` tarafından oluşturulur; ayrıca `Data`, `Cache`, `Plugins`, `Storage`, `Realtime`, `Rooms` tarafından da kullanılır. Alanlar: `connection`, `storage`, `storageKey`, `listeners` (bir Set), `session` ve `restoring` (kayıtlı oturumun yalnızca bir kez okunması için bir promise).

#### `Auth.constructor(connection, gameKey, storage)`
Üçünü saklar ve depolama anahtarını kurar. Ağ kullanmaz.

#### `Auth.register(email, password)`
`auth.register` gönderir, sonra `start` çalıştırır. `Player` döndürür. Sunucu `invalid_email`, `invalid_password`, `email_taken`, `method_disabled` ile reddedebilir.

#### `Auth.login(email, password)`
`auth.login` gönderir. Yanlış veri `invalid_credentials` verir.

#### `Auth.guest()`
`auth.guest` gönderir; hesapsız bir oyuncudur. Oyun misafirlere izin vermelidir (izin vermiyorsa `method_disabled`). Her oturum gibi kaydedilir.

#### `Auth.google(idToken)`
Google Identity Services token'ıyla `auth.google` gönderir. Yeni bir Google hesabı oyuncu olur; o e-postayı daha önce kaydetmiş bir oyuncu ise o oyuncuyu alır.

#### `Auth.upgrade(email, password)`
`auth.upgrade` çağırır (oturum gerekir), ardından `keep`. Bir misafir tam hesaba dönüşür ve id'sini ile kayıtlı verisini korur.

#### `Auth.upgradeGoogle(idToken)`
Aynısı, ama Google token'ıyla.

#### `Auth.keep(answer)` (özel)
Geçerli oturumdaki oyuncuyu değiştirir, depolamaya yazar, dinleyicilere duyurur. Oturum yoksa yalnızca oyuncuyu döndürür.

#### `Auth.logout()`
Restore'u bekler, token'ı hatırlar, `finish` çalıştırır (önce yerelde unutur) ve ardından sunucuya `auth.logout` der. Sunucuya ulaşılamasa bile oyuncu yerelde gitmiştir (ancak bu durumda gönderme, yerel temizlikten sonra hata fırlatır).

#### `Auth.me()`
`auth.me` sorar ve oyuncuyu ya da null döndürür. `not_signed_in` veya `token_expired` durumunda `finish` çağırır; `not_signed_in` null döndürür, `token_expired` bir kez yeniden fırlatılır. Diğer hatalar yeniden fırlatılır.

#### `Auth.currentPlayer` (getter)
Sunucuya sormadan oyuncu. Kayıtlı oturum okunana kadar null'dır (önce `token()`/`onChange` çağırın).

#### `Auth.expiresAt` (getter)
Bir `Date` veya null.

#### `Auth.token()`
`restore`'u bekler, token'ı veya null döndürür. `Storage`, `Rooms` ve `Auth.call` tarafından kullanılır.

#### `Auth.call(method, params, needsPlayer = true, road = {})`
Diğer modüller için kapı. Token'ı alır; token yoksa ve `needsPlayer` ise `not_signed_in` fırlatır. Sonra `connection.send({method, params, token, ...road})` yapar. `road`, `Plugins` tarafından kullanılan `lane`/`onLane`'dir. Sunucu `not_signed_in` veya `token_expired` cevabı verirse `finish` çalışır ve oturum her yerde gider, sonra hata yeniden fırlatılır. Çağıranlar: tüm modüller. Modüller, misafirsiz bir istemcinin yapabileceği çağrılar için `needsPlayer=false` geçer (realtime okumaları, storage info/url, plugins).

#### `Auth.onChange(listener)`
Dinleyiciyi ekler ve `restore`'dan sonra onu geçerli oyuncuyla bir kez çağırır. Onu kaldıran bir fonksiyon döndürür. `Realtime` tarafından kullanılır (oturum açma/kapamada abonelikleri yenilemek için).

#### `Auth.start(session)` (özel)
Restore'u bekler (eski kayıtlı bir oturum yeni olanın üzerine sonradan yazmasın diye), oturumu ayarlar, JSON'u depolamaya kaydeder, duyurur.

#### `Auth.finish()` (özel)
Oturumu temizler, depolama anahtarını siler, duyurur.

#### `Auth.announce()` (özel)
Her dinleyiciyi `currentPlayer` ile, `tell` üzerinden çağırır.

#### `Auth.restore()` (özel)
Bir kez çalışır (`??=` promise'i önbelleğe alır). Kayıtlı JSON'u okur; bozuk JSON silinir. Son kullanma tarihini kontrol etmez; kararı sunucu verir.

### `src/cache.ts` — oyunun hızlı anahtar/değer önbelleği

Burada hiçbir şey sunucu yeniden başlamasından sağ çıkmaz; önemli veriyi Player Data'da tutun.

#### `CacheTier` (tip)
`"memory"` veya `"disk"`. Bellek en hızlısıdır; disk daha fazla tutar ve bulut kayıtlarından (cloud saves) düşer.

#### `CacheEntry<Value>` (tip)
`{ key, value, tier, expiresAt }`; `expiresAt` null ise önbelleğin yer ihtiyacı olana kadar kalır.

#### `Target`, `Options` (özel tipler)
`Target = { shared?: boolean }`: sunucu kodunun yazdığı ve oyuncuların yalnızca okuduğu, oyun çapında bir anahtar. `Options = { tier?, ttl? }`; `ttl` saniyedir, en fazla 30 gün (sınırı sunucu uygular).

#### `Cache` (sınıf)
`Auth`'u tutar. `client.ts` içinde oluşturulur.

#### `Cache.get(key, options)`
`cache.get` çağırır. `key_not_found` `null` olur.

#### `Cache.set(key, value, options)`
`cache.set` çağırır, kaydı döndürür. Değer JSON olmalıdır.

#### `Cache.setIfAbsent(key, value, options)`
`cache.set`'i `onlyIfAbsent: true` ile çağırır. Yazıldıysa true, `key_exists` ise false döndürür. "İlk gelen kazanır" kilitleri için iyidir.

#### `Cache.delete(key)`
`cache.delete` çağırır. `key_not_found` false verir.

#### `Cache.increment(key, by = 1, options)`
`cache.increment` çağırır. Eksik bir anahtar 0'dan başlar; seçenekler yalnızca yeni bir anahtar için önemlidir.

#### `Cache.entry(method, params)` (özel)
`Auth.call` üzerinden çağırır ve `answer.entry`'yi açar.

### `src/client.ts` — `Ansekai` nesnesi, her şeyin birbirine bağlandığı yer

#### `ClientOptions` (tip)
`url` (sunucunuz), `gameKey` (panelin SDK sayfasından), isteğe bağlı `storage`, `timeoutMs`, `fetch`.

#### `defaultTimeoutMs`
10000.

#### `Ansekai` (sınıf)
Herkese açık alanlar: `auth`, `data`, `realtime`, `plugins`, `storage`, `cache`, `content`, `rooms`; özel `connection`.

#### `Ansekai.constructor(options)`
1. `url` veya `gameKey` boşsa `invalid_key` fırlatır.
2. Depolamayı seçer: verilmişse o, yoksa `localStorage` varsa `browserStorage()`, yoksa `memoryStorage()`.
3. Url'nin sonundaki eğik çizgileri kaldırır. `HttpOptions` kurar (`url` ve `origin` ikisi de verilen adres, zaman aşımı, `globalThis`'e bağlı fetch, depolama).
4. Node'u algılar (`process.versions.node`).
5. `open(protocol, module)` tanımlar: `locate`'i bekler; `"websocket"` için `openSocket` (websocket.ts) çağırır; `"webtransport"` için `openModules` çağırır ve başarısız olursa `webtransport`'u `reachable`'dan çıkarır (bu istemci onu bir daha denemesin diye), sonra yeniden fırlatır; aksi halde `./link.js`'i tembel (lazy) içe aktarır (`webpackIgnore`/`vite-ignore` yorumları paketleyicilerin onu takip etmesini engeller) ve `openLink` çağırır.
6. `reachable` listesini kurar: `WebSocket` varsa `websocket`; mevcutsa `webtransport`; yalnızca Node'da `tcp` ve `udp`.
7. `Connection(httpTransport(http), open, reachable)` ve her modülü kurar.
Yan etkiler: bir çağrı yapılana kadar ağda hiçbir şey olmaz.

#### `Ansekai.protocol`, `preferredProtocol` (getter'lar)
`auth`'un şu anda kullandığı / istediği bağlantı. `protocolOf("auth")` ve `preferredProtocolOf("auth")` çağırırlar.

#### `Ansekai.protocolOf(module)`, `preferredProtocolOf(module)`
Aynısı herhangi bir modül için; her modülün kendi bağlantısı vardır. `Connection`'a sorarlar.

#### `Ansekai.close()`
`realtime`'ı, `storage` dosya oturumunu ve bağlantıyı kapatır. Node'un çıkabilmesi için bunu çağırın.

#### `createClient(options)`
`new Ansekai(options)` ile aynı.

### `src/content.ts` — çok dilli metinler ve uzaktan yapılandırma

Panel tarafından yayımlanır. Cihaz son sürümü ETag'iyle (sunucudan gelen sürüm etiketi) hatırlar; böylece yeni bir şey olmayan bir başlangıç tek küçük istektir ve çevrimdışı başlangıç da çalışır.

#### `Bundle`, `Kept` (özel tipler)
`Bundle = { version, language, texts, config }`. `Kept = { etag, bundle }`.

#### `Content` (sınıf)
`http`'yi ve geçerli `bundle`'ı tutar.

#### `Content.language`, `Content.version` (getter'lar)
Yüklenen metinlerin dili (yüklemeden önce boş) ve canlı sürüm (yüklemeden önce 0).

#### `Content.load(language = navigator.language)`
Kayıtlı kopyayı `ansekai.content.<gameKey>.<language>` depolama anahtarından okur, kullanır, sonra etag'iyle `fetch` çağırır. Yeni bir cevap bundle'ın yerine geçer ve kaydedilir. `network_error`, `timeout` ve `no_content` hataları yutulur: `no_content` olursa bundle ve kayıtlı kopya silinir (sunucuda yayımlanmış bir şey yoktur). Başka her hata fırlatılır. Bunların sonunda bir bundle varsa true döndürür; false, "kendi metinlerinizi gösterin" demektir.

#### `Content.text(key, params = {}, fallback?)`
Metni döndürür, yoksa `fallback`'i, o da yoksa anahtarın kendisini. `{name}` `params`'tan doldurulur; bilinmeyen bir `{name}` olduğu gibi kalır.
Örnek: `"Hello {name}"` metni ve `{name:"Ada"}` ile `Hello Ada` çıkar.

#### `Content.has(key)`
Yüklenen sürümde o metin varsa true.

#### `Content.config(key, fallback)`
Değer varsa ve `fallback` ile aynı tipteyse onu döndürür (null bir fallback her tipi kabul eder); aksi halde `fallback`.

#### `Content.texts`, `Content.configs` (getter'lar)
Tüm metinler / tüm yapılandırma değerleri (yüklemeden önce boş nesneler).

#### `Content.read(text)` (özel)
Kayıtlı JSON'u ayrıştırır; yalnızca bir etag'i ve metinli bir bundle'ı varsa döndürür, yoksa null (ayrıştırma hatalarında da).

#### `Content.fetch(language, etag, retried = false)` (özel)
`locate`, sonra `X-Ansekai-Key` başlığıyla ve etag varsa `If-None-Match` ile, `cache: "no-store"` ve bir zaman aşımıyla GET `/api/content?language=...`. Ağ hatası `timeout` veya `network_error` olur. 304 null döndürür. 421'de `moveHome` çağırır ve o öyle derse bir kez yeniden dener. Başarısız (ok olmayan) cevap `AnsekaiError(body.error ?? "server_error", status)` verir. Başarıda, ETag başlığından zayıf önek `W/` ve tırnaklar çıkarılmış olarak `{etag, bundle}` döndürür.

### `src/data.ts` — Player Data, oyuncuya özel anahtar/değer deposu

#### `DataAccess` (tip)
`"private" | "public" | "server"`. Başka bir oyuncu yalnızca public anahtarları okuyabilir; `server` anahtarlarını yalnızca sunucu yazabilir.

#### `DataEntry<Value>` (tip)
`{ key, value, version, updatedAt, access }`; `version` her yazmada artar.

#### `Target`, `Check` (özel tipler)
`Target = { playerId? }` başka bir oyuncuyu okur. `Check = { version? }`, anahtar değiştiyse yazmayı reddeder; sıfır "var olmamalı" demektir. Başarısızlık `version_conflict` verir.

#### `Data` (sınıf)
`Auth`'u tutar.

#### `Data.get(key, options)`
`data.get`; `key_not_found` null verir.

#### `Data.list(options)`
`data.list`, kayıtları döndürür.

#### `Data.set(key, value, options)`
`data.set`. Sınırlar hata mesajlarında yazar: değer başına 12 KB, oyuncu başına 100 anahtar, anahtar adları 1 ile 128 karakter.

#### `Data.delete(key, options)`
`data.delete`; yoksa `key_not_found` fırlatır.

#### `Data.increment(key, by = 1)`
`data.increment`; eksik bir anahtar 0'dan başlar; değer sayı değilse `not_a_number`.

#### `Data.entry(method, params)` (özel)
`Auth.call` üzerinden çağırır, `entry`'yi açar.

### `src/errors.ts` — SDK'nın fırlattığı tüm hatalar

#### `messages` (sabit)
Hata kodundan insan cümlesine bir harita (örneğin `invalid_key`, `email_taken`, `token_expired`, `rate_limited`, `busy`, `version_conflict`, `file_not_found`, `link_expired`, `network_error`, `timeout`, bu istemcinin gidemeyeceği bir home için `wrong_home`, sayılmayan bir adresteki oda için `invalid_url`). Listede olmayan bir kod `The server said <code>.` alır. Sunucunun gönderebileceği her kod haritada yoktur; `room_not_found` gibi oda kodları yedek cümleyi kullanır. Not: `link.ts` içinde fırlatılan `unsupported_encryption` kodu da haritada yoktur.

#### `AnsekaiError` (sınıf, `Error`'ı genişletir)
Alanlar: `code` (programlar için), `status` (HTTP durumu, yoksa 0), `retryAfter` (saniye, yoksa 0) ve isteğe bağlı `protocol`, `browser`, `lane` (sunucunun reddedilen bir çağrıya ekleyebileceği ipuçları: modülün istediği bağlantı, bir tarayıcının TCP/UDP yerine ne kullandığı, kendine ait bir yol). `name` `"AnsekaiError"`'dır. `message` insanlar içindir. Her modül tarafından fırlatılır; `error.code`'a bakın.

### `src/files.ts` — `Storage` modülü (bulut dosyaları)

Dosyaların ömür boyu bir id'si vardır. Baytlar, sunucunun dosyalar için söylediği yoldan gider: kendi WebSocket'i, bir WebTransport akışı (stream) veya düz HTTP.

#### `FileAccess` (tip)
`"private" | "players" | "public"`.

#### `StoredFile`, `StoredFolder`, `FilePage` (tipler)
`StoredFile` şunlara sahiptir: id, name, contentType, size, etag (baytların SHA-256'sı), access, folder (`avatars/2026` gibi), ownerId (panelin veya bir plugin'in dosyası için null), createdAt, updatedAt. `StoredFolder`: name, path, files (her derinlikte) ve bytes. `FilePage`: files, folders (yalnızca ilk sayfada) ve `next` (`after` olarak geçilir).

#### `FileBody` (tip)
`Blob | ArrayBuffer | ArrayBufferView | string`.

#### `UploadOptions`, `ReplaceOptions`, `Transfer` (özel tipler)
`Transfer = { signal? }`: baytlar ne kadar sürerse o kadar sürer, onları yalnızca bir `AbortSignal` durdurur (hata `aborted`).

#### `Storage` (sınıf)
Alanlar: `http`, `auth`, `connection`, `files` (dosyalar için önbelleğe alınmış bir WebTransport oturumu), `noWebTransport` (QUIC bir kez başarısız olunca ayarlanır).

#### `Storage.upload(body, options)`
Sorguyu kurar (`name`, isteğe bağlı `access`, `folder`) ve `send` çağırır. Oturum açmış bir oyuncu gerekir. `StoredFile` döndürür. Hatalar arasında `file_too_large`, `too_many_files`, `uploads_disabled`, `invalid_file_name` vardır.

#### `Storage.replace(id, body, options)`
Aynı id, yeni baytlar (verilmezse `name` boş dizgeye düşer); bağlantılar ve kayıtlı id'ler çalışmaya devam eder. Yalnızca sahibi yapabilir (aksi halde `not_your_file`).

#### `Storage.download(id, options)`
Önce `download` başlığıyla `overRoad`'ı dener (token isteğe bağlı). Bu null dönerse HTTP GET `/api/storage/file?id=...`, `range` verilmişse `Range: bytes=a-b` başlığıyla. Bir `Uint8Array` döndürür.

#### `Storage.text(id, options)`
`download`, sonra UTF-8 çözme.

#### `Storage.info(id)`
`storage.info`, oyuncu gerekmez; `file_not_found` null verir.

#### `Storage.list(options)`
`storage.list`: `folder`, `playerId`, `after`, `limit`. En yeni önce. `folder` yoksa her klasör sayılır.

#### `Storage.update(id, changes)`
`storage.update`: yeniden adlandırma, erişimi değiştirme, klasör taşıma.

#### `Storage.move(id, folder)`
`update(id, {folder})`.

#### `Storage.delete(id)`
`storage.delete`. Id bir daha geri gelmez.

#### `Storage.url(id, options)`
`storage.url`: süresi dolana kadar anahtarsız çalışan bir bağlantı (`expiresIn` 1 saniyeden 7 güne kadar). Sunucu url'si artı yolu döndürür. `<img>` için iyidir.

#### `Storage.publicUrl(id)`
Ağ yok: public bir dosya için `/api/storage/file?id=...&key=<gameKey>` bağlantısını kurar. Süresi hiç dolmaz.

#### `Storage.overRoad(head, body, signal)` (özel)
`connection.transportOf("storage")` ve `fileRoadOf("storage")`'ı sorar. Bir deneme listesi kurar: şeridin kendi `file` fonksiyonu WebTransport ise o; değilse (izin veriliyorsa) `session()` ile ayrı bir WebTransport oturumu; sonra WebSocket `moveFile`. `aborted` olmayan ve durumu 0 olan her başarısızlık bir sonraki denemeye geçer; sunucu cevabı (durum 0 değil) veya iptal fırlatılır. Hata durumlu bir cevap `fileError` ile hataya dönüşür. HTTP'nin üstlenmesi gerekiyorsa null döndürür.

#### `Storage.session()` (özel)
`openModules(http, "storage")` ile yalnızca dosyalar için bir WebTransport oturumu açar (bir kez). Kaybolan oturum önbelleği temizler, böylece bir sonraki sefer yeniden açılır. Bir başarısızlık `noWebTransport = true` ayarlar; bundan sonra dosyalar WebSocket kullanır.

#### `Storage.close()`
O oturumu kapatır.

#### `Storage.send(query, body, contentType, signal, fields)` (özel)
Başlıkları kurar, içerik tipini seçer (verilmişse o, yoksa dizgeler için text/plain, yoksa Blob tipi, yoksa octet-stream), token ister (`not_signed_in`), bir Blob yapar, boyut ve tanımlı alanlarla bir `upload` başlığı kurar, `overRoad`'ı dener ve HTTP POST `/api/storage/upload`'a düşer.

#### `Storage.headers()` (özel)
`X-Ansekai-Key` ve oturum açıksa `Authorization: Bearer`.

#### `Storage.fetch(path, init, retried)` (özel)
`locate`, fetch. Başarısızlık `aborted` (AbortError) veya `network_error` olur. `X-Ansekai-Files` (`setFileRoad`) ve `X-Ansekai-Protocol`/`X-Ansekai-Browser` (`hint`) başlıklarını okur. 421'de `moveHome` öyle derse bir kez yeniden dener; gövde bir akışsa (stream) denemez (iki kez gönderilemez). Başarısız cevap `AnsekaiError` olur.

### `src/http.ts` — HTTP altyapısı, home araması ve yeniden denemeler

#### `HttpOptions` (tip)
`url` (geçerli sunucu; bilindiğinde home), `origin` (oyuna verilen adres), `gameKey`, `timeoutMs`, `fetch`, isteğe bağlı `storage`, isteğe bağlı `located` (aramanın promise'i) ve `asking` (origin'e yeniden soruluyor), `fixed` (tek bir odanın sunucusu, çağrılar onda kalır).

#### `homeKey(options)`, `oldHomeKey(options)` (özel)
`ansekai.<gameKey>.home`, yani `{origin, home}` notu. Eski anahtar `ansekai.home.<gameKey>` yalnızca bir adres tutuyordu; silinir ve hiç okunmaz.

#### `serverAddress(options, value)`
Bir sunucunun ya da cihazın söylediği her adresin kuralı: home'lar, başka sunucudaki odalar, bölge probe'ları. İçinde kullanıcı ya da parola olmayan bir `http` veya `https` adresi olarak ayrıştırılmalı, oyuna `https` adres verildiyse `https` olmalıdır. Adresi sorgusu, hash'i ve sondaki eğik çizgileri olmadan döndürür; sayılmıyorsa null.

#### `locate(options)`
Her options nesnesi için `ask`'i bir kez çalıştırır; her HTTP çağrısından önce beklenir.

#### `ask(options)` (özel)
GET `<origin>/api/network/home` (`cache: "no-store"`). `serverAddress`'in kabul ettiği adres home olur; boş bir `home` ya da 404 (ağlardan önceki bir sunucu) oyuna verilen adres demektir. Sayılan bir cevap yoksa bilinen home kalır: kullanılan ya da açılışta hatırlanan. Bilinen bir home varken en fazla 3 saniye bekler (`knownHomeWaitMs`); böylece kapalı bir adres açılışı bekletmez.

#### `remembered(options)`, `remember(options)` (özel)
Notu okur ve yazar. Başka bir origin'in notu ya da sayılmayan bir adres taşıyan not silinir.

#### `moveHome(options, server, home)`
`server` 421 cevapladığında çağrılır. Çağrının gideceği başka bir sunucu varsa true döndürür. Yalnızca origin ve geçerli home dinlenir; çağrı yoldayken home değiştiyse çağrı yenisine gider. Tek bir odanın sunucusu (`fixed`) asla home söylemez.

#### `askAgain(options, silent)` (özel)
`silent` home'u cevap vermediğinde origin'e yeniden sorulur (aynı anda tek soru). Oyun artık başka yerdeyse true döndürür, çağrı o zaman bir kez oraya gider. Origin aynı home'u söylerse ya da o da cevap vermezse home ve notu kalır, çağrı başarısız olur.

#### `maxBusyTries`
3.

#### `wait(ms)` (özel)
Bir zamanlayıcıdan sonra çözülen bir promise.

#### `RequestOptions` (özel tip)
`{ method: "GET"|"POST", token?, body? }`.

#### `browserModes(value)`
Bir listeden yalnızca `"webtransport"` ve `"websocket"` değerlerini tutar; dizi değilse ya da hiçbir şey kalmazsa undefined. `files.ts` ve `request` tarafından kullanılır.

#### `request(options, path, call, onProtocol?, onLane?, onFiles?, retried = false, busyTries = 0)`
HTTP için tek kapı. Adımlar: `locate`; `X-Ansekai-Key` başlıkları, gövde varsa JSON içerik tipi, bearer token; zaman aşımlı fetch. Fetch hata fırlatırsa: henüz yeniden denenmediyse ve `askAgain` başka bir home bulduysa orada bir kez yeniden dener; değilse `timeout` veya `network_error`. Başlıkları okur: `X-Ansekai-Protocol` (websocket/webtransport/tcp/udp'den biriyse `X-Ansekai-Browser` ile `onProtocol` çağırır), `X-Ansekai-Lane`, `X-Ansekai-Files`. JSON gövdeyi ayrıştırır (başarısızlıkta null). 421: `moveHome` gidilecek başka bir sunucu olduğunu söylerse bir kez yeniden dener. `busy` hatalı 503: `retryAfter` (veya 1 saniye) çarpı rastgele 0.5 ile 1.5 kadar bekler, sonra en fazla 3 kez yeniden dener (rastgele dağılım, bir kalabalığın hepsinin birden dönmesini engeller). `retryAfter`, `body.retryAfter`'dır, yoksa sayı olarak `Retry-After` başlığı, yoksa 0. Başarısız cevap: `AnsekaiError(body.error ?? "server_error", status, retryAfter)` fırlatır. Aksi halde gövdeyi döndürür. Çağıranlar: `httpTransport` (bölüm 2), `Rooms.call`, `link.ts openSession`.

### `src/index.ts` — herkese açık dışa aktarımlar

Yeniden dışa aktarır: `Auth`, `Player`; `Cache` ve tipleri; `Content`; `Room`, `Rooms` ve oda tipleri (`MatchOptions`, `RoomClosed`, `RoomConnection`, `RoomFormat`, `RoomInfo`, `RoomRegion`, `Rotation`, `StateChange`, `SyncAuthority`, `SyncOptions`, `SyncPose`, `SyncSpawned`); `Vector3` (wire.ts); `WebTransportInfo` tipi; `Ansekai`, `createClient`, `ClientOptions`; `Data` ve tipleri; `AnsekaiError`; `Timeline`, `lerp`, `Moment`; `Storage` ve dosya tipleri; `Plugins`; `Realtime` ve tipleri; `browserStorage`, `memoryStorage`, `SessionStorage`; `Protocol` tipi. Listede olmayan her şey (`Connection`, `request`, `locate` gibi) içseldir.

### `src/link-browser.ts` — tarayıcılarda `link.ts` yerine geçen boş dosya

`package.json`'daki `browser` alanıyla seçilir. Bir tarayıcıda TCP/UDP yoktur, bu yüzden gerçekte hiç çağrılmaz; `node:` modüllerini paketlerin dışında tutar.

#### `openLink(_http, _protocol, _module)`
`AnsekaiError("wrong_connection")` ile reddeder.

#### `linkCipher(_encryption)`
false döndürür (hiçbir şifre konuşulmaz).

#### `openSession(_http, _protocol, _path, _body)`
`wrong_connection` ile reddeder.

### `src/link.ts` — TCP ve UDP üzerinden, yalnızca Node'da çalışan Self protocol

Her paket, sunucunun TLS (HTTPS) üzerinden verdiği bir anahtarla mühürlenir (şifrelenir ve doğrulanır). Bu dosyayı yalnızca Node yükler (`client.ts` ve `rooms.ts` içinde dinamik içe aktarma).

#### `Session` (özel tip)
`{ sessionId (hex), key (hex), encryption, tcpPort, udpPort }`, oturum rotasının cevabı.

#### Sabitler
`headerSize` 25 (paket başlığı), `tagSize` 16 (doğrulama etiketi), `requestKind` 1, `responseKind` 2, `pushKind` 3, `resendMs` 250 (UDP yeniden gönderme aralığı).

#### `ciphers` (sabit)
Dört şifrenin adı: `chacha20_poly1305` (anahtar 32), `aes_256_gcm` (32), `aes_128_gcm` (16), `aria_256_gcm` (32). Node şifre adlarına eşlenir.

#### `Pending` (özel tip)
Açık bir çağrı: `resolve`, isteğe bağlı `raw` (ikili oda formatı için), `reject`, `timer`, isteğe bağlı `resend` aralığı.

#### `Sealer` (sınıf)
Tek bir oturum için paketleri şifreler ve çözer.

#### `Sealer.constructor(session)`
Şifreyi bulur (bilinmiyorsa `unsupported_encryption` fırlatır), id'yi ve anahtarı hex'ten çevirir, anahtarı şifre boyutuna keser. Gönderdikleri için bir sayaç (BigInt), sunucu için de en yeni sayacı ve gerisindeki 64 paketin her birine bir bit tutar.

#### `Sealer.seal(id, text)`
Başlık: 1. bayt (sürüm), 16 bayt oturum id'si, 8 bayt sayaç (her pakette artar). Nonce, 4 sıfır bayt artı sayaçtır. Mesaj, istek türü, çağrı id'si (4 bayt) ve yüktür (payload); başlık doğrulanan veridir (AAD). Çıktı: başlık, şifreli metin, etiket.

#### `Sealer.open(packet)`
Çok kısaysa null verir. İlk baytı 1 olan nonce kullanır (böylece iki yön asla aynı nonce'u paylaşmaz; sunucu paketleri ilk nonce baytında 1 kullanırken istemciler 0 kullanır). Etiketi kontrol eder; her başarısızlık null verir (sessizce atılır). Sonra `accept(counter)`: sunucunun her sayacı bir kez sayılır; UDP'de geç gelen bir paket, en yenisinin 64'ten az gerisindeyse yine sayılır. `{kind, id, body}` döndürür.

#### `LinkTransport` (soyut sınıf, `Transport`'u uygular)
TCP ve UDP'nin ortak kısmı. `pending` (çağrı id'sine göre harita), `events` ve 1'den başlayan bir sayaç `nextId` vardır.

#### `LinkTransport.constructor(session, timeoutMs)`
`Sealer`'ı kurar ve çağrı başına zaman aşımını (istemcinin HTTP `timeoutMs`'i) tutar.

#### `LinkTransport.write`, `shut` (soyut)
Alt sınıflar sağlar: bir paket gönder, soketi kapat.

#### `LinkTransport.resends`
Varsayılan olarak false; UDP bunu true yapar (UDP bir mesajı kaybedebilir, TCP kaybetmez).

#### `LinkTransport.listen(events)`
Push'ları ve lost olayını kimin alacağını ayarlar.

#### `LinkTransport.send(call)`
JSON `{method, params, token}` bir istek olarak gider; `Answer`'ın bir promise'ini döndürür.

#### `LinkTransport.sendBytes(data)`
İkili oda formatı için; cevap bayt olarak geri gelir.

#### `LinkTransport.request(data, entry)` (özel)
Zaman aşımlı (`AnsekaiError("timeout")`) bekleyen kaydı oluşturur; UDP için, çağrı sonuçlanana kadar her 250 ms'de aynı çağrıyı yeniden mühürleyip yazan bir yeniden gönderme aralığı kurar (her yeniden gönderimin yeni bir sayaçla yeniden mühürlediğine dikkat), sonra mühürlü paketi yazar.

#### `LinkTransport.take(packet)`
Paketi açar; okunamayan paket atılır (`readMessage`). Bir push (tür 3): ilk baytı 0x80 veya daha büyük olan yük, `pushBytes`'a giden ikili oda verisidir, aksi halde `push`'a giden metindir. Bir cevap (tür 2) bekleyen kaydı bulur; bilinmeyen id yok sayılır (bir yeniden gönderme iki kez cevaplanabilir). Baytlarla (`raw`) veya `toAnswer(text)` ile sonuçlanır.

#### `LinkTransport.settle(id, finish)` (özel)
Zamanlayıcıları temizler, kaydı siler, finish'i çalıştırır; zaten sonuçlanmışsa bir şey yapmaz.

#### `LinkTransport.close()`
Bekleyen her çağrıyı `network_error` ile reddeder ve soketi kapatır.

#### `UdpTransport` (sınıf)
Kurucu `(session, host, timeoutMs)`. Bağlı bir UDP soketi oluşturur (host'ta iki nokta varsa udp6), mesajları dinler, hataları yok sayar, soketi `unref` eder; böylece Node'u canlı tutmaz. `write` gönderir ve hataları yutar (soket bağlanırken ilk paketi yeniden gönderme karşılar). `shut` kapatır.

#### `TcpTransport` (sınıf)
Kurucu `(session, host, timeoutMs)`. TCP portuna bağlanır. Çerçeveler (frame) 4 baytlık big-endian bir uzunluk ve ardından pakettir. `gather` parçaları toplar ve tamamlanan çerçeveleri `take`'e keser; `maxMessage`'dan (16 MiB) uzun bir çerçeve soketi yok eder. `write` başına uzunluğu ekler. Bir soket kapanışı `events.lost()` çağırır. `shut` soketi yok eder. Soket `unref` edilir.

#### `openLink(http, protocol, module)`
`openSession`'ı `/api/link/session` ve `{module}` ile çağırır. Bir yorum, AES-GCM-SIV ve ML-KEM'in Node 22'nin sunduğundan fazlasını gerektirdiğini, bu yüzden o oyunların HTTP'de kaldığını söyler.

#### `linkCipher(encryption)`
Şifre `ciphers` içindeyse true. `Rooms.join` bunu, bir odanın link kullanıp kullanamayacağına karar vermek için kullanır.

#### `openSession(http, protocol, path, body)`
`request` üzerinden `path`'e POST yapar (yani bu TLS üzerinden çalışır), host'u okur (IPv6'dan köşeli parantezler çıkarılır) ve bir TCP veya UDP transport kurar. Odalar onu `/api/rooms/link` ve bir bilet (ticket) ile çağırır.

### `src/listeners.ts` — oyunun kodunu çağırma, gelenleri okuma

#### `tell(listeners, ...args)`
Her dinleyiciyi çağırır. Hata fırlatan biri ne diğerlerini ne de bağlantıyı durdurur: hatası bir sayfada `reportError`'a, başka yerde `console.error`'a gider. `Auth`, `Realtime` ve `Room`'un her olayı için kullanılır.

#### `readMessage(read)`
`read`'i çalıştırır; fırlatırsa mesaj okunamıyor demektir ve atılır. Her bağlantı bunun üzerinden okur, yani bozuk bir mesaj Node'da süreci asla bitirmez. Dinleyicilerin hataları buraya gelmez, onları `tell` zaten bildirmiştir.

### `src/plugins.ts` — sunucu plugin'lerini çağırma

#### `Plugins` (sınıf)
`Auth`'u ve `lanes` haritasını tutar (plugin fonksiyon adından şeride): kendi ayarları olan bir plugin fonksiyonu kendi bağlantısında kalır.

#### `Plugins.call(name, params = {})`
`plugins.call`'u `needsPlayer = false` ile çağırır, hatırlanan şeridi ve sunucunun söylediği şeridi saklayan veya temizleyen bir `onLane` geri çağrısını geçirir. `answer.result` döndürür. Hatalar: `rpc_not_found`, `plugin_error`, `plugin_timeout`, `plugin_out_of_memory`.

### `src/realtime.ts` — Realtime Database, tüm oyunun paylaştığı değerler

Yollar `a/b/c` gibi görünür. Okuyabilir, yazabilir (bir istemciden yalnızca "shared" yollar) ve abone olabilirsiniz. Abonelikler canlı bir bağlantı kullanır (WebSocket, WebTransport, TCP veya UDP) ve kopmalardan sağ çıkar.

#### `RealtimeAccess`, `RealtimeNode`, `RealtimeChange` (tipler)
Erişim `public | players | shared | server`'dır. Bir düğümün (node) path, value, version, updatedAt, access alanları vardır. Bir değişikliğin (change) path, value (silindiyse null), deleted, revision alanları vardır.

#### `Listener`, `Check`, `Page`, `Snapshot`, `Missed` (özel tipler)
`Page = {entries, next}`; `Snapshot`, `revision`'lı bir sayfadır; `Missed = {revision, reset, changes}`.

#### Sabitler
`module = "realtime"`, `pingMs` 20000, `udpPingMs` 5000 (kaybolan bir değişikliğin ortaya çıkması için başka yol yoktur ve bir yönlendirici sessiz bir yolu unutur), `firstRetryMs` 1000, `lastRetryMs` 30000.

#### `covers(watched, path)`
Yol izlenene eşitse ya da onun altındaysa true; boş yol her şeyi izler.

#### `Realtime` (sınıf)
Durum: `watches` (yoldan dinleyicilere), `seen` (yol başına son revision; iki kez gelen bir değişiklik bir kez gösterilsin diye), `revision`, `pinger`, `retry`, `retryMs`, `connecting`. Bağlantı için bir `listener` nesnesi vardır: `push` bir değişikliği ayrıştırıp iletir, `lost` yeniden bağlanır, `moved` yeniler (bağlantı yol değiştirdi).

#### `Realtime.constructor(connection, auth)`
`auth.onChange`'i kaydeder: bir oturum açma veya kapamadan sonra (bu istemcinin duyabildikleri değişir) bir ping zamanlayıcısı çalışıyorsa abonelikleri yeniler.

#### `Realtime.get(path)`
`realtime.get` (oyuncu gerekmez); `path_not_found` null verir.

#### `Realtime.list(path = "", options)`
`after` ve `limit` ile `realtime.list` (oyuncu gerekmez); bir sayfa döndürür.

#### `Realtime.set(path, value, options)`
`realtime.set` (oturum açmış oyuncu gerekir); bir istemciden yalnızca shared yollar kabul eder (aksi halde `read_only_path`). `version` kontrolü Data'daki gibidir.

#### `Realtime.delete(path, options)`
`realtime.delete` (oturum açmış oyuncu gerekir); yoksa `path_not_found` fırlatır.

#### `Realtime.subscribe(path, listener)`
Dinleyiciyi ekler ve canlı bağlantıyı ve izlemeyi başlatır. Bir abonelikten çıkma (unsubscribe) fonksiyonu döndürür; bir yolun son dinleyicisi ayrıldığında `forget(path)` çalışır. Bir bağlantı en fazla 32 yolu dinleyebilir (`too_many_subscriptions`). Dinleyici önce şu an orada olanı alır, sonra her değişikliği.

#### `Realtime.close()`
İzlemeleri ve seen'i temizler, ping'i ve yeniden denemeyi durdurur, bağlantıyı bırakır.

#### `Realtime.start(path)` (özel)
`connect`, sonra `watch`; başarısızlıkta `reconnect`.

#### `Realtime.connect()` (özel)
`realtime` modülü için canlı bağlantıyı bir seferde bir kez açar. Başarıda yeniden deneme gecikmesini sıfırlar ve ping'i başlatır.

#### `Realtime.startPing()` (özel)
Tek bir aralık (20 sn, UDP için 5 sn); `unref` edilir, böylece Node'u canlı tutmaz.

#### `Realtime.ping()` (özel)
`realtime.ping` oyuncunun durumunu taze tutar. Revision bizimkinden farklıysa `catchUp`. `timeout` veya `network_error` olursa canlı bağlantıyı bırakır; diğer hatalar sunucunun çalıştığı anlamına gelir ve yok sayılır.

#### `Realtime.catchUp()` (özel)
Bizim revision'ımızdan beri `realtime.sync`. Sunucu `reset` derse her şeyi yeniler; değilse kaçırılan değişiklikleri iletir.

#### `Realtime.refresh()` (özel)
Her yolu tek tek yeniden izler (bu arada neyin değiştiğini gösterir).

#### `Realtime.watch(path)` (özel)
`realtime.subscribe`, her kaydı iletir (`list` ve `after` ile sayfalayarak), sonra izlenen yolun altında olup sunucunun artık sahip olmadığı bilinen yollar için silinmiş bir değişiklik iletir. `revision`'ı yükseltir.

#### `Realtime.deliver(change)` (özel)
Revision'ı görülenden yeni olmayan bir değişikliği yok sayar. Saklar ve izlenen yolu onu kapsayan her dinleyiciyi çağırır (dinleyiciler önce kopyalanır; böylece biri içeride abonelikten çıkabilir; `tell` ile çağrılırlar).

#### `Realtime.forget(path)` (özel)
Artık hiçbir şey izlenmiyorsa temizler ve durdurur; değilse `realtime.unsubscribe` gönderir (hatalar yok sayılır).

#### `Realtime.stop()` (özel)
Ping ve yeniden deneme zamanlayıcılarını temizler ve bağlantıyı bırakır.

#### `Realtime.reconnect()` (özel)
Yalnızca izleme varsa ve bekleyen bir yeniden deneme yoksa. `retryMs` çarpı rastgele 0.5 ile 1 kadar bekler (istemciler geri dönen bir sunucuya hep birlikte saldırmasın diye), `retryMs`'i 30 sn'ye kadar ikiye katlar, sonra bağlanır ve yeniler; başarısızlıkta yeniden dener.

### `src/rooms.ts` — odalar: eşleştirme, katılma, canlı oyun ve senkronize nesneler

#### Tipler
`RoomInfo` (id, template, region, tickRate, players, maxPlayers, saniye olarak closesIn, odanın çalıştığı sunucunun url'si (home ise boş), connection). `RoomRegion = {name, probe}` (probe, ping atılacak bir sunucudur; boş dizge home demektir; null probe yok demektir). `MatchOptions = {region?, signal?}`. `RoomClosed = {reason, result}`. `StateChange = {set, removed, full, time}`. `RoomFormat = "binary" | "json"`. `Rotation` = `[x,y,z,w]`. `SyncOptions` (prefab, 1 KB'a kadar data, radius/height/size/center ile capsule/sphere/box shape, maxSpeed, step 0.3, skin 0.08, position, rotation; bir prefab'ın neyle kontrol edildiğine odanın şablonu karar verir, buradaki değerler yalnızca Ansekai 1.18'e kadarki sunucularda sayılır); konumlar y yukarı, sağ elli, metre cinsindendir. `SyncPose`, `SyncSpawned`, `SyncAuthority`. `Events<Message>` oda olaylarını listeler: `message`, `state`, `closed`, `kicked`, `lost`, `syncSpawned`, `syncDespawned`, `syncCorrected`, `syncAuthority`. `RoomConnection = {mode, delivery, encryption, keyExchange}`. `Pipe` özel hat tipidir (protocol, format, `ack?`, `say`, `input`, `raw?`, `pong`, `close`). `PipeEvents = {push, packet, lost}`. `Waiting` bekleyen bir çağrıyı tutar.

#### Sabitler
`assignedPollMs` 2000, `matchPollMs` 1000, `pingRounds` 3, `webTransportTimeoutMs` 4000 (UDP'yi engelleyen bir ağ bu süreden sonra WebSocket'e geçer), `clockSmoothing` 0.2, `defaultDelay` 0.1 saniye (başkalarının sunucunun ne kadar gerisinde çizildiği; sunucu bu kadar geriye bir atışa izin verir), `inNode`.

#### `triple(value)` (özel)
Bir Vector3 veya diziyi `[x,y,z]`'ye çevirir (eksik sayılar 0'dır).

#### `pose(data)` (özel)
Bir olay gövdesinden `SyncPose` kurar (diziler `Vector3`'e, rotation varsayılanı `[0,0,0,1]`).

#### `shortest(from, to, amount)` (özel)
İki rotasyonu kısa yoldan karıştırır (nokta çarpımı negatifse işareti çevirir) ve normalleştirir.

#### `localSeconds()` (özel)
Hiç geri sıçramayan bir saat: saniye olarak `performance.timeOrigin + performance.now()`.

#### `socketPipe(socket, events)` (özel)
JSON WebSocket hattı. Her çağrının bir id'si vardır; `{id, reply:{status, body}}` cevabı onu sonuçlandırır (400 veya daha büyük durum `AnsekaiError(body.error ?? "room_error", status)` verir). Cevabı olmayan mesajlar `events.push`'a gider, okunamayan bir mesaj atılır. Kapanışta bekleyen çağrılar `network_error` ile başarısız olur ve `events.lost()` çağrılır. Kapalı bir sokette `say`, `room_not_found` ile reddeder. `input` ve `pong`, `say` üzerinden ateşle-unut (fire-and-forget) çalışır.

#### `readReply(bytes)` (özel)
İkili bir cevabı okur: bir baytı atlar, sonra varint id, varint status, bir değer gövdesi.

#### `settle(entry, reply)` (özel)
Bir `Waiting`'i duruma göre çözer veya reddeder.

#### `binarySocketPipe(socket, events)` (özel)
Aynı WebSocket, ikili çerçevelerle (`binaryType = "arraybuffer"`). Metin çerçeveleri `push`'a gider; cevap olmayan çerçeveler `events.packet`'a gider. `WireWriter` ile call, input, move/raw ve pong paketlerini yazar. Yalnızca soket açıkken gönderir.

#### `linkPipe(link, events, format)` (özel)
Bir TCP/UDP linki üzerinde hat. İkili formatta (ve link `sendBytes`'ı destekliyorsa) ikili hat gibi davranır, aksi halde tipin metot olduğu (`{data}` parametre olarak) JSON çağrıları kullanır. Link'in push'ları `events`'e gider.

#### `Room<Message>` (sınıf)
Bu oyuncunun içinde olduğu tek bir oda. Herkese açık: `info`, `players` (id listesi), `state` (oda kodunun `ansekai.room.state` ile yazdıklarının bir Map'i). Özel: `pipe`, dinleyici kümeleri, `ended`, `me` (kendi oyuncu id'mizi veren fonksiyon), `own` (senkronize nesnelerimiz: epoch ve seq), `others` (diğer her nesne için anlık görüntülerin bir `Timeline`'ı, bir saniye tutulur), `listedAt`, `fullTime`, `fullSeen`, `offset` (oda saati eksi yerel saat), `rtt`, `names` (numaraya göre durum anahtarı; ikili format bir anahtarı bir kez gönderir), `stateSeq`.

#### `Room.constructor(info, me = () => null)`
`RoomInfo`'yu ve bu oyuncunun id'sini veren fonksiyonu saklar (`Rooms.join`'dan: `auth.currentPlayer?.id`). `me`, kendi senkronize nesnelerimizi başkalarınınkinden ayırmak için kullanılır. Ağ yok.

#### `Room.id`, `Room.protocol`, `Room.format` (getter'lar)
Id, kullanılan gerçek bağlantı (tarayıcı WebSocket'te kalır), format (attach'ten önce varsayılan `json`).

#### `Room.serverTime()`
Yerel saniyeler artı offset (odanın saati, 1970'ten beri saniye).

#### `Room.renderTime(delay = 0.1)`
`serverTime() - delay`. Bu zamanda çizin; bir atışla birlikte gönderin.

#### `Room.ping` (getter)
Saniye cinsinden gidiş-dönüş süresi; ölçülmeden önce null.

#### `Room.on(name, listener)`
Bir dinleyici ekler, bir kaldırma fonksiyonu döndürür.

#### `Room.send(message)`
`message` gönderir (odanın onu almasını bekler); oda kodu bunu `ansekai.on("message")` ile duyar. İkili formatta bir Vector3 taşınabilir.

#### `Room.input(message)`
Aynısı beklemeden, her karedeki girdiler için; oda bittiyse yok sayılır.

#### `Room.syncSpawn(options)`
Yalnızca ikili format. Sunucunun bir prefab'ı neyle kontrol ettiği (shape, `maxSpeed`, `step`, `skin`) panelde odanın şablonunda ayarlanır; istemcinin gönderdikleri yalnızca Ansekai 1.18'e kadarki sunucularda sayılır. `sync.spawn`'ı varsayılanlarla çağırır (capsule 0.4 radius, 1 height, maxSpeed 0 yani hız kontrolü yok, step 0.3, skin 0.08, position sıfır, rotation birim). Dönen nesne numarası için `{epoch:0, seq:0}` saklar. Diğer istemciler `syncSpawned` duyar.

#### `Room.syncDespawn(object)`
`sync.despawn`, yerelde unutur.

#### `Room.syncMove(object, position, rotation, velocity)`
Beklemeden bir move paketi gönderir (nesne, epoch, artırılmış seq, sunucu zamanı, 10 float). Nesne bizim değilse, oda bittiyse veya hat ham gönderme (raw) desteklemiyorsa (JSON formatı) false döndürür. `syncCorrected`'tan sonra nesneyi olayın söylediği yere koyun ve devam edin; epoch değiştiği için daha önce gönderilen hareketler oda tarafından atılır.

#### `Room.syncSample(object, time = renderTime())`
`time` çevresindeki iki anlık görüntüyü karıştırır (konum ve hız lerp ile, rotasyon `shortest` ile). İlk anlık görüntüden önce null.

#### `Room.leave()`
`leave` der (hatalar yok sayılır) ve odayı yerelde bitirir.

#### `Room.attach(open)`
`Rooms.join` tarafından çağrılır. Hattı olay geri çağrılarıyla açar (`push`, `packet`, `lost`; bir kayıp `ended`'ı ayarlar ve `lost`'u bir kez ateşler), sonra `hello` der ve `players`'ı saklar.

#### `Room.say(type, data)` (özel)
Oda bittiyse veya hat yoksa `room_not_found` ile reddeder.

#### `Room.clock(time, rtt)` (özel)
Sonlu bir sayı olmayan zamanı yok sayar, böyle bir rtt'yi null alır. Odadan gelen bir ping'de `sample = time + rtt/2 - local` hesaplar; ilk örnek olduğu gibi alınır, sonrakiler offset'i yüzde 20 kaydırır (yumuşatma). rtt'yi saklar ve oda bir sonraki ping'i ölçebilsin diye hemen `pong` cevaplar.

#### `Room.changeState(change)` (özel)
Tam (full) bir değişiklik Map'i temizler; anahtarları kaldırır; değerleri ayarlar; `state` dinleyicilerini ateşler.

#### `Room.adopt(data)` (özel)
Başka bir oyuncunun veya dünyanın bir nesnesini izlemeye başlar. Bizimse (sahibi me'ye eşit veya `own` içinde) ya da zaten biliniyorsa false döndürür. İlk anlık görüntüyle bir Timeline oluşturur.

#### `Room.list()` (özel)
Bir anlık görüntü bilinmeyen bir nesneyi andığında (spawn olayı kaybolmuştur) `sync.list` sorar (en fazla saniyede bir); benimser ve `syncSpawned` ateşler.

#### `Room.gone(object)` (özel)
Bir nesneyi unutur ve biliniyorsa `syncDespawned` ateşler.

#### `Room.syncEvent(name, data)` (özel)
`sync.spawned`, `sync.despawned`, `sync.correction` (epoch'u ayarlar ve bizim nesnemiz için `syncCorrected` ateşler) ve `sync.authority`'yi (sahibi me'ye eşitse nesneyi `others`'tan `own`'a, olayın epoch'u ve seq 0 ile taşır; aksi halde `others`'a geri döner; `syncAuthority` ateşler) işler. İşlendiyse true döndürür.

#### `Room.event(name, data, reason, result)` (özel)
Önce sync olaylarını dener. `room.message` `message` ateşler; `room.kicked` bitirir ve `kicked` ateşler (oyuncu yeniden katılabilir); `room.closed` bitirir ve reason ve result ile `closed` ateşler.

#### `Room.receivePacket(bytes)` (özel)
İkili paketler: `event` (name, value), `sync` anlık görüntüleri, `ping` (zaman ve rtt, NaN rtt bilinmiyor demektir) ve `state`. State için: seq kontrol edilir (geç gelen bir datagram daha eski bir seq taşır ve yok sayılır), sonra full bayrağı, zaman, yeni anahtar adları (numaradan ada), ayarlanan değerler, kaldırılan id'ler; `changeState` ateşler ve seq'i `pipe.ack` ile onaylar.

#### `Room.snapshot(reader)` (özel)
Zamanı, full bayrağını, toplamı okur, sonra her biri 10 float olan nesneleri her Timeline'a okur. Bilinmeyen nesneler `list()`'i tetikler. Tam bir anlık görüntü eksiksiz geldiğinde (tüm parçalar görüldü), çizdiğimiz ama onda olmayan nesneler kaldırılır (despawn'ları kaybolmuştur).

#### `Room.end()` (özel)
Bitti olarak işaretler ve hattı kapatır.

#### `Room.receive(text)` (özel)
JSON olayları: `room.ping`, `room.state`, geri kalan her şey `event`'e.

#### `Rooms` (sınıf)
`http` ve `auth`'u tutar. Rooms çağrıları oyuncunun token'ıyla `request` (HTTP) kullanır.

#### `Rooms.current()`
Kodun, eşleştirmenin veya oyuncunun bu oyuncuyu gönderdiği en yeni açık oda; yoksa null.

#### `Rooms.match(template, options)`
Bölge, verilen ya da `nearestRegion()`'dır. Geçerli oda id'sini `before` olarak hatırlar, `/api/rooms/match`'e POST yapar, sonra her saniye `/api/rooms/current`'ı yoklar (poll). Başka id'li bir oda göründüğünde döner. Hat oyuncuyu unuttuysa (`waiting` false; sunucu yeniden başlamasından veya uzun beklemeden sonra) yeniden eşleştirir. Bir iptal sinyali `aborted` ile reddeder. Yoklama sırasındaki her hata (`aborted` dahil) hattı `cancel()` ile iptal eder ve yeniden fırlatır; en baştaki `/api/rooms/match` çağrısından gelen hata bu iptal olmadan fırlatılır.

#### `Rooms.cancel()`
`/api/rooms/cancel`; oyuncu bekliyorduysa true.

#### `Rooms.create(template, options)`
`{template, region?, data?}` ile `/api/rooms/create` (`data`, odaya verilen herhangi bir JSON'dur); yalnızca şablon oyuncuların oda açmasına izin veriyorsa (aksi halde `players_cant_open`). `RoomInfo` döndürür; sonra ona katılın.

#### `Rooms.list(options)`
Şablona veya bölgeye göre `/api/rooms/list`.

#### `Rooms.regions()`
`/api/rooms/regions`, bölgeleri ve varsayılanı döndürür.

#### `Rooms.nearestRegion()`
Her bölgenin probe'una ping atar (probe boş dizgeyse `this.http.url`; null ise ya da `serverAddress` kabul etmezse atlanır) ve en hızlısını döndürür; hiçbiri cevap vermezse varsayılanı. İkiden az bölge varsa ping atmaz ve ilk bölgenin adını döndürür (liste boşsa varsayılanı).

#### `Rooms.join(roomId, options)`
Format varsayılan olarak binary'dir. POST `/api/rooms/join` bir bilet (ticket), sunucu url'si, oda bilgisi ve WebTransport bilgisi verir. Başka bir sunucudaki oda için adres `serverAddress` kuralından geçer (geçmezse `invalid_url` fırlatır, bilet hiçbir yere gitmez) ve hedef seçenekler oraya işaret eder (`fixed`, yani o sunucu home söylemez). `room.attach` sonra yolu seçer: `keyExchange` `tls` ise ve `linkCipher` şifreyi kabul ediyorsa Node'da TCP/UDP linki; mod bunu istiyorsa, format binary ise, bilgi mevcutsa ve kullanılabilirse 4 saniyelik zaman aşımıyla WebTransport (başarısızlıkta yeni bilet alır, çünkü ilki kullanıldı); aksi halde `/api/socket?ticket=...` adresinde ikili veya JSON hatla bir WebSocket. `Room` döndürür. `/api/rooms/join` çağrısının kendisi her zaman SDK'nın geçerli sunucusuna (`this.http`) gider; yalnızca link, WebTransport ve WebSocket bağlantıları odanın kendi sunucusunu kullanır.

#### `Rooms.onAssigned(listener)`
Her 2 saniyede `current()`'ı yoklar; yeni bir oda id'si göründüğünde dinleyiciyi çağırır. Başarısız kontroller yok sayılır; hata fırlatan bir dinleyici bildirilir ve yoklama sürer. Bir durdurma fonksiyonu döndürür.

#### `Rooms.state()` (özel)
`/api/rooms/current`, `{room, waiting}`.

#### `Rooms.call(path, body)` (özel)
Oyuncu token'ıyla `request` POST.

#### `Rooms.ping(server)` (özel)
Bir ısınma GET'i, sonra `/api/network/ping`'e 3 zamanlı GET; ms cinsinden en iyi süre; her başarısızlıkta null.

#### `Rooms.playerToken()` (özel)
Token'ı verir ya da `not_signed_in` fırlatır.

### `src/storage.ts` — oturumun kaydedildiği yer (dosyalar modülü değil)

#### `SessionStorage` (tip)
`get`, `set`, `remove`; her biri senkron veya asenkron olabilir.

#### `memoryStorage()`
Bir Map; yeniden başlatmada kaybolur. Node'da varsayılan.

#### `browserStorage()`
`localStorage`'ı bir anahtar yazıp silerek yoklar. Bu başarısız olursa (özel pencereler reddedebilir) bellek depolamasını döndürür.

### `src/timeline.ts` — anlık görüntüler arasında yumuşak çizim

#### `Moment<Value>` (tip)
`{ before, after, amount }`.

#### `defaultKept`
1 saniye.

#### `Timeline<Value>` (sınıf)
Sıralı tutulan bir `{time, value}` listesi.

#### `Timeline.constructor(keptSeconds = 1)`
Geçmişin ne kadar kalacağı.

#### `Timeline.push(time, value)`
Zamanı sonlu bir sayı olmayan anlık görüntüyü atar. Sıraya göre ekler (daha eski bir anlık görüntü kendi yerine konur), sonra en yeni eksi tutulan süreden eski kayıtları atar, ama her zaman en az 2 tane tutar.

#### `Timeline.at(time)`
Boşsa null. İlkten önce veya sondan sonra, iki taraf da o tek kayıttır (amount 0 veya 1); sayı olmayan bir zaman sonuncuyu verir. Aksi halde çevresindeki ikisi ve aradaki kesir.

#### `Timeline.latest()`
En yeni değer veya null.

#### `Timeline.clear()`
Boşaltır.

#### `lerp(from, to, amount)`
`from + (to - from) * amount`.

## Ayarlar, sabitler ve sınırlar

| Ad | Değer | Anlamı |
|---|---|---|
| `defaultTimeoutMs` (client.ts) | 10000 | HTTP zaman aşımı |
| `maxBusyTries` (http.ts) | 3 | 503 `busy` için yeniden denemeler |
| `pingMs` / `udpPingMs` (realtime.ts) | 20000 / 5000 | realtime canlı tutma (keep-alive) |
| `firstRetryMs` / `lastRetryMs` | 1000 / 30000 | realtime yeniden bağlanma geri çekilmesi (back-off) |
| `assignedPollMs` | 2000 | `onAssigned` yoklaması |
| `matchPollMs` | 1000 | `match` yoklaması |
| `pingRounds` | 3 | zamanlı bölge ping'leri |
| `webTransportTimeoutMs` | 4000 | WebTransport'tan vazgeçme |
| `clockSmoothing` | 0.2 | oda saati yumuşatma |
| `defaultDelay` | 0.1 sn | çizim gecikmesi |
| `headerSize`/`tagSize` (link.ts) | 25 / 16 | Self paket başlığı/etiketi |
| `resendMs` | 250 | UDP yeniden gönderme |
| Oturum anahtarı | `ansekai.<gameKey>.session` | kayıtlı oturum |
| Home anahtarı | `ansekai.<gameKey>.home` | `{origin, home}`: hatırlanan home ve ait olduğu adres |
| Content anahtarı | `ansekai.content.<gameKey>.<language>` | kayıtlı içerik |
| Mesajlardaki sınırlar | değer 12 KB, 100 anahtar, 32 abonelik, anahtar 1 ile 128 karakter, link ömrü 1 sn ile 7 gün | sunucu uygular |

## Can yakan noktalar

- `Auth.currentPlayer`, kayıtlı oturum okunana kadar null'dır. Önce `await client.auth.token()` çağırın ya da `onChange` kullanın.
- Süresi dolmuş bir oturum yalnızca sunucu söylediğinde (`token_expired`) ortaya çıkar; `restore` tarihleri kontrol etmez.
- `locate` istemci başına bir kez çalışır ve her seferinde oyuna verilen adrese sorar; yanlış bir not en fazla bir sonraki açılışa kadar yaşar. Oyun çalışırken bir 421 ya da cevap vermeyi kesen bir home onu taşır.
- `Rooms.join` biletleri tek kullanımlıktır; WebTransport yedeğinin yeni bir bilet istemesinin nedeni budur.
- `link.ts` hiçbir zaman, bir tarayıcı paketinin eriştiği koddan statik olarak içe aktarılmamalıdır; yok sayma yorumlarıyla dinamik içe aktarmayı koruyun.
- `Room.syncMove`'u JSON formatında çağırmayın; false döndürür.
- Son yolun son dinleyicisinin aboneliğinden çıkmak tüm canlı bağlantıyı durdurur.
- `messages` haritasında olmayan hata kodları genel "The server said <code>." metnini verir.
- realtime'daki zamanlayıcılar ve TCP/UDP link soketleri `unref` edilir, bu yüzden tek başlarına Node'u canlı tutmazlar. Bir WebSocket veya WebTransport bağlantısının Node'u canlı tutup tutmadığı (belirsiz: çalışma zamanına bağlı); yine de çıkmadan önce `client.close()` çağırın.
- UDP yeniden göndermeleri aynı çağrıyı yeni sayaçlarla yeniden mühürler; sunucunun kopyaları yok saymesi gerekir (belirsiz: sunucunun kopyaları nasıl ayıkladığı).

## Nasıl değiştirilir

1. **Yeni bir modül ekleyin** (örneğin `leaderboards`): `Auth` alan ve `auth.call("leaderboards.xxx", params)` çağıran bir sınıfla `src/leaderboards.ts` oluşturun; onu `client.ts` içindeki `Ansekai`'nin bir alanı ve kurucusu olarak ekleyin; `index.ts`'ten dışa aktarın; `errors.ts` içindeki `messages`'a hata kodlarını ekleyin.
2. **Bir hata mesajı ekleyin**: kodu ve cümleyi `errors.ts` içindeki `messages`'a ekleyin.
3. **Bir Player Data veya Cache metodu ekleyin**: `data.ts` veya `cache.ts`'e `this.entry("data.newmethod", {...})` veya `auth.call` çağıran bir metot ekleyin ve beklenen not-found kodlarını diğerlerinin yaptığı gibi null'a eşleyin.
4. **Link'lerde yeni bir şifreyi destekleyin**: `link.ts` içindeki `ciphers`'a Node şifre adı ve anahtar boyutuyla bir kayıt ekleyin; `linkCipher` artık onu kabul eder. Sunucu tarafı da onu sunmalıdır.
5. **Bir oda olayı ekleyin**: olay adını `Room.event` içinde (`sync.*` için `syncEvent`) işleyin, anahtarı `Events`'e ve `Room` içindeki `listeners` nesnesine ekleyin ve yeni tipleri `index.ts`'ten dışa aktarın.
