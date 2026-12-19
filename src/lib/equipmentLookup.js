// 编辑装备时 React 替换数组。旧数组释放时相应索引也可回收。
const equipmentIndexes = new WeakMap();

export function equipmentByName(equipment, name) {
  let index = equipmentIndexes.get(equipment);
  if (!index) {
    index = new Map();
    for (const item of equipment) {
      // 与原来的 find 一致，同名时保留第一件。
      if (!index.has(item.name)) index.set(item.name, item);
    }
    equipmentIndexes.set(equipment, index);
  }
  return index.get(name);
}
