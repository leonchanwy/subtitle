# 定稿字幕（已經在 YouTube 上架的）

剪輯改完的最後版本，從 Premiere 專案檔抽出來的，拿來當「什麼是正確」的標準：對答案、查用字規則、學斷行。

**這個 repo 是公開的**，所以只放已經上架的集數（用片長和內容對過 YouTube）。沒播的片段、還沒上架的集數、客戶短片在 Leon 手上的「定稿資料庫」壓縮檔（99 支、18,367 句），repo 改成不公開之後才放進來。

| 上架日 | 檔案 | 影片 | 句數 | 內容 |
| --- | --- | --- | --- | --- |
| 2025-04-17 | [2025-04-17-lanzhou.srt](2025-04-17-lanzhou.srt) | [中國餐廳在🇲🇾崛起的原因（嚇死人）](https://youtu.be/CQsp1ZsZV08) | 399 | 中文＋馬來文 |
| 2025-06-26 | [2025-06-26-nigel.srt](2025-06-26-nigel.srt) | [🇲🇾不敢相信他是華人。。。 ft.@NigelSparks](https://youtu.be/i_ApTiT_QIE) | 666 | 中文＋馬來文 |
| 2025-07-07 | [2025-07-07-dida.srt](2025-07-07-dida.srt) | [為何香港人到馬來西亞會上癮？原因嚇死人🤯 ft.@DiDa324](https://youtu.be/k7gu0PBT1kE) | 864 | 中文＋馬來文 |
| 2025-09-18 | [2025-09-18-plkn.srt](2025-09-18-plkn.srt) | [對不起，我必須告訴大家軍隊的秘密㊙️（非大馬人勿看）](https://youtu.be/W0bcPm3pwAE) | 666 | 中文＋馬來文 |
| 2025-11-27 | [2025-11-27-kepolgbt.srt](2025-11-27-kepolgbt.srt) | [爸爸出櫃又出軌，我該怎麼辦？](https://youtu.be/JVDq9yUENKg) | 831 | 中文＋馬來文 |
| 2025-12-08 | [2025-12-08-miu.srt](2025-12-08-miu.srt) | [我的血統很骯髒，媽媽為何生下我！](https://youtu.be/RBz5NbUGZgE) | 785 | 中文＋馬來文 |
| 2026-05-11 | [2026-05-11-513-tajuddin.srt](2026-05-11-513-tajuddin.srt) | [五一三是華人的錯？馬來人知道真相後太可怕！](https://youtu.be/YCVAPvUqW68) | 1,032 | 中文 |
| 2026-08-31 | [2026-08-31-nasi-lemak.srt](2026-08-31-nasi-lemak.srt) | [馬來人對豬肉Nasi Lemak的評價是⋯㊙️全馬公認最好吃Nasi Lemak？](https://youtu.be/RkCyuCi-Klg) | 1,291 | 中文＋馬來文 |
| 2026-12-03 | [ccy-social-rules.srt](../ccy-social-rules.srt) | [我看到馬來人吃豬肉，要去哪裡報警？](https://youtu.be/4sqxfs_19i8) | 1,233 | 中文＋馬來文 |

共 7,767 句。時間是成品的時間，不是原始素材的。

- 對答案：`node web/scripts/score-srt.mjs 產出.srt web/docs/reference/finals/檔名.srt`
- 再抽別集：`node web/scripts/prproj-captions.mjs 專案資料夾 --out 資料夾`
- 每一集的寫法不完全一樣（空格、問號、他／她／它），改規則前先看多數集數怎麼寫，不要只看一兩集。
