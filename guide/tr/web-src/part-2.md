# web-src — bölüm 2: transport, websocket, webtransport, wire

## Bu bölüm ne

Bu bölüm, Ansekai web SDK'sının (`SDKs/web` içindeki TypeScript paketi, repo Ansekai-Web) "yollar" katmanıdır. Ansekai oyun backend'idir. Bir oyun onunla *modüller* (backend'in küçük, adlandırılmış özellikleri: `auth`, `data`, `realtime`, `plugins`, `storage`, `cache`, ...) üzerinden konuşur. `auth.login` gibi aynı çağrı farklı *yollardan* (protokoller) gidebilir: düz HTTP, bir WebSocket ya da WebTransport (tarayıcıdaki QUIC). TCP ve UDP de isim olarak vardır, ama tarayıcı bunları açamaz; bu yüzden tarayıcı onların yerine WebSocket veya WebTransport kullanır.

Buradaki beş dosya şunlardır:

- `transport.ts`: ortak tipler (`Call`, `Answer`, `Transport`), HTTP yolu ve `Connection` sınıfı. `Connection`, her modül için hangi yolun kullanıldığına karar verir ve sunucu isteyince bir modülü başka bir yola taşır.
- `network.ts`: birinin ne kadar önce duyulduğu ve cihazın ağının ne zaman değiştiği.
- `websocket.ts`: modül çağrıları için WebSocket yolu ve tek bir dosyayı taşımak için kullanılan ayrı bir WebSocket.
- `webtransport.ts`: WebTransport yolu. İki işi vardır: odalar için düşük seviyeli bir boru (bir *oda*, sunucudaki canlı bir çok oyunculu alandır) ve WebSocket yolu gibi çalışan bir modül yolu; ayrıca dosya taşımaları kendi akışlarında (stream) yapılır.
- `wire.ts`: odaların konuştuğu ikili (binary) format (`WireWriter`, `WireReader`, `Vector3`, paket tipi numaraları). Sunucunun kullandığı formatın aynısıdır.

Göreceğiniz iki proje kelimesi var. *Lane* (şerit), `Connection` içinde bir modülün "yol yuvasıdır" (her modülün kendi şeridi vardır, bir plugin de kendine ek bir şerit adı verebilir). *Transport*, bir `Call` gönderip bir `Answer` döndürebilen nesnedir. Tsunagi sunucunun io_uring ağ motorudur, Kura dosya depolamanın arkasındaki nesne deposudur; SDK bunları yalnızca sunucunun cevapları olarak görür.

## Baştan sona nasıl çalışır

```
game code (client.ts modules: auth, data, realtime, files ...)
        |
        v
Connection.send(call)                       transport.ts
        |  picks lane = call.lane or module name
        |  waits for a running move (lane.moving)
        v
lane.active.send(call)  ----- one of -----+
   httpTransport  (starts here, always)   |
   SocketTransport   (websocket.ts)       |
   ModuleTransport   (webtransport.ts)    |
        |
        v
Answer { body, protocol?, browser?, lane?, files? }
        |
        v
Connection.follow(...)  -> if the server wants another road,
                           open it in the background (openFirst)
                           and replace lane.active when it is ready
```

Adım adım:

1. Her şerit HTTP üzerinde başlar (`lane()` onu `wanted: "http"` ile oluşturur).
2. Bir çağrı çıkar. Sunucunun cevabı ipuçları taşıyabilir: `protocol` (bu modülün istediği yol), `browser` (istek TCP veya UDP olduğunda tarayıcının kullanabileceği canlı yollar), `lane` (kendine ait bir yol adı) ve `files` (dosya baytlarının gideceği yer).
3. `Connection.send` bu ipuçlarını `follow`'a verir. İstek, aktif yoldan farklıysa `follow`, bu istemcinin ulaşabildiği yolların listesini (`roads`) hesaplar ve sırayla dener (`openFirst`). Yol açılırken `lane.moving` bir promise tutar, o şeride gelen sonraki çağrılar onu 250 ms bekler ve sonra var olan yolu alır. Başarısız olan bir dakika dinlenir.
4. Yeni transport hazır olunca `replace` onu yerine koyar, eskisini kapatır (paylaşılan HTTP transport'u değilse) ve canlı olayları bağlar (`listen`).
5. Başarısız bir taşıma hiçbir şeyi değiştirmez: eski yol çalışmaya devam eder.
6. Sunucu bir çağrıyı `wrong_connection` koduyla reddederse, çağrı taşıma bittikten sonra bir kez daha gönderilir.

Odalar ve WebTransport: `rooms.ts`, bir `WebTransportPipe` almak için `openWebTransport` çağırır. `WireWriter` ile oluşturulan paketleri yazar, `WireReader` ile paketleri okur. Mutlaka ulaşması gereken paketler tek bir çift yönlü (bidirectional) akışta gider (her birinin önünde bir QUIC varint uzunluğu bulunur); küçük, kayba dayanıklı olanlar datagram olarak gider.

Dosyalar: `files.ts`, `Connection.transportOf("storage")` ve `fileRoadOf("storage")` çağırır, sonra transport üzerindeki `file()`'ı, `websocket.ts` içindeki `moveFile`'ı ya da `webtransport.ts` içindeki `openModules`'ı çağırır.

## Dosyalar

### `Ansekai/SDKs/web/src/transport.ts` — ortak tipler, HTTP yolu ve modül başına `Connection`

Bu, katmanın merkezidir. `errors.ts` içinden `AnsekaiError`'ı (SDK'nın hata sınıfı), `http.ts` içinden `browserModes`, `request` ve `HttpOptions`'ı içe aktarır.

#### `type Protocol`
`"http" | "websocket" | "webtransport" | "tcp" | "udp"` değerlerinden biri. Yol adları. Her yerde kullanılır (client, files, rooms).

#### `type LiveProtocol`
`"http"` olmayan `Protocol`: açık kalan ve sunucudaki değişiklikleri duyabilen yollar.

#### `type Call`
Bir modülün istediği şey. Alanlar: `method` (`auth.login` gibi), `params` (bir nesne, isteğe bağlı), `token` (oyuncu token'ı, isteğe bağlı), `lane` (kendine ait bir yol adı, örneğin kendi ayarları olan bir plugin için), `onLane` (sunucunun bu çağrı için hangi şeridi adlandırdığını duyan bir callback, ya da `null`). Her yol aynı `Call`'ı taşır.

#### `type Answer`
Bir yolun geri verdiği şey. `body` (veri) ve isteğe bağlı ipuçları: `protocol` (bu yol yanlış olduğunda ayarlanır), `browser` (modül TCP veya UDP istediğinde tarayıcının deneyeceği canlı yolların sırası), `lane`, `files` (bir `FileRoad`).

#### `type FileRoad`
`"http" | "websocket" | "webtransport"`: dosya baytlarının gittiği yer. Sunucu bunu storage modülünün bağlantısından seçer; panel başka bir tane belirtebilir.

#### `fileRoad(value)` (özel fonksiyon)
Bilinmeyen bir değeri (JSON'dan ya da bir header'dan) kontrol eder; üç dosya yolundan biriyse döndürür, değilse `undefined` döndürür. `toAnswer`, `httpTransport.send` ve `Connection.setFileRoad` tarafından çağrılır. Sunucudan gelen çöp veriye karşı korur.

#### `type LiveEvents`
Açık bir bağlantının sahibine söyledikleri: `push(text)` (bir JSON metin olayı), `pushBytes?(bytes)` (ikili bir oda paketi), `lost(silent?)` (bağlantı öldü; `silent`, az önce çalışan bir bağlantıda bir çağrı bütün süresini bekleyip hiçbir şey duymadıysa). Bu bölümde WebSocket ve WebTransport transport'ları yalnızca `push` ve `lost` kullanır. `pushBytes`, TCP/UDP bağlantısı (başka dosyalar) için tanımlanmıştır; burada kullanılmaz.

#### `type FileHead`
Bir dosya taşımanın ilk mesajı. Ya bir `upload` (`key`, isteğe bağlı `token`, `size` ve isteğe bağlı `name`, `access`, `folder`, `id`, `contentType` ile) ya da bir `download` (`key`, `token`, `id` ve bir aralık için isteğe bağlı `offset` ve `length`).

#### `type FileReply`
Sunucunun bir dosya hakkında söyledikleri: `status`, `headers`, `body` ve `bytes` (indirilen baytlar, yükleme için boş).

#### `type FileMove`
Bir dosya taşımanın seçenekleri: `signal` (iptal için bir `AbortSignal`) ve `onProgress(done, total)`.

#### `type Transport`
Bir yolun sözleşmesi. `protocol` (salt okunur), `Answer` promise'i döndüren `send(call)`, `close()`. İsteğe bağlı kısımlar: `file()` (yalnızca WebSocket ve WebTransport: her dosya kendi yolunda), `listen(events)` (yalnızca değişiklikleri duyabilen bağlantı), `sendBytes(data)` (yalnızca TCP ve UDP, ikili formatlı odalar için).
`retire()`, üzerindeki çağrılar cevaplarını alınca kapatır; `stale()` sunucunun onu unutmuş olabileceğini söyler.

#### `toAnswer(text)`
Canlı bir bağlantının aldığı JSON metnini bir `Answer`'a çevirir. Metinde `status`, `body` ve isteğe bağlı `protocol`, `browser`, `lane`, `files` bulunur. `status >= 400` ise `body.error`'dan (varsayılan `"server_error"`), status'tan ve `body.retryAfter`'dan (varsayılan 0) oluşturulmuş bir `AnsekaiError` fırlatır ve `protocol`, `browser` ile `lane`'i hataya kopyalar; böylece `Connection` ipucunu yine de izleyebilir. Aksi halde yalnızca var olan ipuçlarıyla cevabı döndürür. Çağıranlar: `SocketTransport.take`, `ModuleTransport.take` ve `link.ts`. Metin geçerli JSON değilse fırlatır.

#### `class PendingCalls`
JSON mesajları taşıyan bir bağlantıda cevaplarını bekleyen çağrılar, WebSocket ve WebTransport kullanır.
- `send(call, write)`: çağrıya bir id verir, yazar ve bekler, varsa `call.waitMs` kadar. Zaman aşımı `unanswered("timeout")` ile reddeder; çağrı gittiğinden beri hiçbir şey duyulmadıysa `silent(lately)` çalışır: bağlantı tek söz etmeden gitmiştir. Çağrıdan önce 40 sn'den uzun süre sessizse `lately` false'tur: cihazın uykusundan sonra olduğu gibi unutulmuştur ve yenisi hemen çalışır.
- `take(text)`: bir cevap çağrısına gider, bir değişiklik olduğu gibi döner.
- `fail(unsent = 0)`: bağlantı bitti. `unsent` kadar baytı hiç çıkmadı, onların arasındaki çağrı `network_error`, giden bir yazma `connection_lost` verir.
- `ask(waitMs, write)`: `[]` gönderir. Bu bir çağrı değildir, her sunucu bunu bir modüle bakmadan önce söyler ve hiçbir sınıra saymaz; cevabı bir çağrının adını vermez, 0 id'si altında alınır. Her cevap yeter.
- `heard()`, `quietMs()`: sunucu duyuldu, bunun ne kadar önce olduğu. Dosyaların baytları da sayılır. `moving` şu an kaç dosyanın taşındığıdır.
- `file()`: bağlantıda bir dosya da taşınıyor, sonucu bittiğini söyler.

#### `answered(transport, began, timeoutMs)`, `firstWait(began, timeoutMs)`
Yeni açılan bir bağlantıdaki ilk soru, her açıcı onunla biter (`Transport.ask`). Cevap gelmezse bağlantı kapatılır ve `no_answer` fırlatılır: paketlerini yutan bir ağ ya da WebSocket'i açıp hiçbir şey iletmeyen bir proxy ilk yazmayı da yutardı ve çalışıp çalışmadığını kimse söyleyemezdi. Bekleme, açılışın sürdüğünün 3 katıdır, en az 2 en çok 5 saniye.

#### `class Rests`
Yakın zamanda başarısız olan bağlantılar ve her birinin ne zamana kadar dinlendiği, protokolüne göre: bir dakika; `silent(road, worked)` ile, açıldıktan kısa süre sonra sessiz kalan biri her seferinde iki kat uzun, en çok 15 dakika, ve beş dakika çalışmış birinden sonra yine bir dakika. Bir bağlantıda kaç çağrı beklerse beklesin `Connection` sessizliğini bir kez sayar. `Connection.blocked` ağın yuttuklarını tutar, bütün modüller için, başka bir sunucudaki oda için host'uyla; `Lane.rests` bir modülün çağrısının altında sessiz kalanları ya da sunucunun ona vermediklerini.

#### `watchFile(state, stillMs, stop)`, `stillMs(bytes)`
Bağlantısı tek söz etmeden gitmiş bir dosyayı bitirir. `state` ne kadar ilerlediğidir, her değişiklik sayılır. İki dakika, bir telefon bir süre ağını kaybedebilir ve bağlantısı buna dayanır, ve yoldaki baytların saniyede 2 KB ile gereken süresi kadar durabilir: son bayt verildikten sonra yavaş bir sistemde 1 MB'a kadar bekleyebilir ve bir WebSocket mesajı ancak bütün olunca görülür. Uyuyan ya da arka planda kalan bir sayfa geç bakar, bu süreyi baştan başlatır.

#### `class Replies`
Bir odaya giden ve cevabını bekleyen çağrılar, WebSocket ve WebTransport üzerindeki bütün hatları kullanır. Her birinin bir id'si vardır ve süresi dolunca `timeout` ile biter.
- `whenDone(left)`: hiçbir çağrı beklemediğinde ve hiçbir dosya taşınmadığında `left`'i çalıştırır.

#### `type Route` ve `routes` tablosu (sabitler)
Bir metot adını bir HTTP yoluna ve fiile eşler. `auth.me` (`GET`) dışında hepsi `POST`'tur. Metotlar:
- auth: `register`, `login`, `guest`, `google`, `upgrade`, `forgot`, `reset`, `verify`, `email`, `confirm`, `logout`, `me` (`/api/players/...` altında)
- data: `get`, `list`, `set`, `delete`, `increment` (`/api/data/...`)
- realtime: `get`, `list`, `set`, `delete`, `sync` (`/api/realtime/...`)
- plugins: `call` (`/api/plugins/call`)
- storage: `info`, `list`, `url`, `update`, `delete` (`/api/storage/...`). Not: burada yükleme veya indirme yok, dosyalar `files.ts` üzerinden gider.
- cache: `get`, `set`, `delete`, `increment` (`/api/cache/...`)

Bu tabloda olmayan bir metot HTTP üzerinde `unknown_method` ile başarısız olur.

#### `httpTransport(options)`
HTTP `Transport`'unu oluşturur (`protocol: "http"`, `close` hiçbir şey yapmaz). Onun `send`'i rotayı arar (yoksa `AnsekaiError("unknown_method")` fırlatır), token ve params ile (yoksa `{}`; `GET` için gövde yok) `http.ts` içindeki `request`'i çağırır ve yanıt header'larından ipuçlarını yakalayan üç callback verir: protokol ve tarayıcı modları, şerit ve dosyalar. `{ body, ...hints }` döndürür. `request` bir `AnsekaiError` fırlatırsa, o ana kadar görülen ipuçları yeniden fırlatılmadan önce hataya kopyalanır; böylece reddedilen bir çağrı yine de modülü taşıyabilir. `client.ts` tarafından bir kez çağrılır (`new Connection(httpTransport(http), ...)`).

#### `type Opener`
`(protocol, module) => Promise<Transport>`. İstemcinin verdiği, canlı bir yol açan fonksiyon. `client.ts` içinde `websocket`'i `openSocket`'e, `webtransport`'u `openModules`'a ve `tcp`/`udp`'yi `link.js` içindeki `openLink`'e (yalnızca Node, gerektiğinde yüklenir) eşler.

#### `type LiveListener`
Canlı değişiklik isteyen bir modülün (realtime) duymak istedikleri: `push(text)`, `lost()` (bağlantı gitti, çağrılar tekrar HTTP üzerinde), `moved()` (başka bir bağlantı devraldı, yani sunucu onun üzerindeki dinlemeleri bilmiyor ve modül yeniden dinlemelidir).

#### `type Lane` (özel)
Bir şeridin durumu: `active` (kullanımdaki transport), `wanted` (sunucunun istediği protokol), `browser` (sunucunun, TCP veya UDP için tarayıcının kullanabileceğini söyledikleri), `moving` (taşıma sürerken bir promise, yoksa null), `movingSince`, `rests` (bir çağrısının altında sessiz kalanlar ya da alamadıkları), `listener`.
`opening`, canlı bir modülün istediği, yoldaki bağlantıdır.

#### `class Connection`
İstemci başına bir tane. `http` (paylaşılan HTTP transport'u), `open` (opener), `reachable` (bu istemcinin ulaşabildiği canlı yollar; tarayıcı yalnızca gerçekten açabildiklerini verir), `lanes` haritası ve `fileRoads` haritası (modül adından `FileRoad`'a) tutar.

- `constructor(http, open, reachable)`: bunları saklar. `client.ts` içinde kurulur; `client.ts` içindeki `reachable`, global `WebSocket` varsa `websocket`'i içerir, `webTransportAvailable()` ise `webtransport`'u ekler, `tcp` ve `udp`'yi yalnızca Node'da çalışırken ekler.
- `protocolOf(module)`: modülün çağrılarının şu an kullandığı protokol.
- `preferredProtocolOf(module)`: sunucunun istediği protokol (`wanted`), bu istemci oraya taşınamasa bile.
- `send(call, again = false)`: ana giriş. Modül adı, `method`'un ilk noktadan önceki kısmıdır; şerit anahtarı `call.lane ?? module`'dür. `lane.moving`'i `soon` ile, taşıma başladıktan en çok 250 ms sonrasına kadar bekler. `restedMs`ten uzun süre sessiz kalan bir bağlantıdaki yazma önce bir sorunun cevabını bekler (`ask`, `askAgainMs`), cevap gelmezse şerit onu bırakır ve yazmayı HTTP alır. Sonra kullanılan yolu hatırlar, gönderir. Başarıda: `answer.files`'ı modül için saklar, `call.onLane(answer.lane ?? null)` çağırır ve sunucunun adlandırdığı şeritte (ya da modül şeridinde) istenen protokolle (`answer.protocol ?? used`) `follow` çağırır. `status !== 0` olan bir `AnsekaiError`'da (sunucu cevap verdi, yani yolu biliyor; status 0, ağın başarısız olduğu anlamına gelir) hatanın ipuçlarını da izler. Kod `wrong_connection` ise ve bu ilk denemeyse, taşımayı bekler ve yol gerçekten değiştiyse aynı çağrıyı `lane: error.lane` ile bir kez daha gönderir. Sonra asıl hatayı fırlatır. Yan etki: arka planda soket açabilir.
- `transportOf(module)`: süren bir taşımayı bekler, sonra aktif transport'u döndürür. `files.ts` tarafından kullanılır.
- `hint(module, protocol, browser?)`: başka bir yolun (HTTP üzerinden bir dosyanın baytları) modülün nerede olmak istediğini söylemesini sağlar; yalnızca `follow` çağırır.
- `fileRoadOf(module)`: bilinen dosya yolu; o modülün bir çağrısı cevap verene kadar `undefined`.
- `setFileRoad(module, road)`: bir header metninden dosya yolunu saklar; geçersiz değerleri yok sayar.
- `live(module, listener)`: bir modülü değişiklikleri duyabilen bir yola koyar (`realtime.ts` kullanır). Dinleyiciyi ayarlar, bir taşımayı bekler, aktif yolda zaten `listen` varsa hemen döner. Yoksa yol listesini kurar: istek HTTP değilse istekten, değilse ulaşılabilirse WebSocket'ten. Liste boşsa `AnsekaiError("live_connection_needed")` fırlatır. Sonra çalışan ilk yolu açar ve şeridi değiştirir. `release`'e kadar kalır.
- `release(module)`: dinleyiciyi temizler ve HTTP'ye döner. `live` için hâlâ açılmakta olan bir bağlantı gelince kapatılır.
- `drop(module)`: realtime tarafından, bir bağlantı cevap vermeyi bıraktığında kullanılır. HTTP'ye döner ve dinleyiciye `lost()` der.
- `lane(module)` (özel): şeridi al ya da oluştur (HTTP üzerinde başlar).
- `rests(module, road, host?)`: bir bağlantı bu modül için ya da bu ağda dinleniyor mu.
- `failed(module, road, error, there?, host?)`: birinin neden başarısız olduğu. `no_answer` ağdır, bir dakika boyunca hiçbir modül onu alamaz. Diğer her şey yalnızca bu modülle ilgilidir: bir sınır, bir anahtar değişimi ya da neden söylemeyen bir WebSocket'in `error` olayı. `there`, sunucunun az önce cevap verdiğini söyler; onsuz, ulaşılamayan bir sunucu bağlantıları hakkında bir şey söylemez.
- `roads(lane, protocol, needed?)` (özel): denenecek yolların sıralı listesi. İstenen protokol ulaşılabilirse ilk sıradadır; istek TCP veya UDP ise arkasından sunucudan gelen `browser` listesi, sunucu bir şey adlandırmadıysa Node'da WebSocket gelir; istek `webtransport` ise yedek olarak sona WebSocket eklenir. Tekrarlar çıkarılır ve yalnızca ulaşılabilir yollar kalır. Dinlenen dışarıda kalır, `needed` ile sona gider: başka yolu olmayan bir çağrı onu yine dener.
- `openFirst(lane, roads, module, there)` (özel): her yolu `open` ile dener; açılan ilk yol kazanır; başarısızlık bir sonrakine geçer ve `failed`'a söylenir. Sıra kullanılan yola gelirse o kalır. `close()` sonrasında açılan bir yol yeniden kapatılır. Hepsi başarısız olursa son hatayı (liste ulaşılabilir hiçbir şey içermiyorsa `network_error`) fırlatır.
- `follow(lane, module, protocol, browser?, refused?)` (özel; `refused`, modülün az önce bir çağrıyı kabul etmediği yoldur, o zaman başka biri gerekir): `wanted` ve `browser`'ı kaydeder. Zaten o protokoldeyse ya da bir taşıma sürüyorsa döner. İstek HTTP ise, yalnızca kimse dinlemiyorsa HTTP'ye döner (HTTP değişiklikleri duyamaz, bu yüzden canlı bir modül olduğu yerde kalır). Aksi halde `roads` hesaplar; hiçbiri yoksa ya da zaten en iyisindeyse döner. Yoksa taşımayı başlatır: `lane.moving`, `openFirst` promise'idir, sonra `replace`, sonra `listener.moved()`; her başarısızlık yutulur (mevcut yol çalışmaya devam eder) ve `moving` sonunda temizlenir.
- `replace(lane, transport)` (özel): `lane.active`'i değiştirir. Eski transport paylaşılan HTTP transport'u değilse, olaylarını ayırır ve kapatır. Sonra yenisine olayları bağlar: `push` dinleyiciye gider ve `lost` (yalnızca o transport hâlâ aktifse) şeridi HTTP'ye düşürür ve dinleyiciye haber verir.
- `close()`: tüm dinleyicileri kaldırır, her şeridi HTTP'ye koyar ve canlı transport'ları hemen kapatır.
- Bir `send`, `stale` olan bir transport'u asla kullanmaz, şerit önce bırakılır. `live` aynı anda tek bağlantı açar (`lane.opening`); bu arada bırakıp geri gelen modül yoldakini alır, tamamen bırakan `aborted` alır.
- `replace` eski transport'u kapatmak yerine emekliye ayırır: üzerindeki çağrılar çoktan çalışmış olabilir ve cevaplarını yine alır.

#### `pieces(body, size)`
Bir `Blob`'u her seferinde bir parça (her biri `size` bayt) okuyan asenkron bir generator; böylece büyük bir dosya hiçbir zaman bütün olarak bellekte durmaz. `Uint8Array` üretir. `moveFile` (16 KiB'lık parçalar) ve `ModuleTransport.file` (64 KiB'lık parçalar) tarafından kullanılır.

#### `fileError(reply)`
`reply.status < 400` ise `null` döndürür, değilse `body.error`'dan (varsayılan `"server_error"`), status'tan ve `retryAfter`'dan oluşturulmuş bir `AnsekaiError` döndürür. Eksik bir gövde `{}` sayılır. `files.ts` tarafından kullanılır.

### `Ansekai/SDKs/web/src/network.ts` — birinin ne kadar önce duyulduğu

#### `class Quiet`
`heard()` anı yazar, `ms()` bunun ne kadar önce olduğunu söyler, ilk seferden önce `Infinity`. Hiç atlamayan saate ve duvardakine bakar, çünkü ilki uyuyan bazı cihazlarda durur, ve uzun olan süre sayılır. Ağın değişmesi onu unutturur: `offline`, `online` ve `navigator.connection`'ın başka bir `type`'a `change`'i. O olay her yeni hız tahminini de söyler, o aynı ağdır. Node bir şey söylemez. `PendingCalls` ve `Storage` kullanır.

### `Ansekai/SDKs/web/src/websocket.ts` — WebSocket yolu ve tek dosyalık soketler

En üstteki sabitler: `filePiece` = 16 KiB (sunucu bu boyuta kadar mesaj kabul eder) ve `fileAhead` = 1 MiB (bir sonraki parça gönderilmeden önce soketde bekleyebilecek bayt sayısı).

#### `class SocketTransport` (özel, `Transport`'u uygular)
Bir modül için açık bir WebSocket. Her çağrı ve her değişiklik bir JSON metnidir. Sunucunun TLS'i onu korur. Alanlar: soket, `HttpOptions`, `calls` (bir `PendingCalls`) ve `events`.

- `constructor(socket, http)`: `message`'ı (`take` çağırır) ve `close`'u (bekleyen çağrılar başarısız olur, sonra `events.lost()`) dinler. Bir çağrının altında sessiz kalan bağlantı da kayıptır, tarayıcı bunu ancak dakikalar sonra fark edebilir.
- `listen(events)`: olay alıcısını ayarlar ya da temizler. `Connection.replace` tarafından çağrılır.
- `send(call)`: soket açık değilse `network_error` ile reddeder. Değilse `calls.send`. Zaman aşımına uğrayan bir çağrı sonradan cevaplanabilir; id gittiği için cevap yok sayılır.
- `file(head, body, move)`: bu soketi kullanmaz; `moveFile` çağırır, böylece dosya baytları diğer çağrıların önünde beklemez.
- `take(text)` (özel): `calls.take`, bir değişiklik `events`'e gider. Okunamayan bir mesaj atılır (`readMessage`).
- `retire()`: hiçbir çağrı beklemediğinde soketi kapatır.
- `close()`: bekleyen çağrıları başarısız yapar, soketi kapatır. Bir WebSocket içinde bekleyeni kapanmadan önce yine gönderir, bu yüzden aralarındaki bir yazma `unsure` olur; `bufferedAmount` neyin hiç çıkmadığını yalnızca bağlantı kendiliğinden koptuğunda söyler.

#### `openSocket(http, module)`
`<http yerine ws konmuş url>/api/socket?key=<gameKey>&module=<module>` adresine bir WebSocket açar. Tarayıcı bir WebSocket'e header ekleyemez, bu yüzden oyun anahtarı adrese konur. Sunucunun üzerinde cevap verdiği bir `SocketTransport` promise'i döndürür (`answered`). `http.timeoutMs` sonra `no_answer` ile (ve soketi kapatarak), ya da bir `error` olayında `network_error` ile reddeder. `client.ts` tarafından `websocket` yolunun opener'ı olarak çağrılır.

#### `askForFiles(http)`
Bir dosyanın bağlantısında kimse duyuluyor mu: `/api/socket/file` açar ve `[]` gönderir, sunucunun bir modüle bakmadan cevapladığı, başlık olmayan bir başlık. Her cevap yeter, yoksa `no_answer`. `files.ts` kullanır.

#### `moveFile(http, head, body, move)`
Bir dosyayı `<ws url>/api/socket/file` adresindeki kendi WebSocket'inde taşır. Protokol: açıldıktan sonra head'i JSON metin olarak gönder, sonra (yükleme için) baytları ikili mesajlar olarak gönder. Sunucu bir JSON metniyle (`status`, `headers`, `body`, `length`), sonra (indirme için) baytları içeren ikili mesajlarla cevap verir. Head girdiğinde ve alınan baytlar `length`'e ulaştığında biter. Ayrıntılar:
- `binaryType` `arraybuffer`'dır.
- JSON olmayan bir head `network_error` ile başarısız olur.
- `finish(error)` bir kez çalışır: abort dinleyicisini kaldırır, soketi kapatır, sonra hatayla ya da cevap yoksa `network_error` ile reddeder; aksi halde alınan parçaları tek bir `Uint8Array`'de birleştirir ve `{...reply, bytes}` ile çözer.
- Asla sonsuza kadar beklemez: soketin açılması ve bir indirmenin ilk cevabı için `http.timeoutMs`, ondan sonraki her şey için `stillMs`. Bütünüyle gitmiş bir yükleme o zaman `unsure` biter.
- Abort: `move.signal` zaten abort edilmişse hemen `aborted` ile başarısız olur; değilse abort'u dinler.
- Yükleme döngüsü: Blob'u `pieces(body, filePiece)` ile okur; her parçadan önce `socket.bufferedAmount > fileAhead` olduğu sürece (10 ms'lik adımlarla) bekler, böylece yavaş bir ağ belleği doldurmaz; bittiyse durur; `onProgress(sent, body.size)` bildirir. Bir okuma hatası `read_failed` olur.
- İndirme: her ikili mesaj `received`'a eklenir ve `onProgress(got, length)` çağrılır.
- Her şey gelmeden bir `close` `network_error` verir; bir `error` olayı da `network_error` verir.
`SocketTransport.file` tarafından ve `files.ts` tarafından doğrudan (yedek olarak) çağrılır. Şerit ya da token mekanizmasını kullanmaz; token `head`'in içindedir.
- `broke()` bir yüklemenin iki sonunu ayırır: her bayt soketten çıktıktan sonra sunucuda dosya olabilir (`connection_lost`, `unsure`), ondan önce yoktur (`network_error`).

### `Ansekai/SDKs/web/src/webtransport.ts` — odalar, modüller ve dosyalar için WebTransport

Başlık yorumu: odalar, mutlaka ulaşması gerekenler için bir akış, durum ve ping'ler için datagramlar kullanır; akıştaki bir paket uzunluğuyla, bir QUIC varint olarak, başlar.

#### `maxDatagram` (sabit)
1000 bayt. Bundan büyük bir oda paketi datagram olarak değil akışta gider.

#### `type WebTransportInfo`
`{ port, certificateHash }`. Sunucunun WebTransport'u nerede kabul ettiği ve bir tarayıcı sabitleyebiliyorsa (pin) sertifikasının SHA-256 hash'i (hex), yoksa `null`.

#### `type WebTransportEvents`
Oda borusunun sahibine söyledikleri: `packet(bytes)` (cevap olmayan her paket) ve `lost()`.

#### `type Waiting` (özel)
Cevabını bekleyen bir oda çağrısı: `resolve(body)`, `reject(error)`.

#### `type WebTransportPipe`
`openWebTransport`'un döndürdüğü şey: `say(type, data?)` (cevaplı bir çağrı), `input(data)` (oyuncu girdisi), `raw(bytes)` (senkronize nesnelerin hareketleri, datagram olarak), `pong(time)`, `ack(seq)`, `close()`.

#### `webTransportAvailable()`
Tarayıcıda global `WebTransport` varsa true. `client.ts`, `files.ts` ve `rooms.ts` tarafından çağrılır.

#### `quicVarint(value)`
Bir uzunluğu QUIC değişken uzunluklu tamsayısı olarak kodlar: 0x40'ın altında bir bayt; 0x4000'in altında üst bitleri `01` olan iki bayt; aksi halde üst bitleri `10` olan dört bayt. 8 baytlık biçimi desteklemez, bu yüzden 2^30 ve üzeri uzunluklar geçerli değildir (belirsiz: buna karşı koruma yok).

#### `concat(first, second)`
İki bayt dizisini yeni bir tanede birleştirir.

#### `hexBytes(hex)`
Bir hex metnini baytlara çevirir (bayt başına iki karakter). Doğrulama yok: kötü hex, 0'a dönüşen `NaN` baytlar verir.

#### `connect(url, info, timeoutMs)`
Bir `WebTransport` oturumu oluşturur. `info.certificateHash` ayarlıysa, tarayıcı o sertifikaya güvensin diye `sha-256` algoritmasıyla `serverCertificateHashes` verir; yoksa varsayılan güven. `transport.ready`'yi bir zamanlayıcıyla yarıştırır. Başarısızlıkta oturumu kapatır ve süre dolunca `AnsekaiError("no_answer")`, yoksa `network_error` fırlatır. Zamanlayıcı `finally` içinde temizlenir. `openWebTransport` ve `openModules` tarafından çağrılır.

#### `readPackets(readable, take)`
Herhangi bir yerinden kesilmiş olabilecek bir bayt akışını okur ve paketlere böler. Her paket `varint length + payload`'dır. Varint'in ilk baytı boyutunu verir (`1 << (first >> 6)`: 1, 2, 4 ya da 8 bayt); uzunluk kalan baytlardan big-endian olarak okunur (üst iki bit maskelenir). Yeterli bayt olunca `take(payload)` çağrılır ve tampon ilerler. `take`, `readMessage` üzerinden çalışır; okunamayan bir paket tek başına atılır. Akış bittiğinde ya da fırlattığında (oturum bitti; catch sessizdir) ve bir uzunluk `maxMessage`'ın (16 MiB) üstündeyse döner. Çağıran, sonu `lost`'a çevirir. Uç durum: 8 baytlık biçim okunur (32 bit taşmasını önlemek için aritmetik çarpma kullanır), ama bu SDK onu hiç yazmaz. Tampon her chunk'ta `concat` ile yeniden kurulur, bu yüzden çok küçük chunk'lar halinde gelen çok büyük paketler kopyalama maliyeti getirir.

#### `openWebTransport(url, info, events, timeoutMs, callMs?)`
Bir oda için oturum açar ve bir `WebTransportPipe` döndürür. Adımlar: `connect`, bir çift yönlü akış (mutlaka ulaşması gerekenler için) ve bir datagram yazıcısı oluşturma. İçinde:
- `open` bayrağı ve `lost()`: bir kez çalışır; bekleyen tüm çağrıları `network_error` ile reddeder, temizler, oturumu kapatır ve `events.lost()` çağırır.
- `take(bytes)`: ilk bayt `packets.reply` değilse `events.packet`'e verilir. Bir cevap `WireReader` ile okunur: tip baytını atla, `varint` id, `varint` status, sonra bir `value` (gövde, null ise `{}`). Bekleyen kaydı id ile bulur ve kaldırır; status 400+ ise `AnsekaiError(body.error ?? "room_error", status)` ile reddeder, değilse gövdeyle çözer.
- Okuyucular: akış üzerinde bir döngü (`readPackets`) ve gelen datagramlar üzerinde bir döngü; ikisi de `take`'i `readMessage` üzerinden besler, yani okunamayan bir paket tek başına atılır. `transport.closed` de `lost`'u tetikler.
- `onStream(packet)`: akışa `varint length + packet` yazar; bir yazma hatası `lost` çağırır.
- `onDatagram(packet)`: kapalıysa hiçbir şey yapmaz; `maxDatagram`'dan büyükse akışı kullanır; değilse datagram olarak yazar ve hataları yok sayar (kaybolan bir datagram sorun değildir, sonraki aynı şeyi ya da daha fazlasını söyler).
Döndürülen boru: `say`, kapalıysa hemen `room_not_found` ile reddeder, değilse akışa bir `packets.call` paketi (tip baytı, varint id, metin `type`, değer `data`) gönderir ve cevabı en çok `callMs` bekler. `input` bir `packets.input` datagram'ı gönderir; `raw` verilen baytları datagram olarak gönderir; `pong` bir f64 zamanla `packets.pong` gönderir; `ack` bir varint sırayla `packets.ack` gönderir; `close` `open=false` yapar ve oturumu kapatır. Çağıran: `rooms.ts`.

#### `textEncoder`, `textDecoder`, `infos` (modül sabitleri)
Paylaşılan UTF-8 encoder/decoder ve sunucu URL'sinden onun `WebTransportInfo` promise'ine giden bir önbellek haritası olan `infos`.

#### `class ModuleTransport` (özel, `Transport`'u uygular)
WebTransport üzerinden modül yolu: WebSocket'tekiyle aynı JSON çağrıları ve değişiklikleri, tek bir akışta, her mesaj `varint length + UTF-8 JSON` olarak çerçevelenmiş. Constructor oturumu, akış yazıcısını, okunabilir akışı ve zaman aşımını alır; `readPackets`'ı başlatır (her paket metne çözülür ve `take`'e geçirilir) ve akış ya da oturum bittiğinde `lost` çağırır (`open=false` yap, hepsini başarısız yap, oturumu kapat, olayları haberdar et).
- `listen(events)`: WebSocket'tekiyle aynı.
- `send(call)`: kapalıysa `network_error` ile reddeder; değilse `SocketTransport.send` gibidir ama çerçevelenmiş metni yazar; bir yazma hatası transport'u kapatır.
- `file(head, body, move)`: bir dosyayı aynı oturumun yeni bir çift yönlü akışında taşır. Oturum kapalıysa ya da 40 saniyeden uzun süre sessiz kalmışsa ve bir soruya cevap vermiyorsa `network_error` ile reddeder. Başka bir dosya taşınırken kimse sormaz: cevap onun baytlarının arkasında beklerdi ve onlar oturumun orada olduğunu gösterir. Cevap vermeyen bir oturum, üzerindeki çağrılar ve dosyalar bitince bırakılır. Duran bir dosyayı `watchFile` bitirir. Bir sıfır baytı yazar, sonra çerçevelenmiş head'i (`varint length + JSON`), sonra gövde parçalarını (her biri 64 KiB, her birinden sonra `onProgress`), sonra yazma tarafını kapatır. Cevabı okuma: önce çerçevelenmiş bir JSON head (`status`, `headers`, `body`, `length`), sonra akış bitene kadar indirmenin baytları; head ile aynı chunk'ta gelen baytlar saklanır. Abort: dinleyici yazıcıyı ve okuyucuyu iptal eder; ardından bir `aborted` hatası fırlatılır. Head hiç gelmediyse, uzunluğu `maxMessage`'ın üstündeyse ya da `length`'ten az bayt geldiyse `network_error` fırlatır. QUIC akış denetimi hızı korur, bu yüzden WebSocket'teki gibi bir tampon beklemesi yoktur. Abort dinleyicisi `finally` içinde kaldırılır. `AnsekaiError` olmayan her hata `network_error` olur.
- `take(text)` (özel): `SocketTransport.take` ile aynı.
- `failAll()` (özel): aynı.
- `close()`: `open=false`, hepsini başarısız yap, oturumu kapat.
- Çağrılar WebSocket'teki gibi bir `PendingCalls` içinde bekler. Oturumu ne bitirirse bitirsin, başarısız bir yazma da, sahibine `lost` der. `retire()` çağrıları ve dosyaları bekler, son baytı gitmiş bir yükleme `unsure` biter.

#### `infoOf(http)` (özel)
Sunucuya URL başına bir kez WebTransport'un nerede olduğunu sorar: `GET /api/link/webtransport`, `.webtransport`'u alır ve her başarısızlığı `null`'a çevirir. Promise `infos` içinde önbelleğe alınır (yani başarısız bir cevap da sayfa yeniden yüklenene kadar önbellekte kalır).

#### `openModules(http, module)`
WebTransport üzerinden modül yolunu açar. Bilgiyi alır (`null` ise `network_error` fırlatır), `https://<hostname>:<port>/api/webtransport?key=<gameKey>&module=<module>` URL'sini kurar (anahtar WebSocket'te olduğu gibi adrese konur), bağlanır, bir çift yönlü akış açar ve bir `ModuleTransport` döndürür. `client.ts` tarafından `webtransport` yolunun opener'ı olarak ve `files.ts` tarafından kendi storage oturumu için çağrılır.

### `Ansekai/SDKs/web/src/wire.ts` — odaların ikili formatı

Sunucununkiyle aynı format: bir etiket (tag) baytı, sonra değer. Tam sayılar varint'tir, metin ve listeler uzunluklarıyla başlar ve bir vektör üç adet 32 bitlik float'tır. Tüm float'lar little-endian'dır.

#### `tags` (özel sabit)
`nil 0, false 1, true 2, int 3, float 4, text 5, list 6, map 7, vector 8`.

#### `maxDepth` (özel sabit)
Hem yazarken hem okurken en fazla 32 iç içelik seviyesi.

#### `encoder`, `decoder` (özel sabitler)
Paylaşılan UTF-8 metin encoder'ı ve decoder'ı.

#### `packets` (dışa aktarılan, internal olarak işaretli)
Bir oda paketinin ilk baytı: istemciden sunucuya `call 0x81`, `input 0x82`, `ack 0x83`, `pong 0x84`, `move 0x85` (bu oyuncuya ait senkronize bir nesnenin nerede olduğu, her karede); sunucudan istemciye `reply 0x91`, `event 0x92`, `state 0x93`, `ping 0x94`, `sync 0x95` (diğerlerinin senkronize nesnelerinin bir anlık görüntüsü, snapshot). Bu bölümde yalnızca `call`, `input`, `pong`, `ack` ve `reply` kullanılır; geri kalanlar `rooms.ts` tarafından kullanılır.

#### `class Vector3`
Düz bir `x, y, z` nesnesi (public alanlar). Oyunlara dışa aktarılır (`index.ts`). Bir odanın vektörüdür: on iki baytta taşınır ve Luau'da (sunucunun betik dili, bkz. Kumi) bir `vector`'dür.

#### `class WireWriter` (internal)
Büyüyen bir tamponda paket oluşturur (64 bayttan başlar). Metotlar zincirlenebilir (her biri `this` döndürür).
- `room(bytes)` (özel): yeni baytlar sığana kadar tamponu ikiye katlar, yazılanı kopyalar.
- `byte(value)`: bir bayt.
- `varint(value)`: bayt başına 7 bit, önce düşük kısım, yüksek bit "devamı var" demektir. Bit kaydırma yerine `%` ve `Math.floor` kullanır, böylece 2^31'in üzerinde de çalışır (güvenli tamsayılara kadar). Negatif ya da kesirli sayılar burada geçerli değildir (çıktı yanlış olur); `value`, çağırmadan önce işareti zig-zag ile halleder.
- `f32(value)`, `f64(value)`: little-endian float'lar.
- `text(value)`: önce bir varint uzunluk, sonra UTF-8 baytları.
- `value(value, depth = 0)`: JSON'un tuttuğu her şeyi ve `Vector3`'ü yazar. `null` ve `undefined` nil olur. Boolean'lar false/true olur. Güvenli bir tamsayı olan (ve negatif sıfır olmayan) bir sayı, zig-zag kodlamayla `int` olur (`n >= 0` için `2n`; negatif için `-2n - 1`); diğer her sayı bir `float`'tır (f64). String'ler `text`'tir. `Vector3`, üç f32 ile `vector`'dür (yani hassasiyet 32 bite düşer). Diziler önce sayı sonra öğelerle `list` olur. Geri kalan her şey `map` sayılır: yalnızca değeri `undefined` olmayan anahtarlar, her anahtar metin olarak sonra değeri. Derinlik 32'yi aşarsa `Error("a value goes 32 levels deep at most")` fırlatır. Uç durum: bir `Date`, bir `Map` ya da bir sınıf örneği map dalından geçer ve boş ya da şaşırtıcı bir map verebilir. Bir `bigint` ya da fonksiyon da map dalına düşer (belirsiz: özel olarak ele alınmıyor).
- `bytes()`: şimdiye kadar yazılanın bir kopyası.

Çağıranlar: `webtransport.ts` (`say`, `input`, `pong`, `ack`) ve `rooms.ts`.

#### `class WireReader` (internal)
Bir `Uint8Array`'den paket okur (aynı bellek üzerinde bir `DataView` tutar, `byteOffset`'e saygı gösterir). Public `offset`.
- `done` (getter): paketin tamamı okunduğunda true.
- `need(bytes)` (özel): daha az bayt kalmışsa ya da boyut güvenli bir tam sayı değilse `Error("a packet of the room is broken")` fırlatır. Her okuma ondan geçer.
- `byte()`, `varint()` (çarpmayla biriktirir; en fazla 10 bayt, daha uzunu fırlatır), `f32()`, `f64()`, `text()` (varint uzunluk, sonra UTF-8 çözme).
- `value(depth = 0)`: bir etiket ve değeri okur: nil `null` verir; false/true; int zig-zag'ı çözer (`raw` çiftse `raw/2`, tekse `-(raw+1)/2` verir); float; text; vector yeni bir `Vector3` verir; list ve map önce sayıyı sonra öğeleri okur (bir map anahtarı metindir; sonraki yinelenen anahtarlar üzerine yazar). Bilinmeyen etiket ya da 32'nin üzerinde derinlik "a packet of the room is broken" fırlatır. Uç durum: kötü bir paketteki çok büyük bir `count`, `need` başarısız olana kadar döner; bu güvenlidir ama iş yaratabilir.

Çağıranlar: `webtransport.ts` (bir oda çağrısının cevabı) ve `rooms.ts`.

## Ayarlar, sabitler ve sınırlar

| Ad | Değer | Anlam |
| --- | --- | --- |
| `filePiece` (websocket.ts) | 16 * 1024 | Sunucunun dosya soketinde kabul ettiği en büyük mesaj |
| `fileAhead` (websocket.ts) | 1024 * 1024 | Bir sonraki parça gönderilmeden önce soketde bekleyebilecek bayt (her 10 ms'de bir kontrol edilir) |
| `maxDatagram` (webtransport.ts) | 1000 | Bundan büyük oda paketleri datagram olarak değil akışta gider |
| WebTransport'ta dosya parçası | 64 * 1024 | `ModuleTransport.file` içinde Blob'dan okunan parçaların boyutu |
| `maxMessage` (transport.ts) | 16 * 1024 * 1024 | TCP ya da WebTransport'ta sunucunun en uzun mesajı, daha büyük bir uzunluk bağlantıyı bitirir |
| `maxVarint` (wire.ts) | 10 | Okunan en uzun sayının baytları, 64 bit |
| `maxDepth` (wire.ts) | 32 | Yazılan ya da okunan değerlerin en derin iç içeliği |
| `http.timeoutMs` | `HttpOptions`'tan (client.ts içinde ayarlanır) | Soket açma, bir çağrı cevabını bekleme ve WebTransport `ready` yarışı için zaman aşımı |
| WebSocket yolu | `/api/socket?key=&module=` | Modül çağrıları ve değişiklikler |
| WebSocket dosya yolu | `/api/socket/file` | Soket başına bir dosya |
| WebTransport yolu | `/api/webtransport?key=&module=`, `/api/link/webtransport`'tan gelen portta | QUIC üzerinden modül yolu |
| Bilgi yolu | `GET /api/link/webtransport` | `{ port, certificateHash }` ya da null verir |
| `routes` | 27 giriş | Metot adı başına HTTP yolları |
| Üretilen hata kodları | `unknown_method`, `network_error`, `timeout`, `aborted`, `read_failed`, `live_connection_needed`, `room_not_found`, `room_error`, `server_error` | Bu bölümde üretilen kodlar; `wrong_connection` sunucudan gelir |

## Isıran şeyler

- Bir şeridin taşınması asenkrondur. `lane.moving` ayarlıyken `send` kısa bir süre bekler ve `follow` yeni bir şey yapmaz. Önce `soon` çağırmadan `lane.active` üzerinden gönderen kod eklemeyin.
- `follow` başarısız taşımaları bilerek yutar. Bir WebSocket açılamazsa modül sessizce eski yolunda kalır. Aradaki farkı görmek için `protocolOf` ile `preferredProtocolOf`'a bakın.
- Canlı bir modül (dinleyicisi olan) sunucu HTTP dediği için asla HTTP'ye dönmez; bunu yalnızca `release` ya da `drop` yapar.
- `replace` eski canlı transport'u emekliye ayırır ama paylaşılan HTTP transport'una asla dokunmaz. Bu kontrolü koruyun, yoksa kapatmak her şeridi bozar.
- Bir taşımadan sonra sunucu, yeni bağlantıdaki dinlemeleri bilmez. `moved()` callback'i modülün yeniden dinlemesini sağlamalıdır.
- `status === 0` olan hatalar SDK'nın ürettiği ağ hatalarıdır ve ipuçları izlenmez. Gerçek bir status'lu hatalar sunucudan gelir ve izlenir.
- `wrong_connection` yeniden denemesi döngüleri önlemek için yalnızca bir kez olur (`again`).
- `SocketTransport` üzerindeki `file()` her dosya için yeni bir soket açar; `ModuleTransport.file` yeni bir akış açar. İkisi de baytlar için şeridin kendi bağlantısını kullanmaz.
- `infos`, başarısız bir bilgi aramasını sayfanın ömrü boyunca `null` olarak önbelleğe alır.
- `quicVarint` 8 baytlık biçimi yazmaz, oysa `readPackets` onu okuyabilir. 1 GiB ya da daha büyük bir mesaj yanlış yazılır.
- Oda paketi tip numaraları ve etiket numaraları sunucuyla birebir eşleşmelidir. `packets` ya da `tags`'i asla yeniden numaralandırmayın.
- `WireWriter.varint` negatif olmayan bir tam sayı ister; `value` içindeki zig-zag adımı işaretleri halleder.
- Vektörler hassasiyet kaybeder (32 bitlik float'lar), düz sayılar 64 bitlik float'ı korur.
- `roads` içindeki sırayı koruyun: tercih edilen yol önce, WebSocket WebTransport'un yedeği olarak en sonda.

## Nasıl değiştirilir

1. Yeni bir HTTP metodu ekleyin (örneğin `cache.exists`): `transport.ts` içindeki `routes` tablosuna yol ve fiille bir satır ekleyin. WebSocket ve WebTransport yolları değişiklik gerektirmez, çünkü metot adını olduğu gibi gönderirler. Sonra modül çağrısını ilgili modül dosyasına ekleyin (örneğin `cache.ts`).
2. Yeni bir canlı yol ekleyin: adını `transport.ts` içindeki `Protocol`'e ekleyin, `SocketTransport` gibi `Transport`'u (`listen` ile) uygulayan bir sınıf yazın, bir opener fonksiyonu yapın, onu `client.ts` içindeki opener'a bağlayın ve `reachable`'a ekleyin. Bir yedek sıra gerekiyorsa `Connection.roads`'u güncelleyin.
3. Yeni bir oda paketi tipi ekleyin: numarasını `wire.ts` içindeki `packets`'e ekleyin (sunucuyla aynı numara), `WebTransportPipe`'a bir metot ve `openWebTransport` içinde uygulamasını ekleyin (kayba dayanıklı paketler için `onDatagram`, mutlaka ulaşması gerekenler için `onStream` kullanın) ve gelen tarafı `rooms.ts` içinde ele alın.
4. Wire formatına yeni bir değer tipi ekleyin: `tags` içine bir etiket ekleyin, `WireWriter.value` içinde yazın, `WireReader.value`'nun `switch`'inde okuyun ve aynısını önce sunucuda yapın.
5. Dosya parçalamasını değiştirin: `websocket.ts` içindeki `filePiece` ve `fileAhead`'i düzenleyin (sunucunun mesaj sınırı 16 KiB'dır, bu yüzden sunucuyu değiştirmeden `filePiece`'i artırmayın) ya da `ModuleTransport.file` içindeki `64 * 1024`'ü.
