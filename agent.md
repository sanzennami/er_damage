# Agent Guide

## Codex 会话维护规范（优先于下文历史流程）

1. 开始先看 `git status --short` 和相关 diff，保留已有改动及未跟踪文件。未经用户明确授权禁止暂存、commit、push、发布或运行联网更新脚本（包括 update、sync、抓取、push.cmd 及其包装命令）。下文联网流程仅供授权后参考。
2. 中文源码、JSON 和文档必须保持 UTF-8。禁止用 PowerShell 默认编码、`Get-Content | Set-Content`、重定向或 shell heredoc 整文件回写。用局部补丁，读取时显式指定 UTF-8，复查 diff 中的中文、反斜杠和控制字符。
3. 改数据前先读两份 README。技能整合先运行 `node scripts/consolidate-hero-skills.mjs --dry-run`，核对条数和校准字段。预演不会写入，也不会列出所有元数据变化。另查来源、手工锁和保护条目，发现意外差异就停止写入。正式整合会覆盖技能、装备、角色和冲突报告，仅在明确授权并核对预演后执行。常规补丁仍走下文幂等流程。
4. 公式变更用 `calculateSkill(skill, level, context, { strict: true })` 校验。语法错误、未知变量和非有限结果必须失败，不能把运行时兜底 0 当作验证成功。对照可靠来源手算代表值，补充正常值、边界与回归测试。数据变动后在页面核对结果并检查缓存覆盖。
5. 交付前依次运行以下命令，逐项确认退出码，报告失败和构建警告。性能变动同时比较入口与首屏所有 JS 的原始和 gzip 体积。

```bash
npm run self-check
node --test scripts/calculation.test.mjs
npm run build
git diff --check
```

### 常见计算坑点

- 技能与普攻共用 effectiveDefense。各减防比例限于 [0,1]，先乘比例再扣固定穿透，最终防御最低 0。负减伤不产生易伤，适用减伤合计达到 100% 时倍率归零，其余按下文加减法结算。
- 区分普攻、技能、真伤、治疗和护盾。普攻固定值在防御和暴击之后加，普攻增幅与成长属性不可重复计算。唯一属性取最大值。
- 区分自身与目标体力、角色等级与技能等级、百分数与小数。检查零分母、溢出、合法 0 档、互斥段和满层阈值。先取整单段再乘命中数。
- 装备按数组引用缓存名称索引，编辑时替换数组。主页面和装备选择器共用 `equipmentByName`，同名取第一件。
- Vite 的 `?runtime` 保留补丁日志的 `gameVersion` 及装备的 `id/name/imageUrl/tooltip`。新增读取字段须同步更新 `vite.config.mjs`，避免再导入完整清单。静态分包仍参与首屏加载，核查 `dist/index.html` 和实际请求。
- 本地设置按键防抖，隐藏或离开页面时写入待保存值。验证连续修改、刷新、禁用存储及配额不足，保留公告已读标记的纯字符串格式。

## Project Summary

React + Vite damage calculator for Eternal Return. It started as a port of the Excel workbook
`伤害计算器改版.xlsx` (kept in the repo as reference) and now covers characters, equipment, traits/augments,
tactical skills, mastery scaling, basic-attack damage, heal/shield projection, equipment-effect
damage, combos, and a multi-loadout comparison page with charts.

Use `npm run self-check` and the current JSON files for counts and `heroStatus.json` for verification status.

UI language is Simplified Chinese. `README.md` and `src/data/README.md` are the authoritative,
detailed docs — **read them before changing data**. This file is the short version for agents.

## Tech Stack

- Vite `4.5.x`, React `18.2.0`
- Plain CSS in `styles/globals.css`
- No TypeScript, no UI component library
- Deployed to Cloudflare Pages (`wrangler.toml`, output `dist`)

## Commands

```bash
npm install
npm run dev     # http://localhost:5173
npm run build   # main verification command — run before committing
```

```bash
node scripts/apply-patch-log.mjs      # push data to the target state (idempotent — run twice)
node scripts/export-hero-caveats.mjs  # regenerate docs/hero-caveats.md
npm run audit:skill-scaling           # patch text has per-level %, formula has no [..][level-1]
npm run audit:character-drift         # characters.json silently stale vs the datamined snapshot
npm run build:weapon-presets          # weaponRoutesRecommend.json -> weaponRoutePresets.json
```

Data pipeline scripts live in `scripts/*.mjs` (see README section 10). `npm run update:gamedata`
refreshes the er-gamedata clone in `.er-gamedata-cache/`.

## Architecture

Three layers — keep them separated:

| Layer | Path | Responsibility |
| --- | --- | --- |
| Data | `src/data/*.json` | Everything data-driven. See `src/data/README.md`. |
| Logic | `src/lib/*.js` | Pure functions, no React. |
| UI | `src/App.jsx` | React state, equipment/trait calculation, markup. |

- `src/lib/formula.js` — number helpers, formula evaluation, per-skill damage, progressive damage
- `src/lib/skillSources.js` — reads `heroSkills.json`, authority-based dedupe, merges saved config
- `src/lib/specialRules.js` — display/aggregation behaviour from `specialSkillRules.json`
- `src/lib/characterStats.js` — character growth stats (datamined base, in-game capture overrides on conflict)

`src/data/` has two levels: **top level is the edit surface and the only thing the app reads**;
`src/data/sources/` holds raw imports produced by the fetch/export scripts and is never read at runtime.

## Rules that matter most

**1. Never touch the hand-calibrated formulas.** Protect the 16 historically calibrated entries
with ID prefixes `yumin-` and `nun-` for 俞岷 (Yumin) and 奇娅拉 (Chiara). Identify them by ID
even when the current source is an official patch and `manual` is false.
Do not modify, re-derive, or "improve" them, and never let a
generator or migration script write to them. Their display/aggregation behaviour lives in
`specialSkillRules.json` — add hero-specific behaviour there, never as `selectedHero === 'xxx'`
branches in `App.jsx`.

**2. er-gamedata is not authoritative.** `pypy-vrc/er-gamedata` is player-maintained datamined data
and is provably wrong in places (its legacy table records physical scaling as `ap` instead of
`attack` for characters like 杰琪 and 翡翠). It is only used to bootstrap the skill skeleton once.
**Official patch notes outrank it for every value and effect.**

Priority is decided by data authority, not by which file an entry lives in
(`SKILL_SOURCE_AUTHORITY` in `src/lib/skillSources.js`):

| Authority | `source` |
| ---: | --- |
| 100 | `special-skill-rule` |
| 90 | `manual` — any entry with `"manual": true`, in any file |
| 80 | `official-patch-note`, `external-official-patch` |
| 60 | `in-game-client` — values read off the game client UI |
| 40 | `external-wiki-current` and friends |
| 20 | `er-skill-damage-table` |
| 10 | `er-gamedata` |

Consolidation checks authority and timestamp against the existing row. A tie favors the
existing row. Check the candidate changes even when the source has higher authority.

**Do not add or restore `manual: true` in shipped data on your own.** This historical lock
has authority 90. The patch applier holds locked records unless explicitly overridden.
`consolidate-hero-skills.mjs:186` used to stamp it onto any entry diverging from `localConfig`,
which left 22 bogus locks behind; those were reset in Aug 2026 by filing each entry under its real
source instead. If you hand-correct a value, set `source` to where the value actually came from
(`in-game-client` for a client screenshot) — do **not** reach for `manual`.

**3. Skills live in exactly one file: `src/data/heroSkills.json`.** One damage segment = one entry;
cross-source priority is resolved offline by `scripts/consolidate-hero-skills.mjs`, never at runtime.
Losing sources are archived on the entry as `alternatives` (reference only, not used in calculation).
Hand-written entries may carry an arbitrary `formula`; datamined rows can only express
`base + coefficient * variable`. To make an edit stick, go through `patchLog.json` and set `source`
to where the value came from — **not** `manual`, which is reserved (see above).
Never hand-edit anything under `src/data/sources/`. For consolidation follow the dry-run rule above.

**4. Fetch patch notes with `hl=zh-CN`.** The English and Chinese posts are not the same content:
English 12.0 only has Part.1, while the hero/item balance is a separate Part.2 in the Chinese list.
Only the Chinese version carries official translated names. Also check the "不停机维护" hotfix posts
in the range — they sometimes contain value changes.
List: `https://playeternalreturn.com/posts/news?categoryPath=patchnote&hl=zh-CN`

**5. Dedupe identity is `hero | group | skillId | dataKey`** (no `title`). Entries without those
fields fall back to `hero | title`. Equipment and characters are stored separately from skills
(`equipment.json` / `characters.json`) — never mix them back into one file.

**6. Check both saved and shipped values.** The app persists config under
`er-damage-config-v1`. Untouched generated skills follow the shipped data. For user edits
check authority and timestamps in `mergeSkills`. Official equipment fields take precedence
in `mergeEquipment`, which retains custom items and nonempty saved effect text.
Renames are migrated automatically (`src/data/dataMigrations.json` for skill titles; unknown hero
names resolve to the canonical one); numbers are not.

## Key data files

| File | Role |
| --- | --- |
| `heroSkills.json` | **All skills, one entry per damage segment.** The only place to edit skill data. |
| `equipment.json` | All equipment + the 60 stat definitions. Edit equipment values here. |
| `characters.json` | Character base/growth stats + skill-group index. No damage values. |
| `specialSkillRules.json` | Display/aggregation behaviour only (multi-hit, secondary scaling, stack selector, combos). **No formulas.** |
| `masteryStats.json` | Per-level weapon mastery growth. |
| `localConfig.json` | In-app config table defaults: `talents` / `combos`. `equipment`/`skills` stay empty. |
| `patchLog.json` | **Official patch log in target-state form.** Applied by `scripts/apply-patch-log.mjs`, which is idempotent — never revert data to re-run it. Add a new patch by appending an entry. Changes support `was` (the note's before-value, see below), `remove`, `overrideManual`. |
| `heroStatus.json` | Per-hero verification state. `damageTestOnly: false` puts the hero in the normal list; `note` / `caveat` are the human record of what was checked and what is **not** modelled. `caveat` is what `export-hero-caveats.mjs` publishes and what the UI shows. |
| `itemEffectDamage.json` | Equipment/trait effects that deal their own damage (the 特效与附加 panel). |
| `itemEffectModifiers.json` | Equipment effects that only grant stats. `type: "toggle"` = a temporary triggered buff the user opts into; anything permanent is folded in automatically. |
| `weaponRoutePresets.json` | Generated loadout presets keyed `实验体名｜武器类型`. See the last section. |
| `announcement.json` / `helpNotes.json` | Site announcement and help-bubble copy. Editable in-page on localhost only. |
| `dataMigrations.json` | Rewrites stale names in old browser caches. |
| `dakLoadoutAssets.json` | Augments/traits, tactical skills, icons. |
| `sources/*.json` | Raw imports (er-gamedata, wiki/patch pipeline, in-game capture). App never reads these. |

Trait/augment numeric effects are still hardcoded in `TRAIT_EFFECTS` (`src/App.jsx`), and tactical
skill damage in `calculateTacticalSkillEffect` — changing those requires touching `App.jsx`.

## Core Formulas

```text
final AP        = floor((equip AP + talent AP + trait AP + stack AP) * (1 + normal AP% + unique AP% + mastery AP%))
final defense   = max(0, max(0, target defense) * product(1 - each defense reduction) * (1 - pen%) - max(0, flat pen))
defense mod     = 100 / (100 + final defense)
mult(bonus, reduction) = 0 if reduction >= 1, else max(0, 1 + bonus - reduction)
damage mod      = mult(self bonus + equipment amp + trait amp, target reduction + skill reduction)
final mod       = defense mod * damage mod
skill damage    = floor(floor(formula) * final mod)

basic attacks use a SEPARATE multiplier chain (official wiki wording):
basic attack amp = equipment + mastery + effect "IncreaseBasicAttackDamageRatio"
basic attack     = floor((attack * defense mod * crit mult + flat BA damage)
                         * mult(self bonus + BA amp, target BA reduction))
                   crit mult = 1.75 + crit damage; the flat term is added AFTER defense and crit
```

**Skill amp and basic-attack amp are two independent buckets.** Segments the game classifies as
basic-attack damage (`damageType: "basicAttack"` on the entry) run through the basic-attack chain —
they take basic-attack amp and the target's basic-attack reduction, not skill reduction.
Target mastery gives `level * 0.8%` skill reduction (from level 2) and `level * 1%` basic-attack
reduction (1% at level 1, 20% at level 20).

- Unique stats (`unique: true` in `itemStatDefinitions`) take the **max** across items, not the sum.
- Mastery AP% comes from `masteryStats.json` per `characterCode` + weapon type (e.g. 奇娅拉 Rapier
  `SkillAmpRatio` 0.041/level), not a hardcoded constant.
- Target mastery adds `level * 0.8%` skill reduction and `level * 1%` basic-attack reduction.
- All displayed results are floored (`damageFloor`, with a `1e-9` tolerance).

Formula variables — `base`, `ap`, `attack`, `extraAttack`, `stacks`, `level` (skill level),
`heroLevel` (character/mastery level 1-20, for patch notes' `(+实验体等级*N)` terms), plus:

| Variable | Meaning |
| --- | --- |
| `targetHp` / `targetCurrentHp` / `targetLostHp` | target max / current / lost HP |
| `maxHp` / `selfCurrentHp` / `selfLostHp` | **own** max / current / lost HP |
| `extraHp` | own bonus HP (equipment + traits) |
| `defense` / `shield` | own defense / shield |
| `critChance` | crit chance, 0–1 |
| `basicAttackAmp` | basic-attack amp, 0–1 |
| `accumulatedDamage` | manually entered accumulated damage (Daniel W) |

When a patch note says 「体力上限X%」 without 「目标」, it means **your own** max HP → `maxHp`.
Only 「目标体力上限」 is `targetHp`. They often appear in the same sentence.

`evaluateFormula` checks the character and variable allowlists. Use only `Math.min` and
`Math.max` for calls. Invalid expressions return zero in the UI and throw in strict mode.

## Modeling primitives (added after the 12.0b/12.1 client-capture pass)

Everything below is data-driven — reach for these instead of branching in `App.jsx`.
Full details in `src/data/README.md`.

| Situation | How to model |
| --- | --- |
| Patch note writes `(攻击力X%) * (普攻增幅)` | `damageType: "basicAttack"` — do **not** also multiply `basicAttackAmp` in the formula, that double-counts |
| True damage | `damageType: "true"` |
| "Enhances your next basic attack" | `kind: "basicAttack"` — only picks the panel; the damage itself still settles as skill damage |
| Shield / heal | `kind: "shield"` / `"heal"` |
| No damage, only grants a stat | `kind: "buff"` + `buffKey` — gives that slot its own level selector |
| Max is a fixed multiple of min, scaling with charge time | `progressiveDamage`; use the `coefficients` array when several coefficients scale together |
| Scales with target's lost HP between min and max | `(min segment) * (1 + k * targetLostHp / targetHp)` |
| Resource bar 0–100 rather than stacks | `maxStacks` + `stackStep` → slider + number box |
| Hero-specific conditional buff | `modifiers` in `specialSkillRules.json` (dropdown feeding `apPct` / `damageBonus`) |
| …and it has exactly **two** states | still `modifiers`; the UI renders a two-option modifier as a `ToggleSwitch` automatically, no extra field |
| "Stat A converts into stat B" | `statConversion` in `specialSkillRules.json` (Celine: cooldown → skill amp) |
| Permanent form change decided before the fight (Martina 采访中/报道中) | `formSwitch` in `specialSkillRules.json` + `form` on each entry; `filterSkillsByForm` hides the other form's segments. Do **not** use this for forms that swap mid-combat (Ian, Rio) — those stay listed side by side and are marked mutually exclusive in the `caveat`. |
| R enhances Q/W/E and the enhanced segment reuses the base skill's table | put the entry in the base slot with `(R强化)` in the title. `slot` picks the column, `levelSlot` picks which skill's level selector drives it — 5-level tables keep `levelSlot` on the base slot, R's own new 3-level segments use `levelSlot: "R"` |
| Buff granting flat points, not a percentage | `buffKey: "ap"` / `"attackPower"` — these are in `BUFF_FLAT_KEYS` and are **not** divided by 100. `apPct` / `damageBonus` / `basicAttackAmp` are percent-points and are. |
| Buff that scales heals and shields | `buffKey: "healShieldAmp"` — multiplies every `kind: heal` / `kind: shield` entry |
| Damage proportional to "damage you already dealt" (Daniel W) | `accumulatedDamage` variable → a manual input box appears on the skill panel |
| "Scales between min and max by target's lost HP, capped at N% HP left" | `(base + X) * (1 + k * Math.min(1, targetLostHp / (targetHp * t)))` — `interpolationInfo` in `formula.js` string-parses this shape and renders it in Chinese, and suppresses the denominator variable from the additive list |
| Equipment effect that is a **triggered** buff, not a permanent stat | `type: "toggle"` in `itemEffectModifiers.json`. Modelling a 3-second on-hit buff as permanent is what once inflated Ian's attack from 384 to 430. |

**Mutually exclusive segments must differ in the first word of the title.** Grouping keys on the
first space-delimited token after the slot prefix, so a base segment and its enhanced replacement
sharing a first word get summed into one "全段合计" — which is wrong for exclusive variants.

## UI surfaces your data lands in

Knowing which panel an entry falls into decides which fields to set.

| Panel | Fed by |
| --- | --- |
| 技能伤害 (per slot P/Q/W/E/R) | ordinary entries; slot from `slot`, else the title prefix |
| 预计恢复与护盾 | `kind: "heal"` / `kind: "shield"` — never taken through defense or damage reduction |
| 强化普攻 | `kind: "basicAttack"` — shown as "one basic attack including this extra segment" |
| 特效与附加 | `itemEffectDamage.json` (equipment/trait effects that deal damage) |
| 计算过程 | the derived stat cards, including 最终攻击力 and its `attackBreakdownHint` |
| 拉表对比 | `COMPARISON_STAT_METRICS` in `App.jsx`. Metrics are `core` (always shown: 最终法强, 攻击力, 基础/额外攻击力, 每发平A预估, 最终伤害倍率), `standalone` (装备特效伤害 — its own always-present checkbox), or on-demand (only offered when some scenario's gear actually provides that stat, e.g. 冷却缩减, 伤害提升%). The charts follow the checkboxes and each collapses to name + number. |

The announcement dialog auto-opens on load only when `announcement.json` differs from what the
browser last saw — `announcementSignature()` compared against `er-damage-announcement-seen-v1`.
Opening it clears the unread badge. Editing the announcement in-page is localhost-only
(`HELP_NOTES_EDITABLE`); the published build renders help notes read-only through
`<span className="helpNoteText">`, which needs `white-space: pre-line` or newlines get eaten.

Every equipment slot carries an `EMPTY_GEAR_VALUE` 「（空）」 option, in both the builder and the
comparison scenarios. The two auto-fill effects guard on `isEmptyGear` so choosing it is not
immediately overwritten by the weapon-route preset.

## Traps that have actually bitten (do not relearn these)

**Encoding / escaping**

- Edit `App.jsx` with the Edit tool. Running Python through a shell heredoc turned `\b` into a
  literal **backspace byte (0x08)**, so the regex silently never matched — `sed` renders it
  invisibly, only `od -c` shows it.
- **Never** use PowerShell `Get-Content -Raw | Set-Content` on files containing Chinese: PS 5.1
  reads as ANSI and writes UTF-8, mojibaking the whole file **irreversibly**. Recover from git.
- Backticks inside bash heredocs get shell-expanded — write markdown with the Write tool.
- **Git Bash halves backslashes even inside a quoted heredoc** (`\\s` arrives as `\s`), so any
  regex written through one is silently mangled. This was the root cause of every broken-regex
  incident in the Aug 2026 pass. Use `String.fromCharCode(92)`, or avoid regex entirely (the
  `interpolationInfo` parser in `formula.js` is deliberately written with plain string scanning).
  `node -e "…"` is worse — double quotes let bash eat backticks and `${}` too.

**`apply-patch-log` target-state comparison**

The "already at target, skip" check has silently swallowed changes four separate times, each when a
newly added field was not part of the comparison: `maxStacks` → presentation fields → `title`/`source`
→ `coefficientText`/`sourceNote`. **Any new field that gets written onto an entry must also join the
`atTarget` comparison**, or edits to it will never apply. `progressiveDamage` is an object — compare
with JSON, not `===`.

**Counter names** — `stats` only has `applied / already / manualHeld / missing / wasMismatch`.
Using any other name (a `stats.written` once slipped in) makes the summary line print `NaN` and the
whole category vanish from the report.

**React declaration order** — `result` and several memos are declared midway through the component.
Referencing them earlier throws a TDZ error at runtime while `npm run build` still succeeds.

**Patch ordering** — `order` decides who writes last, not authority. Client screenshots read on
12.0b must sort **before** the 12.1 patch note, otherwise the older reading overwrites the newer
official value. Keep one hero per client/model patch: `version` is the internal key
(`client-12.0b-sua`) but `label` (`12.0b`) is what gets printed on the entry, and a patch covering
two heroes prints the wrong hero's name on both.

**Stale display fields.** `sourceLabel` / `sourceVersion` / `sourceDate` are cosmetic strings that
travel with an entry. When an entry's real `source` changes they must be **deleted**, not left
behind, or the UI shows a provenance that contradicts the data (47 entries once displayed
"Wiki / 2025-06-25" on client-read values). Both `apply-patch-log.mjs` and the `preferCanonical`
branch of `mergeSkills` (`CANONICAL_ONLY_FIELDS`) now drop them; keep it that way.

**`getNumber(x) || fallback` swallows a legitimate 0.** `progressiveDamage` step 0 was treated as
unset, which only became visible on a hero whose `default` differed from `min` (Hart Q, default 4)
— and it also produced duplicate React keys. Compare against `undefined` / `null` / `''` explicitly.

**Equipment stat keys are not aliases you can pick from.** The canonical key is `skillAmp`; the
top-level `ap` is only an alias read at one place. Writing `stats.ap` through the patch log created
four junk keys that quietly did nothing.

**Declare comparison-page memos in dependency order.** `availableComparisonMetrics`,
`comparisonEffectColumns`, `comparisonMetricColumns`, `comparisonChartMetrics` form a chain; four
separate TDZ crashes came from referencing one before its `const`. `npm run build` does not catch
this — only loading the page does.

**The browser pane does not composite.** CSS transitions never advance, so `getComputedStyle`
returns the transition's *start* value. A `ToggleSwitch` read as "one step behind" purely because
of this. Disable the transition before measuring, or read state from the DOM instead of styles.

**Console output is buffered across HMR.** Old errors keep showing after they are fixed. To confirm
a build is actually clean, reload the page (or open a fresh tab) and re-read the console.

**Verify numbers in the browser.** Hand-check a few segments after every data change. That step is
what caught basic-attack amp being counted twice (`aggregateEquipmentStats` already folds the
`*ByLv` stats into the base key — do **not** multiply by level again), stacks not reaching `calc`,
a slider that never rendered, and a `.comparisonPage` grid track that grew to the table's
max-content width (2011px in a 946px viewport — fixed with `grid-template-columns: minmax(0, 1fr)`
plus `min-width: 0` on the panels).

**`er-skill-damage-table` (authority 20) is wrong often enough to distrust by default.** The Aug
2026 pass found fabricated segments (Jackie Q/R, Hart Q split in two), an order-of-magnitude error
(Ian R recorded as 20/25/30 instead of 200/300/400), and coefficients copied across from the wrong
state (Ian Q/E carrying the other stance's coefficient, Barbara R attaching the laser's coefficient
to the drone). When a client screenshot disagrees with it, the screenshot wins.

## Entering one hero from client screenshots

This is the recurring task: the user drops 4–6 skill tooltips from the game client and names the
hero. The pipeline is always the same.

1. **Read what already exists first** — `heroSkills.json` entries for that hero, plus
   `characters.json` `skillGroups` for the canonical Chinese skill names and `group` / `skillId`.
2. **Never read skill *names* off a screenshot.** Names come from gamedata / the existing entries.
   (A screenshot once produced 致瘫射击 for Bernice's Q, which is 致瘸射击.) Numbers come from the
   screenshot; names never do.
3. **Write a throwaway script** under the scratchpad that appends one patch to `patchLog.json`:
   `version: "client-<patch>-<hero-key>"`, `order` a `YYYYMMDD` **after** every existing patch that
   touches this hero, `label` the game version, `source: "in-game-client"`. One hero per patch —
   `label` is what gets printed on the entry, so a two-hero patch mislabels both.
4. Each change carries `coefficientText` (the tooltip line verbatim) and a `note` explaining what
   changed and why. New segments need `create: true` plus `hero` / `slot` / `group` / `skillId` /
   `dataKey`. Deletions use `remove: true`.
5. `node scripts/apply-patch-log.mjs` twice — the second run must report 写入 0.
6. **Add a `heroStatus.json` entry**: `damageTestOnly: false`, `verifiedBy`, a `note` listing every
   value that changed and by how much, and a `caveat` listing what is *not* modelled and which
   segments are mutually exclusive. The caveat is user-facing; write it for a player, not a dev.
7. `npm run audit:skill-scaling`, then `npm run build`.
8. **Open the hero in the browser and read the rendered numbers.** Reload first — Vite will not
   always re-import changed JSON, and the page may be showing the pre-edit data.
9. Bump `APP_VERSION` and review the diff. Follow the authorization rules above.

Recurring judgement calls, already settled:

- 「体力上限X%」 without 「目标」 is your own `maxHp`; only 「目标体力上限」 is `targetHp`. They
  routinely appear in the same tooltip.
- A tooltip's damage table is the authority for base values; the inline description is the
  authority for coefficients. When they disagree, the table is usually one skill level off.
- Malformed official copy is common — Xiukai's W has literally unbalanced parentheses in the
  game data. Pick the reading that is not absurd, model it, and say so in the `caveat`.
- A skill that "hits N times over M seconds" gets `maxHits` + `hitNote`, not N separate entries.
- Heals and shields granted to "you and an ally" show the single-target amount; say so in the
  `caveat` rather than doubling the number.

## Maintenance Guidance

- Keep changes minimal and formula-focused. Do not add dependencies (currently react + react-dom + vite only).
- Express hero-specific behaviour as data (`specialSkillRules.json`), not as branches in `App.jsx`.
- Put pure math in `src/lib/formula.js`, data assembly in `src/lib/skillSources.js`.
- New equipment goes in `equipment.json`. The `DEFAULT_EQUIPMENT` array in `App.jsx` is only a
  fallback for when `equipment.json` ships no equipment at all — do not add items there.
- Record provenance on any value you change: `sourceUrl`, `sourceNote`, `updatedAt`.
- When correcting a published Chinese name, append a migration entry to `dataMigrations.json`.
- The one-shot migration scripts in `scripts/archive/` are historical. **Current data changes all go
  through `patchLog.json` + `apply-patch-log.mjs`**, which is idempotent — write a throwaway script
  that appends a patch entry, run it, then run the applier twice and confirm the second says 写入 0.
- **Record the note's before-value in `was`.** Patch notes read "A → B"; we only store B, but A is
  free verification: if our value before the patch matches neither A nor B, we recorded something
  wrong earlier. This caught four Sua coefficients I had misread off screenshots by +5 points each.
  It only warns, never blocks.
- After a data change: `node scripts/export-hero-caveats.mjs` regenerates `docs/hero-caveats.md`
  (never hand-edit that file), then bump `APP_VERSION` before the final checks above.
- Leave changes unstaged unless explicitly authorized. The user pushes manually, and `push.cmd` ships the whole
  working tree, so never leave scratch data under `src/data/`.

## Git Notes

- Remote: `https://github.com/sanzennami/er_damage.git`
- `node_modules/`, `dist/`, `.vite/`, `.next/`, `.er-gamedata-cache/`, `.er-gamedata-tmp/` are ignored
- Current app version constant: `APP_VERSION` in `src/App.jsx` — bump it with every batch of changes

## characters.json 会悄悄过期

`npm run update:gamedata` 只写 `src/data/sources/erGameData.json`；`src/data/characters.json`
只被 `apply-patch-log.mjs` 改。两边从来不互相校验，所以最初导入时错掉的基础属性会一直躺着。
2026-08-19 就是这样发现克雷弗整条记录停在旧值、`growth` 还是 `null`——而它是默认可见的英雄，
Lv20 攻击力停在 43（应为 118）。

刷完解包后跑一次：

```bash
npm run audit:character-drift
```

它会把差异分成「有公告背书」（补丁 order 比解包快照新，正常）和「没人背书」（多半是陈旧导入，
要处理），并单独警告有解包成长数据、我们却还是 `null` 的实验体。

## 官方武器路线推荐 → 装备预设

`src/data/sources/weaponRoutesRecommend.json` 是官方接口返回的 100 条武器路线原始数据。

```bash
npm run build:weapon-presets
```

生成 `src/data/weaponRoutePresets.json`，键是「实验体名|武器类型」，覆盖情况以本地自检为准。
一条路线里 `weaponCodes` 是英雄级过渡装、`lateGameItemCodes["0"]` 是成型装——取成型装，缺槽用过渡装补。
（`lateGameItemCodes` 的 "2"/"3" 在源数据里本身就不完整，会出现两件头部、没有武器，别用。）

App 侧的规则：

- 换实验体时落在**第一把有配装可用的武器**上（用户存过的 > 官方预设 > `weapons[0]`）。
  不能直接用 `weapons[0]`：秀雅默认是锤，官方只给了棍棒路线。
- 用户改过的配装按 `heroLoadouts["实验体|武器类型"]` 存进 localStorage，盖过官方预设。
- 判断「改没改过」不用标志位，而是把当前配装和预设逐项比（`loadoutFieldsEqual`）：
  一致就删掉覆盖记录，这样以后预设更新了还能跟着更新。
- 记录只在**组合键没变**的那一帧发生（`loadoutRecordKeyRef`）。刚切实验体的那一帧武器类型已经是
  新的、装备还是上一个实验体的，那时候记下去会把旧配装错挂到新实验体名下。
- 改 `[selectedHero]` 那个 effect 时注意：紧跟着的第二个 effect 看到的 `weaponTypeFilter`
  还是切换前的值（同一次提交里 setState 尚未生效），它的兜底也必须走 `preferredWeaponRawFor`，
  否则会把刚按推荐路线选好的武器顶掉。

## 「承受伤害增加」的两种建模

看它放大谁的伤害，别混用：

- **易伤类**（放大所有来源，队友打上去也享受）→ `specialSkillRules.json` 的 `modifiers` 开关，
  选项给 `damageBonus`。例：秀雅 Q 冲撞点，站在上面的敌人承受伤害 +30%。
- **自增伤类**（只放大自己特定几段）→ 在受影响的技能条目上写 `selfAmp`，
  页面在总计下面多一行「受{source}增伤时伤害」。例：彰一 E 协商，被标识的敌人
  **因投掷的短剑**承受伤害 +25%，只影响他自己的 R 短剑和 P 短剑。

```jsonc
"selfAmp": { "source": "协商", "multiplier": 1.25, "note": "……" }
```

`multiplier` 写加成后的倍率（1.25）不是增量（0.25）。`selfAmp` 已加进 apply-patch-log
的 `PRESENTATION_FIELDS`，补丁里可以直接带。

自增伤类不做成开关的理由：开关是全局的，没法只作用于部分段，而且容易忘了关掉——
把加成后的值直接列在受影响的那一段旁边，看数时不会漏也不会串。

## 增益的「满层才生效」

有的被动不是逐层累加，而是**攒够了一次性给**。西尔维娅 P 卢米亚越野赛探索满 10 个区域
才 +5% 技能增幅，路上 9 个区域一点都没有。这类增益条目写：

```jsonc
"kind": "buff", "buffKey": "apPct", "bases": "5,5,5",
"maxStacks": 10, "defaultStacks": 10,
"stackLabel": "已探索区域",
"stackMode": "slider",       // 层数多的用滑块，别用步进器点十下
"onlyAtMaxStacks": true      // 不足满层贡献 0，满层给一份（不乘层数）
```

`buffContribution()` 统一处理这两种：默认「每层 × 层数」，标了 `onlyAtMaxStacks`
就变成阈值型。界面上的说明文字也会跟着从「每层 X」变成「满 N 层时 X」。

## 一个英雄两套技能（形态）怎么放

两种做法，按切换频率选：

- **形态开关**（`specialSkillRules` 的 `formSwitch` + 条目上的 `form`）——适合**单向、不常切**的，
  例：玛蒂娜攒够录像叠层后永久进入报道中。
- **同槽并列**（标题加【状态】前缀，组名用连字符拆开）——适合**来回频繁切**的，
  例：西尔维娅上下车两套，Q/W/E 每个槽位下并列放【下车】和【摩托】两条，摆在一起才好比。

同槽并列时务必在 caveat 里写明「两套互斥、不能相加」，因为页面看上去就是两段并列。

## 伤害区间与门槛型增益

- **`damageRange`** —— 伤害随状态在两个数之间浮动、官方没给换算曲线时用。
  总计那行显示成 `0~74`（原始 `0~154`）。凡是这类都要写成区间，别只写上限。
  和 `progressiveDamage` 的区别：后者有明确档位能逐档列出，前者只能给两端。

  ```jsonc
  "damageRange": { "min": 0, "note": "根据摩托车当时的移动速度……" }
  ```

- **`onlyAtMaxStacks`** —— `kind: "buff"` 默认「每层 × 层数」，攒满门槛才一次性生效的
  写这个（西尔维娅 P 满 10 个区域才 +5% 技能增幅，9 个一点没有）。
  配 `"stackMode": "slider"` 把层数选择器换成拉杆。

两个字段都已加进 apply-patch-log 的 `PRESENTATION_FIELDS`。

补丁里想**清掉**已经写进 heroSkills 的某个字段，要显式置成空串——
`delete` 只是不带这个字段，apply 时不会去动库里已有的值。

## 抓更新公告时别只看「更新日志」分类

`playeternalreturn.com/posts/news?categoryPath=patchnote` 只列正式更新日志（如 12.2 = 3783），
**不停机维护公告不在这个分类里**，但它们照样改技能数值。12.2 之后就有三条：

| 公告号 | 标题 | 有无数值改动 |
| --- | --- | --- |
| 3784 | 维护结束&更新日志补充内容 | 无（仅 bug 修复） |
| 3798 | 12.2a 不停机维护 | 无 |
| 3801 | **12.2b 不停机维护** | **有**（露西娅 P、杰琪短剑熟练度） |
| 3810 | 12.2c 不停机维护 | 无 |

正确做法是**顺着公告号往后遍历** `posts/news/{id}`，看标题里有没有「不停机维护」：

```bash
node -e "for(let i=3784;i<=3820;i++){/* fetch posts/news/i 读 <title> */}"
```

同一个大版本里可能连着出 a/b/c，别抓到一条就停。

## 页面上的「数据版本」

`patchLog.json` 顶层的 `gameVersion.label` 决定页签栏右边显示什么版本号。
**核完公告要手动更新它**，包括那些只有 bug 修复、不产生补丁条目的版本——
显示的是「跟进到哪一版」，不是「最后一次改数值的是哪一版」（后者记在 `lastDataChange`）。
