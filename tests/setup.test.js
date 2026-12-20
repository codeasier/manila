const assert = require('node:assert/strict');
const store = require('../manila-independent/utils/store');
const practice = require('../manila-independent/utils/practice');
const cache = {};
let page, url;
global.wx = {
  getStorageSync: k => cache[k],
  setStorageSync: (k, v) => { cache[k] = v; },
  navigateTo: opts => { url = opts.url; }
};
global.getApp = () => ({ getSystem: () => ({}) });
global.Page = p => { page = p; };
require('../manila-independent/pages/setup/setup');
page.setData = patch => Object.assign(page.data, patch);
const tap = dataset => ({ currentTarget: { dataset } });
page.onLoad();
assert.equal(page.data.activePreset, 1);
for (const [i, n, level, guide, seconds] of [
  [0, 3, 'easy', 1, 0], [1, 4, 'normal', 0, 0], [2, 5, 'hard', 0, 30]
]) {
  page.toggleAdvanced();
  page.onToggleVariant(tap({ key: 'overflowToDock' }));
  page.choosePreset(tap({ i }));
  assert.equal(page.data.expanded, false);
  assert.equal(page.data.variantCount, 0);
  page.onStart();
  assert.ok(url.includes(`?n=${n}&level=${level}&`));
  assert.ok(url.includes(`&guide=${guide}&`));
  assert.equal(practice.resolve(store.getSettings().practice, !!guide).seconds, seconds);
  page.choosePreset(tap({ i: (i + 1) % 3 }));
  page.onLoad();
  assert.equal(page.data.activePreset, i);
}

for (const change of [
  () => page.onPickCount(tap({ n: 4 })),
  () => page.onPickLevel(tap({ key: 'normal' })),
  () => page.onGuideChange({ detail: { value: true } }),
  () => page.pickPref(tap({ row: 2, choice: 0 }))
]) {
  change();
  assert.equal(page.data.activePreset, -1);
  page.onLoad();
}
const remainder = tap({ key: 'remainderTo' });
page.onToggleVariant(remainder);
assert.equal(page.data.activePreset, -1);
page.onStart();
assert.equal(JSON.parse(decodeURIComponent(url.split('&cfg=')[1])).remainderTo, 'harborMaster');
page.choosePreset(tap({ i: 0 }));
page.onLoad();
assert.equal(page.data.variantCount, 1);
assert.equal(page.data.expanded, false);
page.onToggleVariant(remainder);
assert.equal(page.data.activePreset, 2);
assert.equal(page.data.variantState.pirateBoardingVariant, true);
for (const mode of ['classic', 'enhanced']) {
  page.onPickPirates(tap({ mode }));
  page.onStart();
  const cfg = JSON.parse(decodeURIComponent(url.split('&cfg=')[1]));
  assert.equal(cfg.rulesVersion, 2);
  assert.equal(cfg.pirateBoardingVariant, mode === 'enhanced');
  page.choosePreset(tap({ i: 1 }));
  page.onLoad();
  assert.equal(page.data.variantState.pirateBoardingVariant, cfg.pirateBoardingVariant);
}
console.log('开局预设、传参、自定义回匹配与变体记忆通过');
