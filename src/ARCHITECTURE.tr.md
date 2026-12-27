# ARCHITECTURE: `@ansekai/web` kaynağı (`SDKs/web/src`)

Bu, modülün resmidir. Fonksiyon fonksiyon ayrıntı [bölüm 1](../guide/tr/web-src/part-1.md) ve [bölüm 2](../guide/tr/web-src/part-2.md) içinde; dizin [README](../guide/tr/web-src/README.md). İngilizce: [ARCHITECTURE.md](./ARCHITECTURE.md).

Kelimeler: **Ansekai** oyun backend'idir. **Tsunagi** onun io_uring ağ motoru, **Kura** nesne deposudur (SDK ikisini de görmez, yalnızca sunucu cevaplarını görür). **Module** bir özellik alanıdır (`auth`, `data`, `cache`, `storage`, `realtime`, `plugins`, `rooms`). **Road (yol)** bir protokoldür (HTTP, WebSocket, WebTransport, TCP, UDP). **Lane (şerit)** bir modülün yol yuvasıdır. **Home** bir oyunun yaşadığı sunucudur. **Link**, Self protocol (mühürlü paketler) kullanan, yalnızca Node'da çalışan TCP/UDP yoludur.

## 1. Parçalar ve nasıl konuşurlar

```
                     client.ts  (class Ansekai, createClient)
                         | kurar ve bağlar
   +------+------+-------+--------+---------+---------+---------+
   |      |      |       |        |         |         |         |
 auth   data   cache  content  plugins   realtime   files     rooms
   |      |      |                |         |      (Storage)     |
   +------+------+----- Auth.call (token) --+          |         |
                         |                              |         |
                         v                              |         |
                  transport.ts  Connection  <-----------+         |
                    şeritler: http | websocket.ts | webtransport.ts|
                           | link.ts (Node) / link-browser.ts      |
                         |                                        |
                         v                                        v
                      http.ts  request() / locate()  <------ Rooms.call, join
                         |
                         v
                  Ansekai sunucusu (main / node)

   rooms.ts ayrıca kullanır: wire.ts (ikili), webtransport.ts (boru), link.ts, timeline.ts
   hepsi kullanır: errors.ts (AnsekaiError); auth ve http: storage.ts
```

Roller:

- `client.ts`: `HttpOptions`, `Connection` ve tüm modülleri kurar; `reachable` yolları belirler (global `WebSocket` varsa WebSocket, WebTransport kullanılabilirse o, TCP ve UDP yalnızca Node'da); `close()` hepsini kapatır.
- `auth.ts`: oturum ve `Auth.call` kapısı. Diğer modüller doğrudan `Connection`'a değil buna dayanır (`Realtime` ve `Storage` hariç: onlar canlı yol ve dosya yolu için `Connection` kullanır).
- `transport.ts`: `Call`, `Answer`, `Transport`, `routes` tablosu, `httpTransport`, `Connection`.
- `http.ts`: her HTTP çağrısı için tek fonksiyon `request`; home için `locate`.
- `websocket.ts`, `webtransport.ts`, `link.ts`: canlı yollar; her biri `Transport` uygular.
- `network.ts`: `Quiet`, birinin ne kadar önce duyulduğu; ağın değişmesi onu unutturur.
- `rooms.ts`: `Rooms` (HTTP çağrıları ve katılma) ve `Room` (canlı nesne).
- `wire.ts`: ikili format; `timeline.ts`: ara değer hesabı; `storage.ts`: oturumun saklandığı yer; `errors.ts`: tek hata sınıfı; `index.ts`: herkese açık yüzey.

## 2. Ana veri akışları

### 2.1 Normal bir çağrı (`client.data.get`)

```
Data.get -> Auth.call("data.get", params)
   token yok ve oyuncu gerekli?  -> not_signed_in fırlat
   Connection.send({method, params, token})
      lane = call.lane ?? "data"; lane.moving'i en çok 250 ms bekle
      lane.active.send(call)               (başta HTTP)
         httpTransport -> request():
            locate() bekle                 (bir kez: origin'e GET /api/network/home, cevap yoksa kayıtlı home)
            fetch POST, yol routes'tan     (X-Ansekai-Key, Authorization başlıkları)
            421         -> moveHome (yalnızca origin'in ya da home'un), bir kez yeniden dene
            503 busy    -> retryAfter * rastgele(0.5..1.5) bekle, en çok 3 kez
            cevap yok   -> yalnızca hiçbir şey değiştirmiyorsa ya da hiç gitmediyse yeni home'da yeniden, yoksa unsure ile AnsekaiError
            hata        -> AnsekaiError(code, status, retryAfter)
         <- Answer { body, protocol?, browser?, lane?, files? }
      follow(lane, ...)  -> arka planda daha iyi bir yol açabilir
   <- body   (not_signed_in / token_expired -> Auth.finish: oturum her yerden gider)
```

### 2.2 E-postayla gelen kod

```
forgotPassword(email)        -> auth.forgot  (oturumsuz)   <- bilet
   oyuncu kodu yazar         -> resetPassword(ticket, code, password) -> auth.reset ; bütün oturumlar biter, oyun login çağırır
verifyEmail()                -> auth.verify  (oturumla)    <- bilet
changeEmail(email, password) -> auth.email   (oturumla)    <- { ticket, currentCode }
   oyuncu kodu/kodları yazar -> confirmEmail(ticket, code, currentCode?) -> auth.confirm
                                keep(): oturumdaki oyuncu değişir, kaydedilir, dinleyicilere söylenir; token kalır
```

E-postanın dili `locale` olarak gider: oyunun verdiği dil ya da `navigator.language`. Biletleri ve kodları sunucu üretir ve kontrol eder, SDK yalnızca taşır ve ikisini de kaydetmez.

### 2.3 Bir şeridi başka yola taşıma

```
sunucu başlığı X-Ansekai-Protocol: websocket     (Answer ya da AnsekaiError içinde ipucu)
   follow(): zaten bu yolda mı? taşıma sürüyor mu? -> dur
   roads(): istenen yol ulaşılabilirse başa; tcp/udp için sunucunun browser listesi (Node: yoksa WebSocket);
            webtransport ise yedek olarak WebSocket eklenir; dinlenen dışarıda kalır, çağrının başka yolu yoksa sona gider
   lane.moving = openFirst(roads).then(replace).then(listener.moved); her açıcı önce `[]` sorar (answered()), ne çağrıdır ne sınıra sayılır
      replace(): eskiyi kapat (paylaşılan HTTP'yi asla), push/lost olaylarını bağla
   hata -> yutulur, eski yol çalışmaya devam eder, başarısız olan 60 sn dinlenir, lane.moving temizlenir
   sonraki çağrılar lane.moving'i 250 ms bekler, sonra var olan yolu alır
   sunucu wrong_connection derse -> taşıma bitince bir kez daha gönder
```

### 2.4 Realtime abonelik

```
Realtime.subscribe(path, fn)
   connect():  Connection.live("realtime", listener)   (WebSocket, WebTransport, TCP ya da UDP)
   watch(path): realtime.subscribe, her kaydı ilet (sayfa sayfa), kaybolan yollar için silindi bildir
   push(text) -> değişikliği çöz -> deliver(): revision yeni değilse yok say, kapsayan dinleyicileri çağır
   her 20 sn ping (UDP'de 5 sn): revision farklıysa catchUp (realtime.sync) ; reset -> refresh
   lost()/timeout -> reconnect(): retryMs * rastgele(0.5..1) bekle, 30 sn'ye kadar ikiye katla, bağlan, refresh; bir abonelik 10 sn çalıştıktan sonra yine kısa
```

### 2.5 Odaya katılma

```
Rooms.match(template)  -> POST /api/rooms/match, her 1 sn /api/rooms/current yokla
Rooms.join(roomId)     -> POST /api/rooms/join  => bilet + sunucu url + RoomInfo + WebTransport bilgisi
   Room.attach yolu seçer:
     Node + keyExchange tls + bilinen cipher -> link.ts (TCP/UDP, mühürlü)
     ikili + WebTransport bilgisi + kullanılabilir -> webtransport (4 sn sınır; olmazsa yeni bilet)
     aksi halde                              -> WebSocket /api/socket?ticket=...
   paketler: wire.ts WireWriter/WireReader (ikili) ya da JSON metin
   anlık görüntüler -> Timeline.push ; çizim -> Timeline.at(renderTime())
```

### 2.6 Dosya baytları

```
Storage.upload/download -> Connection.transportOf("storage") + fileRoadOf("storage")
   yol http          -> Storage.send / fetch, başlıklar ve range ile
   yol websocket     -> moveFile(): dosya başına bir soket, 16 KiB parçalar
   yol webtransport  -> ModuleTransport.file(): dosya başına bir akış, 64 KiB parçalar
```

## 3. Durum ve nerede yaşadığı

| Durum | Nerede | Not |
|---|---|---|
| Oturum (token, oyuncu, bitiş) | `Auth` alanları; `SessionStorage` içinde `ansekai.<gameKey>.session` altında JSON | tarayıcıda `localStorage`, yoksa bellek; bir kez geri yüklenir; sunucu daha yeni bir oyuncu biliyorsa `me` onu yerine koyar |
| Home | `HttpOptions.url`, `{origin, home}` olarak `ansekai.<gameKey>.home` anahtarı | her açılışta ve ağ hatasından sonra sorulur; origin cevap vermezken kayıtlı olan kullanılır, başka bir origin'inki silinir |
| Content paketi | anahtar `ansekai.content.<gameKey>.<language>` | `ETag` saklanır; çevrimdışıyken saklanan kullanılır |
| Şeritler (aktif yol, istek, dinleyici, moving) | `Connection` içinde bellek | sayfa kapanınca kaybolur |
| Realtime izlemeleri, yol başına son revision | `Realtime` içinde bellek | yeniden bağlanınca `refresh` ile kurulur |
| Oda saati, durum, senkronize nesneler, `Timeline` | `Room` içinde bellek | `Timeline` yaklaşık bir saniye tutar |
| Link anahtarları ve sayaçlar | `Sealer` içinde bellek (BigInt sayaç) | oturum başına |

SDK'nın veritabanı yoktur ve kendi dosyasını yazmaz. Gerçek veri sunucuda yaşar.

## 4. Thread'ler ve kilitler

Burada JavaScript tek thread'lidir, kilit yoktur. Eşzamanlılık promise'lerle yönetilir:

- `lane.moving` kilide benzeyen tek korumadır: bir şeride giden çağrılar süren taşımayı kısa bir süre bekler ve ikinci taşıma başlamaz. `Connection.round` `close()` içinde artar, ondan sonra açılan bir yol hemen kapatılır.
- `Auth.restore` promise'ini saklar (`??=`) ve bir kez çalışır; `Auth.start` onu bekler, böylece eski kayıtlı oturum yeni oturumun üstüne yazamaz.
- `locate` her options nesnesi için bir kez çalışır (`located` promise'i).
- `Realtime.connect` aynı anda tek bağlanmaya izin verir (`connecting`); bekleyen bir yeniden deneme varsa `reconnect` bir şey yapmaz. `stop`, `round`'u artırır; ondan önce bir `await`'te bekleyen şey sonra hiçbir şey yapmaz.
- Her giriş ve çıkış `Auth` içinde bir sıra alır, oturumdan eski bir cevap hiçbir şeyi değiştirmez.
- Yerini başkasının aldığı bir bağlantı emekliye ayrılır, üzerindeki çağrılar cevaplarını alınca kapanır.
- Zamanlayıcılar (realtime ping ve yeniden deneme, TCP/UDP soket zamanlayıcıları) Node'da `unref` edilmiştir. WebSocket veya WebTransport'un Node'u canlı tutup tutmadığı (unclear: çalışma zamanına bağlı); çıkmadan önce yine de `client.close()` çağır.

## 5. Nasıl bozulur ve nasıl toparlanır

- Ağ hatası ya da zaman aşımı: `request` `network_error` veya `timeout` fırlatır (status 0). Status 0 hataları şeridi asla taşımaz. Bir home cevap vermezse origin'e yeniden sorulur; bir okuma bir kez yeni home'a gider, bir yazma ise yalnızca kesinlikle gitmediyse. Yenisi yoksa home kalır ve çağrı başarısız olur.
- Giden bir yazmaya cevap gelmezse: `unsure` ile `connection_lost` ya da `timeout`, SDK onu asla tekrarlamaz (neyin tekrarlanabileceği `errors.ts` içindeki `goesTwice`'tadır).
- Yeni bir bağlantı, sunucu üzerinde bir kez cevap vermeden çağrı taşımaz (`transport.ts` içinde `answered`): 2 sn, açılışı yavaş olduysa 5 sn'ye kadar. Bir oda bağlantılarını sırayla dener, her birinin `hello` cevabı için 4 sn'si, sonuncunun 10 sn'si vardır. Bir dosya bir WebSocket'e ancak sunucu son 40 sn'de birinde duyulduysa verilir.
- Bir çağrı bütün süresini beklerken hiçbir şey duymayan bağlantı gitmiş sayılır, şerit HTTP'ye döner ve o tür bağlantı bu şerit için dinlenir.
- Sunucu meşgul: 503 `busy` rastgele yayılımla 3 kez denenir; sonra `AnsekaiError("busy")`.
- Yanlış sunucu: sayılan bir `home` içeren 421 oraya taşır ve bir kez yeniden dener.
- Okunamayan bir mesaj tek başına atılır (`readMessage`); TCP ya da WebTransport'ta 16 MiB'ın üstünde bir uzunluk bağlantıyı bitirir. Oyunun hata fırlatan bir dinleyicisi bildirilir ve hiçbir şeyi durdurmaz (`tell`).
- Başarısız yol taşıması: yok sayılır, eski yol kalır.
- Kopan canlı bağlantı: `Connection.drop`/`lost` şeridi HTTP'ye geri koyar ve dinleyiciye haber verir; `Realtime` 1 sn ile 30 sn arası bekleyerek yeniden bağlanır ve revision ile yakalar.
- Biten oturum: `not_signed_in` veya `token_expired` `Auth.finish` çalıştırır, dinleyiciler oyuncunun çıktığını duyar.
- WebTransport kullanılamıyor: diğer her bağlantı gibi bir dakika dinlenir, yedek WebSocket'tir; bir oda denediği her bağlantı için yeni bir bilet alır, dinlenen en sona gider.
- Bir bağlantının neden başarısız olduğu, kimin onsuz kalacağını belirler (`Connection.failed`): cevap yoksa ağdır, bütün modüller için; hayır diyen bir cevap yalnızca o modül içindir.
- Bozuk kayıtlı oturum: `restore` sırasında silinir.
- Bir yazma yalnızca bu ağda son 40 sn'de duyulmuş ya da önce bir soruya cevap veren bir bağlantıya verilir. Tekrar tekrar sessiz kalan biri her seferinde daha uzun dinlenir, en çok 15 dakika (`Rests`).
- Hiçbir şey sonsuza kadar beklemez: odaya giden çağrıların süresi bir çağrınınki kadardır (`Replies`), duran bir dosya biter (`watchFile`). Yalnızca HTTP üzerinden bir yüklemenin kendi sonu yoktur, tarayıcı ne kadar ilerlediğini söylemez.

## 6. Güvenlik sınırları

- **Güvenilen**: oyunun verdiği sunucu adresi ve sunucu cevaplarının başlıkları (yol ipuçları). İpuçları yalnızca istemcinin ulaşabildiği yollar arasından seçim için kullanılır, asla kod çalıştırmak için değil.
- **Sunucu adresleri** (home'lar, başka sunucudaki odalar, bölge probe'ları, kayıtlı home): `serverAddress` içinde kullanıcı olmayan `http` ve `https` adresleri kabul eder, oyuna `https` verildiyse yalnızca `https`. Yalnızca origin ve geçerli home bir home söyleyebilir, bir odanın sunucusu söyleyemez.
- **Kontrol edilen**: `browserModes` yalnızca `webtransport` ve `websocket` bırakır; `setFileRoad` geçersiz değerleri yok sayar; `Sealer` bilinmeyen cipher için `unsupported_encryption` fırlatır; link anahtarları yalnızca TLS ile gelir (link sadece `keyExchange` `tls` ise kullanılır); wire okuyucusu derinliği 32 ile (`maxDepth`), bir sayıyı 10 baytla sınırlar; sunucunun mühürlü bir paketi bir kez sayılır (`Sealer.accept`); sonlu sayı olmayan zamanlar ve konumlar asla çizilmez; bozuk gövde ya da kayıtlı JSON null olur ya da silinir.
- **Burada yapılmayan**: SDK oturum bitiş tarihini kontrol etmez, veri sınırlarını (değer 12 KB, 100 anahtar, 32 abonelik, anahtar 1 ile 128 karakter) uygulamaz (sunucu yapar) ve UDP yeniden gönderimlerini tekilleştirmez (unclear: sunucu nasıl tekilleştiriyor).
- Oyun anahtarı `X-Ansekai-Key` başlığında ya da soket URL'sinde `key=` olarak gider; token `Authorization` içinde gider.
- `link.ts` yalnızca Node'dur, dinamik import ile yüklenir; tarayıcıdan erişilen koddan asla statik import edilmez.

## 7. Performans sınırları

| Ayar | Değer |
|---|---|
| HTTP zaman aşımı `defaultTimeoutMs` | 10000 ms |
| busy denemeleri `maxBusyTries` | 3 |
| realtime ping / UDP ping | 20000 / 5000 ms |
| realtime yeniden bağlanma | 1000 ms ile 30000 ms arası |
| match yoklama / `onAssigned` yoklama | 1000 / 2000 ms |
| bölge ping turu | 3 |
| WebTransport açma zaman aşımı | 4000 ms |
| bilinen bir home varken açılışta origin'i bekleme | 3000 ms |
| TCP ya da WebTransport'ta en uzun mesaj | 16 MiB |
| linkte geç gelip yine sayılan paketler | en yenisinin 64 gerisine kadar |
| oda saati yumuşatma / çizim gecikmesi | 0.2 / 0.1 sn |
| Self paket başlığı / etiketi | 25 / 16 bayt |
| UDP yeniden gönderim | 250 ms |
| yeni bir bağlantıda ilk cevap | 2 ile 5 sn, açılışın sürdüğünün 3 katı |
| bir çağrının taşımayı beklemesi | 250 ms |
| başarısız bir bağlantının dinlenmesi | 60 sn |
| UDP üzerindeki ilk soru | 1400 bayta doldurulur |
| WebSocket dosya parçası / önde bekleyen | 16 KiB / 1 MiB |
| WebTransport dosya parçası | 64 KiB |
| en büyük datagram | 1000 bayt |
| wire derinliği | 32 |

Bir bağlantı en çok 32 realtime yolunu dinleyebilir. Büyük dosyalar bir `Blob`'dan parça parça okunur, bu yüzden hiç bütün olarak belleğe girmez.

## 8. Nasıl test edilir

Testler `test/*.test.mjs` dosyalarıdır ve `npm test` ile çalışır (`tsc`, sonra `node --test`). Başka türlü belirtilmedikçe sahte sunucu ve sahte soket kullanırlar.

| Dosya | Neyi kapsar |
|---|---|
| `auth.test.mjs` | giriş, kayıtlı ve süresi dolmuş oturumlar, geç gelen cevaplar, busy yeniden denemeleri, zaman aşımı, hatalar, upgrade, unutulan parola, e-postayı kanıtlama ve değiştirme, yol ipuçları |
| `data.test.mjs` | Player Data, pluginler, modül başına istekler |
| `cache.test.mjs` | cache katmanı, bitişler, eksik ve alınmış anahtarlar |
| `content.test.mjs` | diller, ETag, çevrimdışı, uzaktan yapılandırma |
| `files.test.mjs` | yükleme, indirme range'leri, bağlantılar, hatalar |
| `home.test.mjs` | home araması, hatırlanan home, 421 taşıması, hangi adreslerin sayıldığı |
| `link.test.mjs` | testin sunucusuna karşı TCP ve UDP: paketler bir kez sayılır, bozuk olanlar atılır, biten ya da unutulan bağlantı bırakılır, ilk cevap olmadan link yok, hiç gitmemiş bir yazma |
| `swallowed.test.mjs` | bir bağlantıyı açtırıp üzerinde gideni yutan ağlar: yazmalar bir kez gelir, realtime, odalar ve dosyalar başka yoldan gider, bir dosyanın altında ölen biter |
| `lost.test.mjs` | cevabı hiç gelmeyen çağrılar ve dosyalar: neyin yeniden gittiği ve neyin gitmediği |
| `realtime.test.mjs` | abonelik, iletim, yeniden bağlanma, ping, bağlantı taşımaları |
| `connection.test.mjs` | başarısız olan bir bağlantı olmadan kimin kaldığı, bir modül mü hepsi mi, ve ne zaman yeniden denendiği |
| `network.test.mjs` | ağın değişmesi: önce duyulan artık sayılmaz |
| `browser.test.mjs` | tarayıcı yol seçimi: önce WebTransport sonra WebSocket, Node'un UDP'ye ulaşması |
| `rooms.test.mjs` | mevcut oda, katılma, eşleştirme, iptal, `onAssigned` |
| `timeline.test.mjs` | `Timeline`, oda saati ve ping, ikili format, datagram onayları, bozuk paketler |
| `websocket.test.mjs` | sessiz bir soket sunucunun ping'ine cevap verir, bozuk bir mesaj hiçbir şeyi bitirmez |
| `webtransport.test.mjs` | bellekteki bir oturum üzerinden bir odanın hattı |
| `live.test.mjs` | gerçek sunucuya karşı auth, data ve realtime |
| `move.mjs` | yardımcı dosya, `*.test.mjs` deseniyle çalışmaz (unclear: hangi test kullanıyor) |

İsimli bir testle kapsanmayanlar: `webtransport.ts` içindeki modül yolu ve dosya akışları.

## 9. Nasıl eklenir ya da değiştirilir

1. **Yeni HTTP metodu** (örneğin `cache.exists`): `transport.ts` içindeki `routes` tablosuna bir satır ekle; WebSocket ve WebTransport'a gerek yok (metot adını olduğu gibi gönderirler). Metodu modül sınıfına ekle.
2. **Yeni modül** (örneğin `leaderboards`): `Auth` alan ve `auth.call("leaderboards.xxx", params)` çağıran sınıfla yeni dosya; `client.ts` içinde `Ansekai`'ye ekle; `index.ts`'den dışa aç; `errors.ts` içine mesajlar ekle; route'ları ekle.
3. **Yeni hata mesajı**: kodu ve cümleyi `errors.ts` içindeki `messages`'a ekle. Eksik kod "The server said <code>." gösterir.
4. **Yeni canlı yol**: adı `transport.ts` içindeki `Protocol`'e ekle, `listen`'li bir `Transport` sınıfı yaz, bir opener yaz, `client.ts` içindeki opener'a bağla, `reachable`'a ekle, yedek sırası için `Connection.roads`'u güncelle.
5. **Linklerde yeni cipher**: `link.ts` içindeki `ciphers`'a bir kayıt ekle; sunucu da sunmalı.
6. **Yeni oda olayı**: `Room.event` içinde (`sync.*` için `syncEvent`) işle, `Events`'e ve `listeners` nesnesine ekle, yeni tipleri `index.ts`'den dışa aç.
7. **Yeni oda paketi ya da wire değer tipi**: `wire.ts` içindeki `packets` veya `tags` yalnızca sunucuyla birlikte değişir, asla yeniden numaralanmaz; `WebTransportPipe`'a metot ekle ve `rooms.ts` içinde işle.
8. **Dosya parçalama**: `websocket.ts` içinde `filePiece` ve `fileAhead` (sunucu sınırı mesaj başına 16 KiB) ya da `ModuleTransport.file` içindeki 64 KiB.
9. Her değişiklikten sonra: `test/` altına test ekle, `CHANGELOG.md` içinde Unreleased altına satır ekle, `npm test` çalıştır.
