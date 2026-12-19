import { clampLevel, getNumber } from './formula.js';

// 只交换当前英雄的设置。旧链接缺少的字段使用游戏面板默认值。
function heroKeys(hero, skills) {
  const rows = skills.filter(skill => skill.hero === hero);
  const countKeys = new Set();
  for (const skill of rows) {
    countKeys.add(skill.id);
    for (const suffix of ['hits', 'targets', 'segments', skill.progressiveDamage?.id || 'progressive']) {
      countKeys.add(`${skill.id}-${suffix}`);
    }
    countKeys.add(`${skill.stackGroup || skill.id}-buffStacks`);
  }
  return { rows, countKeys, modifierPrefix: hero + ':' };
}

export function encodeCombat(hero, skills, state) {
  const { rows, countKeys, modifierPrefix } = heroKeys(hero, skills);
  const levels = rows.filter(s => state.skillLevels[s.id] !== undefined && state.skillLevels[s.id] !== s.maxLevel);
  return {
    lv: Object.fromEntries(levels.map(s => [s.id, state.skillLevels[s.id]])),
    ct: Object.fromEntries(Object.entries(state.skillTargetCounts).filter(([key]) => countKeys.has(key))),
    md: Object.fromEntries(Object.entries(state.heroModifierChoices).filter(([key]) => key.startsWith(modifierPrefix))),
    sh: state.selfShield,
    ad: state.accumulatedDamage,
    rh: state.realisticEffectHits,
    dl: state.weaponSkillLevelOverride,
    hs: state.hammerShredActive,
    st: state.r2Stacks
  };
}

export function restoreCombat(hero, skills, extra, base) {
  const { rows, countKeys, modifierPrefix } = heroKeys(hero, skills);
  const skillLevels = { ...base.skillLevels };
  for (const skill of rows) {
    const level = extra.lv?.[skill.id];
    skillLevels[skill.id] = Number.isInteger(level) ? clampLevel(skill, level) : skill.maxLevel;
  }
  function replaceSettings(previous, incoming, matches) {
    return Object.fromEntries([
      ...Object.entries(previous || {}).filter(([key]) => !matches(key)),
      ...Object.entries(incoming || {}).filter(([key, value]) => matches(key) && Number.isFinite(value))
    ]);
  }
  return {
    skillLevels,
    skillTargetCounts: replaceSettings(base.skillTargetCounts, extra.ct, key => countKeys.has(key)),
    heroModifierChoices: replaceSettings(base.heroModifierChoices, extra.md, key => key.startsWith(modifierPrefix)),
    selfShield: Math.max(0, getNumber(extra.sh)),
    accumulatedDamage: Math.max(0, getNumber(extra.ad)),
    realisticEffectHits: extra.rh !== false,
    weaponSkillLevelOverride: [1, 2, 3].includes(extra.dl) ? extra.dl : 0,
    hammerShredActive: extra.hs === true,
    r2Stacks: extra.st === undefined ? 1 : Math.max(0, getNumber(extra.st))
  };
}
