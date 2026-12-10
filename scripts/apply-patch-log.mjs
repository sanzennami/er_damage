// 按官方补丁日志把数据推到目标态。**幂等，可以随时重跑。**
//
// 设计要点（和早期那版一次性迁移脚本的区别）：
//
//   - 记录的是「该补丁之后应该是什么值」（目标态），不是「从 A 改成 B」的增量。
//   - 因此判断依据是**当前值是否已等于目标值**，而不是「改前值对不对得上」。
//     已经达标就跳过，永远不需要 git checkout 还原数据再跑。
//   - 跟版本走：新版本上线只需在 src/data/patchLog.json 末尾追加一段，再跑一次本脚本。
//   - 标了 "manual": true 的技能条目不会被自动覆盖，只会列出待确认的官方新值，
//     由人工决定是否采纳；除非该条变更显式写了 "overrideManual": true。
//
// 用法：
//   node scripts/apply-patch-log.mjs              应用全部补丁
//   node scripts/apply-patch-log.mjs --from 12.0  只应用该版本及之后
//   node scripts/apply-patch-log.mjs --dry-run    只报告，不写文件

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(rootDir, 'src', 'data');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const fromIndex = args.indexOf('--from');
const fromVersion = fromIndex >= 0 ? args[fromIndex + 1] : null;

const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));
const writeJson = (file, value) => writeFile(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');

const num = (value) => {
  const next = Number(value);
  return Number.isFinite(next) ? next : null;
};
const sameNumber = (a, b) => {
  const x = num(a);
  const y = num(b);
  if (x === null || y === null) return String(a) === String(b);
  return Math.abs(x - y) < 1e-9;
};

function setByPath(target, dottedPath, value) {
  const parts = dottedPath.split('.');
  const last = parts.pop();
  let node = target;
  for (const part of parts) {
    if (!node[part] || typeof node[part] !== 'object') node[part] = {};
    node = node[part];
  }
  const previous = node[last];
  node[last] = value;
  return previous;
}
function getByPath(target, dottedPath) {
  return dottedPath.split('.').reduce((node, part) => (node === undefined || node === null ? node : node[part]), target);
}

// 只影响界面呈现、不影响数值本身的字段（叠层选择器、命中次数、护盾/治疗标记、武器分支公式切换）
const PRESENTATION_FIELDS = ['slot', 'levelSlot', 'maxStacks', 'stackLabel', 'stackStep', 'stackGroup', 'defaultStacks', 'form', 'maxHits', 'defaultHits', 'hitLabel', 'hitNote', 'kind', 'buffKey', 'damageType', 'ignoreSkillDamageBonus', 'healRatio', 'progressiveDamage', 'selfAmp', 'onlyAtMaxStacks', 'stackMode', 'damageRange', 'weaponFormulas', 'weaponCoefficientText'];

/** progressiveDamage 是对象，不能用 === 比，否则每次都判定成没达标、反复重写。 */
function samePresentationValue(a, b) {
  if (a && typeof a === 'object') return JSON.stringify(a) === JSON.stringify(b);
  return a === b;
}

/**
 * 条目上那句来源说明。达标判断和实际写入必须用同一份，否则改说明永远写不进去。
 *
 * 印的是 patch.label（人看的版本号，例如「12.0b」），不是 patch.version（内部标识）。
 * 早期把几个英雄的客户端手动截图录入打包成一段时，version 是 client-12.0b-piolo-hyejin 这种，
 * 直接印出来会让慧珍的条目上出现皮奥洛的名字。
 */
function composeSourceNote(patch, change) {
  const label = patch.label || patch.version;
  const origin = change.source === 'in-game-client'
    ? `客户端手动截图录入 ${label}`
    : `官方公告 ${label}`;
  return [`${origin} 数值：${change.coefficientText || ''}`, change.note].filter(Boolean).join(' ');
}

const STAT_ALIAS = {
  attackPower: 'attackPower', skillAmp: 'ap', cooldownReduction: 'cd', defense: 'defense',
  maxHp: 'maxHp', sightRange: 'sightRange', penetrationDefense: 'pen',
  penetrationDefenseRatio: 'penPct', skillAmpRatio: 'apPct'
};

async function main() {
  const files = {
    patchLog: path.join(dataDir, 'patchLog.json'),
    heroSkills: path.join(dataDir, 'heroSkills.json'),
    equipment: path.join(dataDir, 'equipment.json'),
    characters: path.join(dataDir, 'characters.json'),
    mastery: path.join(dataDir, 'masteryStats.json')
  };

  const patchLog = await readJson(files.patchLog);
  const heroSkills = await readJson(files.heroSkills);
  const equipment = await readJson(files.equipment);
  const characters = await readJson(files.characters);
  const mastery = await readJson(files.mastery);

  const skillById = new Map(heroSkills.skills.map((skill) => [skill.id, skill]));
  const equipByName = new Map(equipment.equipment.map((item) => [item.name, item]));
  const charByName = new Map(characters.characters.map((item) => [item.name, item]));

  const stats = { applied: 0, already: 0, manualHeld: 0, missing: 0, wasMismatch: 0 };
  const report = { generatedAt: new Date().toISOString(), dryRun, patches: [] };

  const ordered = [...(patchLog.patches || [])].sort((a, b) => a.order - b.order);
  const startOrder = fromVersion
    ? (ordered.find((patch) => patch.version === fromVersion)?.order ?? -Infinity)
    : -Infinity;

  // 先把日志折叠成「每个目标的最新值」：同一目标被多个补丁改过时只应用最后一次，
  // 避免每次重跑都把被后续补丁覆盖掉的中间值再写一遍。
  const latest = new Map();
  for (const patch of ordered) {
    if (patch.order < startOrder) continue;
    const put = (kind, key, change) => latest.set(`${kind}|${key}`, { kind, change, patch });
    for (const change of patch.skills || []) put('skill', change.id, change);
    for (const change of patch.equipment || []) put('equipment', `${change.name}|${change.stat}`, change);
    for (const change of patch.characters || []) put('character', `${change.hero}|${change.path}`, change);
    for (const change of patch.mastery || []) put('mastery', `${change.hero}|${change.type}|${change.stat}`, change);
  }
  const byPatch = new Map(ordered.map((patch) => [patch.version, { skills: [], equipment: [], characters: [], mastery: [] }]));
  for (const { kind, change, patch } of latest.values()) {
    const bucket = byPatch.get(patch.version);
    if (kind === 'skill') bucket.skills.push(change);
    else if (kind === 'equipment') bucket.equipment.push(change);
    else if (kind === 'character') bucket.characters.push(change);
    else bucket.mastery.push(change);
  }
  const effective = ordered
    .filter((patch) => patch.order >= startOrder)
    .map((patch) => ({ ...patch, ...byPatch.get(patch.version) }));

  for (const patch of effective) {
    const log = { version: patch.version, date: patch.date, applied: [], already: 0, manualHeld: [], missing: [], wasMismatch: [] };

    /**
     * 「改前值」反查。
     *
     * 官方公告写的是「A → B」，我们只记 B（目标态）。但那个 A 是一份免费的校验数据：
     * 如果补丁生效前我们记的值既不等于 B、也不等于 A，说明**我们某处录错了**。
     *
     * 这个检查抓到过真问题：秀雅四条系数我从截图读高了 5 个百分点，
     * 12.1b 公告的「改前」值与库里原有的官方值完全吻合，一比就露馅了。
     *
     * 只在还没达标时比 —— 已经推到目标态的条目本来就不该等于改前值。
     */
    const checkWas = (kind, name, current, was, format = (v) => String(v)) => {
      if (was === undefined || was === null) return;
      const same = typeof was === 'number' ? sameNumber(current, was) : String(current) === String(was);
      if (same) return;
      log.wasMismatch.push(`${kind} ${name}：公告说改前是 ${format(was)}，我们记的却是 ${format(current)}`);
      stats.wasMismatch += 1;
    };

    const stamp = (entry) => {
      entry.patchVersion = patch.version;
      entry.patchOrder = patch.order;
      entry.updatedAt = `${patch.date}T02:00:00.000Z`;
      entry.sourceUrl = patch.url;
      entry.sourceTitle = patch.title;
    };

    // --- 技能 ---
    for (const change of patch.skills || []) {
      let entry = skillById.get(change.id);
      // "remove": true 用来删掉重复段（同一段伤害被两套导入各建了一条）。
      // 条目已经不在了就算已达标，重跑不会报「未找到」。
      if (change.remove) {
        if (!entry) { log.already += 1; stats.already += 1; continue; }
        if (entry.manual === true && change.overrideManual !== true) {
          log.manualHeld.push({ id: change.id, hero: entry.hero, title: entry.title, keep: { bases: entry.bases, formula: entry.formula }, official: { bases: '(删除)', formula: '(删除)' } });
          stats.manualHeld += 1;
          continue;
        }
        if (!dryRun) {
          const at = heroSkills.skills.indexOf(entry);
          if (at >= 0) heroSkills.skills.splice(at, 1);
          skillById.delete(change.id);
        }
        log.applied.push(`skill 删除 ${entry.hero} ${entry.title}`);
        // 计数字段是 applied，写成 written 的话汇总行会变成 NaN
        stats.applied += 1;
        continue;
      }
      if (!entry) {
        // 补丁公布了新实验体/新伤害段时，允许建条：需要带全身份字段
        if (change.create && change.hero && change.bases && change.formula) {
          entry = {
            id: change.id,
            hero: change.hero,
            heroKey: change.heroKey,
            slot: change.slot,
            title: change.title,
            group: change.group,
            skillId: change.skillId,
            dataKey: change.dataKey,
            bases: '',
            maxLevel: 0,
            formula: '',
            source: change.source || 'official-patch-note',
            manual: false
          };
          if (change.authority !== undefined) entry.authority = change.authority;
          else if (!change.source) entry.authority = 80;
          if (!dryRun) {
            heroSkills.skills.push(entry);
            skillById.set(entry.id, entry);
          }
          log.created = (log.created || 0) + 1;
        } else {
          log.missing.push(`skill ${change.id}`);
          stats.missing += 1;
          continue;
        }
      }
      const wantBases = change.bases ?? entry.bases;
      const wantFormula = change.formula ?? entry.formula;
      // 展示参数也要参与「是否已达标」的判断，否则数值没变时新字段永远写不进去
      const samePresentation = PRESENTATION_FIELDS
        .every((field) => change[field] === undefined || samePresentationValue(change[field], entry[field]));
      // 标题和来源也要比：只改名或只换来源（例如 Wiki 值被客户端手动截图录入确认）时数值不变，
      // 不比的话这类变更永远写不进去。
      const sameTitle = change.title === undefined || change.title === entry.title;
      const sameSource = change.source === undefined || change.source === entry.source;
      // 官方原文与说明同理：数值没动、只是补一句来源说明时也要能写进去。
      const sameCoefficientText = !change.coefficientText || change.coefficientText === entry.coefficientText;
      const sameSourceNote = composeSourceNote(patch, change) === entry.sourceNote;
      const atTarget = String(entry.bases) === String(wantBases)
        && String(entry.formula) === String(wantFormula)
        && samePresentation && sameTitle && sameSource
        && sameCoefficientText && sameSourceNote;

      if (atTarget) {
        if (entry.patchOrder === undefined && !dryRun) { entry.patchVersion = patch.version; entry.patchOrder = patch.order; }
        // 补丁的标题和链接不参与「是否已达标」的判断（它们不影响数值），
        // 但改了之后还是得同步下来——否则改补丁标题或撤掉链接时，
        // 那些数值恰好没动的段会一直挂着旧的出处信息。
        if (!dryRun && entry.patchVersion === patch.version) {
          if (entry.sourceTitle !== patch.title) entry.sourceTitle = patch.title;
          if (entry.sourceUrl !== patch.url) {
            if (patch.url) entry.sourceUrl = patch.url;
            else delete entry.sourceUrl;
          }
        }
        log.already += 1;
        stats.already += 1;
        continue;
      }
      // 还没达标才比改前值：公告的 A 对不上我们的现值 → 我们录错了
      if (change.was) {
        checkWas('skill', `${entry.hero} ${entry.title}`, entry.bases, change.was.bases);
        checkWas('skill', `${entry.hero} ${entry.title}`, entry.formula, change.was.formula);
      }
      // "overrideManual": true 表示这条人工值本来就是脚本推导出来的待复核值，
      // 且已经有更晚的官方公告给出确定数值，允许公告压过去。
      // 俞岷 / 奇娅拉那种真正人工校对过的条目走 special-skill-rule，不在这里。
      if (entry.manual === true && change.overrideManual !== true) {
        log.manualHeld.push({ id: change.id, hero: entry.hero, title: entry.title, keep: { bases: entry.bases, formula: entry.formula }, official: { bases: wantBases, formula: wantFormula } });
        stats.manualHeld += 1;
        continue;
      }
      if (!dryRun) {
        entry.bases = wantBases;
        entry.maxLevel = String(wantBases).split(',').filter((value) => value.trim() !== '').length || entry.maxLevel;
        entry.formula = wantFormula;
        if (change.title) entry.title = change.title;
        if (change.overrideManual === true) entry.manual = false;
        // 界面参数：叠层上限/标题、命中次数上限、非伤害类型（护盾/治疗）
        for (const field of PRESENTATION_FIELDS) {
          if (change[field] !== undefined) entry[field] = change[field];
        }
        if (change.coefficientText) entry.coefficientText = change.coefficientText;
        // 默认来源是官方公告；客户端截图读数等其它来路在变更里显式声明 source
        entry.source = change.source || 'official-patch-note';
        entry.authority = change.authority ?? (change.source ? undefined : 80);
        if (entry.authority === undefined) delete entry.authority;
        entry.sourceNote = composeSourceNote(patch, change);
        // sourceLabel / sourceVersion 是导入时冻结的展示文案，界面优先读它们。
        // 换了来源却不清掉的话，页面会一直显示旧来路（例如已经是客户端读值却仍写着
        // "Wiki / 2025-06-25"）。删掉让 App 按 source + updatedAt 现算。
        delete entry.sourceLabel;
        delete entry.sourceVersion;
        delete entry.sourceDate;
        stamp(entry);
      }
      log.applied.push(`skill ${entry.hero} ${entry.title}`);
      stats.applied += 1;
    }

    // --- 装备 ---
    for (const change of patch.equipment || []) {
      const item = equipByName.get(change.name);
      if (!item) {
        log.missing.push(`equipment ${change.name}`);
        stats.missing += 1;
        continue;
      }
      item.stats = item.stats || {};
      const current = item.stats[change.stat];
      const atTarget = change.remove ? current === undefined : sameNumber(current, change.value);
      if (atTarget) {
        log.already += 1;
        stats.already += 1;
        continue;
      }
      checkWas('equipment', `${change.name}.${change.stat}`, current, change.was);
      if (!dryRun) {
        if (change.remove) delete item.stats[change.stat];
        else item.stats[change.stat] = change.value;
        const alias = STAT_ALIAS[change.stat];
        if (alias) item[alias] = change.remove ? 0 : change.value;
        item.patchVersion = patch.version;
        item.patchOrder = patch.order;
      }
      log.applied.push(`equipment ${change.name}.${change.stat}`);
      stats.applied += 1;
    }

    // --- 实验体属性 ---
    for (const change of patch.characters || []) {
      const character = charByName.get(change.hero);
      if (!character) {
        log.missing.push(`character ${change.hero}`);
        stats.missing += 1;
        continue;
      }
      if (sameNumber(getByPath(character, change.path), change.value)) {
        log.already += 1;
        stats.already += 1;
        continue;
      }
      checkWas('character', `${change.hero}.${change.path}`, getByPath(character, change.path), change.was);
      if (!dryRun) {
        setByPath(character, change.path, change.value);
        character.patchVersion = patch.version;
        character.patchOrder = patch.order;
      }
      log.applied.push(`character ${change.hero}.${change.path}`);
      stats.applied += 1;
    }

    // --- 武器熟练度 ---
    for (const change of patch.mastery || []) {
      const character = charByName.get(change.hero);
      const record = character && mastery.find((item) => item.characterCode === character.code && item.type === change.type);
      const option = record?.options?.find((item) => item.stat === change.stat);
      if (!option) {
        log.missing.push(`mastery ${change.hero}/${change.type}/${change.stat}`);
        stats.missing += 1;
        continue;
      }
      if (sameNumber(option.value, change.value)) {
        log.already += 1;
        stats.already += 1;
        continue;
      }
      checkWas('mastery', `${change.hero}/${change.type} ${change.stat}`, option.value, change.was);
      if (!dryRun) option.value = change.value;
      log.applied.push(`mastery ${change.hero}/${change.type}/${change.stat}`);
      stats.applied += 1;
    }

    report.patches.push(log);
  }

  if (!dryRun) {
    await writeJson(files.heroSkills, heroSkills);
    await writeJson(files.equipment, equipment);
    await writeJson(files.characters, characters);
    await writeJson(files.mastery, mastery);
  }

  for (const log of report.patches) {
    const parts = [`已达标 ${log.already}`];
    if (log.applied.length) parts.push(`本次写入 ${log.applied.length}`);
    if (log.created) parts.push(`新建 ${log.created}`);
    if (log.manualHeld.length) parts.push(`人工保留 ${log.manualHeld.length}`);
    if (log.missing.length) parts.push(`未找到 ${log.missing.length}`);
    console.log(`[${log.version}] ${parts.join(' / ')}`);
    log.applied.slice(0, 8).forEach((line) => console.log(`    + ${line}`));
    if (log.applied.length > 8) console.log(`    + …其余 ${log.applied.length - 8} 条`);
    log.missing.forEach((line) => console.log(`    ? ${line}`));
  }

  const held = report.patches.flatMap((log) => log.manualHeld);
  if (held.length) {
    console.log(`\n以下 ${held.length} 条是人工数据，未被覆盖，请自行确认是否采纳官方新值：`);
    held.forEach((item) => {
      console.log(`  · ${item.hero} ${item.title} (${item.id})`);
      console.log(`      现用(人工): ${item.keep.bases} | ${item.keep.formula}`);
      console.log(`      官方新值 : ${item.official.bases} | ${item.official.formula}`);
    });
  }

  const mismatches = report.patches.flatMap((log) => log.wasMismatch);
  if (mismatches.length) {
    console.log(`\n⚠ 有 ${mismatches.length} 处「改前值」对不上 —— 公告说改前应该是 A，我们记的却是别的值。`);
    console.log('  这说明补丁生效前我们那条就已经录错了，请回查来源后修正：');
    mismatches.forEach((line) => console.log(`  · ${line}`));
  }

  console.log(`\n合计：写入 ${stats.applied} / 已达标 ${stats.already} / 人工保留 ${stats.manualHeld} / 未找到 ${stats.missing}${stats.wasMismatch ? ` / ⚠ 改前值对不上 ${stats.wasMismatch}` : ''}${dryRun ? '（dry-run，未写文件）' : ''}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
