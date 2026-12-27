# web-tests — bölüm 2: açık dünya çizicisi ve SDK test dosyaları

## Bu bölüm nedir

Önce birkaç kelime. **Ansekai** oyun arka ucudur (backend): bir ana sunucu (**main**) ile **node** adı verilen diğer sunuculardan oluşur. Her oyun bunlardan birinde yaşar, buna oyunun **home**'u (yuvası) denir. **Tsunagi**, Ansekai'nin altındaki io_uring ağ motorudur. **Module** (modül), arka ucun tek bir servisidir (auth, data, cache, storage, realtime, rooms, plugins, content). **Room** (oda), sunucunun yönettiği küçük bir canlı maçtır. **Plugin** (eklenti), sunucuda çalışan ve istemcinin adıyla çağırabildiği bir Luau betiğidir. **Web SDK** (`@ansekai/web`, repo Ansekai-Web) JavaScript istemci kütüphanesidir. `createClient` bir istemci (client) üretir. **Connection** (bağlantı), bir modülün çağrılarının gittiği yoldur: düz `http`, `websocket`, `webtransport` ya da Node'da `tcp`/`udp`.

Bu bölümde iki tür dosya var. Birincisi `examples/open-world/world.js`: "Isles" demosunun (küçük bir çok oyunculu ada oyunu) three.js ile çizim yapan yarısı. Yalnızca çizer. Ansekai ile konuşan her şey yanındaki `app.js` içindedir. İkincisi `test/` klasöründeki test dosyaları, alfabetik sırayla: `auth`, `browser`, `cache`, `content`, `data`, `files`, `home`, `link`, `live`, `move.mjs`, `realtime`, `rooms`, `timeline`, `websocket`, `webtransport`. Bunlar SDK'yı gerçek bir sunucu olmadan kontrol eder: `createClient`'a hazır cevaplar döndüren sahte bir `fetch` (ya da sahte bir WebSocket) verirler.

Tüm test dosyaları `../dist/index.js` içinden (ya da `dist/wire.js`, `dist/transport.js`, `dist/errors.js` içinden) içe aktarım (import) yapar. Bu derlenmiş çıktıdır, bu yüzden önce build almak gerekir. `npm test`, `tsc && node --test "test/*.test.mjs"` komutunu çalıştırır. `move.mjs` dosyasının adı `.test.mjs` ile bitmediği için `npm test` onu hiçbir zaman almaz.

## Baştan sona nasıl çalışır

Sahte sunuculu testlerin hepsi aynı kalıbı izler:

```
test -> build fake fetch (answers by path) -> createClient({url, gameKey, storage: memoryStorage(), fetch})
     -> call ansekai.<module>.<method>()
     -> SDK calls fake fetch with POST /api/<module>/<action>, headers X-Ansekai-Key (+ Authorization: Bearer <token>)
     -> fake returns Response(status, JSON)
     -> test asserts on the return value, on the recorded calls, and on memoryStorage contents
```

Hemen her dosya sahte fetch'i `alone(fetch)` ile sarar. SDK önce oyunun home sunucusunun nerede olduğunu öğrenmek için `GET /api/network/home` isteği yapar. `alone` buna 404 cevabı verir; bu "eski sunucu, işaret edildiğin yerde kal" anlamına gelir. `home.test.mjs` tam olarak bu sorguyu test ettiği için `alone` kullanmaz.

Açık dünya çizicisinin akışı:

```
app.js: new World(canvas, {move, pick})  -> World builds scene, terrain, scenery, water, starts the animation loop
server "welcome" message -> world.welcome(state, me)   (clears, adds me, items, players)
server "state" message   -> world.state(players)       (sets targets for others, corrects me if far off)
server item/player/chat  -> addItem/removeItem/addPlayer/removePlayer/say
each frame: frame() -> moveWater, spin items, ease others to targets, moveMe (input, move events, camera), render
```

## Dosyalar

### `examples/open-world/world.js` — adaların, avatarların, eşyaların three.js ile çizimi ve yerel oyuncu hareketi

Buradaki test olmayan tek dosya. `three` kütüphanesini içe aktarır ve `heightAt` ile `World` sınıfını dışa aktarır. Arazi ve ağaçlar, saf (pure) bir yükseklik fonksiyonundan ve bir hash'ten gelir; böylece sunucu hiçbir harita göndermeden her ekran aynı araziyi çizer. Çağıranlar: `examples/open-world/app.js`, `World`'ü içe aktarır ve `playerCount`, `welcome`, `state`, `say` ile yapıcıyı (constructor) kullanır (grep ile doğrulandı). `heightAt` dışa aktarımını `app.js` kullanmaz (yalnızca `world.js`'in kendisi kullanır).

#### Sabitler `walk`, `run`, `gravity`, `jumpSpeed`, `deepWater`, `pickReach`
Hareket sayıları: yürüme hızı 7, koşma 12, yerçekimi 28, zıplama hızı 9, oyuncunun basabileceği en düşük zemin yüksekliği (-1.4) ve bir toplamanın (pick) ne kadar uzağa yettiği (2.6). `pickReach` bilerek odanın izin verdiğinden kısadır, "böylece gecikme yüzünden toplama asla başarısız olmaz" (koddaki yorum). Aşağıdaki tabloya bakın.

#### `hash(x, z)`
İki sayıdan 0 ile 1 arasında ucuz bir sahte rastgele sayı üretir: `sin(x*127.1 + z*311.7) * 43758.5453`, kesir kısmı alınır. Aynı girdi her zaman aynı çıktıyı verir. `noise` tarafından, `makeScenery` tarafından (nesnelerin nereye konacağı) ve `place` tarafından (dönüş) kullanılır. Yan etkisi yoktur.

#### `noise(x, z)`
Değer gürültüsü (value noise): noktanın çevresindeki ızgara karesinin dört köşesindeki hash değerlerini alır ve yumuşak bir eğriyle (`fx*fx*(3-2*fx)`) harmanlar. 0..1 arasında yumuşak bir sayı döndürür. Tepeler için `heightAt` çağırır.

#### `smoothstep(low, high, value)`
`(value-low)/(high-low)` değerini 0..1 aralığına sıkıştırır ve `t*t*(3-2t)` uygular. 0'dan 1'e yumuşak bir basamak verir. `heightAt` kullanır. Uç durum: `low == high` ise sıfıra bölme olur (burada böyle kullanılmaz).

#### `islets`
Üç küçük adanın listesi, her biri `[merkezX, merkezZ, yarıçap]` biçiminde: `[92,-40,16]`, `[-88,-62,13]`, `[-30,96,11]`.

#### `heightAt(x, z)` (dışa aktarılır)
Bir noktanın altındaki zemin yüksekliği; deniz 0'dadır. Adımlar: merkeze uzaklık; tepeler = iki gürültü oktavı (0.035 ölçeğinde 0.65, 0.09 ölçeğinde 0.35); `land` uzaklık 42 ile 76 arasında 1'den 0'a söner; ana ada yüksekliği `land * (1.8 + hills*9 + 11*exp(-d^2/500))` eksi `(1-land)*7` (deniz tabanı). Sonra her küçük ada `max` ile yüksekliği artırabilir. Bir sayı döndürür, 0'ın altı deniz tabanıdır. Saf fonksiyondur, yan etkisi yoktur. Bu dosyadaki arazi, doğal ortam (scenery), eşya, avatar, hareket ve kamera kodları çağırır. Sunucu haritayı hiç göndermediği için, bununla uyuşmak isteyen her kod aynı fonksiyonu kullanmalıdır.

#### Renkler `sand`, `grass`, `deep`, `rock`, `snow`, `seabed`
`THREE.Color` nesneleri: `#ecd3a0`, `#7fbf6a`, `#5e9f58`, `#a49a8c`, `#f4f1ea`, `#d9c08c`.

#### `colorAt(height, color)`
Bir yükseklik için arazi rengini `color` içine yazar: 0.2'nin altı deniz tabanı; 1.6'nın altı kum; 7'nin altı çimen, koyu yeşile harmanlanır; 12.5'in altı koyu yeşil, kayaya harmanlanır; üstü kaya, 2 birim boyunca kara harmanlanır. Aynı `color` nesnesini döndürür (yeni nesne ayırmamak için onu değiştirir). `makeTerrain` çağırır.

#### `makeTerrain()`
160 x 160 segmentli 320 x 320'lik bir düzlem kurar, onu yatırır, her köşe noktasının (vertex) yüksekliğini `heightAt` ile ayarlar, köşe başına renk niteliğini (attribute) `colorAt` ile doldurur, normalleri hesaplar, indekssiz hale çevirir (böylece düz gölgelendirme yüzeyleri gösterir) ve gölge alan, `MeshStandardMaterial` (vertexColors, flatShading, roughness 0.95) kullanan bir `Mesh` döndürür. `World` yapıcısında bir kez çağrılır.

#### `makeScenery()`
Üç `InstancedMesh` kümesinden oluşan bir `Group` döndürür: ağaç gövdeleri, ağaç tepeleri (koniler), taşlar. 300 genişliğindeki bir kare üzerinde `hash(index, 1)` ve `hash(index, 2)` ile 900 aday nokta dener. Bir nokta, yüksekliği 2 ile 9.5 arasındaysa ve `(0, 46)` noktasından (iniş yeri, yani doğma noktasında ağaç durmasın diye) 6'dan fazla uzaktaysa ağaç olur. Ağaçlar 220'de durur. Aksi halde, 0.4'ün üstündeyse ve `hash(index,4) > 0.7` ise taş olabilir (en fazla 70). İçteki `place(mesh, list, lift)` her öğe için bir matris yazar (rastgele yön açısı (yaw), ölçek, `lift*size` kadar yukarı kaldırma), gölgeleri açar ve mesh'i gruba ekler. Tüm girdiler hash olduğu için her ekranda aynı sonuç çıkar. Her `World` için bir kez çalışır.

#### `makeWater()`
90 x 90 segmentli 900 x 900'lük bir düzlem, saydam mavi bir malzeme (opacity 0.82). `moveWater` için özgün köşe konumlarının bir kopyasını `mesh.userData.base` içinde saklar.

#### `moveWater(water, time)`
Her köşenin yüksekliğini, konum ve zamanın bir sinüsü ile bir kosinüsünün toplamı olarak ayarlar (her biri 0.12 genlik) ve `needsUpdate` işaretler. Yalnızca görseldir. Her karede `frame` içinden çağrılır. Maliyet, kare başına köşe sayısıyla (91 x 91 köşe) artar.

#### `nameTag(name, color)`
256 x 64'lük bir canvas üzerine yuvarlak köşeli bir etiket çizer (oyuncunun renginde bir nokta artı isim; metin 240 genişliğe sığacak şekilde sıkıştırılır) ve onu doku (texture) olarak kullanan bir `Sprite` döndürür; ölçeği 4 x 1, avatarın 3.1 üstündedir. Her çağrıda bir canvas ve bir doku oluşturur. `makeAvatar` çağırır.

#### `bubble(text)`
Sohbet balonu için aynı fikir: 512 x 96'lık canvas, metin 34 karakterden uzunsa 33 karaktere kesilip üç nokta eklenir, küçük bir kuyruğu olan beyaz yuvarlak kutu, 6 x 1.125 ölçekli sprite, 4.3 yükseklikte. `World.say` çağırır.

#### `makeAvatar(name, color)`
Kapsül gövdeli, oyuncunun renginde torus bir atkısı ve koni şapkası olan, gözler için koyu bir kutusu ve isim etiketi bulunan bir `Group`. Gövde ve şapka gölge düşürür. Kendim için `welcome` içinde, diğerleri için `addPlayer` içinde çağrılır.

#### `makeItem(kind)`
Toplanabilir bir nesne (pickable) için mesh döndürür: `"crystal"` parlayan camgöbeği bir sekizyüzlüdür (octahedron); diğer her tür pembe açık bir konidir (öteki eşya türü, bir deniz kabuğu (shell), için kullanılır). (belirsiz: o diğer türün adı bu dosyada yok.) Gölge düşürür. `addItem` çağırır.

#### sınıf `World`
Çizici (renderer), sahne, kamera, tüm avatarlar ve eşyalar, girdi ve yerel hareket onundur.

##### `constructor(canvas, events)`
`events`, `app.js`'in verdiği `move(x, z, angle)` ve `pick(id)` içeren bir nesnedir. Bir `WebGLRenderer` (piksel oranı en fazla 2, yumuşak gölgeler), arka plan ve sis rengi `#9fd3e6` olan bir sahne, bir perspektif kamera (fov 55, far 600), bir güneş (2048 gölge haritalı yönlü ışık, gölge kutusu +-60) ve bir yarıküre ışığı kurar, sonra arazi, doğal ortam ve suyu ekler. Durum alanları: `me`, `myId`, `others` (id'den avatara Map), `items` (id'den mesh'e Map), `keys` (tuş kodlarının Set'i), `yaw`, `pitch` 0.42, `distance` 13, `velocityY`, `lastSent`, `asked` (eşya id'sinden son toplama zamanına Map), `clock`, `typing`. Sonra `listen`, `resize` çağırır ve `frame` çağıran `renderer.setAnimationLoop`'u başlatır. Yan etki: tarayıcı gerekir (`window`, `document`, WebGL).

##### `listen(canvas)`
Dinleyicileri (listener) ekler. `resize` yeniden boyutlandırır. `keydown`, `this.typing` true iken yok sayılır (böylece sohbet mesajı yazmak sizi yürütmez), aksi halde tuş kodunu ekler; `E` tuşu `pickNearest(Infinity)` çağırır. `keyup` tuşu kaldırır; `blur` hiçbir şey takılı kalmasın diye tüm tuşları temizler. Canvas üzerinde işaretçiyle sürükleme kamerayı döndürür: piksel başına 0.006 yaw, piksel başına 0.004 pitch, 0.12..1.2 aralığına sıkıştırılmış (işaretçi yakalama (pointer capture) kullanır). Tekerlek `distance` değerini değiştirir, 6..30 aralığına sıkıştırılmış. `window` üzerindeki dinleyiciler hiçbir zaman kaldırılmaz (sayfa başına tek bir World varsayılır).

##### `resize()`
Çizici boyutunu pencereye ayarlar (CSS'e dokunmadan), kamera en-boy oranını ve izdüşümünü (projection) günceller.

##### `welcome(state, me)`
Oda tüm dünyayı gönderdiğinde çağrılır (`app.js`, welcome mesajında). `clear()` çağırır, `state.you` değerini `myId` olarak hatırlar, avatarımı `me.name`, `me.color` ile kurar, onu zeminde `state.x`, `state.z` konumuna koyar, kara tarafına çevirir, kamera kayarak değil zıplayarak yerleşsin diye `placed = false` yapar, sonra `state.items` içindeki her eşyayı ve `state.players` içindeki her oyuncuyu ekler (her biri yalnızca dizi (array) ise).

##### `clear()`
Diğer tüm avatarları, eşyaları ve benimkini sahneden kaldırır ve map'leri boşaltır; `me` null olur. Not: `myId`, balon zamanlayıcılarını (timer) ve `asked` değerini temizlemez.

##### `addPlayer(player)`
Beni ve zaten bilinenleri yok sayar. Oyuncunun konumunda, dönüşü `player.a ?? 0` olan bir avatar yapar ve yumuşatma için `userData.target` saklar. `welcome` içinden çağrılır (ve biri katıldığında `app.js` içinden, belirsiz: bu görevde okunmadı).

##### `removePlayer(id)`
Varsa o avatarı sahneden ve map'ten kaldırır.

##### `state(players)`
`players`, id'yi `[x, z, a]` değerine eşler. Benim için: yerel konumum sunucununkinden 6'dan fazla uzaksa sunucuya çek (oda hareketlerimi kabul etmedi); aksi halde yerel tahminime (prediction) dokunma. Diğerleri için: yumuşatma hedefini ayarlar. Bilinmeyen id'ler yok sayılır.

##### `addItem(item)`
Eşya mesh'ini `item.x, item.z` konumunda zeminin 0.6 üstünde yapar, `id`, `kind`, taban yüksekliği ve sallanma (bobbing) için rastgele bir faz saklar, onu `items` ve sahneye ekler.

##### `removeItem(id)`
Mesh'i kaldırır ve ayrıca `asked` içindeki toplama isteğini de unutur.

##### `say(id, text)`
Benim ya da başka bir oyuncunun üstünde 5 saniyeliğine bir balon gösterir. Önce önceki balon ve zamanlayıcısı kaldırılır. Avatar bilinmiyorsa hiçbir şey yapmaz. Uç durum: avatar bu arada kaldırılırsa zamanlayıcı yine tetiklenir ama zararsızdır.

##### getter `playerCount`
Diğerleri artı, varsam bir. `app.js` bunu gösterir.

##### `pickNearest(reach)`
Bana en yakın eşyayı bulur (düz mesafe). `min(reach, pickReach)` içindeyse ve son 1000 ms içinde istenmediyse zamanı kaydeder ve `events.pick(id)` çağırır. Yani bir toplama mesajı eşya başına saniyede en fazla bir kez gider. `E` tuşu `Infinity` geçirir (o zaman yalnızca `pickReach` sınırlar); yürümek 1.6 geçirir (otomatik toplama).

##### `frame()`
Kare başına çağrılan callback. Delta zamanı 0.1 sn ile sınırlıdır (gizli bir sekme zıplamasın diye). Suyu hareket ettirir, eşyaları döndürür (crystal 1.6 rad/s, diğerleri 0.6) ve sallar, diğer her avatarı `blend = 1 - exp(-delta*12)` ile hedefine yaklaştırır (kare hızından bağımsız), en kısa açıyla döndürür ve yüksekliğini `heightAt` ile ayarlar ama asla -0.9'un altına indirmez. Ben varsam `moveMe` çağırır, sonra çizer.

##### `moveMe(delta)`
WASD/ok tuşlarını ileri/yan değerlerine okur, yürüme açısını kamera yaw'ından kurar, hız Shift ile `run`, değilse `walk` olur. Adım yalnızca hedef `deepWater` üstündeyse ve merkeze 118 içindeyse atılır. Yumuşak biçimde döner. Zıplama Space ile ve yalnızca yerdeyken olur, her karede yerçekimi uygulanır, asla zeminin altına inmez (en az -0.9). `pickNearest(1.6)` çağırır. `events.move` ile en fazla her 100 ms'de bir ve yalnızca 0.05'ten fazla hareket ettiysem ya da 0.05'ten fazla döndüysem hareket gönderir, değerler 2 ondalığa yuvarlanır. Son olarak kamerayı arkama yerleştirir (zeminden 1 yukarıda, en az 0.8), ilk kare dışında yumuşatılır, bana yöneltir ve gölgeler yakında kalsın diye güneşi benimle birlikte taşır. Yan etki: `events.move` üzerinden ağ çağrısı.

### `test/auth.test.mjs` — auth modülü: giriş, oturum saklama, hatalar, yeniden deneme, zaman aşımı, misafir

Önce yardımcılar: `alone`, `player`, `fakeServer(answers, headers)` (her çağrıyı `{path, ...init, headers}` olarak kaydeder; cevabı bir `Error` olan çağrı fırlatılır, yani ağ hatasını taklit eder; aksi halde verilen başlıklarla cevabın gövdesini ve durumunu döndürür) ve `client(answers, storage)`. Oturum saklama anahtarı `ansekai.key.session` (`ansekai.<gameKey>.session`).

#### `login keeps the session and sends the key`
Giriş oyuncuyu döndürür, `currentPlayer` ayarlanır, token kullanılabilir olur; çağrıda `X-Ansekai-Key` başlığı ve `/api/players/login` adresine `{email, password}` gövdesi vardır.

#### `a saved session comes back and goes with the token`
Bir istemcide kayıt ol, sonra aynı storage ile yeni bir istemci: `currentPlayer` null başlar, `me()` `Authorization: Bearer t` gönderir ve `currentPlayer`'ı doldurur.

#### `an unknown session ends without an error`
Sunucu 401 `not_signed_in` cevaplar: `me()` null döndürür ve saklı oturum silinir.

#### `an expired session says so once and signs out`
401 `token_expired`: `me()` o kod ve durumla reddeder (reject), oturum ve `expiresAt` temizlenir, storage temizlenir, dinleyiciye null bildirilir ve ikinci bir `me()` sessizce null döndürür (artık hata yok).

#### `login tells when the session ends`
Sunucudan gelen `expiresAt` bir `Date` olur.

#### `a session without an end has no date`
`expiresAt: null` değeri `null` verir.

#### `a server problem doesn't sign the player out`
Bir 500, `server_error` ile reddeder ama token kalır.

#### `a broken saved session is dropped`
Storage `not json` tutuyor: `me()` null döndürür ve kayıt kaldırılır.

#### `logout clears the device even if the server is gone`
Fetch `TypeError` fırlatır: `logout()` `network_error` koduyla reddeder ama yerel oyuncu ve storage yine de temizlenir.

#### `errors carry the code and the wait`
`retryAfter: 30` ile 429, `code`, `status`, `retryAfter` taşıyan ve mesajı `/Too many/` ile eşleşen bir `AnsekaiError` verir.

#### `a body that isn't JSON is still an error`
`<html>` gövdeli 502, `server_error` koduyla reddeder.

#### `a full server is asked again after its wait...`
`Retry-After: 0.01` ile iki 503 `busy` cevabı, sonra başarı: `guest()` 3 istekten sonra başarılı olur. Yani SDK, başlığı kullanarak 503'te yeniden dener.

#### `a server that stays full gives busy after a few tries`
Hep 503: tam olarak 4 istekten sonra `busy` ile reddeder (bir deneme artı üç yeniden deneme).

#### `a slow server times out`
Sahte sunucu hiç cevap vermez ama iptalde (abort) reddeder. `timeoutMs: 20`, `timeout` kodunu verir. Bekleme sırasında Node'u canlı tutmak için bir `setInterval` kullanılır (hiçbir soket açık olmadığından Node, zamanlayıcı tetiklenmeden çıkardı); sonra temizlenir.

#### `listeners hear every change and can leave`
`onChange` hemen mevcut değerle (null) çağrılır, sonra giriş ve çıkışta; döndürülen durdurma fonksiyonunu çağırdıktan sonra artık hiçbir şey duymaz. Beklenen liste: null, email, null.

#### `the url can end with a slash`
`http://game.test/` yine de `/api/players/login` çağırır (çift eğik çizgi yok).

#### `a client needs a url and a key`
Boş url, `createClient`'ın `AnsekaiError` fırlatmasına yol açar.

#### `a client that can't move stays on http and remembers the wish`
Cevap başlığı `X-Ansekai-Protocol: udp`: `preferredProtocol` `udp` olur ama `protocol` `http` kalır (bu testte geçiş başarısız olur) ve giriş bozulmaz.

#### `no header means http is the right road`
Hem `preferredProtocol` hem `protocol` `http` olur.

#### `a refused call still says where the module wants the client`
401 bile başlığı taşır, bu yüzden `preferredProtocol` `udp` olur. Sonunda `close()` çağırır.

#### `a guest becomes an account and stays signed in`
`guest()` (201), sonra `upgrade(email, password)` misafirin bearer token'ını `/api/players/upgrade` adresine gönderir, oyuncu hesap olur, token `g` olarak kalır, dinleyiciler hesabı görür.

#### `an upgrade needs a player`
Oturumsuz `upgrade`, `not_signed_in` ile reddeder ve hiçbir istek göndermez.

#### `an error that comes late from the session before leaves the new one alone`
`me` ve bir data çağrısı, başka bir misafir girdikten sonra `token_expired` ile cevaplanır: çağrı başarısız olur ve yeni oturum kalır.

#### `a sign in that a sign out or a newer one overtook signs nobody in`
Cevap bir `logout`'tan, sonra başka bir `guest`'ten sonra gelir: `aborted` fırlatır.

#### `an upgrade that ends late doesn't rename the player who is here now`
Eski misafirin cevabı yenisinde hiçbir şeyi değiştirmez.

#### `a forgotten password is set anew with a ticket and a code, without a session`
`forgotPassword("hero@example.com", "tr")`, `/api/players/forgot` adresine `{ email, locale: "tr" }` gönderir ve bileti verir. `resetPassword`, bileti, kodu ve parolayı `/api/players/reset` adresine gönderir ve bir şey döndürmez. Sonrasında kimse oturum açmış değildir.

#### `a code that is wrong is an error with its name`
`wrong_code` taşıyan 400, bu koda sahip bir `AnsekaiError` ile reddeder.

#### `a proven email changes the player and keeps the session`
Oturumsuz `verifyEmail`, `not_signed_in` ile reddeder. Girişten sonra bileti verir, `changeEmail` ise `{ ticket, currentCode }` döndürür ve `locale` olarak çalışma ortamının dilini gönderir. `confirmEmail`, bileti, kodu ve `currentCode`'u oturumun token'ıyla gönderir; oyuncu yenisidir, kayıtlı token kalır ve dinleyici yeni e-postayı duyar.

#### `me brings what changed on another device and tells no listener`
`me` cevabında `verified: true` vardır: `currentPlayer` ve kayıtlı oturum da bunu taşır, dinleyici ise yalnızca önceki oyuncuyu duymuştur.

### `test/browser.test.mjs` — `Connection`'ın bir tarayıcı yolunu nasıl seçtiği (webtransport / websocket / http)

`dist/transport.js` içindeki `Connection`'ı doğrudan kullanır. Fikir: TCP ya da UDP olarak ayarlanmış bir modül, bunun yerine tarayıcının kullanabileceği yolları adlandırır ("browser" listesi); bağlantı bunları sırayla dener. Yardımcılar: `settle()` 10 ms bekler (başka bir yola geçiş, ilk çağrıdan sonra arka planda olur); `road(protocol, answer)` `send` ve `close` içeren sahte bir yol yapar; `opener(failing)` `{asked, open}` döndürür, burada `open(protocol)` protokolü kaydeder ve `failing` içindeyse `AnsekaiError("network_error")` fırlatır. `Connection`'ın üçüncü argümanı, bu çalışma ortamının (runtime) açabildiği yolların listesidir.

#### `a browser takes webtransport for a udp module and falls back to the websocket`
Webtransport başarısız olur, bu yüzden istenen sıra `["webtransport","websocket"]`, `protocolOf("data")` `websocket`, `preferredProtocolOf("data")` `udp` kalır.

#### `only the websocket when the module names only that`
Yalnızca `["websocket"]` açılır.

#### `a browser without webtransport skips it`
Çalışma ortamı webtransport açamıyorsa yalnızca websocket istenir.

#### `a server that names nothing for browsers leaves them on http`
`browser` listesi yok: hiçbir şey açılmaz, hâlâ `http`.

#### `node reaches udp itself and ignores the browser list`
`udp` açabilen bir çalışma ortamı `udp` açar ve browser listesini kullanmaz.

#### `a module that only takes udp lets the browser in on its fallback and the call goes again there`
Http yolu, `protocol` ve `browser` taşıyan bir `AnsekaiError("wrong_connection", 403)` fırlatır. Bağlantı websocket açar ve çağrıyı orada yeniden gönderir; sonuç websocket'ten gelir ve `protocolOf("data")` `websocket` olur.

### `test/cache.test.mjs` — cache modülü

Yardımcılar: `alone`, `session`, `entry`, `client(answers)`. Girişe sahte sunucu otomatik cevap verir, diğer yollar `answers` içinden gelir.

#### `the cache needs a player`
Girişsiz `cache.get`, `not_signed_in` ile reddeder ve istek yapmaz.

#### `the tier and the end go to the server`
`set(key, value, {tier, ttl})`, `{key, value, tier, ttl}` değerini `/api/cache/set` adresine gönderir ve kaydı (entry) döndürür; `increment("hits", 2, {tier})`, `{key, by, tier}` değerini `/api/cache/increment` adresine gönderir.

#### `missing keys and taken keys are answers, not errors`
404 `key_not_found` üzerindeki `get` null döndürür (ve `shared: true` seçeneği gövdeye girer); 404 üzerindeki `delete` `false` döndürür; 409 `key_exists` üzerindeki `setIfAbsent` `false` döndürür ve `onlyIfAbsent: true` gönderir.

### `test/content.test.mjs` — yerelleştirme metinleri ve uzak yapılandırma (content modülü)

Yardımcılar: `bundle` (sürüm 3, dil `tr`, `{price}` yer tutuculu metinler, yapılandırma değerleri), her cevaba karar veren `answer(count, headers)` ile `client(answer, storage)`, ve `fresh()` (`ETag: "abc"` ile 200). Görülen storage anahtarı: `ansekai.content.key.tr` (`ansekai.content.<gameKey>.<language>`).

#### `texts and config of the language`
`load("tr-TR")` true döndürür, anahtar başlığıyla `/api/content?language=tr-TR` çağırır; `language` `tr` (sunucunun cevabı), `version` 3 olur. `text(key, vars, fallback)` `{price}` yerine koyar, yoksa anahtarın kendisini ya da yedek metni (fallback) döndürür. `has`, `config(key, default)`: sunucu değerini yalnızca türü varsayılanın türüyle eşleşirse döndürür (sayı varsayılan ve metin değeri varsayılana düşer); eksikse varsayılanı döndürür.

#### `the next start sends the etag and keeps the version on 304`
Aynı storage'lı ikinci bir istemci `If-None-Match: "abc"` gönderir; 304'te saklanan paket (bundle) kullanılmaya devam eder ve `load` true döndürür.

#### `offline the kept version stays, with nothing kept the game shows its own texts`
Ağ hatası: saklı paket varsa `load` true döndürür ve metinler çalışır; yoksa false döndürür ve yedek metin kullanılır.

#### `nothing published is no error and forgets an old version`
404 `no_content`: `load` false döndürür ve saklı paket silinir.

#### `a wrong key fails`
401 `invalid_key` o kodla reddeder.

#### `a game on another server is asked there`
`home` URL'li 421 `wrong_home`: çağrı `home.test` üzerinde tekrarlanır ve başarılı olur.

### `test/data.test.mjs` — data modülü ve plugins modülü

Yardımcılar yukarıdaki gibi; sahte sunucu ayrıca cevabın `headers` değerlerini de döndürür.

#### `data needs a player`
Girişten önce hiçbir istek yapılmaz.

#### `a read sends the token and gives the entry`
`data.get("gold")`, `Authorization: Bearer abc` ile `{key}` gönderir.

#### `a missing key is null, other errors stay errors`
404 `key_not_found` null verir; `set(..., {version: 1})` üzerindeki 409 `version_conflict` reddeder.

#### `the version and the other player go to the server`
`set`, `{key, value, version}` gönderir, `list({playerId})`, `{playerId}` gönderir ve kayıt dizisini döndürür, `increment("gold")`, `{key, by: 1}` gönderir (varsayılan adım 1).

#### `a session that the server ended signs the player out`
`data.list` üzerindeki 401 `token_expired`, `AnsekaiError` ile reddeder ve `auth.currentPlayer` null olur.

#### `every module keeps its own wish`
Data cevabındaki `X-Ansekai-Protocol: udp`: `preferredProtocolOf("data")` `udp` olur, `"auth"` ise `http` kalır.

#### `a plugin call sends the token and gives the result`
`plugins.call("buy", {item})`, `{name, params}` değerini `/api/plugins/call` adresine gönderir ve `result` alanını döndürür.

#### `a fail of a plugin arrives as an error with its code`
422 `not_enough_gold` o kod ve durumla reddeder.

#### `a public plugin works without a player`
`plugins.call` girişe ihtiyaç duymaz; `Authorization` başlığı gönderilmez.

#### `a plugin with its own settings gets its own road`
`X-Ansekai-Lane: plugin:1` başlığı ile bir protokol, o eklentiye kendi şeridini (lane) verir: `preferredProtocolOf("plugin:1")` `websocket` olur, `"plugins"` ise `http` kalır. (Burada "lane", SDK'nın bir yolu altında tuttuğu addır.)

### `test/files.test.mjs` — storage modülü (dosyalar)

Sahte sunucu `method`, `query` (arama parametreleri), `headers` ve ham `body` kaydeder; bir cevap `raw` metin olabilir.

#### `an upload needs a player and sends the bytes as they are`
Girişsiz, `not_signed_in` ile reddeder. Girişle: `upload(bytes, {name, access})`, `{name, access}` sorgusu, ham gövde ve baytlar için `Content-Type` `application/octet-stream`, metin (string) için `text/plain; charset=utf-8`, bir `Blob` için blob'un kendi türüyle `/api/storage/upload` adresine gider. `replace(id, blob)` `{id, name: ""}` sorgusunu kullanır.

#### `a download gives bytes and asks for a range`
`text(id)` gövdeyi döndürür; id sorgudadır; oyuncu yoksa `Authorization` başlığı gönderilmez (herkese açık dosyalar). `range: {offset: 10, length: 5}` ile başlık `Range: bytes=10-14` olur.

#### `errors keep their codes, a missing file is null`
404 olan bir `download`, `file_not_found` ile reddeder; 404 olan bir `info` null döndürür.

#### `links carry the address of the server`
`url(id, {expiresIn: 60})`, `/api/storage/url` adresine gönderir ve tam adresi `http://game.test/...` döndürür (tabanın sondaki eğik çizgisi ele alınır). `publicUrl("abc")`, istek yapmadan yerel olarak `.../api/storage/file?id=abc&key=key` kurar.

#### `changes need a player`
Girişsiz `delete` reddeder; `update(id, {access})`, `{id, access}` gönderir; `list({limit})`, `{files, next}` döndürür; `move(id, folder)`, `{id, folder}` gönderir; `folder` ile `upload` onu sorguya koyar.

### `test/home.test.mjs` — oyunun home sunucusunu bulma

`alone` kullanmaz; `network(servers)`, origin'e göre anahtarlanmış birkaç sunucunun sahtesidir ve her çağrının `origin+path` değerini kaydeder. Map'te olmayan bir sunucu `TypeError("fetch failed")` fırlatır (ölü bir sunucu gibi).

#### `the client asks where its game lives and goes there`
Önce verilen adreste `GET /api/network/home`, sonra dönen home üzerinde giriş; home, storage'da `ansekai.key.home` (`ansekai.<gameKey>.home`) altında, oyuna verilen adresle birlikte ve sondaki eğik çizgi olmadan saklanır.

#### `a remembered home works while the address the game was given is down`
Sorgu başarısız olur, çağrı kayıtlı home'a gider ve not kalır.

#### `a new start asks again and what the address the game was given says replaces the remembered home`
Kayıtlı home'un yerini cevaptaki alır; boş bir `home` ya da 404 çağrıları verilen adrese gönderir ve not silinir.

#### `a note of another address, of an older version or of another shape isn't used`
Böyle notlar silinir ve çağrılar verilen adreste kalır.

#### `an address counts only as http or https without a user, and as https when the game was given https`
İyi ve kötü değerlerle `serverAddress`.

#### `a home over plain http doesn't count for a game that was given https`
Sorguda, bir çağrının ve content'in 421'inde: oraya hiç istek gitmez, hata `wrong_home` olur.

#### `the server of a room names no home`
`fixed` seçeneklerin 421'i hiçbir şeyi taşımaz.

#### `a server that says the game is elsewhere sends the call there once`
Sorgu 404 verir, sonra giriş `home` ile 421 `wrong_home` alır; çağrı o home üzerinde bir kez tekrarlanır.

#### `a home that stops answering is asked about again, a read goes to the new one at once and a write the next time`
Home oyun çalışırken ölür. İstemci home'u özgün adrese sorar ve yenisini kaydeder. Bir okuma hemen oraya gider; bir yazma `unsure` ile başarısız olur, çünkü tarayıcı onun giden sunucuya ulaşıp ulaşmadığını söylemez, ve bir sonraki yeni home'a gider.

#### `a home that misses one call is kept while the address the game was given is down`
İkisi de bir kez cevap vermez: hata `network_error` olur, not kalır ve sonraki çağrı home'a gider.

#### `a game of the main stays on the address it was given`
Boş bir `home`, oyunun main üzerinde yaşadığı anlamına gelir: istemci verilen adreste kalır.

### `test/link.test.mjs` — testin sunucusuna karşı TCP ve UDP linkleri

`Peer` bir oturumun sunucu tarafıdır: `seal(counter, kind, id, body)` istenen sayaçla bir paket yapar, `open` istemcinin bir paketini okur, `alive(packet)` yeni bir linkin önce sorduğuna cevap verir, `http(ports)` fetch'i oturumu veren seçenekleri döndürür.

#### `a packet of the server counts once over udp, a late one still counts`
Sayaçlar 1, 4, 3, 2, 3, 2, 1, 0, 70, 7, 6, 7, 71: her biri bir kez sayılır, 6 ise 70'in 64 gerisinde ve çok geçtir.

#### `a message that can't be read ends neither the link nor the process, a length no packet has ends the link`
TCP üzerinden bozuk JSON, gürültü ve gövdesiz bir cevap: sonraki değişiklik yine gelir. 4 GiB'lık bir çerçeve linki kapatır ve `lost` çağrılır.

#### `a link over tcp that ends lets its calls go at once, a write says that it may have run`
Sunucu bir yazmanın ve bir okumanın altında kapatır: `unsure` ile `connection_lost`, ve `network_error`. Sonraki bir çağrı hemen reddedilir.

#### `a link the server forgot is left: after five quiet minutes, and after a call that heard nothing at all`
Saat beş dakika ilerler ve bağlantı `stale` olur. İlk sorudan başka hiçbir şeye cevap vermeyen bir sunucu: çağrı zaman aşımına uğrar ve sahibi `lost` duyar.

#### `a link takes no call before the server answered on it: not where every packet is swallowed, and not where only the big ones are`
Hiçbir şeye cevap vermeyen iki UDP portu ve bir TCP sunucusu: `openLink` birkaç saniyede `no_answer` ile biter, hiçbir çağrı gönderilmemiştir.

#### `a slow way to the server gets longer for the first answer`
Oturum bir saniye, cevap 2,3 saniye sürer: link vardır.

#### `a write that never left over tcp says so`
Sunucu hiçbir şey okumaz, bir yazmanın önünde 30 MB bekler ve bağlantı kopar: ikisi de `unsure` olmayan bir `network_error`'dur.

### `test/connection.test.mjs` — biri başarısız olduktan sonra bir modülün hangi bağlantıyı aldığı

`modules(open)` testin açıcısıyla bir `Connection`'dır, `browser(t, slow, info)` sahte bir `WebTransport`'u olan bir istemci, `skip(t)` saatini ilerletir. Testler: bir modülü reddeden bir cevap bağlantıyı diğerlerine bırakır, ağın yuttuğu biri bir dakika dolana kadar hiçbir modül için denenmez, tekrar tekrar sessiz kalan bir bağlantı her seferinde daha uzun dinlenir, bir kez geç gelen ilk cevap ve bir an ayakta olmayan bir sunucu WebTransport'u kapatmaz, ve ikinci bir dosya ilkini hattı dolu bir oturumdan koparmaz.

### `test/network.test.mjs` — başka bir ağ

Sayfa testin kendisidir: SDK'yı yüklemeden önce `addEventListener` ve `navigator.connection`'ı koyar. `offline`, `online` ve başka bir `type` duyulanı unutturur, yeni bir hız tahmini unutturmaz, ve bir değişiklikten sonraki yükleme yeniden sorar.

### `test/lost.test.mjs` — cevabı hiç gelmeyen çağrılar ve dosyalar
Cevabı hiç gelmeyen çağrılar ve dosyalar; testin ham sunucusuna ve bayt alıp kapanan bir `FileSocket`'e karşı.

#### `over http a write that reached the server goes once and says so, one that never left says that too`
Sunucu isteği alır ve kapatır: `connection_lost`, `unsure`, ve bir kez gelmiştir. Sunucu yokken sonraki `unsure` olmayan bir `network_error`'dur, Node hiç bağlantı açılmadığını bilir.

#### `a file that left whole goes once, one that didn't goes over http`
Soket son bayttan sonra kapanır: `connection_lost` ve ikinci yükleme yok. İlk parçadan sonra kapanır: dosya HTTP ile gider.

### `test/live.test.mjs` — gerçek bir sunucuya karşı testler (ayarlanmadıkça atlanır)

`ANSEKAI_URL` ve `ANSEKAI_KEY` ortam değişkenlerini okur; bunlar ayarlanmadıkça her testte `skip` vardır. Burada sahte `alone` yok.

#### `the whole auth flow on a real server`
Kayıt ol (`Date.now()` ile benzersiz e-posta), `me`, ikinci kayıt `email_taken` 409 verir, çıkış yap sonra `me` null olur, yanlış parola `invalid_credentials`, tekrar giriş, yanlış oyun anahtarı `invalid_key` 401 verir.

#### `the whole data flow on a real server`
Kayıt ol, eksik olanı `get` null verir, `version: 0` ile `set` sürüm 1 yapar, ikinci `version: 0` `version_conflict` verir, `increment` 5 sonra 7 verir, `list` `coins`, `hero` anahtarlarını verir, `delete`, `close()`.

#### `a change reaches a listener on a real server`
Ayrıca `ANSEKAI_PANEL` = `"<panelUrl> <gameId> <cookie>"` (boşlukla ayrılmış) gerekir. `write(path, value)` yardımcısı panelin `/api/game/realtime/set` adresine gönderir. Test `root/one` yazar, abone olur, 200 ms içinde `[1]` bekler ve `protocolOf("realtime")` değerinin `websocket` olmasını bekler, `root/two` yazar, `[1, 2]` bekler ve `realtime.get` 2 döndürür. Küçük yardımcı `later(ms)` bir uyku (sleep) fonksiyonudur. `t.after` istemciyi kapatır. Yan etki: hedef sunucuya gerçek veri yazar.

### `test/move.mjs` — elle çalıştırılan bir betik, otomatik test değil

Çalıştırma: `node move.mjs url panel-cookie game-id key` (kod argv'yi url, panel taban adresi, cookie, oyun id'si, oyun anahtarı olarak okur; baştaki yorum "url panel-cookie game-id key" der, yani kodda bir panel adresi argümanı vardır ama yorumda yoktur). Bir oyuncu kaydeder, sonra `auth` modülünün modunu panelde (`setMode`, `/api/game/module` adresine delivery `reliable`, encryption `chacha20_poly1305`, key exchange `tls` ile gönderir) sırayla `udp`, `tcp`, `udp`, `http` yapar ve her seferinden sonra `preferredProtocol`'ün moda eşit olduğunu ve `protocol`'ün onu izlediğini kontrol eder (istemci yollar arasında kendi kendine geçmelidir). Sonra hataların (`invalid_credentials`) ve çıkışın udp üzerinde hâlâ çalıştığını kontrol eder, `close()` çağırır ve protokolün `http`'ye döndüğünü kontrol eder. İlerleme satırlarını ve `ok` yazdırır. Gerçek bir sunucuya veri yazar. `npm test` tarafından çalıştırılmaz.

### `test/realtime.test.mjs` — sahte bir WebSocket üzerinde realtime modülü

#### sınıf `FakeSocket`
Bir WebSocket'in sunucu tarafını temsil eder. Statik `all` (açılan her soket) ve `answers` (yöntem başına, çağrıdan cevaba bir fonksiyon ya da cevap vermemek için `"silent"` metni). Yapıcı URL'yi kaydeder ve bir mikro görevde (microtask) `open` tetikler. `send(text)` JSON çağrısını kaydeder, cevabı bulur (varsayılan `{status: 200, body: {}}`) ve `{id, reply}` ile cevap verir. `push(change)` bir `realtime` sunucu olayı iletir (aksi belirtilmedikçe `deleted: false` ile). `close()`, `readyState` değerini 3 yapar ve `close` tetikler. Yeni bir bağlantının sorusu (`[]`) cevaplanır ve kaydedilmez.

Diğer yardımcılar: `node(path, value, version)`, `wait(ms)`, `client(fetch)`, ve `beforeEach` (soketleri sıfırlar, revizyon 1 ile varsayılan bir `realtime.subscribe` cevabı ayarlar, `FakeSocket`'i `globalThis.WebSocket` olarak yükler) ve `afterEach` (gerçeğini geri koyar).

#### `get works without a player and a missing path is null`
`realtime.get`, `Authorization` olmadan `/api/realtime/get` çağırır; 404 `path_not_found` null döndürür.

#### `set needs a player`
`not_signed_in` ile reddeder.

#### `subscribe opens a socket with the key in the address and shows what is there`
Abone olmak `ws://game.test/api/socket?key=the+key&module=realtime` adresini açar; `protocolOf("realtime")` `websocket`, `"auth"` `http` kalır; subscribe cevabındaki mevcut kayıtlar dinleyiciye `{path, value, deleted:false, revision}` olarak verilir.

#### `changes reach the right listeners once and old ones are dropped`
Dinleyiciler yol önekine (path prefix) göre çalışır (`config`, `config/version` ve `config/other` değişikliklerini duyar, `configs`'i duymaz). Aynı revizyonun tekrarı ve daha eski bir revizyon atılır. Yalnızca bir soket kullanılır.

#### `the last stop closes the socket, a listener that left hears nothing`
Son aboneliğin durdurma fonksiyonunu çağırmak soketi kapatır (readyState 3) ve protokol `http`'ye döner.

#### `one of two stops only asks the server to forget that path`
`params.path` ile `realtime.unsubscribe` gönderir ve soketi açık tutar.

#### `a lost connection comes back, listens again and reports what was deleted`
`setTimeout`'u taklit eder (mock). Kapanıştan sonra protokol `http`'ye düşer ve 1000 ms sonra (tick) yeni bir soket açılır ve yeniden abone olunur. Yeni anlık görüntü (snapshot) eskisiyle karşılaştırılır: değişen `a/1` bildirilir ve kaybolan `a/2`, `deleted: true` ve null değerle bildirilir.

#### `a ping shows a change that went missing`
`setInterval`'i taklit eder; 20000 ms sonra istemci `realtime.ping` gönderir; revizyon ilerideyse `since` = kendi revizyonu (1) ile `realtime.sync` gönderir ve dönen değişiklikleri iletir.

#### `a listen that stops and starts again at once hears every change and comes back after a cut`
Bir dinleyici bağlantısı gelmeden durur ve hemen başkası başlar, React'in geliştirmedeki effect'i gibi: tek soket kalır, değişiklikler gelir ve bir kopuşu yeni bir bağlantı izler.

#### `a listen that stops before its connection is there leaves none open`
Kimse için açılmayan soket kapatılır ve üzerinde hiçbir şey sorulmaz.

#### `another listener on a path starts with what is there now, the first one hears nothing twice`
Aynı yolda iki dinleyici, sonra ikisinin de duyduğu bir değişiklik.

#### `a change that got lost comes although another path was asked for after it`
`a` altındaki bir değişikliği kimse söylemez, sonra `b` dinlenir ve daha yeni revision'ı bilir: sonraki ping yine de `a`'nın durduğu yerden bir kez `realtime.sync` sorar.

#### `a game that counts from the beginning again is heard again`
Revision 90'dan 2'ye iner: her yol yeniden istenir ve küçük revision'lar sayılır.

#### `a call on the connection a module leaves still gets its answer`
Bir cevap, soket üzerinde bir yazma beklerken modülü HTTP'ye taşır: yazma cevabını orada alır, HTTP üzerinden gönderilmez ve ardından soket kapanır.

#### `a write whose connection broke says that the server may have done it, a read doesn't`
Soket ikisinin altında kapanır.

#### `a ping that gets no answer starts over, a refusal doesn't`
`sdk_disabled` (403) ile reddedilen bir ping soketi açık bırakır (bu bir cevaptır, sessizlik değil). (Başlık ayrıca cevap gelmemesinin bağlantıyı yeniden başlattığını da söyler; o yarısı burada test edilmez.)

#### `a server that wants http doesn't end a live connection`
`protocol: "http"` taşıyan bir cevap `preferredProtocolOf` değerini `http` yapar ama canlı soket açık kalır ve `protocolOf` `websocket` kalır.

#### `a module that refuses http moves the call to its connection and sends it again`
HTTP, `X-Ansekai-Protocol: websocket` başlığıyla 403 `wrong_connection` verir; SDK websocket açar ve çağrıyı orada yeniden gönderir; yalnızca bir HTTP isteği yapılmıştır.

#### `a connection that can't be reached gives the error once`
Aynı ret, bir Node istemcisinin burada ulaşamadığı `udp`'yi adlandırır: çağrı iki kez gönderilmez ve `wrong_connection` hatası yüzeye çıkar.

### `test/rooms.test.mjs` — rooms modülü (eşleştirme)

#### `rooms need a player`
`current` ve `join`, `not_signed_in` ile reddeder, istek yok.

#### `the current room comes from the server`
`rooms.current()`, bearer token ile `room` döndürür.

#### `a join that is refused gives its code`
409 `room_full`.

#### `a room on an address that doesn't count isn't joined, its ticket goes nowhere`
`https` üzerindeki bir oyun için `http`, adreste bir kullanıcı ve `wss`: `invalid_url`, o hosta hiç istek gitmez.

#### `a region is only measured at an address that counts`
Düz `http` üzerindeki bir probe atlanır, `https` probe'u olan bölge kazanır.

#### `a listener that throws stops neither the others nor the wait for a room`
Hata fırlatan bir dinleyiciyle `auth.onChange` ve `onAssigned`: giriş ve diğer dinleyici çalışır, hatalar `console.error`'a gider.

#### `onAssigned tells about a room once`
`/api/rooms/current` adresini yoklar (poll) (test 2100 ms bekler, yani yoklama aralığı en fazla yaklaşık 2 saniyedir, belirsiz: kesin değer SDK kaynağında). Bir oda ortaya çıktığında callback bunu bir kez duyar; stop bunu bitirir.

#### `match waits in the closest region until a room opens`
`match("arena")` `/api/rooms/regions` adresini sorar, varsayılan bölgeyi seçer (`Europe`, çünkü ölçüm (probe) boştur), `{template: "arena", region: "Europe"}` değerini `/api/rooms/match` adresine gönderir, sonra bir oda görünene kadar `current` yoklar; odayı döndürür.

#### `a stopped match leaves the line`
`signal`'i iptal etmek `aborted` ile reddeder ve SDK `/api/rooms/cancel` adresine gönderir.

#### `a wait in line stops while a call of it is on its way`
Oda sorusu hiç cevap almaz: durdurma beklemeyi hemen bitirir ve sıradan çıkar.

#### `a wait that is stopped before it asked for a place asks for none`
`rooms.match` da `rooms.cancel` da gitmez.

#### `a region that never answers doesn't hold the others up`
Bir bölge asılı kalır, tek ping'in süresinden sonra diğeri seçilir.

### `test/timeline.test.mjs` — `Timeline`, `Room` saati ve ikili (binary) tel biçimi

`Room`, `Timeline`, `Vector3`, `lerp` ve `dist/wire.js` içinden `WireReader`, `WireWriter`, `packets` içe aktarılır. `info` sahte bir oda tanımıdır. `open(format)` bir `Room` kurar, ona sahte bir boru (pipe) bağlar (`say`, `input`, `pong` ve yalnızca `datagrams` için `ack`) ve `{room, said, push, packet}` döndürür: `push` bir JSON olayı, `packet` bir ikili paket gönderir.

#### `a timeline gives the two snapshots around a time`
`at(t)` boşken null döndürür; anlık görüntüler sırasız eklenebilir (sıralı tutulurlar); `at(10.15)`, `lerp`'in 3 vermesi için `before`, `after` ve `amount` verir; ilk zamandan önce ilkini, son zamandan sonra sonuncuyu döndürür; `latest()` en yenisidir.

#### `a time that is no number has no place in a timeline`
`NaN` ve `Infinity` tutulmaz, `at(NaN)` son anlık görüntüyü verir.

#### `a timeline keeps a second`
0..3 zamanlarını 0.5'lik adımlarla eklemek `at(0).before` değerini 2'ye eşit bırakır: yaklaşık bir saniyeden eski anlık görüntüler atılır.

#### `a room learns its clock and its ping from the pings and answers them`
Sunucu zamanlı bir `room.ping` olayı `serverTime()` değerini ayarlar (burada 100 sn ileride) ve istemci aynı zamanı taşıyan bir pong ile cevap verir; `rtt` içeren bir ping `room.ping` değerini ayarlar; `renderTime()` varsayılan olarak `serverTime()` eksi 0.1'dir (diğerleri saniyenin onda biri geriden çizilir) ya da verilen gecikme kadar eksiğidir.

#### `the binary format carries every value and a vector`
`WireWriter().value(...)` sonra `WireReader.value()`; ASCII olmayan karakterli metni, negatif tamsayıları, kayan noktalıları (float), büyük bir sayıyı, boolean ve null içeren bir diziyi ve bir `Vector3`'ü (hâlâ bir örnek (instance)) gidiş-dönüşle aynen geri verir.

#### `a number of the binary format that never ends, or is longer than the packet, is refused`
10 bayttan uzun varint'ler fırlatır, paketten uzun bir metin de; 2^53'e kadar tam sayılar yine geçer.

#### `a broken packet of the state changes nothing and the next one counts`
Bozuk bir değişiklik fırlatır, aynı değişiklik yeniden gelince alınır.

#### `a ping without a number moves no clock`
Zamanı `NaN` olan bir ping yok sayılır ve pong almaz.

#### `a snapshot with a place that is no number isn't drawn`
Nesne, iyi bir anlık görüntü gelene kadar olduğu yerde kalır.

#### `a listener of a room that throws stops no other`
İki mesaj da ikinci dinleyiciye ulaşır.

#### `a room keeps its state from binary changes, a key comes once and then as a number`
İkili biçimde ilk durum paketi anahtar adlarını tanımlar (`varint` indeksi artı metin) ve sonraki paketler yalnızca sayıyı kullanır. Tam durum map'i ayarlar; bir delta set/remove onu günceller; `state` olayı `{set, removed, full, time}` verir. Bir JSON odası aynısını adlarla alır.

#### `binary events and pings reach the room`
`room.message` olayı değerini iletir; `NaN` rtt'li bir ikili ping `ping`'i null bırakır ve yine de saati ayarlar ve cevap verir; `room.input` bir `input` gönderir; `room.format` `binary` olur; bir `room.closed` olayı `{reason, result}` verir.

#### `over datagrams a late change is dropped and every change is acked`
Sıra 1, 3, 2: durum 80 değerini korur (geç gelen seq 2 yok sayılır) ve onaylar (ack) yalnızca 1 ve 3 için gönderilir.

### `test/swallowed.test.mjs` — bir bağlantıyı yutan ağlar

`serve(t, on)` testin HTTP, WebSocket ve hiç cevap vermeyen bir UDP portu olan gerçek sunucusudur. `on.wish` her modülün istediği bağlantıdır, `on.strict` HTTP'yi reddeder, `on.socket: "silent"` bir WebSocket açar ve üzerinde hiçbir şey söylemez. `came` gelen çağrıları, oturumları, soketleri ve katılmaları sayar. Testler: altı yazma bir kez gelir ve hiçbiri uzun beklemez, UDP'den başka bir şey almayan bir modül ve ona hiç yolu olmayan altı çağrı, realtime, ikinci bir bilet gereken bir oda ve beklemeyen sonraki, son bağlantısı sessiz olan bir oda, sessiz kalan bir odaya çağrı, bir yükleme ve bir indirme, bağlantısı altında ölen dosyalar, ağsız bir dakikadan sonra süren dosyalar, asla kesilmeyen yavaş bir dosya, soketi hiç açılmayan boş bir dosya, uykudan sonraki ilk yazma ve bir bağlantı açılırken kapanan bir istemci. `on.file(socket)` bir dosyanın soketinin ne yaptığıdır, `hurry(t, times)` istemcinin saatini hızlandırır.

### `test/websocket.test.mjs` — ham bir sunucuya karşı çalışma ortamının WebSocket'i

#### `a quiet socket answers the ping of the server, and a message that can't be read doesn't end it`
Küçük bir HTTP sunucusu yükseltmeyi elle yapar ve bir ping çerçevesi gönderir: Node'un `WebSocket`'i SDK'nın hiçbir çağrısı olmadan aynı baytlarla pong cevaplar. Bozuk JSON ve `null` atılır, onlardan sonraki değişiklik gelir.

### `test/webtransport.test.mjs` — bellekteki bir oturum üzerinden bir odanın hattı

`Session`, `WebTransport`'un yerine geçer; test onun akışına ve datagramlarına yazar.

#### `a packet that can't be read drops alone, on the stream and in datagrams`
Akışta iki bozuk paket ve bir bozuk datagram; onlardan sonraki iyiler gelir ve oturum kalır.

#### `a length no packet has ends the session`
2^62'lik bir uzunluk oturumu kapatır ve `lost`'u bir kez çağırır.

## Ayarlar, sabitler ve sınırlar

| Ad | Değer | Anlamı |
|---|---|---|
| `walk` / `run` | 7 / 12 | Yerel oyuncu hızı (Shift = koş) |
| `gravity` / `jumpSpeed` | 28 / 9 | Yerel avatarın dikey fiziği |
| `deepWater` | -1.4 | Basabileceğiniz en düşük zemin yüksekliği |
| `pickReach` | 2.6 | En fazla toplama mesafesi, odanın kendi sınırının altında |
| Arazi mesh'i | 320 x 320, 160 x 160 segment | Kara boyutu |
| Su mesh'i | 900 x 900, 90 x 90 segment | Deniz boyutu |
| Yürüme sınırı | merkezden uzaklık < 118 | Görünmez duvar |
| Doğal ortam (scenery) | 900 deneme, en fazla 220 ağaç, 70 taş | Hash ile yerleştirilir |
| Hareket hızı | her 100 ms, değişim > 0.05 | Hareket mesajları |
| Toplama tekrarı | eşya başına 1000 ms | Çift toplamayı önler |
| Balon | 5 sn, 34 karakter | Sohbet balonu |
| Kamera mesafesi | 6 ile 30 (başlangıç 13) | Tekerlek yakınlaştırma |
| Kamera eğimi (pitch) | 0.12 ile 1.2 (başlangıç 0.42) | Sürükleme |
| Kare delta sınırı | 0.1 sn | Zıplamaları önler |
| `timeoutMs: 20` | test seçeneği | Zaman aşımını hızlandırır |
| 503'te yeniden deneme | 3 yeniden deneme (4 istek) | `auth.test.mjs` içinde görülür |
| Realtime ping | 20000 ms | Taklit edilmiş `setInterval` ile görülür |
| Realtime yeniden bağlanma | 1000 ms | Taklit edilmiş `setTimeout` ile görülür |
| Timeline | yaklaşık 1 saniye | `timeline.test.mjs` içinde görülür |
| Ortam değişkenleri | `ANSEKAI_URL`, `ANSEKAI_KEY`, `ANSEKAI_PANEL` | `live.test.mjs`'i açar |
| Storage anahtarları | `ansekai.<key>.session`, `ansekai.<key>.content.<lang>` (`ansekai.content.key.tr` olarak gösterilir), `ansekai.home.<key>` | SDK'nın sakladıkları |

## Isıran şeyler

- Testler `dist/` içe aktarır. Önce `tsc` çalışmazsa eski kodu ya da hiçbir şeyi test edersiniz. `npm test` önce build alır.
- `test/move.mjs`, `npm test` tarafından çalıştırılmaz (adında `.test.` yok) ve gerçek bir sunucuya yazar.
- `live.test.mjs` testleri ortam değişkenleri yoksa sessizce atlanır: yeşil bir çalıştırma hiçbir şeyin çalışmadığı anlamına gelebilir. Her zaman atlanan sayısını kontrol edin.
- Yeni bir testte `alone(...)` unutulursa SDK'nın `/api/network/home` sorgusu sahtenize sürpriz biçimde ulaşır (boş bir `{}` 200 ya da yol tablonuz).
- `realtime.test.mjs`, `globalThis.WebSocket` değerini değiştirir ve zamanlayıcıları taklit eder; `afterEach` yalnızca soketi geri koyar, bu yüzden zamanlayıcı taklidini `t.mock` içinde tutun (her testte geri alınır).
- Zamanlama testleri (`onAssigned`, `match`) gerçek beklemeler kullanır (2100 ms, 1200 ms). Yavaş bir makine bunları kararsız (flaky) yapabilir.
- `world.js` içinde, `clear`'dan sonra `welcome`, `myId` zamanlayıcılarını ya da `asked` değerini sıfırlamaz; ve pencere dinleyicileri hiçbir zaman kaldırılmaz.
- `heightAt`, arazinin kullanıldığı her yerde aynı kalmalıdır, çünkü sunucu haritayı hiç göndermez. Bir sayıyı değiştirmek, `app.js` doğma noktası varsayımları (`(0, 46)` iniş yeri) dahil, herkes için araziyi değiştirir.
- `World` üzerindeki `typing`, bir sohbet kutusu odaktayken `app.js` tarafından ayarlanmalıdır, yoksa "w" yazmak avatarı yürütür (belirsiz: `app.js`'in bunu nerede ayarladığı burada okunmadı).

## Nasıl değiştirilir

- **Yeni bir SDK modül çağrısı için test ekleme:** `test/cache.test.mjs` başlığını kopyalayın (`alone` sarmalayıcısı, `session`, `client(answers)`), `answers` değerlerini `/api/<module>/<action>` yoluyla anahtarlayın, `ansekai.auth.login` ile giriş yapın ve hem dönüş değerini hem de `calls.at(-1).body` değerini doğrulayın. Sıfır çağrılı bir "needs a player" testi ekleyin.
- **Realtime ya da oda davranışı testi ekleme:** `test/realtime.test.mjs` içinde bir `FakeSocket.answers["realtime.<method>"]` fonksiyonu ekleyin, abone olun, sunucu olayları için `socket.push(...)` kullanın ve yeniden bağlanmalar ile ping'ler için zamanlayıcıları `t.mock.timers.enable` ile taklit edin. Oda saati ya da ikili durum için `test/timeline.test.mjs` içinde `WireWriter` ile `open(format)` kullanın.
- **Ada görünümünü değiştirme:** `examples/open-world/world.js` içinde `heightAt` (şekil), `colorAt` (yüksekliğe göre renkler), `makeScenery` (ağaç kuralları) düzenlenir. Saf ve belirlenimci (deterministic) kalmasını sağlayın.
- **Yeni bir toplanabilir tür ekleme:** `makeItem(kind)` fonksiyonunu yeni bir mesh ile genişletin ve sunucunun (`isles.luau`, belirsiz: burada okunmadı) o türü göndermesini sağlayın; `addItem` ve `frame` zaten her türü ele alır (dönme hızı yalnızca `crystal` için farklıdır).
- **Yeni bir kontrol edilebilir eylem ekleme:** tuşu `world.js` içindeki `listen`/`moveMe` fonksiyonlarına ve `app.js`'in geçirdiği `events` nesnesine yeni bir callback olarak ekleyin.
