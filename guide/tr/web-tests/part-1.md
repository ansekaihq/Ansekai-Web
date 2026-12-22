# web-tests — bölüm 1: örnek siteler (basic-site, fps, open-world uygulama kodu)

## Bu bölüm nedir

Bu bölüm, Web SDK deposunun (Ansekai-Web) `examples/` klasöründe gelen örnek web sitelerini kapsar. Ansekai oyun arka ucudur (game backend). Web SDK (`@ansekai/web`, `/dist/index.js` olarak derlenir), bir tarayıcı oyununun Ansekai ile konuşmak için kullandığı JavaScript kütüphanesidir. Üç örnek, bu kütüphanenin gerçekte nasıl kullanılacağını gösterir:

- `basic-site`, küçük bir "Ember Mine" sitesidir. Giriş yapmayı, Player Data'yı (bir oyuncunun sakladığı anahtarlar), plugin'leri (sunucuda çalışan Luau kodu), Realtime Database'i (herkesin paylaştığı yollar) ve Storage'ı (dosyalar) gösterir.
- `fps`, Three.js ile yazılmış birinci şahıs nişancı oyunu "Ridgeline Arena"dır. Room'ları (sunucu tarafında çalışan canlı bir maç), room state'i, room mesajlarını ve Kumi'nin ürettiği Luau kodunu gösterir (Kumi görsel betik aracıdır; bir graftan Luau kodu yazar).
- `open-world`, üzerinde dolaşılan küçük ortak bir ada olan "Driftwood Isles"dır. Bölgeli (region) room'ları ve elle yazılmış bir room template'ini gösterir.

Burada kullanılan terimler. **Plugin**, panele yapıştırdığınız Luau kodudur; sunucuda bir sandbox (yalıtılmış ortam) içinde çalışır ve tarayıcı onun fonksiyonlarını çağırır (`rpc`). **Room**, bir room template'inin sunucuda çalışan tek bir kopyasıdır; oyuncular ona katılır ve ona mesaj gönderir. **Room template**, bir room'un Luau kodudur. **Loop**, sunucuda zamanlanmış bir iştir (`ansekai.every`). **Player Data**, oyuncu başına anahtar/değer depolamadır. **Realtime Database**, istemcilerin abone olabildiği paylaşılan yollardan oluşan bir ağaçtır. **Game key**, SDK'ya hangi oyunla konuştuğunu söyleyen herkese açık anahtardır. **Panel**, Ansekai'nin yönetici web uygulamasıdır.

Bu bölümün dosyaları, üç örneğin JavaScript ve Luau kodu ile küçük statik sunucularıdır. Örneklerin HTML, CSS ve README dosyaları ile fps `arena.kumi.json` / `profile.kumi.json` graflarına bu bölümde yer verilmez; `fps/game.js` buraya dahildir, `open-world/world.js` ise bu bölümün dışındadır (sonraki bölümdedir). SDK kaynak kodu ve `test/` klasörü de bu bölümde değildir.

## Baştan sona nasıl çalışır

Her örnek aynı şekilde çalışır:

```
node serve.mjs  ->  http://127.0.0.1:PORT/examples/<name>/
browser loads index.html -> app.js (ES module)
app.js imports  "/dist/index.js"   (the built SDK, served by serve.mjs from ../../dist)
app.js: createClient({ url, gameKey })
   -> ansekai.auth.*   sign in / guest / register
   -> ansekai.data.*   Player Data
   -> ansekai.plugins.call(name, params)   runs a Luau rpc on the server
   -> ansekai.realtime.* / ansekai.storage.* / ansekai.rooms.*
```

basic-site akışı:

1. `app.js`, `localStorage` içinden kayıtlı `{ url, gameKey }` değerini okuyup `connect` çağırır ya da kurulum formunu gösterir.
2. `connect`, istemciyi oluşturur, diğer modülleri başlatır (`startSave`, `startRunner`, `startStorage`, `startWorld`, `startLobby`) ve `auth.onChange` olayını dinler.
3. Bir oyuncu giriş yaptığında `showPlayer` çalışır ve `loadSave` ile `loadStorage` çağrılır.
4. Düğmeler SDK'yı çağırır. Kurallar (altın, fiyatlar) sunucudaki `mine.luau` içinde durur, asla tarayıcıda durmaz.

fps akışı:

```
play() -> createClient -> auth.me or auth.guest -> findArena -> rooms.join
room.on("state")   -> onState   -> own player HUD, others into Timeline
room.on("message") -> onMessage -> tracers, hit marker, kill feed, round banner
requestAnimationFrame(frame) -> arena.move, room.input(move/shoot), arena.draw
```

Tarayıcı kendi başına yürür ve konumu saniyede 30 kez gönderir. Room (`arena.luau`) hızı ve sınırları kontrol eder, atışları kayıtlı bir geçmişe karşı kontrol eder (gecikme telafisi, lag compensation) ve hp, öldürme ve ölüm sayılarının sahibidir.

open-world akışı: `connect` -> `pickCharacter` (ayrıca `rooms.nearestRegion` sorar) -> `setSail` -> `findIsle` -> `rooms.join` -> `room.send({t:"hi"})` -> room (`isles.luau`) `welcome` ile yanıt verir, ardından `onMessage`'ın `World` üzerinde çizim çağrılarına çevirdiği `joined`, `state`, `picked`, `chat`, `item`, `left` mesajlarını gönderir.

## Dosyalar

### `Ansekai/SDKs/web/examples/basic-site/app.js` — giriş noktası: kurulum, kimlik doğrulama, bağlantı

basic-site'ın ana betiği. İstemci nesnesinin, kurulum formunun, giriş/kayıt formlarının, misafir ve yükseltme düğmelerinin ve bir "roads" (yollar) göstergesinin (her modülün hangi aktarımı, yani transport'u kullandığı) sahibidir. Sitenin diğer dosyaları, onun çağırdığı küçük `start...` fonksiyonlarını dışa aktarır. `index.html` tarafından modül olarak yüklenir (bu bölümde değildir).

#### Imports
`/dist/index.js` içinden `createClient`, ayrıca `setLobbyPlayer`/`startLobby` (lobby.js), `startRunner` (runner.js), `loadSave`/`startSave` (save.js), `loadStorage`/`startStorage` (storage.js), `busy`/`log`/`say`/`sayError` (ui.js), `startWorld` (world.js).

#### `settingsKey`, `modules`, `statusMs`
`settingsKey = "ansekai.example"`, kayıtlı URL ve game key için `localStorage` anahtarıdır. `modules = ["auth","data","realtime","storage"]`, yolu gösterilen SDK modülleridir. `statusMs = 1000`, yol göstergesinin ne sıklıkta yenilendiğidir.

#### `page`
Kullanılan tüm DOM elemanlarını tutan tek bir nesne. `page.roads`, `modules` ve `#road-auth`, `#road-data`, `#road-realtime`, `#road-storage` kimliklerinden `Object.fromEntries` ile üretilir. `index.html` içinde bir kimlik eksikse değer `null` olur ve `showRoads` hata fırlatır.

#### Modül durumu: `ansekai`, `stops`, `registering`
`ansekai` canlı istemci ya da `null`'dur. `stops`, "dinlemeyi bırak" fonksiyonlarının listesidir. `registering`, kimlik doğrulama formunun hesap oluşturup oluşturmadığını (true) ya da giriş yapıp yapmadığını (false) söyler.

#### `showConnected(connected)`
Bağlıyken oyun bölümünü gösterir ve kurulumu gizler, bağlı değilken tersini yapar. Ayrıca "forget" düğmesini yalnızca bağlıyken gösterir. `connect`, forget işleyicisi ve başlangıç kodu tarafından çağrılır.

#### `chooseForm(register)`
Kimlik doğrulama formunu "Sign in" (Giriş) ile "Create account" (Hesap oluştur) arasında değiştirir: `registering`'i, iki `aria-pressed` anahtarını ve gönder düğmesinin metnini ayarlar, mesajı temizler. İki geçiş düğmesi tarafından ve başlangıçta bir kez çağrılır.

#### `showPlayer(player)`
`ansekai.auth.onChange` geri çağrısıdır (callback). `player`, bir nesnedir (`id`, `email`, `guest`) ya da çıkış yapılmışsa `null`'dur. Giriş formunu, oyuncu kartını ve "mine" bölümünü gösterir veya gizler; lobby'ye oyuncunun kim olduğunu söyler (`setLobbyPlayer`); e-postayı (misafirler için "Guest"), kimliği ve token bitiş süresini doldurur (`ansekai.auth.expiresAt`, null ise "Never"). Oyuncu varsa `loadSave()` ve `loadStorage()` çağırır ve hatalarını `sayError`'a gönderir. Sınır durum: misafir için yükseltme formu gösterilir.

#### `showRoads()`
Her modül için `ansekai.protocolOf(module)` (şu an kullanılan aktarım) ile `ansekai.preferredProtocolOf(module)` (SDK'nın istediği aktarım) değerlerini karşılaştırır. İkisi farklıysa, istenen `http` olmadığı sürece, örneğin `http (wants webtransport)` yazar. Böylece SDK'nın otomatik geri dönüşü (fallback) görülebilir. Her `statusMs` aralığında bir zamanlayıcı tarafından çağrılır.

#### `disconnect()`
Her durdurma fonksiyonunu çalıştırır, `stops` listesini boşaltır, istemciyi kapatır (`ansekai.close()`) ve `null` yapar. `connect` (yeni bir bağlantıdan önce) ve forget işleyicisi tarafından çağrılır.

#### `connect(settings)`
`settings`, `{ url, gameKey }` biçimindedir. Eski istemciyi keser, `createClient` ile yenisini oluşturur, save, runner ve storage'ı başlatır, yol zamanlayıcısını başlatır, `auth.onChange(showPlayer)` kaydeder, `startWorld` ve `startLobby` çağırır (dönüş değerleri durdurma fonksiyonlarıdır) ve zamanlayıcı temizlemeyi ekler, oyunu gösterir, "Connected to ..." yazar. Yan etkiler: ağ bağlantıları, zamanlayıcılar.

#### Olay işleyicileri (kurulum formu, geçişler, kimlik formu, misafir, yükseltme, kontrol, çıkış, forget)
- Kurulum formu gönderimi: `url` ve `gameKey` değerlerini okur, `localStorage`'a kaydeder, `connect` çağırır.
- Kimlik formu gönderimi: `busy` içinde `auth.register` veya `auth.login` çalıştırır, günlüğe yazar, formu sıfırlar, "Welcome!" der.
- Misafir tıklaması: `auth.guest()`; misafir, e-postası olmayan bir hesaptır.
- Yükseltme gönderimi: `auth.upgrade(email, password)`, aynı oyuncuya bir e-posta verir; kimliği ve kayıtlı verisi kalır.
- Kontrol tıklaması: `auth.me()`, sunucuya kim olduğunu sorar (gerçek bir gidiş-dönüş).
- Çıkış tıklaması: `auth.logout()`.
- Forget tıklaması: bağlantıyı keser, kayıtlı ayarları siler, kurulumu gösterir.

#### Başlangıç kodu
`chooseForm(false)` çağırır, sonra `localStorage`'ı okur; kayıtlı ayar varsa `connect(JSON.parse(saved))` çağırır, yoksa kurulumu gösterir. Not: buradaki `JSON.parse` bir try/catch içinde değildir, bu yüzden bozulmuş bir kayıtlı değer betiği durdurur (fps ve open-world örneklerinin aksine).

### `Ansekai/SDKs/web/examples/basic-site/lobby.js` — Realtime Database üzerinde ortak bir sohbet

Paylaşılan bir yol `lobby`: her mesaj bir oyuncu tarafından kendi yoluna `lobby/<time>-<random>` yazılır ve `lobby`'ye abone her istemci bunu hemen duyar.

#### `page`, `maxMessages`, `messages`, `ansekai`, `playerId`
Elemanlar: `#lobby` (liste), `#lobby-form`, `#lobby-send`. `maxMessages = 30`. `messages`, yoldan değere bir `Map`'tir. `playerId`, giriş yapmış oyuncunun kimliğidir (hangi mesajların silme düğmesi alacağına karar vermek için).

#### `show()`
Listeyi yeniden çizer. Girdileri yola göre `localeCompare` ile sıralar (yol `Date.now()` ile başladığı için yol sırası zaman sırasıdır; not: bu, zaman aynı basamak sayısına sahip olduğu sürece işler) ve son `maxMessages` kadarını tutar. Her satırda ad ve metin `element` ile kurulur (yalnızca metin, böylece oyuncular HTML enjekte edemez). Kendi mesajları (`value.playerId === playerId`), `ansekai.realtime.delete(path)` çağıran bir "×" düğmesi alır. En alta kaydırır.

#### `hear(change)`
Abonelik geri çağrısı. `change`, `path`, `value`, `deleted` alanlarına sahiptir. Haritayı günceller ve `show` çağırır.

#### `startLobby(client)` (dışa aktarılır)
İstemciyi saklar, mesajları temizler, gösterir ve `ansekai.realtime.subscribe("lobby", hear)` sonucunu döndürür; bu bir durdurma fonksiyonudur. app.js içindeki `connect` tarafından çağrılır.

#### `setLobbyPlayer(id)` (dışa aktarılır)
Oyuncu kimliğini saklar ve yeniden çizer. `showPlayer` tarafından çağrılır.

#### Form gönderim işleyicisi
Boş metni yok sayar. Aksi halde `lobby/<Date.now()>-<crypto.randomUUID() içinden 8 rastgele karakter>` yolunu kurar ve `ansekai.realtime.set(path, { from: heroName(), playerId, text })` çağırır. Oyuncunun giriş yapmış olması gerekir (kararı sunucu verir; hatalar `busy` aracılığıyla `sayError`'a gider). save.js içindeki `heroName` kullanılır.

### `Ansekai/SDKs/web/examples/basic-site/mine.luau` — "Ember Mine"ın sunucu kuralları

Bir Luau plugin'i. Panele plugin olarak yapıştırıp yayımlarsınız. Dosyadaki yorum: `gold` bir Server key'dir (istemciler okuyabilir ama yalnızca sunucu kodu yazar).

#### `prices`
`{ torch = 10, pickaxe = 25 }`.

#### `ansekai.on("player.registered", ...)`
Olay işleyicisi. Bir oyuncu kaydolduğunda `ansekai.data.set(event.player, "gold", 20)` ile `gold` değerini 20 yapar. Kayıt olayından hiç geçmeyen misafirler (belirsiz: bir misafir kaydının bu olayı tetikleyip tetiklemediği, bu dosyada gösterilmiyor).

#### `ansekai.rpc("dig", ...)`
Tarayıcıdan `plugins.call("dig")` olarak çağrılabilir. Oyuncunun `pickaxe` sayısını okur (varsayılan 0) ve `gold` değerini `1 + pickaxes` kadar artırır, `{ gold = newGold }` döndürür. İstemci kazma (pickaxe) sayısında hile yapamaz.

#### `ansekai.rpc("buy", ...)`
`params.item` alır. Fiyatı arar; bulunamazsa `ansekai.fail("unknown_item")`; altın azsa `ansekai.fail("not_enough_gold")`; aksi halde altını düşer, eşyanın sayısını artırır, `sold` günlüğe yazar, `{ gold = ... }` döndürür. Bir çalıştırmadaki tüm yazmalar tek bir transaction'dır (işlem): başarısız olursa hiçbiri kalmaz. Başarısız olan kod tarayıcıya `AnsekaiError.code` olarak ulaşır.

#### `ansekai.every("boss", 3600, ...)`
Her saat çalışan bir loop. `os.time() / 3600` kullanarak üç isimden bir boss adı seçer ve bunu Realtime yolu `events/boss` içine yazar; `world.js` bunu gösterir. Loop'ların çalışma zamanları sunucu meselesidir (belirsiz: tam zamanlama hizalaması).

### `Ansekai/SDKs/web/examples/basic-site/runner.js` — herhangi bir plugin fonksiyonunu elle çağırma

Bir fonksiyon adı ve JSON parametreleri yazıp giriş yapmış oyuncu için `ansekai.plugins.call(name, params)` çağırmanızı sağlar. Paneldeki "Try it"ten farklı olarak değişiklikler kalıcıdır.

#### `page`, `ansekai`
Elemanlar: `#run-form`, `#run-button`, `#run-result`.

#### `startRunner(client)` (dışa aktarılır)
İstemciyi saklar ve sonuç kutusunu gizler. `connect` tarafından çağrılır.

#### `show(text, failed)`
Metni sonuç kutusuna yazar, `failed` sınıfını açıp kapatır, kutuyu gösterir.

#### Gönderim işleyicisi
`name` ve `params` değerlerini okur (varsayılan `"{}"`). JSON bozuksa bir hata gösterir ve döner. Aksi halde plugin'i çağırır; sonuç `null` ise "Finished, the changes are saved." yazılır, değilse biçimlendirilmiş (pretty) JSON yazılır. Sonra `loadSave()` anahtar listesini yeniler. Bir `AnsekaiError` durumunda `code: nothing was changed.` gösterir (sunucu çalıştırmayı geri aldı); başka herhangi bir hata `busy` içine yeniden fırlatılır ve o da `sayError` çağırır.

### `Ansekai/SDKs/web/examples/basic-site/save.js` — Player Data

Bir oyuncunun anahtarlarıyla ilgili her şey (`ansekai.data`). Oyuncuyu her cihaza kadar takip ederler.

#### `page`, `ansekai`, `heroVersion`
Altın, kazma, satın alma düğmeleri, kahraman formu, anahtar listesi, anahtar formu ve "visit" formu için elemanlar. `heroVersion`, en son görülen `hero` anahtarının sürümüdür; 0, anahtarın henüz var olmaması gerektiği anlamına gelir.

#### `showKey(list, entry, onDelete)`
Anahtar, JSON değeri ve bir erişim etiketi (`entry.access`, örneğin private/public/server) içeren bir `<li>` ekler. `onDelete` verilmişse bir "×" düğmesi ekler.

#### `removeKey(entry)`
`ansekai.data.delete(key)` ve ardından `loadSave()`.

#### `loadSave()` (dışa aktarılır)
`ansekai.data.list()` girdileri verir (`key`, `value`, `version`, `access`). `hero` ve `gold` değerlerini bulur, `heroVersion`'ı saklar, kahraman formunu doldurur (varsayılan seviye 1), altını gösterir, listeyi yeniden çizer. Bir oyuncu göründüğünde, bir plugin çalıştırmasından sonra ve bir satın almadan sonra çağrılır.

#### `heroName()` (dışa aktarılır)
Formdaki kahraman adı, kırpılmış hali ya da "A miner". lobby.js tarafından kullanılır.

#### `startSave(client)` (dışa aktarılır)
İstemciyi saklar.

#### `dig` tıklaması, `buy(button, item)`
`dig`, `dig` plugin'ini çağırır ve `answer.gold` değerini gösterir. `buy`, bir düğmeyi `{ item }` ile `buy` plugin'ine bağlar; başarıda yeniler; `not_enough_gold` kodlu bir `AnsekaiError` durumunda "You need more gold." der. Diğer hatalar yeniden fırlatılır. `torch` ve `pickaxe` için kullanılır.

#### Kahraman formu gönderimi
`data.set("hero", {name, level}, { version: heroVersion })` çağırır. Sürüm, iyimser kilitlemedir (optimistic locking): başka bir sekme önce kaydettiyse sunucu `version_conflict` ile reddeder; kod kullanıcıya bildirir ve daha yeni olanı yeniden yükler. Seviye `Number(...)` ile alınır.

#### Anahtar formu gönderimi
Değeri JSON olarak ayrıştırır (bozuk JSON bunu söyler ve döner), sonra `data.set(key, value)`, sıfırlar, yeniden yükler.

#### Visit formu gönderimi
`data.list({ playerId })` başka bir oyuncunun anahtarlarını listeler. Yalnızca public anahtarlar döner; private olanlar yokmuş gibi görünür.

### `Ansekai/SDKs/web/examples/basic-site/serve.mjs` — küçük statik sunucu

Bağımlılığı olmayan bir Node betiği. Tüm Web paketi kökünü (dosyadan `../..`) tek bir adresten sunar, çünkü sayfa hem `examples/` hem de `dist/` klasörüne ihtiyaç duyar. Üç örnekte de dosya aynıdır; yalnızca varsayılan `port` ve `start` yolu farklıdır.

#### `root`, `port`, `start`, `types`
`root`, paket klasörüdür. `port`, `PORT` ortam değişkeni ya da 5173'tür (fps 5175, open-world 5174 kullanır). `start`, `/examples/basic-site/` yoludur. `types`, `.html`, `.js`, `.css` uzantılarını içerik türlerine eşler; diğer uzantılar `application/octet-stream` alır.

#### İstek işleyicisi
`/`, `start` yoluna yönlendirir (302). `/` ile biten bir yol `index.html` alır. Yol normalleştirilir ve `<root>/examples/` ya da `<root>/dist/` ile başlamalıdır, aksi halde bulunamadı sayılır (başka dosyaların okunmasına karşı bir koruma). Herhangi bir okuma hatası 404 "Not found" verir. Yalnızca `127.0.0.1` üzerinde dinler ve URL'yi yazdırır. Not: diğer türdeki dosyalar (görseller, `.luau`) octet-stream olarak sunulur.

### `Ansekai/SDKs/web/examples/basic-site/storage.js` — Storage modülü (dosyalar)

Her dosyanın ömür boyu geçerli bir kimliği vardır. Player Data kimliği tutar; depo baytları tutar.

#### `page`, `portraitKey`, `ansekai`, `folder`
`portraitKey = "portrait"`, resmin dosya kimliğini tutan Player Data anahtarıdır. `folder`, açık klasör yoludur ("" = kök).

#### `size(bytes)`
İnsan okuyabilir metin: B, KB, MB.

#### `showPortrait(id)`
Resmi gösterir veya gizler. Bir kimlik için `src` değerini `ansekai.storage.publicUrl(id)` artı tarayıcı önbelleğini atlatmak için `&v=<time>` yapar. Public dosyalar bir `<img>` içinde sonsuza kadar durabilir (bağlantı hiç sona ermez).

#### `choosePortrait(file)`
Kayıtlı kimliği `data.get("portrait")` ile okur. Varsa `storage.replace(id, file, { name })` çağırır (aynı kimlik, yeni baytlar). Yoksa `storage.upload(file, { name, folder: "portraits", access: "public" })` ve ardından `data.set("portrait", stored.id)`. Sonra gösterir ve listeyi yeniden yükler.

#### `openFile(file)`
İmzalı bir bağlantı alır, `storage.url(id, { expiresIn: 3600 })` (bir saat), ve bunu `noopener` ile yeni bir sekmede açar.

#### `removeFile(file)`
`storage.delete(id)`; dosya portre idiyse anahtarı siler ve resmi temizler; yeniden yükler.

#### `loadFiles()` (dışa aktarılır)
`storage.list({ folder })`, `{ folders, files }` döndürür. Bir klasörün içindeyken ".." satırı çizer (son `/` noktasında keserek yukarı çıkar), klasör satırları (ad, dosya sayısı, bayt) ve dosya satırları (ad, boyut, erişim, Open, Delete) çizer. `page` nesnesini gizlememek için `page_` adlı yerel bir değişken kullanır. Klasör tıklamalarından gelen hatalar `say`'e gider.

#### `loadStorage()` (dışa aktarılır)
Portreyi kayıtlı kimlikten gösterir, sonra `loadFiles`. Bir oyuncu göründüğünde çağrılır.

#### `startStorage(client)` (dışa aktarılır)
İstemciyi saklar ve dinleyicileri kaydeder: portre düğmesi gizli girdiye tıklar; değişimde ilk dosyayı alır, girdiyi temizler, `choosePortrait` çalıştırır. Not formu, metni açık klasöre `<name>.txt` olarak yükler; onay kutusu işaretliyse erişim `players`, değilse `private` olur. `uploads_disabled` kodlu bir `AnsekaiError` durumunda oyunun yüklemeyi kapattığını söyler (Storage ayarları). Tehlike: `startStorage` her çalıştığında dinleyici ekler ve `connect` birkaç kez çalışabilir (yeniden bağlanma), bu yüzden dinleyiciler birden fazla kez eklenebilir (belirsiz: sayfanın pratikte yeniden yüklenip yüklenmediği; burada `forget` sayfayı yeniden yüklemez).

### `Ansekai/SDKs/web/examples/basic-site/ui.js` — ortak yardımcılar

#### `message`, `activity`, `maxLines`
`#message` durumu gösterir, `#activity` bir günlük listesidir, `maxLines = 40`.

#### `element(tag, className, text)` (dışa aktarılır)
`textContent` ayarlı bir eleman oluşturur (diğer oyunculardan gelen metin metin olarak kalır, asla HTML olmaz).

#### `say(text, tone)` (dışa aktarılır)
Mesaj metnini ve sınıfı ayarlar (`good`, `bad` veya boş).

#### `sayError(error)` (dışa aktarılır)
SDK dışı hatalar "Something went wrong." olur. `AnsekaiError` için `error.message` gösterir ve `error.retryAfter > 0` ise "Try in N seconds." ekler (hız sınırı, rate limit).

#### `log(text)` (dışa aktarılır)
Etkinlik listesinin başına zamanlı bir satır ekler ve 40'ı aşan satırları kaldırır.

#### `busy(button, call)` (dışa aktarılır)
Düğmeyi devre dışı bırakır, `call` çağrısını bekler, hataları `sayError`'a gönderir, düğmeyi yeniden etkinleştirir. Çift gönderimi önler. Çağıranlar: sitedeki neredeyse her işleyici.

### `Ansekai/SDKs/web/examples/basic-site/world.js` — tüm oyun için Realtime Database

Herkese açık paylaşılan yolları gösterir: `config/version`, `config/maintenance`, `config/motd` ve `events/*`. Panelde yapılan bir değişiklik buraya hemen düşer.

#### `clientVersion = "1.0.0"`
`config/version` farklıysa "update" bandı görünür.

#### `events`, `ansekai`, `page`
`events`, yoldan değere bir Map'tir.

#### `showEvents()`
Olayları sıralı çizer; boşsa "No events right now." yazar.

#### `hearConfig(change)`
Günlüğe yazar; sürüm metnini ve güncelleme bandını, bakım bandını (yalnızca değer `true` olduğunda) ve günün mesajını günceller. `deleted` durumunu ele alır.

#### `hearEvent(change)`
Günlüğe yazar, haritayı günceller, yeniden çizer.

#### `startWorld(client)` (dışa aktarılır)
`config` ve `events` yollarına abone olur ve ikisini de durduran bir fonksiyon döndürür. Herhangi bir girişten önce de çalışır (public yollar).

#### Tıklama işleyicileri
`world-read`, tek bir `realtime.get("config/version")` yapar (değer yoksa null). `world-all`, `realtime.list("", { after, limit: 50 })` ile `next` kullanarak boşalana kadar sayfa sayfa gezer ve sayıyı günlüğe yazar. Not: döngünün içinde yerel bir `const page`, dıştaki `page` nesnesini gizler; bu yasaldır ama kolayca tökezletir.

### `Ansekai/SDKs/web/examples/fps/app.js` — nişancı oyunu: Ansekai ile konuşan her şey

Ridgeline Arena. Bu dosya sunucuyla konuşur; `game.js` çizer ve yürütür; `arena.js` harita sayılarını tutar.

#### Imports
SDK'dan `AnsekaiError`, `Timeline`, `createClient`. `Timeline`, başka bir oyuncunun anlık görüntülerini (snapshot) saklar ve "T anında neredeydi" sorusunu interpolasyonla yanıtlar. arena.js'ten `fireEvery`, `range`, game.js'ten `Arena`.

#### `settingsKey`, `template`, `sendEvery`
`"ansekai.ridgeline"`; room template adı `"arena"`; `sendEvery = 1/30` sn, iki move mesajı arasındaki süre.

#### `page`
Tüm DOM elemanları (ön ekran, form, HUD, skor tablosu, işaretçi...).

#### `problems`
SDK hata kodlarından kullanıcı dostu bir cümleye harita: `invalid_key`, `method_disabled` (Auth'ta Guest'i açın), `template_not_found`, `template_not_published`, `players_cant_open`, `function_not_found` (profile plugin'ini yayımlayın), `too_many_rooms`, `room_full`, `network_error`.

#### Durum değişkenleri
`ansekai`, `arena`, `room`, `me` (kendi oyuncu kimliği), `timelines` (kimlikten Timeline'a), `names`, `last` (son kare zamanı), `sinceSend`, `sinceShot`, `alive`.

#### `problemOf(error)`
`problems` içinden kullanıcı dostu metin, ya da "Something went wrong: code", ya da SDK dışı hatalar için sade bir metin.

#### `loadSettings()` / `saveSettings(settings)`
`localStorage` okuma/yazma, ikisi de try/catch içinde (gizli pencereler hiçbir şey tutmaz).

#### `showRecord()`
`profile` plugin'ini çağırır (`profile.luau` içinden) ve öldürme, ölüm, galibiyet sayılarını yazar; hatada sorunu yazar.

#### `findArena()`
`rooms.list({ template })`, `players < maxPlayers` olan ilkini alır, yoksa `rooms.create(template)`.

#### `nameOf(id)`
Kendiniz için "You", saklanan ad ya da "Player".

#### `feed(text, tone)`
5 sn sonra kendini silen bir öldürme akışı (kill-feed) satırı ekler; en fazla 5 tutar.

#### `banner(text, seconds)`
Ortalanmış bir bandı gösterir veya gizler; `seconds` verilmişse o süre sonra gizler. Zamanlayıcı fonksiyonun üzerinde saklanır (`banner.timer`).

#### `scoreboard()`
`room.state` değerini okur (anahtarlardan oluşan bir Map), `players/` ile başlayan anahtarları tutar, öldürmeye göre azalan sonra ölüme göre artan sıralar ve tablo satırlarını yeniden kurar (`me` satırı `me` sınıfını alır).

#### `onState(change)`
Room `state` olayları için işleyici. `change.set`, değişen anahtarların bir nesnesi, `change.removed` kaldırılan anahtarların listesi, `change.time` sunucu zamanıdır. Kendi anahtarı için: canlı olduğunda oyuncuyu doğma noktasına (spawn) yerleştirir ve bandı temizler; öldüğünde bandı gösterir; hp'yi, hp çubuğu sınıfını (60 üstü normal, 30 üstü `low`, aksi halde `critical`) ve skoru günceller. Diğer oyuncular için `(change.time, value)` çiftini kendi `Timeline`'larına ekler. Kaldırılan anahtarlar için timeline'ı ve avatarı unutur. Görünürse skor tablosunu yeniden çizer. Sınır durum: kaldırılan anahtarlar `slice(8)` ile kesilir ve `players/` önekini varsayar.

#### `onMessage(message)`
Room mesajları `kind` değerine göre: `shot` (başkalarının iz çizgisini, tracer, çizer), `hit` (160 ms isabet işareti, `head` stili), `kill` (kill feed, kafa atışı için "◎" ile), `round` (4 sn bant, kaydı yeniler). İşaretçi zamanlayıcısı fonksiyonun üzerinde saklanır.

#### `frame(now)`
Animasyon döngüsü. `dt` 0.05 sn ile sınırlanır. Room yoksa yalnızca çizer. Aksi halde: yerel oyuncuyu hareket ettirir, diğerlerini `room.renderTime()` zamanında çizer (biraz geçmişte, bir atışın kontrol edildiği aynı zaman), canlıyken her `sendEvery` aralığında `{ kind:"move", at, yaw, pitch }` gönderir ve ateş ediliyorsa, işaretçi kilitliyse ve `fireEvery` geçmişse `{ kind:"shoot", at: room.renderTime(), direction }` gönderir, yerel efekti ve tracer'ı hemen oynatır (room atışı sonra kontrol eder). Ping'i ve ipucunu günceller.

#### `play(event)`
Form gönderimi. Ayarları kaydeder, istemciyi oluşturur, `auth.me()` null ise misafir hesabı açar, kendi kimliğini alır, kaydı gösterir, bir arena bulur, katılır (`rooms.join(info.id)`), `state`, `message`, `closed`, `lost`, `kicked` olaylarını kaydeder, `{ kind:"hello", name }` gönderir, HUD'a geçer ve işaretçi kilidi ister. Hatada sorunu gösterir ve `room` değerini temizler.

#### `leave(why)`
Durumu sıfırlar, avatarları unutur, işaretçi kilidinden çıkar, nedenle birlikte ön ekranı gösterir, kaydı yeniler.

#### Tuş dinleyicileri ve başlangıç
Tab basılı tutulurken skor tablosunu gösterir; Escape (kilitli değilken) `room.leave()` sonra `leave` çağırır; `beforeunload` room'dan ayrılır. Başlangıç, formu kayıtlı ayarlardan doldurur (varsayılan URL `http://127.0.0.1:4000`), `Arena` oluşturur ve kare döngüsünü başlatır.

### `Ansekai/SDKs/web/examples/fps/arena.js` — ortak harita sayıları

Yalnızca sabitler. Aynı kutular `arena.luau` tarafından `start` işleyicisinde fizik dünyasına eklenir, bu yüzden buradaki bir duvar oradaki bir atışı da durdurur. Kutu = `at` (merkez) + `size` (tam boyut), metre, y yukarı, zemin 0'da.

#### `size = 64`
Zemin genişliği; duvarlar kenarlarında durur.

#### `boxes`
13 kutu: 4 duvar, 1 kule, 4 siper, 2 sandık, 2 sütun (`kind`, game.js içinde rengi seçer).

#### `eye = 1.6`, `radius = 0.35`, `speed = 6.5`, `bounds = 31`, `fireEvery = 0.12`, `range = 120`
Göz yüksekliği; oyuncu yarıçapı; yürüme hızı (room, geç gelen bir paket için pay bırakarak 8 m/sn'ye izin verir); ortadan ne kadar uzağa yürünebileceği (room 31'e sıkıştırır, clamp); atışlar arası saniye (room daha hızlısını reddeder); atış uzunluğu. Buradaki bir sayıyı değiştirirseniz `arena.luau`'yu da değiştirin.

### `Ansekai/SDKs/web/examples/fps/arena.luau` — room kodu (Kumi tarafından üretilmiş)

İlk satır, bunun bir graftan Kumi tarafından üretildiğini söyler ve dosya her kayıtta yeniden yazılır, bu yüzden bu dosyayı değil grafı (`arena.kumi.json`) değiştirin. `value4`, `result95` gibi değişken adları üretilmiştir. `arena` adlı bir room template'idir.

#### Üst yerel değişkenler
`world`, `players`, `spawns`, `fragLimit = 15`, `from`, `direction`, `reach`, `damage`, `ends`.

#### `ansekai.start`
Sıfır yerçekimli bir fizik dünyası oluşturur (`ansekai.physics.world`), 13 statik kutuyu `addBox` ile ekler ve 8 doğma noktası ekler.

#### `ansekai.on("join")`
Oyuncuyu `players` tablosuna rastgele bir doğma noktasında, hp 100, 0 öldürme, 0 ölüm, canlı, ad "Player" olarak koyar.

#### `ansekai.on("leave")`
Oyuncuyu kaldırır, `ansekai.history.forget(player)` çağırır ve room state'inden `players/<id>` değerini siler.

#### `ansekai.on("message")`
`message.kind` değerine göre:
- `hello`: ad en fazla 16 karakterse adı ayarlar.
- `move`: canlıysa ve yatay adım en fazla `8 * max(dt, 0.05) + 0.75` ise x, y, z değerlerini sıkıştırarak kabul eder (x, z +-31'e, y 0..2.5'e); yaw/pitch ve hareket zamanını her zaman saklar.
- `shoot`: canlı ve bekleme süresini geçmiş (bir sonraki atış zamanını +0.12 sn ayarlar); uzunluğu 0.001'den büyük bir yön gerekir; onu normalleştirir; başlangıç noktası oyuncunun konumu artı göz +1.6'dır; statik dünyaya ışın atar (raycast) ve istemcinin söylediği zamanda (`message.at`) kayıtlı geçmişe `{ player = player }` ile (atan kişiyi atlamak için) ışın atar (`ansekai.history.raycast`). Duvardan önce bir oyuncuya isabet edilirse hasar 34'tür, `head` için 100. Atan kişiye bir `hit` mesajı gönderir; hp 0 olursa ölü işaretler, ölüm ve öldürme ekler, 2.5 sn içinde yeniden doğma, kurbanın geçmişini unutur, Player Data'da kills/deaths için `ansekai.data.increment` yapar ve `kill` yayınlar (broadcast). Her zaman bitiş noktasıyla `shot` yayınlar. `fragLimit` öldürmeye ulaşılınca: wins +1, `round` yayını, herkesi sıfırlar (ölü, 4 sn sonra yeniden doğma).
Sınır durum: `message.at` ve `direction` istemciden gelir ve burada tür denetimine tabi tutulmaz (belirsiz: bu çalışmadan önce SDK'nın/room'un biçimi doğrulayıp doğrulamadığı).

#### `ansekai.tick`
Her tick: ölü oyuncuları zamanları geldiğinde yeniden doğurur (rastgele doğma noktası, hp 100); canlı oyuncular için hitbox'ları geçmişe kaydeder (+1.6 yüksekliğinde yarıçapı 0.25 olan kafa küresi, +0.35 ile +1.1 arasında yarıçapı 0.35 olan gövde kapsülü); ve `players/<id>` room state'ini konum, yaw, pitch, hp, kills, deaths, alive, name ile ayarlar. İstemciler yalnızca değişiklikleri alır.

### `Ansekai/SDKs/web/examples/fps/profile.luau` — Kumi'den plugin

Bu da üretilmiştir. `ansekai.rpc("profile")`, `ctx.player` oyuncusunun Player Data'sından `kills`, `deaths`, `wins` değerlerini okur (varsayılan 0) ve döndürür. `app.js` içindeki `showRecord` bunu çağırır.

### `Ansekai/SDKs/web/examples/fps/serve.mjs` — statik sunucu

basic-site'takiyle aynı. Port 5175, başlangıç `/examples/fps/`. Yorum, Three.js'in bir CDN'den geldiğini ekler (game.js içindeki `import * as THREE from "three"` satırına bakın; `index.html` içindeki bir import map ile çözülür, bu bölümde değildir).

### `Ansekai/SDKs/web/examples/fps/game.js` — Three.js çizimi ve yürüme

`Arena` sınıfını dışa aktarır. Yalnızca çizer ve yerel oyuncuyu hareket ettirir; ağ işleri app.js'tedir.

#### `gravity = 22`, `jump = 7.2`, `colors`, `teamColors`
Fizik sayıları; kutu türüne göre renkler; sekiz avatar rengi.

#### `colorOf(id)`
Kimlik dizgisini `teamColors` renklerinden birine özetler (hash), böylece bir oyuncu hep aynı renkte olur.

#### `floorTexture()`
256x256 bir canvas üzerinde bir karo çizer, tekrarlayan bir `CanvasTexture` yapar (`size/4` tekrar).

#### `nameTag(text)`
Bir canvas'tan yuvarlak köşeli etiketli bir sprite (ad 16 karaktere kesilir), her şeyin üzerine çizilir (`depthTest: false`).

#### `lerpAngle(from, to, amount)`
Açıları en kısa yoldan interpole eder.

#### `class Arena`
- `constructor(host)`: renderer (piksel oranı en fazla 2, yumuşak gölgeler), sahne (sis), kamera (`rotation.order = "YXZ"`), `boxes` içinden min/max olarak katı kutular, `player` durumu (konum, düşme, yerde olma, yaw, pitch), tuş kümesi, `others` haritası, `effects`, `alive=false`. `build`, `listen`, `resize` çağırır.
- `build()`: ışıklar (hemisphere + gölge düşüren güneş), zemin, kutu başına bir mesh ve kameraya bağlı silah (namlu, gövde, kabza, namlu ışığı).
- `listen(host)`: yeniden boyutlandırma, tuşlar, blur, tıklama (işaretçi kilidi), fare hareketi (yaw/pitch, pitch +-1.45'e sıkıştırılır, hassasiyet 0.0022), fare basma/bırakma (`firing` ayarlar) için pencere dinleyicileri. `host` değerini saklar.
- `get locked`: işaretçi canvas üzerinde kilitliyse true.
- `resize()`: renderer'ı ve kamerayı host'a göre boyutlandırır.
- `place(at)`: oyuncuyu bir doğma noktasına koyar, düşmeyi sıfırlar, ortaya bakar.
- `move(dt)`: canlı değilse hiçbir şey yapmaz. WASD yaw'a göre, çapraz hareket normalleştirilir, `speed` m/sn, yerdeyken Space ile zıplama, yerçekimi, y 0'da zemin, ardından x ve z sırayla `blocked` ile, böylece oyuncu duvarlarda kayar.
- `blocked(position)`: oyuncu dairesi, oyuncunun ayaklarından yüksek herhangi bir kutuyla çakışıyorsa true.
- `aim()`: kameranın bakış yönü (Vector3).
- `eye()`: göz yüksekliğindeki kamera konumu.
- `fire()`: geri tepmeyi ve namlu parlamasını başlatır.
- `tracer(from, to, own)`: 0.14 sn boyunca sönen bir çizgi ve bir kıvılcım.
- `avatar(id, name)`: diğer oyuncunun modelini ve ad etiketini (bir kez) oluşturur ya da günceller.
- `show(id, moment, name)`: bir avatarı bir Timeline anından `{ before, after, amount }` doğrusal karışımla yerleştirir; ölü oyuncular yatar (rotation z); iki anlık görüntü de ölüyse gizlenir.
- `forget(id)`: bir avatarı kaldırır. (Geometri burada dispose edilmez.)
- `draw(dt)`: kamera güncellemesi, silah sallanması ve geri tepme, efektleri söndürme ve eskileri kaldırma (geometri ve materyali dispose ederek), render.
Sınır durum: `this.firing`, ilk fare basışına kadar tanımsızdır (undefined), bu false gibi davranır. Ayrıca `move` istemci tarafı çarpışma kullanır: room yürüme için duvar çarpışması yapmaz, yalnızca hızı ve sınırları kontrol eder (bkz. arena.luau).

### `Ansekai/SDKs/web/examples/open-world/app.js` — Driftwood Isles istemci mantığı

Ansekai ile konuşan her şey; `world.js` yalnızca çizer (sonraki bölüm).

#### `settingsKey`, `characterKey`, `template`, `colors`
`"ansekai.isles"`, `"ansekai.isles.character"`, template `"isles"`, 7 renk seçeneği.

#### `page`
DOM elemanları. `problems`, kodları metne eşler; `invalid_credentials`, `email_taken`, `region_not_allowed` dahil.

#### Durum
`ansekai`, `world` (World örneği, tembel olarak oluşturulur), `room`, `region`, `character` (`loadCharacter` içinden), `names`.

#### `show(view)`
Ekranlar: `connect`, `sign-in`, `character`, `playing`. Bölümleri buna göre gizler ve gösterir.

#### `say(text)`, `problemOf(error)`, `busy(button, work)`
Mesaj satırı; kullanıcı dostu hata metni; iş sürerken düğmeyi devre dışı bırakır, hatayı gösterir ve konsola yazar.

#### `loadCharacter()`
`localStorage`'ı okur, başarısız olursa `{}`.

#### `toast(text)`, `chatLine(text, note)`, `setBag(kind, count)`, `updatePeople()`
2.7 sn'lik bir açılır bildirim; bir sohbet satırı (en fazla 8 tutulur); "bump" animasyonlu çanta sayaçları (`offsetWidth` okumak yeniden başlatmayı zorlar); oyuncu sayısı.

#### `connect(settings)`
İstemciyi oluşturur; `auth.me()` bir oyuncu biliyorsa `pickCharacter`'a gider, değilse giriş ekranına.

#### `pickCharacter(player)`
Ad varsayılanı: kayıtlı ad, e-posta öneki ya da `Guest <kimliğin ilk 4 karakteri>`. Renk yoksa rastgele renk. Renkleri çizer, ekranı gösterir, sonra `rooms.nearestRegion()` (her bölgenin bir sunucusuna ping atar) ve nereye ineceğinizi gösterir; başarısızlıkta hata metni.

#### `drawColors()`
Renk düğmelerini kurar.

#### `findIsle()`
`rooms.list({ template, region })`, dolu olanları çıkarır, en dolu olanı seçer, yoksa `rooms.create(template, { region, data: { seed: 7 } })`. `data`, `isles.luau` içinde `ansekai.room.data.seed` olarak okunur.

#### `setSail()`
Karakteri kaydeder, bir ada bulur, katılır, `World`'ü bir kez, `room.send` ile mesaj gönderen `move(x,z,a)` ve `pick(id)` geri çağrılarıyla oluşturur (hatalar yok sayılır), yeri ve protokolü gösterir (`room.protocol`), `message`, `closed`, `kicked`, `lost` olaylarını kaydeder (her biri `leftIsle` çağırır), `{ t:"hi", name, color }` gönderir, oynama ekranını gösterir.

#### `leftIsle(title, text)`
Room'u ve world'ü temizler, "gone" kartını gösterir.

#### `onMessage(message)`
`message.t` üzerinde switch: `welcome` (kurulum, adlar, çanta, selamlama), `joined`, `left`, `state` (`message.p`), `item`, `picked` (eşyayı kaldır; benimse çanta ve toast), `chat`. Sonra `updatePeople`. Bunları `isles.luau` yazar.

#### İşleyiciler
Bağlantı formu (bağlan, sonra ayarları yalnızca başarıda kaydet); hesap formu (`event.submitter.value` değerine göre kayıt ya da giriş); misafir; karakter formu (`setSail`); çıkış; forget (ayarları sil, yeniden yükle); "again" düğmesi; sohbet odak/odak kaybı `world.typing` değerini değiştirir; Enter sohbeti açar, Escape kapatır; sohbet gönderimi `{ t:"chat", text }` gönderir.

#### Başlangıç
Kayıtlı ayarları okur (try/catch); url ve anahtar varsa formu doldurur ve bağlanır, yoksa bağlantı ekranını gösterir.

### `Ansekai/SDKs/web/examples/open-world/isles.luau` — "isles" room template'i (elle yazılmış)

`isles` adlı bir room template olarak yapıştırın ve yayımlayın. Her room, adaların tek bir kopyasıdır.

#### Sabitler
`kWorldEdge = 120`, `kMaxStep = 4`, `kReach = 3.5`, `kRespawn = { shell = 20, crystal = 60 }`, `kChatLength = 120`.

#### Durum
`players`, `items`, `clock`, `moved`, `seed`: `ansekai.room.data.seed` ya da 7.

#### `random(low, high)`
Küçük bir deterministik üreteç (çarpan 16807, modül 2147483647), böylece aynı seed her kopyada aynı eşya yerlerini verir.

#### Eşya oluşturma döngüsü
36 eşya: her 4'üncü `crystal`, 8 ile 34 arası uzaklıkta (tepeler), diğerleri `shell`, 44 ile 56 arası (kumsallar), 0.1'e yuvarlanır.

#### `item_list()`, `player_list()`, `clean_name(text)`
Yeniden büyümeyi beklemeyen eşyalar; düz tablolar olarak oyuncular; kontrol karakterleri ve `<` `>` kaldırılmış, en fazla 20 karakter, varsayılan "Drifter" olan ad.

#### `ansekai.on("message")`
- `hi`: Player Data'dan kayıtlı `spot` değerini okur, rengi bir hex deseniyle kontrol eder, oyuncuyu oluşturur (spot yoksa güney kumsalında rastgele başlangıç), oyuncuya `welcome` gönderir (eşyalar, oyuncular, çanta) ve `joined` yayınlar.
- `hi` göndermemiş olan herkes yok sayılır.
- `move`: yalnızca sayılar; `kMaxStep` üzerindeki bir adım yok sayılır; kenara sıkıştırır; `moved` işaretler.
- `pick`: eşya var olmalı ve beklemede olmamalı; `kReach`'ten uzaksa `far` mesajı verir; değilse `back` değerini `clock + respawn` yapar, `ansekai.data.increment(player, kind, 1)` yapar ve `picked` yayınlar.
- `chat`: kontrol karakterleri boşluk olur, 120'ye kesilir, `chat` yayınlanır.

#### `ansekai.on("leave")`
`spot` değerini Player Data'ya kaydeder, oyuncuyu kaldırır, `left` yayınlar.

#### `ansekai.tick`
`clock` değerini ilerletir; `back` zamanı geçen eşyalar geri gelir (`item` yayını); biri hareket ettiyse `p[id] = {x, z, angle}` ile tek bir `state` yayınlar (sakin bir dünya hiçbir şey göndermez).

### `Ansekai/SDKs/web/examples/open-world/serve.mjs` — statik sunucu

basic-site'takiyle aynı, port 5174, başlangıç `/examples/open-world/`.

## Ayarlar, sabitler ve sınırlar

| Ad | Değer | Anlamı |
|---|---|---|
| basic-site `settingsKey` | `ansekai.example` | URL + game key'in localStorage anahtarı |
| fps `settingsKey` | `ansekai.ridgeline` | aynısı, fps için |
| isles `settingsKey` / `characterKey` | `ansekai.isles` / `ansekai.isles.character` | kayıtlı bağlantı / karakter |
| `statusMs` | 1000 | yol yenileme |
| lobby `maxMessages` | 30 | gösterilen mesajlar |
| ui `maxLines` | 40 | etkinlik günlüğü satırları |
| `clientVersion` | 1.0.0 | `config/version` ile karşılaştırılır |
| storage URL `expiresIn` | 3600 sn | private dosya bağlantısının ömrü |
| realtime list `limit` | 50 | sayfa boyutu |
| serve portları | 5173 / 5175 / 5174 | basic-site / fps / open-world (env `PORT` geçersiz kılar) |
| fps `sendEvery` | 1/30 sn | move mesajı hızı |
| fps `fireEvery` | 0.12 sn | atış bekleme süresi (istemci ve room) |
| fps `range` | 120 m | atış uzunluğu |
| fps `speed` / room sınırı | 6.5 / 8 m/sn (+0.75 m pay) | yürüme |
| fps `bounds` | 31 | sıkıştırma (clamp) |
| fps `fragLimit` | 15 | bir turu kazanmak için öldürme |
| fps hasar | 34 gövde, 100 kafa | atış başına |
| fps yeniden doğma | 2.5 sn (ölüm), 4 sn (yeni tur) | |
| isles `kWorldEdge` / `kMaxStep` / `kReach` | 120 / 4 / 3.5 | sıkıştırma, hareket başına en büyük sıçrama, toplama mesafesi |
| isles `kRespawn` | shell 20 sn, crystal 60 sn | eşyalar |
| isles `kChatLength` | 120 | sohbet metni |
| isles ad / sohbet satırları | 20 karakter / 8 satır | |
| mine fiyatları | torch 10, pickaxe 25; başlangıç altını 20 | |

## Dikkat edilecek tuzaklar

- Bu örnekler `/dist/index.js` dosyasını içe aktarır. Önce SDK'yı derlemelisiniz, yoksa sayfa boş kalır. `serve.mjs` yalnızca `examples/` ve `dist/` klasörlerini sunar.
- Luau dosyaları panelde (plugin'ler/template'ler) tam adlarıyla yapıştırılıp yayımlanmalıdır: `profile`, template `arena`, template `isles`. Template "Players can open rooms" seçeneğine izin vermelidir. fps için Guest girişi açık olmalıdır.
- `arena.luau` ve `profile.luau` üretilmiştir; bunun yerine Kumi graflarını düzenleyin. Ayrıca `arena.js` sayıları grafla eşleşmelidir.
- İstemciye asla güvenmeyin: Luau tarafı hızı, erişim mesafesini ve bekleme süresini kontrol eder. JS tarafı yine de serbestçe hareket eder; kontroller bu yüzden vardır.
- Yeni bir anahtar için kahraman `version` değeri 0 olmalıdır; eski bir sürüm `version_conflict` verir.
- Bir plugin çalıştırmasındaki tüm yazmalar tek bir transaction'dır; `ansekai.fail(code)` bunları geri alır ve kod `AnsekaiError.code` olur.
- Diğer oyuncuların metnini her zaman `textContent` içine koyun (`element` yardımcısı), asla `innerHTML` içine değil.
- `startStorage` ve `startSave`/`startRunner`, içe aktarmada ya da başlangıçta DOM dinleyicileri kaydeder; basic-site'ta yeniden bağlanmak storage dinleyicilerini çoğaltabilir.
- basic-site'ta kayıtlı ayarlar try/catch olmadan ayrıştırılır.
- fps'teki loop'lar/room'lar ve kaldırılan anahtar işleme, `players/` anahtar önekini varsayar.

## Nasıl değiştirilir

1. **basic-site'a bir plugin düğmesi eklemek**: `mine.luau` içine `ansekai.rpc("name", ...)` ile bir fonksiyon ekleyin, yayımlayın, `index.html` içine bir düğme ekleyin ve `save.js` içine `dig` olanına benzeyen, `busy` içinde `ansekai.plugins.call("name", params)` çağıran bir işleyici ekleyin.
2. **fps arenasına yeni bir duvar eklemek**: `fps/arena.js` içindeki `boxes` listesine bir kutu ekleyin (yeni bir türse `game.js` içindeki `colors` listesine bir `kind` rengi de ekleyin), sonra aynı kutuyu Kumi grafına da ekleyin ki `arena.luau`, başka bir `world:addBox` ile yeniden üretilsin.
3. **open-world'e yeni bir room mesajı eklemek**: `isles.luau` içinde `ansekai.room.broadcast({ t = "..." })` ile gönderin, sonra `open-world/app.js` içindeki `onMessage`'a bir `case` ve `world.js` içine bir çizim yöntemi ekleyin.
4. **Yeni bir hata metni eklemek**: kodu örneğin `problems` nesnesine ekleyin (`fps/app.js` veya `open-world/app.js`); basic-site için `ui.js` içindeki `sayError`, SDK'dan gelen `error.message` değerini kullanır.
5. **Yeni bir örnek eklemek**: `serve.mjs` dosyasını yeni bir klasöre kopyalayın, `port` ve `start` değerlerini değiştirin, `/dist/index.js` içe aktaran `index.html` ve `app.js` ekleyin.
