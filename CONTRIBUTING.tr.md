# Ansekai-Web deposuna katkı

İngilizce: [CONTRIBUTING.md](CONTRIBUTING.md). Yardımın için teşekkürler.

Bu depo Web SDK'sı, npm'de `@ansekai/web`: tarayıcı ve Node için TypeScript; HTTP, WebSocket ve WebTransport.

İlk pull request'inde Ansekai'nin CLA'sını imzala, bkz. [CLA.md](https://github.com/ansekaihq/Ansekai/blob/main/CLA.md).

## Kurulum

Node 22 veya üstü (CI 24 kullanır) ve npm.

## Derleme

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build     # clears dist/ and runs tsc
```

## Test

```sh
npm test          # tsc, then node --test "test/*.test.mjs"
npm run example   # the basic site; `npm run isles` and `npm run fps` run the bigger examples
```
CI (`.github/workflows/test.yml`) `npm ci --ignore-scripts` ve `npm test` çalıştırır; bir `v*` tag'i, tag'in `package.json`'daki sürüme eşit olduğunu kontrol ettikten sonra paketi derler, test eder ve paketler, kendi başına bir iş de o dosyayı npm'e yayımlar. Action'lar commit'leriyle anılır, sürüm yorumda durur; ikisini de Dependabot yükseltir.

## Kod stili

`strict` ayarlı TypeScript (bkz. `tsconfig.json`), çalışma zamanı bağımlılığı yok. Düzenlediğin dosyanın stilini izle; herkese açık API diğer SDK'ların kullandığı adları küçük camelCase ile korur (`syncSpawn`, `syncMove`). Yorumlar nedenini söyleyen düz İngilizce cümlelerdir.

## Yeni özellik nasıl eklenir

Kodu `src/` altına ekle, giriş dosyasından dışa aktar ve `test/` içine bir test yaz (`dist` üzerinde çalışan `*.test.mjs`). Davranışı Native SDK ile eşit tut, aynı çağrı her SDK'da aynı işi yapar. Çağrıyı Docs deposunda belgele.

## Commit mesajları

`tür: yapılan iş`, geçmiş zaman, küçük harf. Örnek: `feat: rooms have synced objects, syncspawn, syncmove every frame`. Sürüm `build: made 1.3.0 with ...` biçimindedir, yalnızca bakımcı yapar. Mesajı İngilizce yaz. Değişikliğini küçük adımlarla commit et, her commit'te tek fikir olsun.

## Pull request kontrol listesi

- [ ] Derleniyor ve yukarıdaki testler geçiyor (yeni davranış veya düzeltme için test ekle).
- [ ] Yukarıdaki stil kurallarına uyuldu, başlıklar ve dosyalar yalnızca gerekeni include ediyor.
- [ ] Changelog'da `Unreleased` altına bir satır eklendi.
- [ ] Değiştirdiğin modülün rehber sayfası güncellendi (aşağıya bak).
- [ ] Hiçbir sürüm numarası değişmedi, etiket atılmadı.
- [ ] Güvenlik etkisi düşünüldü, bkz. [THREAT_MODEL.md](https://github.com/ansekaihq/Ansekai/blob/main/THREAT_MODEL.md) (Ansekai deposunda; bu depo `SDKs/` içindeyken `../../THREAT_MODEL.md`).
- [ ] Commit mesajları yukarıdaki stile uyuyor.

## Changelog

Her değişiklik `CHANGELOG.md` en üstündeki `## Unreleased` altına bir satır ekler (başlık yoksa en yeni sürümün üstüne oluştur). Kullanıcı için yaz: ne değişti ve ne yapması gerekir, örneğin `- Sync: a ball glued to the feet on the floor goes back to the server.` Satır alanla başlar (`Security:`, `Sync:`, `Docs:`...). Satırlar İngilizce yazılır.

**Kendi başına sürüm yükseltme veya etiket atma.** Sürümleri bakımcı yükseltir ve Unreleased satırlarını yeni bir sürüm bölümünde birleştirir. `package.json`, `CMakeLists.txt` ve benzeri dosyalardaki sürüm numaralarına dokunma.

## Rehber ve nasıl güncellenir

Bu deponun okuma rehberi `guide/` altındadır: bir giriş sayfası ([guide/README.tr.md](guide/README.tr.md)), `guide/en/<modül>/` altında modül başına bir klasör ve `guide/tr/<modül>/` altında Türkçe ikizi, ayrıca her modülün kaynağının yanında `ARCHITECTURE.md` / `ARCHITECTURE.tr.md`. Bir modülü değiştirirsen rehber sayfasını ve mimari dosyasını aynı pull request içinde güncelle, elinden geliyorsa iki dilde (yalnızca birini yazarsan pull request'te belirt). Sade stili koru: nedir, kim kullanır, nereye bakılır, nerede ısırır. Her göreli bağlantının hâlâ bir dosyayı gösterdiğini kontrol et.

## Güvenlik

Tehdit modeli [THREAT_MODEL.md](https://github.com/ansekaihq/Ansekai/blob/main/THREAT_MODEL.md) (Ansekai deposunda; bu depo `SDKs/` içindeyken `../../THREAT_MODEL.md`) içindedir. Güvenlik sorununu herkese açık issue'da değil, Ansekai deposundaki `SECURITY.md` içindeki e-postaya özel olarak bildir.
