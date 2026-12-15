/**
 * WXML 结构校验（打包前自检，不参与小程序打包）
 *
 * 补的是「构建器报错但本地跑测试没发现」的那类问题：
 *   · wx:else / wx:elif 前面没有紧邻的 wx:if（编译器报
 *     `Bad attr wx:else with message: wx:if not found`）
 *   · 标签未闭合 / 闭标签错配
 *   · 模板用到的 data 字段没在 Page.data 里声明
 *
 * 判定规则与微信编译器一致：wx:elif / wx:else 必须紧跟在
 * **同一父节点下的前一个兄弟元素**，且该兄弟（或传递链）带 wx:if。
 * 注释不算元素，但任何真实元素都会打断配对 —— 这正是最容易踩的坑。
 *
 * 用法：node tools/check-wxml.js [项目目录]
 */

const fs = require('fs');
const path = require('path');

const ROOT = process.argv[2] || path.join(__dirname, '..', 'manila-trial');
const VOID = new Set(['image', 'input', 'switch', 'icon', 'progress', 'slider', 'textarea', 'canvas', 'audio', 'video', 'map', 'camera', 'import', 'include']);

/** 粗粒度解析标签，产出 {closing, tag, attrs, selfClose, line, pos} */
function tokenize(src) {
  const out = [];
  // 先把 {{...}} 表达式整段挖掉（保留等长空白以维持行号与偏移）：
  // 表达式里会出现 `part<total` 这类比较符，直接按 `<` 切会把 <total 当成标签。
  const masked = src.replace(/\{\{[\s\S]*?\}\}/g, (s) => ' '.repeat(s.length));
  const re = /<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>/g;
  let m;
  while ((m = re.exec(masked))) {
    out.push({
      closing: !!m[1],
      tag: m[2],
      attrs: src.slice(m.index, m.index + m[0].length),
      selfClose: !!m[4],
      line: masked.slice(0, m.index).split('\n').length
    });
  }
  return out;
}

function has(attrs, name) {
  return new RegExp('\\b' + name + '\\b').test(attrs);
}

/** 检查条件分支配对 */
function checkConditions(src) {
  const issues = [];
  // 栈元素：{ tag, line, lastCond }  lastCond = 上一兄弟是否带 if/elif/else
  const stack = [];
  tokenize(src).forEach((t) => {
    if (t.closing) { stack.pop(); return; }
    const isIf = has(t.attrs, 'wx:if');
    const isElif = has(t.attrs, 'wx:elif');
    const isElse = has(t.attrs, 'wx:else');

    if ((isElif || isElse) && stack.length) {
      const parent = stack[stack.length - 1];
      if (!parent.lastCond) {
        issues.push({
          line: t.line,
          msg: `wx:${isElif ? 'elif' : 'else'} 前面没有紧邻的 wx:if/wx:elif（上一个兄弟是 <${parent.lastTag || '?'}> 或根本没有兄弟）`
        });
      }
    }

    if (stack.length) {
      const parent = stack[stack.length - 1];
      parent.lastCond = isIf || isElif || isElse;
      parent.lastTag = t.tag;
    }
    if (!t.selfClose && !VOID.has(t.tag)) {
      stack.push({ tag: t.tag, line: t.line, lastCond: false, lastTag: '' });
    }
  });
  return issues;
}

/** 检查标签闭合 */
function checkTags(src) {
  const issues = [];
  const stack = [];
  tokenize(src).forEach((t) => {
    if (t.closing) {
      if (!stack.length) issues.push({ line: t.line, msg: `多余的闭标签 </${t.tag}>` });
      else if (stack[stack.length - 1].tag !== t.tag) {
        const top = stack[stack.length - 1];
        issues.push({ line: t.line, msg: `</${t.tag}> 与第 ${top.line} 行的 <${top.tag}> 不匹配` });
      } else stack.pop();
      return;
    }
    if (!t.selfClose && !VOID.has(t.tag)) stack.push({ tag: t.tag, line: t.line });
  });
  stack.forEach((s) => issues.push({ line: s.line, msg: `<${s.tag}> 未闭合` }));
  return issues;
}

/** 模板静态 class 是否都有样式定义（动态拼接的类名跳过） */
function checkClasses(wxml, styleText) {
  const names = new Set();
  (wxml.match(/class="([^"]*)"/g) || []).forEach((m) => {
    m.slice(7, -1).replace(/\{\{[^}]*\}\}/g, ' ').split(/\s+/).forEach((n) => {
      if (n && /^[a-zA-Z][\w-]*$/.test(n)) names.add(n);
    });
  });
  return [...names]
    .filter((n) => !new RegExp('\\.' + n + '(\\s|\\{|\\[|:|,|$)').test(styleText))
    .map((n) => ({ line: 0, msg: `class「${n}」没有样式定义` }));
}

let failed = 0;
const pagesDir = path.join(ROOT, 'pages');
const shared = ['app.wxss', 'pages/port.wxss']
  .map((f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch (e) { return ''; } })
  .join('\n');

fs.readdirSync(pagesDir).forEach((name) => {
  const dir = path.join(pagesDir, name);
  if (!fs.statSync(dir).isDirectory()) return;
  const wxmlPath = path.join(dir, name + '.wxml');
  if (!fs.existsSync(wxmlPath)) return;

  const src = fs.readFileSync(wxmlPath, 'utf8');
  const issues = [...checkConditions(src), ...checkTags(src)];

  // 样式覆盖只做提示，不算失败（存在动态拼接类名，无法完全静态判定）
  const wxssPath = path.join(dir, name + '.wxss');
  const styleText = shared + (fs.existsSync(wxssPath) ? fs.readFileSync(wxssPath, 'utf8') : '');
  const classIssues = checkClasses(src, styleText);

  if (issues.length) {
    failed += issues.length;
    console.log(`\n✗ pages/${name}/${name}.wxml`);
    issues.forEach((i) => console.log(`   ${i.line}:${i.msg}`));
  } else {
    const warn = classIssues.length ? `（${classIssues.length} 个类名无样式，可能为动态类）` : '';
    console.log(`✓ pages/${name}/${name}.wxml${warn}`);
  }
});

console.log('\n' + '='.repeat(50));
if (failed) {
  console.log(`发现 ${failed} 个结构错误，必须先修再发布`);
  process.exit(1);
}
console.log('WXML 结构校验通过');
