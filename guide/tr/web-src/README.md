# web-src: modül dizini

## Bu modül nedir

`web-src`, Ansekai'nin JavaScript/TypeScript SDK'sı olan `@ansekai/web` paketinin kaynak kodudur. `Ansekai-Web` reposunda, `SDKs/web` altında durur.

Önce birkaç kelime, çünkü geri kalanı bunları kullanıyor.

- **SDK**: Oyununun içine koyduğun kütüphane. Oyun, ağ kodunu elle yazmadan sunucuyla konuşur.
- **Ansekai**: Oyun backend'i. Oyuncuya hesap, kayıtlı veri, dosya, ortak canlı veritabanı, maçlar için oda, sunucu scriptleri ve daha fazlasını verir.
- **Tsunagi**: Ansekai sunucusunun altındaki io_uring ağ motoru. SDK onu görmez, yalnızca sunucunun cevaplarını görür.
- **Kura**: Bulut dosyalarının arkasındaki nesne deposu. SDK yalnızca dosya id'lerini ve baytları görür.
- **Kumi**: Sunucunun görsel/Luau scriptleme katmanı. Luau küçük bir script dilidir.
- **main / node / home**: Bir ağın ana sunucusu, aynı ağın başka bir sunucusu ve bir oyunun ömür boyu yaşadığı tek sunucu (home).
- **module**: Sunucunun bir özellik alanı: `auth`, `data`, `cache`, `storage`, `realtime`, `plugins`, `rooms`. SDK'da her biri için bir sınıf var.
- **plugin**: Sunucuda duran ve oyunun adıyla çağırabildiği bir Luau fonksiyonu.
- **room (oda)**: Bir sunucuda çalışan canlı maç.
- **link**: **Self protocol** konuşan bir TCP veya UDP bağlantısı. Self protocol, Ansekai'nin kendi mühürlü (şifreli ve doğrulanmış) paket formatıdır. Yalnızca Node açabilir. Tarayıcıda ham TCP veya UDP yoktur.
- **road (yol)**: Bir çağrının gittiği yol: HTTP, WebSocket, WebTransport, TCP veya UDP. Sunucu, hangi modülün hangi yolu istediğini cevap başlıklarıyla söyler.
- **lane (şerit)**: `Connection` içinde bir modülün yol yuvası.
- **world / sync**: Fizik senkronu özelliği. Bu SDK'da odanın "senkronize nesneleri" olarak görünür (`Room.syncSpawn`, `syncMove`, `syncSample`).

Tek cümleyle: `await client.auth.login(...)` yazarsın; SDK doğru sunucuyu bulur, en iyi yolu seçer, oturumu tutar, sunucu meşgulken yeniden dener ve sana cevabı ya da bir `AnsekaiError` verir.

## Sistemde nerede durur

```
oyunun (tarayıcı veya Node)
        |  düz async çağrılar
        v
   @ansekai/web  (bu modül)
        |  HTTP / WebSocket / WebTransport  (tarayıcı ve Node)
        |  TCP / UDP Self protocol          (yalnızca Node)
        v
   Ansekai sunucusu (main veya node)  ->  Tsunagi, veritabanları, Kura
```

- **Onu kim çağırır**: oyun kodu ve `examples/` altındaki örnekler (`basic-site`, `open-world`, `fps`).
- **O kimi çağırır**: Ansekai sunucusunun HTTP API'si (`/api/players/...`, `/api/data/...`, `/api/rooms/...`, `/api/network/home` vb.), `/api/socket`, `/api/webtransport` ve oturum rotasından gelen TCP/UDP portları. Sunucu dışında yalnızca platformun verdiklerini kullanır: `fetch`, `WebSocket`, `WebTransport`, `localStorage`, Node'da `node:crypto`, `node:net`, `node:dgram`.
- Bir süreç değil, bir kütüphanedir: kendi thread'i ve kendi dosyası yoktur.

## Dosya ve bölüm haritası

Bölüm 1 [part-1.md](./part-1.md), bölüm 2 [part-2.md](./part-2.md).

| Dosya | Ne tutar | Bağlantı |
|---|---|---|
| `package.json` | npm adı, sürüm, exports, scriptler, Node >= 22 | [bölüm 1](./part-1.md#packagejson--npm-paketi-açıklaması) |
| `src/auth.ts` | oturum açma, oturumlar, unutulan parola, e-postayı kanıtlama ve değiştirme, tek kapı `Auth.call` | [bölüm 1](./part-1.md#srcauthts--oturum-açma-oturumlar-ve-diğer-tüm-modüllerin-çağrı-yaptığı-tek-kapı) |
| `src/cache.ts` | oyunun hızlı anahtar/değer önbelleği | [bölüm 1](./part-1.md#srccachets--oyunun-hızlı-anahtardeğer-önbelleği) |
| `src/client.ts` | `Ansekai` nesnesi, her şeyi bağlar | [bölüm 1](./part-1.md#srcclientts--ansekai-nesnesi-her-şeyin-birbirine-bağlandığı-yer) |
| `src/content.ts` | çok dilli metinler ve uzaktan yapılandırma | [bölüm 1](./part-1.md#srccontentts--çok-dilli-metinler-ve-uzaktan-yapılandırma) |
| `src/data.ts` | Player Data, oyuncuya özel depo | [bölüm 1](./part-1.md#srcdatats--player-data-oyuncuya-özel-anahtardeğer-deposu) |
| `src/errors.ts` | `AnsekaiError` ve mesajları | [bölüm 1](./part-1.md#srcerrorsts--sdknın-fırlattığı-tüm-hatalar) |
| `src/files.ts` | `Storage`, bulut dosyaları | [bölüm 1](./part-1.md#srcfilests--storage-modülü-bulut-dosyaları) |
| `src/http.ts` | HTTP isteği, home araması, yeniden denemeler | [bölüm 1](./part-1.md#srchttpts--http-altyapısı-home-araması-ve-yeniden-denemeler) |
| `src/index.ts` | herkese açık dışa aktarımlar | [bölüm 1](./part-1.md#srcindexts--herkese-açık-dışa-aktarımlar) |
| `src/link-browser.ts` | tarayıcıda `link.ts` yerine geçen boş dosya | [bölüm 1](./part-1.md#srclink-browserts--tarayıcılarda-linkts-yerine-geçen-boş-dosya) |
| `src/link.ts` | yalnızca Node'da TCP ve UDP üzerinden Self protocol | [bölüm 1](./part-1.md#srclinkts--tcp-ve-udp-üzerinden-yalnızca-nodeda-çalışan-self-protocol) |
| `src/listeners.ts` | oyunun dinleyicilerini çağırma, mesajları okuma | [bölüm 1](./part-1.md#srclistenersts--oyunun-kodunu-çağırma-gelenleri-okuma) |
| `src/plugins.ts` | sunucu pluginlerini çağırma | [bölüm 1](./part-1.md#srcpluginsts--sunucu-pluginlerini-çağırma) |
| `src/realtime.ts` | abonelikli Realtime Database | [bölüm 1](./part-1.md#srcrealtimets--realtime-database-tüm-oyunun-paylaştığı-değerler) |
| `src/rooms.ts` | eşleştirme, katılma, `Room`, senkronize nesneler | [bölüm 1](./part-1.md#srcroomsts--odalar-eşleştirme-katılma-canlı-oyun-ve-senkronize-nesneler) |
| `src/storage.ts` | oturumun kaydedildiği yer | [bölüm 1](./part-1.md#srcstoragets--oturumun-kaydedildiği-yer-dosyalar-modülü-değil) |
| `src/timeline.ts` | anlık görüntüler arasında yumuşak çizim | [bölüm 1](./part-1.md#srctimelinets--anlık-görüntüler-arasında-yumuşak-çizim) |
| `src/transport.ts` | `Call`, `Answer`, `Transport`, HTTP yolu, `Connection` | [bölüm 2](./part-2.md#ansekaisdkswebsrctransportts--ortak-tipler-http-yolu-ve-modül-başına-connection) |
| `src/network.ts` | birinin bu ağda ne kadar önce duyulduğu | [bölüm 2](./part-2.md#ansekaisdkswebsrcnetworkts--birinin-ne-kadar-önce-duyulduğu) |
| `src/websocket.ts` | WebSocket yolu ve tek dosyalık soketler | [bölüm 2](./part-2.md#ansekaisdkswebsrcwebsocketts--websocket-yolu-ve-tek-dosyalık-soketler) |
| `src/webtransport.ts` | oda, modül ve dosya için WebTransport yolu | [bölüm 2](./part-2.md#ansekaisdkswebsrcwebtransportts--odalar-modüller-ve-dosyalar-için-webtransport) |
| `src/wire.ts` | odaların ikili formatı, `Vector3` | [bölüm 2](./part-2.md#ansekaisdkswebsrcwirets--odaların-ikili-formatı) |

İki bölümün sonunda da "Ayarlar, sabitler ve sınırlar", "Isıran şeyler" ve "Nasıl değiştirilir" başlıkları var (bölümlerdeki başlıkların tam adı için dosyalara bak). Mimari görünüm [ARCHITECTURE.tr.md](../../../src/ARCHITECTURE.tr.md) içinde.

## Temel kavramlar

1. **Client nesnesi**: `new Ansekai({url, gameKey})` (ya da `createClient`) tüm modülleri kurar ve tek bir `Connection` paylaştırır.
2. **Oturum**: `auth.login` sonrası token, `SessionStorage` ile saklanır (tarayıcıda `localStorage`, yoksa bellek) ve sonraki açılışta geri yüklenir.
3. **`Auth.call`**: oyuncu isteyen her modül buradan geçer. Token'ı ekler; sunucu `not_signed_in` ya da `token_expired` derse oyuncuyu her yerde çıkarır.
4. **Home**: her açılışın ilk HTTP çağrısı oyuna verilen adrese `/api/network/home` diye sorar ve oyunun nerede yaşadığını, cevap alamayan bir açılış için hatırlar. O adresin ya da home'un 421 cevabı onu taşır. Oyuna `https` adres verildiyse yalnızca `https` adresler sayılır.
5. **Yollar ve şeritler**: her şerit HTTP ile başlar. Cevap başlıkları (`X-Ansekai-Protocol`, `X-Ansekai-Browser`, `X-Ansekai-Lane`, `X-Ansekai-Files`) `Connection`'a bir modülü daha iyi bir yola taşımasını söyler. Başarısız taşıma hiçbir şeyi değiştirmez.
6. **Meşgul sunucu**: 503 `busy` en çok 3 kez, rastgele yayılımla yeniden denenir; kalabalık aynı anda geri dönmesin diye.
7. **Odalar**: `match`/`join` bir bilet verir, sonra oda link (Node), WebTransport ya da WebSocket üzerinden bağlanır; ikili (`wire.ts`) ya da JSON formatında.
8. **Timeline**: bir saniyelik anlık görüntü tutar; çizim sunucunun biraz gerisinden gidip yumuşak görünsün diye.
9. **Hatalar**: fırlatılan her şey `AnsekaiError`'dur; kodu, durumu (status) ve belki `retryAfter` değeri vardır.

## Yeni gelen için okuma sırası

1. Bu README, sonra [ARCHITECTURE.tr.md](../../../src/ARCHITECTURE.tr.md) (genel resim).
2. Bölüm 1: "Bu bölüm nedir", "Baştan sona nasıl çalışır", sonra `client.ts`, `errors.ts`, `storage.ts`, `auth.ts`.
3. Bölüm 1: `http.ts`, sonra `data.ts`, `cache.ts`, `plugins.ts`, `content.ts`.
4. Bölüm 2: `transport.ts` (`Connection`), sonra `websocket.ts`.
5. Bölüm 1: `realtime.ts`, `files.ts`.
6. Bölüm 1: `rooms.ts` ve `timeline.ts`; bölüm 2'den `wire.ts` ve `webtransport.ts`.
7. Bölüm 1: en son `link.ts` (yalnızca Node, en zoru).
8. `test/` altındaki testler her davranışı küçük bir örnek olarak gösterir.

İngilizce sürüm: [../../en/web-src/README.md](../../en/web-src/README.md).
