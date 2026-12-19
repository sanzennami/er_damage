import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateFormula, calculateSkill, effectiveDefense, damageMultiplier, scaledSkillDamage,
  calculateBasicAttackDamage, progressiveDamageValue, adaptiveOffenseFormula, pct, clampMastery
} from '../src/lib/formula.js';
import { equipmentByName } from '../src/lib/equipmentLookup.js';
import { encodeCombat, restoreCombat } from '../src/lib/shareCombat.js';

test('负防御、过穿和多重超额减防不会反向放大伤害', () => {
  for (const defense of [-101, -100, -1, 0, NaN, Infinity, 'invalid', {}]) {
    assert.equal(effectiveDefense(defense, 0), 0);
  }
  assert.equal(effectiveDefense(100, 200), 0);
  assert.equal(effectiveDefense(100, 0, 2, 2), 0);
  assert.equal(effectiveDefense(100, -20, -1), 100);
  assert.equal(effectiveDefense('200', 10, 0.5, 0.25), 65);
});

test('减伤逐项限幅，合计满额时抵消增伤，真伤独立结算', () => {
  assert.equal(damageMultiplier(0, -1, 0.25), 0.75);
  assert.equal(damageMultiplier(-2, 0), 0);
  assert.equal(damageMultiplier(0.5, 0.25, 0.25), 1);
  assert.equal(damageMultiplier(0.5, 0.366, 0.57 + 8 * 0.008), 0);
  assert.ok(damageMultiplier(0.5, 0.365, 0.57 + 8 * 0.008) > 0.5);
  for (const rate of [1, 1.2, '2']) assert.equal(damageMultiplier(2, rate), 0);
  const context = { finalMod: damageMultiplier(1, 0.8, 0.2), basicAttackFinalMod: -1 };
  assert.equal(context.finalMod, 0);
  for (const damageType of ['skill', 'basicAttack', 'true']) {
    const skill = { damageType, formula: 'base', bases: '120' };
    assert.equal(calculateSkill(skill, 1, context).damage, damageType === 'true' ? 120 : 0);
  }
});

test('普攻先计算防御和暴击，再加固定值，最后应用增减伤', () => {
  const input = {
    attackPower: 200, finalDefense: effectiveDefense(250, 25, 0.5), flatBonus: 10,
    criticalStrikeDamage: 0.25, damageIncreaseRatio: 0.5, targetDamageReductionRatio: 0.25
  };
  const hit = calculateBasicAttackDamage(input);
  assert.equal(hit.defenseMod, 0.5);
  assert.equal(hit.normal, 137);
  assert.equal(hit.critical, 262);
  const converted = calculateBasicAttackDamage({
    ...input, criticalStrikeChance: 0.5, critScaledBasicAttack: { baseScale: 1.02, critDamageBase: 0.75 }
  });
  assert.equal(converted.normal, 202);
  assert.equal(converted.critical, converted.normal);
  assert.equal(calculateBasicAttackDamage({ ...input, targetDamageReductionRatio: 1 }).critical, 0);
  assert.equal(calculateBasicAttackDamage({ ...input, finalDefense: -100, targetDamageReductionRatio: -1 }).normal, 315);
});

test('普通技能、忽略技能增益、普攻段及真伤各自选择倍率，先取整再乘段数', () => {
  const context = { finalMod: 0.75, noSkillBuffFinalMod: 0.5, basicAttackFinalMod: 0.25 };
  for (const [flags, expected] of [
    [{}, 77], [{ ignoreSkillDamageBonus: true }, 51], [{ damageType: 'basicAttack' }, 25], [{ damageType: 'true' }, 103]
  ]) {
    const skill = calculateSkill({ bases: '103,200', formula: 'base + 0.9', ...flags }, 1.9, context);
    assert.equal(skill.damage, expected);
    assert.equal(scaledSkillDamage(skill, context.finalMod, { hits: 3, context }).final, expected * 3);
    assert.equal(progressiveDamageValue({ ...skill, progressiveDamage: { min: 0, max: 1, default: 1,
      base: { toMultiplier: 2 } } }, context, 0).final, expected);
  }
});

test('熟练度限定为 1 至 20 的整数，缺失时区分默认角色和目标等级', () => {
  assert.equal(clampMastery('1e308'), 20);
  assert.equal(clampMastery(-1), 1);
  assert.equal(clampMastery(0, 20), 1);
  assert.equal(clampMastery('4.9'), 4);
  assert.equal(clampMastery(undefined, 20), 20);
  assert.equal(clampMastery(null), 1);
  assert.equal(clampMastery(NaN), 1);
});

test('装备索引保留首个同名项，替换数组后不使用旧索引', () => {
  const original = [{ name: '甲', code: 1 }, { name: '甲', code: 2 }];
  assert.equal(equipmentByName(original, '甲'), original[0]);
  const edited = [{ ...original[0], name: '乙' }, original[1]];
  assert.equal(equipmentByName(edited, '甲'), original[1]);
  assert.equal(equipmentByName(edited, '乙'), edited[0]);
  assert.equal(equipmentByName(original, '乙'), undefined);
});

test('非有限输入与多段乘法溢出不会污染合计', () => {
  const attack = calculateBasicAttackDamage({ attackPower: Infinity, finalDefense: NaN, criticalStrikeChance: 'bad' });
  assert.ok(Object.values(attack).every(value => typeof value === 'boolean' || Number.isFinite(value)));
  assert.equal(adaptiveOffenseFormula({ ap: Number.MAX_VALUE, apRatio: 2 }).value, 0);
  assert.equal(pct(0.1455), '14.6%');
  assert.equal(damageMultiplier(Infinity, NaN, 'bad'), 1);
  for (const hits of [-1, NaN, Infinity, Number.MAX_VALUE]) {
    assert.deepEqual(scaledSkillDamage({ rawDamage: 100 }, 1, { hits }), { raw: 0, final: 0 });
  }
  assert.equal(scaledSkillDamage({ rawDamage: -100 }, -1).final, 0);
});

test('严格模式区分合法零值、语法错误、未知变量和非有限值', () => {
  const strict = { strict: true };
  assert.equal(evaluateFormula('base - base', { base: 1 }, strict), 0);
  assert.throws(() => evaluateFormula('base +', {}, strict), SyntaxError);
  assert.throws(() => evaluateFormula('base + typo', {}, strict), /typo/);
  assert.equal(evaluateFormula('base / ap', { base: 1, ap: 0 }), 0);
  assert.throws(() => evaluateFormula('base / ap', { base: 1, ap: 0 }, strict), RangeError);
  assert.equal(evaluateFormula('base / ap', { base: 10, ap: 2 }, strict), 5);
  const skill = { bases: '100', formula: 'base' };
  for (const finalMod of [NaN, Infinity, Number.MAX_VALUE]) {
    assert.equal(calculateSkill(skill, 1, { finalMod }).damage, 0);
    assert.throws(() => calculateSkill(skill, 1, { finalMod }, strict), RangeError);
    assert.equal(calculateSkill({ ...skill, damageType: 'true' }, 1, { finalMod }, strict).damage, 100);
  }
});

test('分享保留零档、叠层和武器设置，旧链接不继承接收方的当前英雄状态', () => {
  const skills = [{ hero: 'A', id: 'q', maxLevel: 5, progressiveDamage: { id: 'charge' }, stackGroup: 'buff' }];
  const state = {
    skillLevels: { q: 2 }, skillTargetCounts: { 'q-charge': 0, 'q-hits': 3, 'buff-buffStacks': 2 },
    heroModifierChoices: { 'A:bonus': 0 }, selfShield: 20, accumulatedDamage: 800,
    realisticEffectHits: false, weaponSkillLevelOverride: 3, hammerShredActive: true, r2Stacks: 0
  };
  const base = {
    skillLevels: { q: 4, other: 2 }, skillTargetCounts: { 'q-charge': 2, other: 1 },
    heroModifierChoices: { 'A:old': 1, 'B:test': 1 }, r2Stacks: 7
  };
  const payload = JSON.parse(JSON.stringify(encodeCombat('A', skills, state)));
  const restored = restoreCombat('A', skills, payload, base);
  assert.deepEqual(encodeCombat('A', skills, restored), payload);
  assert.equal(restored.skillTargetCounts.other, 1);
  assert.equal(restored.heroModifierChoices['B:test'], 1);
  const legacy = restoreCombat('A', skills, {}, base);
  assert.equal(legacy.r2Stacks, 1);
  assert.equal(legacy.skillLevels.q, 5);
  assert.deepEqual(legacy.skillTargetCounts, { other: 1 });
  assert.deepEqual(legacy.heroModifierChoices, { 'B:test': 1 });
});
