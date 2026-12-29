# SteamLog · 早餐店扫码账本

Local Electron / React / TypeScript sales ledger, branded **STEAMLOG // SF CHINATOWN LEDGER**. No network services, remote fonts, audio assets or background polling of the database. The sales calendar has a short opening animation that respects the system’s reduced-motion setting.

## 0.1.16 门店操作

- 双枪键盘字符交错时，编辑框会拦截扫码尾部字符和紧接的回车或 Tab。操作确认按钮前请先核对原单。Windows 监听中断、移除设备或更换句柄时清除相关通道尚未使用的数量和模式，保留待确认退款。
- 监听失去响应后改用前台单枪。若看见“未确认”或“疑似重复扫码”，请先查流水，确认缺少记录后才重扫。单凭设备提示音不能确认入账。
- 条码板默认三列，保留四列紧凑版。跨栏商品码按可用空间加宽，留足两侧空白。换版后重新导出 PDF，按 100% 打印。U 盘复制中断后，重启仍会提示，接回原盘并重新备份。仅在副本回读校验成功后清理本次程序跟踪的旧临时文件。
- 常规记录满 7 天的商品，按合计基础件数计算余量，再分配整件。若有满 14 天且单品估计值与基础件数不同的商品，按销量及取整差额分配，已向上取整的商品少分一些，向下取整的商品优先补足。其他情况按基础件数分配，持续低迷时按其平方根分配。缺货下限另外保留，样本不足的商品逐款估算。回测按当时可见的历史记录确定销量变化和余量，最后排除目标日的缺货和促销样本。
- 基础件数和全店余量主要依据近 28 天。供应稳定时，常卖品一般参考此前 28 天的销量占比分配余量。如果客流经历较长低谷后恢复，或仅有一个前后正常的中度低谷，比较期最多延长至此前 56 天。两段有至少 8 款相同的可比商品，前段至少 7 个营业日。排除记录不完整、有明显大单、缺货、明确未备货或半价为主的商品。按相同商品的合计销量校正客流差异。单品占比变化超过计数波动范围时只用近期数据。若多款商品的相对销量一起变化，暂停使用更早的销量占比。供应正常且有完整四周时，如果最近一周的占比明显偏离前三周，符合条件的常卖品按最近一周与近四周的销量占比加权估计，最近一周占四分之三。供应充足且占比稳定时，用销量占比校正余量分配。连续 4 个营业日低于近期上四分位销量的七成、或单日中度异常后恢复时，兼顾低销量商品的历史需求。高低客流差距较大时更重视同款占比。只在既定余量内分配整件。缺货下限另行保留。回测也沿用每个预测时点能看到的记录。
- 当近 4 周的营业日一致（每周 5～7 天），至少 8 款可比商品每天合计不低于 20 件时，先扣除重复的星期波动，再比较最近 3 天和过去的客流。这里用稳定供应商品的销量估计客流。连续两个营业日降至相近的低位时可较早下调。只有两三天低位样本时，保留约四分之一的新旧水平差额，减轻短期回升时的缺货。在参考历史销量占比分配余量时，如果仅有两三个低位样本，余量会更偏向常卖商品，合计不变。有完整四周历史、商品常卖、没有明确单品异常或强星期偏差时，更重视商品在全店销量中的占比。供应稳定的可比商品用 17% 和 3 倍销量平方根中的较大值区分相近客流，供应受限时用 22% 和 3 倍平方根中的较大值。小幅回落时，完整样本中不足一件的零头不超过 0.1 件可不向上取整。明显回落时保留向上取整。若当前水平比至少 4 天低 30% 以上，有至少 7 个可比日，且目标星期没有额外客流系数，会按可比日均值的不确定性保留少量缓冲，样本越多缓冲越小。客流比先前高 25% 以上时，记录完整且基数至少 6 件的常卖商品，零头不超过 0.15 件可不再向上取整。低迷后明显回到先前多次出现的水平时，及时回调。优先选用供应稳定的商品。半价为主、明确未备货及出现孤立大单的商品不参与全店估计。对走势相符、至少一半营业日有销量的商品，结合其销量占比和历史相近的营业日校正建议。每周固定休息一两天时，降低全店销量对单品的影响，并限制低迷期间的下调幅度。持续低迷时部分常卖品按整件向上取整。看到销量偏低提示，请核对次日活动和近期售罄商品。
- 若不足 8 款全程有货，商品曾售罄也可参与判断，但仍要求至少 8 款可比商品、每日合计至少 20 件。大范围缺货突然增加时，不把销量低直接解释为客流低。若同一星期几在四周中至少三次出现缺货商品占比高出日常中位数 10 个百分点以上，将其视为反复售罄的高峰。单品有至少 7 个常规样本时，高峰日超出近 7 个常规样本均值的缺货销量不抬高普通日的下限。与目标同星期的缺货保护始终保留。
- 在这种情况下，星期规律不明显的缺货商品会参考全店高峰和近期趋势。低迷时按销量占比估算，用缺货日销量的平方根补偿部分未观察到的需求，深度回落时保留缓冲。若备货量有变化且客流近期回升，会核对更早四周的同一批商品。早期至少覆盖一周营业日，剔除记录不完整、半价为主或明确未备货的商品后仍有至少 8 款可比商品，最近一周去除星期波动后的销售中位数高于早期日均时，适当减少普通日的售罄补偿，避免重复加备。若最近一周的销售中位数比前期日均低超过两成，且同款销量占比仍稳定，先把较早销量按目前客流折算。按客流降幅调整历史占比权重，客流越低，近期样本越少，历史占比参考权重越大。持续下降时按实际营业天数折算，缺货商品的基础估计用三分之一的同款估计校正，再分配整件余量。仅调整建议，原始销量、报表和库存保持不变。多款商品同时存在缺货下限时，分配余量会适当偏向销量较大的商品。
- 至少有 14 个常规日时，单日销量同时高于第二高销量的 3 倍且多出 20 件以上，按孤立大单处理。该日保留在真实销量、均值展示和回测实际销量中，不作为日常备货估计样本。

[柜台操作速查](COUNTER_GUIDE_CN.txt) 随 Windows 便携包发放。销售统计一次可对比 **2 至 4 款**商品。今日看板默认显示销量前 5 名，点「查看全部」可以展开。

- 退款按扫码商品身份查询，保留原条码和实际成交价。点「切换手工查找」后才可跨商品模糊搜索。待确认期间暂停发起退款的扫码通道。申请件数超过可退件数时，需手动更改或另选原单。
- 状态栏随页面滚动保持可见，弹窗内同步显示。键盘枪在输入框中被识别为疑似扫码时会还原字段并拦截回车或 Tab。新商品码和馅料包装码保存后立即纳入保护。数字框会识别已登记的短码和慢速码，手输被拦时可点「采用手输」。无前缀的枪建议在「备份与设置 → 扫码枪设置」开启「严格保护数字输入框」。此时输入数字后按回车或 Tab 会还原，纯手输可直接用鼠标点下一栏。键盘枪优先配置 F9 前缀。
- 扫码中途切到其他窗口，或数字框在收到回车或 Tab 前自动失去焦点，数字框里疑似条码的部分会还原并提示。刚输入的手工数字也可能被保护，请先核对袋数或价格，再重扫或重新输入。
- 「查看今日全部」从第一页起固定流水，点击「刷新至最新」再看新单。手动撤销须核对原流水。已绑定扫码枪的撤销码仍立即生效。
- 看板分别提示财务变动和日结备份中的备货变动。修改今日备货后点「更新日结并备份」，保留是否纳入今日销量的选择。

### 备货回测、统计和备份

- 展开「明日备货 → 近 28 天备货回测」。逐个营业日按前一晚可用日期重算，使用当前账本中已修正的历史记录。回测与次日建议共用同一次计算逻辑，按两种余量分别计算售罄下限。仅比较启用商品，每款至少有 7 个常规观察日。排除休息日、缺货日、半价占比达到一半和明确未备货且无销量的商品日。0% 余量下的建议保留缺货下限，按每款每天计算绝对误差。总绝对误差除以总销量得到相对误差，零销量时不显示百分比。选择不同余量可试算多备与少备件数，无法据此还原未成交的需求。
- 统计页面使用单独的只读快照，扫描较多行时主动让出主线程。内存最多缓存 400 个交易日的汇总。按日核对流水数、撤销数和最大流水号，交易变化后重算，换库后重新读取。导出和日结仍直接汇总原始流水。
- 2 MiB 及以上的新备份在后台执行完整性及外键检查，后台不可用时回到本地同步校验。配置第二备份后，写入的临时文件须通过与本机备份的 SHA-256 比对才会改为正式文件名。失败时保留本机备份。

## 从 GitHub 恢复开发环境

克隆仓库或在 GitHub 的 Code → Download ZIP 下载后解压，即可恢复源码。详细操作见 [RESTORE_FROM_GITHUB.md](RESTORE_FROM_GITHUB.md)。本仓库不包含密钥、营业账本、备份、缓存、依赖或安装包；这些目录已通过 `.gitignore` 排除。软件离线运行，不需要 API Key。

**源码备份不等于营业数据备份。** 删除本地项目之前，请先退出软件，将 `.dev-data/`（开发版）以及使用中的便携版 `data/` 完整备份到 U 盘或其他安全位置，并确认备份可恢复。

上传前可运行 `node scripts/audit-source.cjs` 检查待提交文件中的常见密钥格式；实际上传暂存区可用 `node scripts/audit-source.cjs --staged` 复核。该检查在本地运行，只报告位置，不输出疑似密钥原文。

## Current opening configuration

The menu contains 47 Chinese breakfast items in 8 categories. Prices, ledger displays, counter sheets and CSV monetary columns use **RMB / CNY**, with 100 integer fen per yuan. Entered prices are taken literally; SteamLog performs no USD exchange-rate conversion. All displayed times, business dates, hourly analytics, closeouts, backup dates and CSV timestamps use `Asia/Taipei` (UTC+08:00). Old demo transactions, test backups and sample exports have been cleared from the working ledger.

## Run on this Mac

```sh
cd /path/to/SteamLog
./scripts/npm-local.sh run dev
```

The downloaded Node 22.16.0 runtime is in `.cache/node`. No global Node installation is required. The wrappers set `npm_config_prefix` explicitly to keep it local. The wrapper always changes to the project root and sets local npm, Electron, builder, node-gyp, temporary, home and XDG cache directories. `.npmrc` is committed; dependency versions are locked in `package-lock.json`.

```sh
./scripts/npm-local.sh run typecheck
./scripts/npm-local.sh run rebuild
./scripts/npm-local.sh test
./scripts/npm-local.sh run build
./scripts/npm-local.sh start
```

`dev` compiles the main/preload code once and starts Vite with renderer hot reload. Restart after main-process changes. `start` opens the last production build. After reinstalling dependencies, `npm run rebuild` checks that Electron can load the bundled SQLite Node-API module. Tests run through Electron as Node, using disposable databases under `.cache/tests`; they never modify the sales database.

## Fresh Windows 10 deployment / development

Copy source and lockfile, excluding `.cache`, `node_modules`, generated outputs and `.dev-data`. Place an official **Windows x64 Node 22 runtime** inside `.cache/node` (containing `node.exe` and `npm.cmd`). Do not copy macOS native modules. Run from PowerShell at the project root:

```powershell
.\scripts\npm-local.ps1 ci
.\scripts\npm-local.ps1 run rebuild
.\scripts\npm-local.ps1 run typecheck
.\scripts\npm-local.ps1 test
.\scripts\npm-local.ps1 run build
.\scripts\npm-local.ps1 start
```

Windows installation and physical scanner acceptance testing have not been performed on this Mac. A Windows prebuilt native SQLite binary is expected; a source-build fallback may require existing compiler tools. Do not install system compiler tooling as part of this project's containment workflow. The portable Windows x64 build is now implemented; see [DEPLOYMENT_WINDOWS.md](DEPLOYMENT_WINDOWS.md) for cross-platform packaging, a one-step Windows source build, and shop-PC hardware acceptance.

## Containment

- `.npmrc` was the first project file created before npm use.
- Downloaded runtime, dependency caches, native build headers, temporary files and redirected home directories live under `.cache/`.
- Electron redirects userData, sessionData, logs, temp and crashDumps synchronously before ready. Development data: `.dev-data/`; packaged data: executable-adjacent `data/`.
- Chromium disk shader and HTTP caches are disabled. No crash reporter is started.
- Use the provided wrappers, not bare npm/Electron commands, to maintain the environment redirects. The operating system may independently maintain process/security records; an application cannot prohibit OS-managed records.
- Do not delete `.dev-data` unless intentionally deleting the shop's ledger. `.cache` can be removed when the app is closed, but this also removes the local Node runtime.

## Scanner behavior

`ScannerEngine` owns an isolated bounded input buffer, multiplier, mode and five-second timer for each of SCANNER_1, SCANNER_2 and KEYBOARD. An input stream idle for over one second discards its unfinished barcode. Control/SKU matching trims whitespace and ignores case. Unknown or inactive SKUs emit an error and preserve armed modifiers until they expire. A successful product insert resets only its source scanner. All writes are synchronous on Electron's main thread; there is no read-modify-write IPC race.

Global key capture accepts barcode characters followed by Enter or Tab outside text inputs. Enter on an ordinary focused button still works if no barcode is buffered. The lab can route complete scans to either scanner and dispatch interleaved character streams in one main-process tick with a shared captured timestamp. Its dual-fire test writes **real** sales, reports inserted IDs and checks that S1 records 5 × B001 while S2 records 1 × S001. Undo the test rows to remove their effect on revenue.

**Physical HID routing:** Windows uses the bundled C# WM_INPUT helper with per-device buffers and stable device-path channel bindings. Bind each scanner explicitly before its first use. Rebinding clears that channel’s pending quantity and mode and prevents its barcode from voiding a transaction belonging to the previous device. The System tab provides diagnostics, calibration and swap. Raw packets record directly through the Main engine even when unfocused; the focused renderer wedge copy is suppressed. Mac uses KEYBOARD fallback. Native Windows compilation and physical dual-gun acceptance remain unverified on this Mac. See [the deployment guide](DEPLOYMENT_WINDOWS.md) for setup and limits.

## Ledger semantics

- SQLite uses WAL, FULL synchronization for committed writes, and foreign keys. The 47-item opening menu seeds atomically in RMB (integer fen) only when the product table is empty.
- Integer-cent prices and immutable product snapshots are stored per row. Database checks enforce positive integral quantities and signed subtotals. SQL triggers reject deletes and all updates except an initial one-way void with a timestamp. Voids preserve financial fields; summaries filter voided rows.
- ACT-UNDO voids the newest non-voided row from the same scanner within the preceding 60 seconds. If no row qualifies, the dashboard shows a notice. Shared keyboard scans can still record sales and other transactions. ACT-UNDO in keyboard mode displays a notice and leaves the ledger intact.
- Each row on the dashboard has its own Undo button. 「查看今日全部」 can show today’s or yesterday’s Taipei transactions, with filters for scanner, product name or SKU, and time. The first page is pinned on opening. Use 「刷新至最新」 to include new scans.
- All business dates and hourly buckets use Asia/Taipei (UTC+08:00, no daylight saving). ISO creation timestamps are UTC. The UI refreshes date/hour-scoped data at Taipei hour boundaries (including midnight); the quarter-second clock ticks only rerender telemetry. Barcode writes never wait for audio unlocking.
- Net revenue sums active signed subtotals. Net items sold sums active SALE quantities minus active REFUND quantities. Valid transactions excludes voids; the recent-stream footer also shows all today's rows including voids. Special operations counts each special/voided row once.
- Audio is synthesized locally. A keypress or click unlocks Web Audio; mute suppresses cues. Timers and subscriptions are cleaned up.
- Context isolation, sandboxed preload, narrow IPC, trusted-frame checks, denied navigation/popups and denied permission requests keep SQLite unavailable to the renderer.

## Verification

`test` exercises WAL/foreign keys, seeding, same-tick buffer isolation, 500-sale stress, modes/multipliers, unknown/inactive products, expiry resets and notifications, immutable snapshots, SQL update/delete protection, irreversible voiding, same-scanner undo and the 60-second boundary, Taipei midnight, and persistence on reopen. These are core integration tests under the actual installed Electron ABI.

Existing development ledger rows remain intact. Phase 2 UI CRUD verification added and removed one unused temporary product; it created no sales.


<details>
<summary>旧版开发与验证记录（阶段 2 至 4，现行操作见顶部速查）</summary>

## Phase 2 interface

The shell keeps scanner subscriptions, global unfocused capture, audio, modifier timers and last-action telemetry mounted across tabs. Input, textarea, select and contenteditable focus clears/pauses keyboard capture.

### Live dashboard

- Hero cards show net revenue with gross/refunds, net units and valid transaction count, current Taipei hour units/revenue, peak hour, best seller, and refund/gift/waste quantities plus original values and void count.
- Ranking includes every product with activity today (even if all rows are voided), with an option to include unused active products. Rank is by net units, then revenue, then product ID. Positive net units form the volume-share denominator; negative-return-only products show 0%. Labels use each product's latest snapshot today, so editing the catalog does not rewrite sales history.
- Static SVG charts show separate units/revenue scales, including negative values, for 05:00–19:00 or all 24 hours. Peak hour uses net units, then revenue, then earlier hour.
- Stream type/scanner filters run in SQL **before** the latest-40 limit. Non-void type filters exclude voided rows; All includes them. Undo stays immediate and idempotent.

### Products and counter sheet

Main-process IPC validates all mutations. SKUs normalize to uppercase and contain 1–32 letters, digits or dashes. MUL-*, MOD-*, ACT-* and the X2/X3/X5/X10 aliases are reserved. Disabled SKUs still reserve their unique code. Retired codes remain reserved for their original product so an older printed sheet cannot scan as a different product. Prices parse decimal dollar strings into integer cents without floating-point multiplication. Catalog changes preserve ledger snapshots. Deleting a product with any transaction history (including voided rows) archives it; unused products may be permanently removed. A one-time seed marker prevents intentionally empty catalogs being reseeded.

The counter sheet groups active products by category and sort order. Choose the four-column counter layout or three-column large-type layout, on Letter or A4. Quantities and operations print on their own page after the product pages. Long SKUs span extra columns to preserve barcode module width.

The zero-dependency encoder in `electron/code128.ts` emits Start B, weighted modulo-103 checksum, Stop, and ten-module quiet zones. Printable ASCII uses Code Set B; ASCII controls use a single-character SHIFT to Set A. SVG bars are vector rectangles, with no barcode font or remote assets. The [Zint Code 128 implementation](https://github.com/zint/zint/blob/master/backend/code128.c) is a reference for the standard symbol table and checksum.

**Print Barcode Sheet** uses the native print service with only the board visible. The current verification Mac has no printer configured, so physical print/scanner acceptance remains outstanding. **Export PDF** works without a printer and always writes to `.dev-data/exports/` (or packaged executable-adjacent `data/exports/`). PDF filenames include a timestamp and never overwrite an existing file. No save dialog permits exports outside the contained data directory.

### Phase 2 verification

`npm-local.sh test` includes the original Electron-native integration suite plus exact-cent CRUD, reserved/unique SKUs, edit snapshots, safe archive/delete, net dashboard aggregates, filtered latest 40, Taipei hour/day boundaries, and Code 128 reference vectors / all 128 ASCII characters / quiet zones. UI checks covered cross-tab keyboard modifiers, focused-input suppression, temporary product add/delete, rendering and native print error handling. The four-column Letter export was visually inspected across all three pages. An independent macOS Vision decoder matched all 47 product and nine control barcodes to their printed labels at 300 DPI on both Letter and A4 in both layouts. This is software validation; Windows hardware and physical print quality still require shop acceptance.


## Phase 3 analytics and exports

Historical analytics supports Today, Yesterday, Last 7/30 Days, Monday-start This Week, This Month, All Time and inclusive custom Taipei business-date ranges. Daily, Monday-week and monthly SQL aggregates use stored Taipei business dates, not the host computer timezone. Zero buckets are filled. Calendar-day averages include days with no activity; net totals exclude voids and subtract refunds. All catalog products remain in the ranking, including active items with zero sales and disabled items with history. Labels/current prices come from today's catalog; transaction amounts come from immutable ledger snapshots.

Choose 2–4 products for grouped comparison bars, a totals/daily-average/peak-hour matrix, and optional product-filtered hourly distribution. Series colors remain consistent with selection order. Charts expose exact units/revenue in hover titles and expandable tables. Long trends page through 60 buckets to keep DOM/SVG cost bounded on the target PC; ranges above 4,000 buckets require weekly/monthly granularity. The top telemetry clock updates independently; analytics queries debounce bursts of scan events.

Both Analytics and Backup & System share the selected date range. CSV exports are consistent **online SQLite snapshots**, with UTF-8 BOM, quoted fields, doubled quotes and CRLF rows. Transaction exports include every row in range, including voids; product exports include zero-sale catalog items and aggregate only valid financial activity. Money is formatted with two decimals. Formula-like text cells receive an apostrophe prefix for Excel safety; numeric refunds remain numeric negative values. No Excel package is required.

Exports always go to `runtimeRoot/exports/`. **Show in Folder** reveals the saved file for opening in Excel or manually copying to USB. App-controlled export dialogs cannot bypass containment.

## Phase 3 backup, mirror and recovery

SQLite online backups are serialized and accept live scanner writes between page transfers. New snapshots are written as `.partial`, checked for SQLite integrity/foreign keys/schema, flushed, then renamed to complete `.db` files. Only complete snapshots are listed/restorable. Automatic triggers are startup (if no verified snapshot exists for the Taipei day), every 100 live records at any hour, including across Taipei midnight, and clean shutdown. The live-record counter is committed with each transaction and excludes demo imports.

Primary directory: `.dev-data/backups/` during normal local runs; executable-adjacent `data/backups/` when packaged. Keep the latest **40 automatic** snapshots, plus all manual and pre-restore/pre-clear/pre-demo safety snapshots. Manual/safety snapshots are not auto-pruned. Shutdown waits for active CSV/backup work and completes an online snapshot before closing SQLite. A failed shutdown backup offers Retry or an explicit choice to quit without that snapshot.

### Explicit USB mirror exception

As authorized for Phase 3, **only the explicitly configured mirror folder may be outside the project**. Every primary backup, export, cache, recovery journal and runtime file stays inside the project. Set a full USB/secondary folder path under Backup & System while the drive is mounted. External folders must already exist; SteamLog never creates external fallback folders or writes to OS user-data locations. Internal mirror folders can be created when explicitly configured.

The single mirror folder's canonical path and device/folder identity are saved in project-local `mirror-config.json`, independently of database backups. Restoring an older database cannot silently reactivate a different external path. Copies are written directly inside that one folder using partial-file completion. If the path is missing, inaccessible or has changed mount identity, the internal backup still succeeds and a non-blocking warning appears across tabs and in Backup & System. Re-select the intended folder if its mount identity changes. Mirror failures do not disable scanning or erase primary snapshots. No external mirror was configured during automated/UI acceptance testing.

### Restore and startup recovery

Restore uses a native confirmation and verifies the selected local snapshot. It first creates a pre-restore online safety backup, waits for exports/backups, checkpoints/closes SQLite and swaps a staged database. A project-local restore-intent journal and rollback file recover interrupted swaps on the next launch. Restoring replaces the catalog and ledger together and resets scanner states. Scans received during a successful restore or clear prompt the operator to rescan. The mirror configuration stays independently bound to the explicitly chosen folder.

If the live SQLite file cannot open, startup offers recovery from the newest verified local snapshot. It preserves the unreadable live database/WAL/SHM files in `runtimeRoot/recovery-quarantine/` before replacing them. Canceling preserves the live files. To use a USB-mirrored backup after disk replacement, manually copy the unchanged `.db` snapshot into the new local primary backups folder; SteamLog validates it before restore. Application recovery does not substitute for testing the physical Windows PC and removable drive.

### Demo and opening-day cleanup

The demo button requests native confirmation, creates a safety snapshot and inserts about 1,500 rows in one SQLite transaction across 30 Taipei business dates. It uses morning rush, weekday/weekend variation, product-specific hour patterns and occasional refund/gift/waste/void rows. It is guarded against duplicate seeding. The insertion benchmark is returned separately from the preceding backup time.

Clear All Transactions requests confirmation and a completed pre-clear safety snapshot. It preserves products and temporarily removes/reinstates the delete guard inside one SQLite transaction; normal ledger updates/deletes remain prohibited. It resets the demo and live backup counters. Restore the pre-clear snapshot to recover the removed test ledger.

## Phase 3 validation

The Electron-native suite covers range totals and zero-fill, Taipei date/ISO Monday-week/month boundaries, slow movers, CSV BOM/Chinese/quotes/newlines/negative numbers/formula text, concurrent scanning with online backup, startup and auto-100 triggers, mirror boundary/unavailable-drive fallback, retention, invalid restore rejection, safety restore, interrupted-swap rollback, startup corruption recovery and the immutable ledger guard after clearing. On this Mac, a 1,540-row demo transaction took about 6 ms (the target Windows hardware has not been benchmarked).

UI acceptance used isolated `.cache/phase3-acceptance/` data via `STEAMLOG_TEST_DATA`. It verified seeding, analytics charts/comparison peaks, both exports, scanner modifiers on the System tab, manual backup, and confirmed clear followed by restore of all 1,527 demo rows. The normal `.dev-data/steamlog.sqlite3` ledger was not seeded or cleared. No additional npm dependencies were required for Phase 3.


## Phase 4 production shell and portable build

The app takes a single-instance lock before opening SQLite; a second launch restores and focuses the existing window. F11 and the persistent telemetry button toggle fullscreen. Renderer crashes/unresponsiveness reload with bounded backoff while Main owns the database and armed scanner state. Main exception/rejection logs stay in the local runtime logs directory and rotate at 2 MB. No startup/auto-launch integration exists.

`./scripts/npm-local.sh run build:renderer` compiles renderer and Electron files. `./scripts/npm-local.sh run pack:win-dir` stages a separate Windows Electron-compatible SQLite prebuilt, validates PE/AMD64 and creates `release/SteamLog-win32-x64/`. Copy the entire folder to the shop PC. All runtime files are executable-adjacent under `data/`, including `data/db/ledger.db`, backups, exports and the compiled helper. Legacy databases migrate safely on first Phase 4 launch.

Phase 4 automated tests cover persistent mappings/diagnostics, same-tick channel routing, calibration consumption, swapping/expiry, extra-device rejection, packet validation, Quick Scan / wedge duplicate suppression in either order, Mac helper skip, legacy restore/migration, logging/backoff and PE architecture guards. `test:runtime` starts a real isolated Electron app, forces a renderer crash and an unresponsive event, checks Main ledger/FSM preservation, verifies the second-instance path and local exception/rejection logging, and exits through the shutdown backup. Mac UI acceptance verified System diagnostics, F11/fullscreen, global fallback scanning and dual-fire simulation. Test data stays in `.cache/phase4-*`; the normal development ledger is not seeded or cleared.

The Windows portable build completed on Mac, and its SQLite addon is verified Windows x64 while the Mac addon remains arm64. Physical Windows scanner routing and native C# compilation still require target-machine acceptance, documented in [DEPLOYMENT_WINDOWS.md](DEPLOYMENT_WINDOWS.md).

</details>

## 日结与防重扫

- 柜台条码板的「半价」码只影响本枪随后扫到的一笔商品。可和数量码搭配，最后一次设置后 5 秒内扫商品。按半价后的单件金额四舍五入到分，再乘件数。半价流水按实收金额记账，照常计入销量，日结与导出使用实际成交价。退款时，先扫「退款」和商品，也可以点看板「按原流水退款」。双枪发起的退款按收到的顺序逐笔显示。选择原营业日和流水，确认实际成交金额后记账。「半价」码可用来筛选半价原流水。历史未关联的退款保留原样，若同一商品有后续未关联的旧退款，撤销或继续退款前需要先核对旧账。已有账本在自动升级到 v7 前会生成一份经过校验的升级前备份。

- 今日看板右上角「收工日结」显示台北营业日、首末笔有效销售、净销量、有效扫码记录数、净营业额和退款/赠送/报损/撤销汇总。扫码记录数并非顾客订单数。
- 日结备份成功后，看板显示「今日已日结」。首次日结会将当天销量纳入明日备货，标记为休息日的日期仍会跳过。新版在本机保留最近 30 个已日结营业日，每个营业日保留最新一份完整快照。新版快照通过校验并写入后才会清理超额副本，旧版日结、手动和安全备份仍保留。已配置 U 盘镜像时，程序仍会同步新快照。
- 汇总和备份期间短暂排队后续扫码。排队的流水按收到扫码时的台北日期及数量、模式记入。新版日结成功备份后，如果当天补扫或撤销，看板显示「日结后有变动」，点击「更新日结并备份」即可重新汇总和备份。跨过台北午夜后，昨天已纳入备货或有流水但尚未日结、备份失败或日结后有变动时，可以从今日看板点「补做昨日日结」。
- 备份与设置中的「同枪极速防重扫」默认关闭。开启建议 250 毫秒，可设 50～1000 毫秒；同一逻辑通道相同条码在间隔内仅接受一次，忽略时给轻提示，不重置模式和数量、不播放成功声。不同通道互不影响；不同条码仍照常通过。保护也涵盖重复撤销和数量/模式条码。
- 快速人工重复扫码也可能被忽略，请用实机调整间隔或关闭。设置写入本机数据库，重启与恢复后生效。
- v4 首次打开旧账本时，在项目 `backups/` 内先生成 `pre-timezone-safety` 完整快照，再依据原始 ISO 时刻原子迁移日期与小时。金额、数量、商品快照、交易标识及原始时刻保持不变；完成后恢复不可改写触发器。恢复旧版备份时同样自动迁移。内部绝对时间继续使用标准 ISO UTC 存储，界面、CSV 与日志显示台北时间。


## 中文提示与明日备货推荐

- 程序的确认、恢复、启动/退出故障、商品校验及扫码枪连接提示使用中文。系统文件/SQLite 错误通过统一中文提示说明可采取的操作，IPC 原始诊断保存在本机日志；操作系统管理的打印等窗口仍取决于系统语言。
- 点击顶部的「明日备货」可在主窗口查看按台北时间计算的明日建议。遇到缺货或休息日，可展开「补录缺货或休息日」。切换页面或退出前会提示处理未保存的记录。在补录页保存「将今日销量纳入明日备货」或首次执行收工日结后，当天销量会用于备货。
- 参考近 28 个自然日。今天的销量按备货状态纳入。休息日会排除。有有效销售、每日备货记录或营业标记的日期视为营业日。商品从首次有效销售或备货记录起统计。其后没有销量的营业日通常计 0 件，明确记录实际备货为 0 且销量为 0 的日期会跳过该商品。
- 近期日均取最近最多 7 个未缺货且半价销量未达半数的营业日。某商品当日半价件数达到一半时，排除该商品当日的数据。仅有半价销量且还没有常规备货记录的商品显示「待积累」。发现重复出现的星期高峰或低谷，且目标星期至少有 3 次未缺货记录、中位数大于 0 时，以该中位数为基数。最近一周至少有 3 天可与各自星期的中位数比较时，用这些差值的中位数校正基数。其余情况用同星期估计 60% 和近期估计 40% 结合，同星期记录少于 2 次时只用近期估计。估计会限制单次异常大单对平均值的影响。曾缺货且没有明显星期规律时，满 7 个常规样本后取最近 7 个和窗口内全部常规样本的限幅均值，各占一半。全店未见持续低迷且有完整 28 天可比记录的商品，估计值达到 6 件时先保留一位小数再向上取整。余量计算及四周修正规则见文首，默认 10%，可选 0/5/10/15/20/30/50%。只计算未撤销的 SALE 数量，不计退款、赠送或报损。
- 历史不足显示「先少量试备」，无历史商品显示「待积累」。预测误差需要用真实营业记录逐日回测。节假日、天气、团购和现存库存需按实际情况调整。
- `npm-local.sh test` 包含备货计算与中文错误测试；`npm-local.sh run test:preparation-ui` 使用 `.cache/preparation-ui/` 独立账本验证真实窗口、余量切换、中文确认取消及截图，正常营业账本保持原样。


## 补录缺货或休息日

明日备货页的「补录缺货或休息日」可以按日期记录营业状态和各商品的缺货情况。实际备货（含当天补货）和收工剩余均为选填。空白表示未知，0 表示真实为零，剩余不得大于实际备货。若当天曾缺货，后来补货且收工有剩余，可以同时记录两项。可提前标记明天休息，也可补录历史。保存备货完成后，今日看板显示「已纳入备货 · 待日结」。日结备份完成后，看板显示「今日已日结」。收工后仍可扫码。明天若休息则建议为 0，历史休息日会排除，但销售流水保留。星期规律明显时，缺货保护只参考与目标日同星期且半价销量未达半数的记录。目标星期已有至少两次常规销量时，其他星期反复出现的缺货也会从缺货保护中排除。

若稳定供应的商品不足 8 款，且可比商品的近期销量和售罄占比同时上升，最近 7 个营业日曾缺货的常卖商品会酌情增加建议。在这类受限的样本中，若销量持续回落，曾经售罄的某款商品后续有 2 天销量低于那次售罄量且明确有剩余，旧的高销量可能不再抬高其他星期的下限。如果至少 7 天填了正数备货量且数量有变化，普通日也会结合售罄销量估计需求，按普通日估计时可排除反复售罄的星期高峰。此时旧高位下限也可以在两次有明确剩余后解除。近期销量比平常高出 15% 以上时，通常需满足 3 天，已识别固定高峰且按普通日变动备货时仍为 2 天。仅适用于至少有 7 个常规样本、那次售罄量超过当前估计的商品。缺失的余货记录、半价为主和发生缺货的日期均不作余货证据。目标同星期的缺货下限始终保留。

缺货日从普通日均排除。最近 7 个营业日中最高的可比缺货销量构成下限，至少增加 10% 或 1 件；选择更高余量时用该余量，仅加一次。常规销量推荐和缺货下限取较大值。最近 7 个营业日内，至少 2 个未缺货日记录了正数备货和剩余，且合计剩余占备货 20% 以上时，显示减量提示，不再次压低销量推荐。两项判断都展示依据，不推测实际流失需求。

新增 `preparation_days` / `preparation_items` 随账本完整备份和恢复。v4 及旧备份打开时自动创建空备货记录。v11 升级保留已有记录，并允许同时保存曾缺货和收工剩余。仅有备货历史的商品删除时也改为停用。清空操作的确认已包含每日备货记录，会先创建安全备份。

`test` 新增持久化、旧账本升级、备份恢复、休息/收工、缺货下限、剩余提示、空白/零及原子输入校验。`test:preparation-ui` 验证真实表单填写保存和推荐联动。`preview:preparation` 打开 `.cache/preparation-preview-v2/` 独立演示账本，正常营业数据不会被写入模拟记录。

## 馅料盘点与扫码分工

- 「馅料库存」按未开封整袋作账。盘点填写实盘整袋数、操作人和原因，提交时显示账实差异。整袋退给供应商和破损报废有各自的流水。
- 在「库存流水」可以撤销可更正的误录。系统追加反向记录并保留原流水。涉及后续盘点、出库或销售的记录，按最新实物重新盘点。
- 「备份与设置 → 扫码枪设置」可指定库存扫码枪，默认 2 号枪。点击入库、拆袋或登记条码时同步切换扫码通道，指定枪处理库存，另一把继续收银。单把键盘枪请分开操作。
- 支持配置键盘前缀的扫码枪可设置为 F9 开头、回车或 Tab 结尾，扫码能与表单输入区分。使用普通键盘扫码模式且没有前缀时，请先移出输入框再扫。
- 在馅料编辑里，可以为同一种馅料登记多种包装条码。换主条码时会保留原条码，新旧码共用库存。若之前版本已经覆盖了某个旧条码，可在编辑界面补登。
- 账本升到 v12 前会保存校验后的升级备份。旧首卖关联会按已有拆袋记录核对，无法确认的关联将从新版账本移除，原记录仍可从升级前备份查阅。
- 旧账本升到 v10 时会保存升级前的校验备份。旧版库存入库和拆袋记录会纳入流水。盘盈单独记账，清空销售后已关联或耗尽的历史到货批次会退出首卖匹配。
- 入库后批次显示「待拆袋」。使用馅料时扫码登记拆袋，系统按最近一次确认的拆袋批次自动关联首笔销售。系统会列出跨批分配并阻止整笔提交，请分批登记并在换批前核对首卖。旧记录若显示「待人工核对」，可用「补录首卖」按流水号核对有效、对应且未关联的原销售。撤销首卖后，系统仅从同一批次已关联的有效销售中补选。
- 新登记的馅料没有整袋库存时立即提示补货。Windows 双枪支持英文键盘可输入的条码符号，例如 `/`、`.`、`+`。旧版已保存的其他包装码仍可手填，也可补登可扫的包装码。
