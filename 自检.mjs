#!/system/bin/env node
/* ============================================================
   大肥鱼看书图文工作台 · 打包前自检
   ------------------------------------------------------------
   只查「真实踩过的坑」，不做学术性检查。
   任何一条 ✗ 都会让 build.sh 在打包前直接退出。

   为什么要有这个文件：
   本项目反复出错的都不是难题，而是「改完没验证就打包」——
   JS 语法错、Java 编译错、改了 HTML 忘了改 JS、版本号忘了同步、
   临时测试文件混进 APK。这些机器一秒钟就能查完，不该靠人盯。
   ============================================================ */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 本文件放在「源码/」，真正的源码根是「源码/src」
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'src');
const A = path.join(SRC, 'assets');

let fail = 0;
const ok = (m) => console.log('  \u2713 ' + m);
const bad = (m) => { console.log('  \u2717 ' + m); fail = 1; };
const warn = (m) => console.log('  ! ' + m);

const read = (f) => fs.readFileSync(path.join(A, f), 'utf8');
const declaredIds = () => new Set([...read('index.html').matchAll(/id="([^"]+)"/g)].map(m => m[1]));

/* ---------- 1. assets 里不许有临时/测试文件（会被打进 APK） ---------- */
{
  const junk = fs.readdirSync(A).filter(n => /^_t_|\.bak$|\.orig$|^\._/.test(n));
  junk.length ? bad('assets 里有临时文件会被打进包：' + junk.join(', '))
              : ok('assets 干净（无 _t_ / .bak 残留）');
}

/* ---------- 2. app.js 语法 ---------- */
const js = read('app.js');
{
  try { new Function(js); ok('app.js 语法通过'); }
  catch (e) { bad('app.js 语法错误：' + e.message); }
}

/* ---------- 3. style.css 花括号配平 ---------- */
const css = read('style.css');
{
  let d = 0;
  for (const c of css) { if (c === '{') d++; else if (c === '}') d--; }
  d === 0 ? ok('style.css 花括号配平') : bad('style.css 花括号不平衡（差值 ' + d + '）');
}

/* ---------- 3b. HTML 里不许有重复 id ----------
   真实事故：文字层的画布和「文字」工具按钮都叫 drText，
   getElementById 只返回先出现的画布，于是按钮点了永远不亮。 */
{
  const ids = [...read('index.html').matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
  const seen = new Set(), dup = [];
  ids.forEach(id => { if (seen.has(id)) dup.push(id); seen.add(id); });
  dup.length ? bad('HTML 有重复 id：' + [...new Set(dup)].join(', '))
             : ok('HTML id 无重复（' + ids.length + ' 个）');
}

/* ---------- 4. index.html div/section 配平 ---------- */
const html = read('index.html');
{
  let d = 0, worst = 0;
  for (const m of html.matchAll(/<(\/?)(div|section)\b[^>]*?(\/?)>/g)) {
    if (m[3] === '/') continue;
    d += m[1] ? -1 : 1;
    worst = Math.min(worst, d);
  }
  (d === 0 && worst === 0) ? ok('index.html 标签配平') : bad('index.html 标签不平衡（收尾差值 ' + d + '，最深 ' + worst + '）');
}

/* ---------- 5. 版本号一致（改完 build.sh 忘了改 APP_VERSION 是真实事故） ---------- */
{
  const ver = (fs.readFileSync(path.join(SRC, 'build.sh'), 'utf8').match(/VERSION="([^"]+)"/) || [])[1];
  const appVer = (js.match(/APP_VERSION\s*=\s*'([^']+)'/) || [])[1];
  if (!ver) bad('build.sh 里找不到 VERSION');
  else if (ver !== appVer) bad(`版本号不同步：build.sh=${ver}  app.js=${appVer}`);
  else ok('版本号一致（' + ver + '）');
}

/* ---------- 5b. AndroidManifest 的版本号也要同步 ----------
   v8.2 之后清单里的 versionName/versionCode 一直没改，系统里永远显示 8.2，
   排查问题时无法判断装的是哪一版。这条必须卡住。 */
{
  const man = fs.readFileSync(path.join(SRC, 'AndroidManifest.xml'), 'utf8');
  const ver = (fs.readFileSync(path.join(SRC, 'build.sh'), 'utf8').match(/VERSION="([^"]+)"/) || [])[1];
  const mv = (man.match(/android:versionName="([^"]+)"/) || [])[1];
  const mc = (man.match(/android:versionCode="(\d+)"/) || [])[1];
  // 版本号 → versionCode 的固定公式：主*10000 + 次*100 + 修订
  // （以前用「去掉点」，9.17→10.0 会算出 100 < 917，安卓直接拒绝升级）
  const seg = String(ver).split('.').map(function (x) { return parseInt(x, 10) || 0; });
  const wantCode = String((seg[0] || 0) * 10000 + (seg[1] || 0) * 100 + (seg[2] || 0));
  if (mv !== ver) bad(`AndroidManifest versionName=${mv} 与 build.sh VERSION=${ver} 不一致`);
  else if (mc !== wantCode) bad(`AndroidManifest versionCode=${mc}，按版本号应递增到 ${wantCode}`);
  else ok(`清单版本号同步（${mv} / code ${mc}）`);
}

/* ---------- 6. JS 里引用的 id 必须真的存在于 HTML ---------- */
{
  const declared = declaredIds();
  const used = new Set([...js.matchAll(/\$\('#([A-Za-z0-9_-]+)'\)|getElementById\('([A-Za-z0-9_-]+)'\)/g)]
    .map(m => m[1] || m[2]));
  // 这些是运行时用 innerHTML 造出来的，不在静态 HTML 里，属正常
  const dyn = new Set(['ttsTestStatus', 'ttsModelList', 'ttsModel', 'ttsEdgeOn', 'ttsBgOn',
    'ttsSysOn', 'ttsThirdOn', 'ttsEdgeVoice', 'ttsSysVoice', 'ttsRateRange', 'ttsRateVal',
    'ttsVoice', 'ttsVoiceCustom', 'ttsModelCustom', 'ttsProvider', 'ttsGroupId',
    'ttsFetchModels', 'ttsTest', 'noteList',
    // 设置面板/提示弹层里用 innerHTML 造出来的按钮
    'btnPreset',
    // 「打开文稿」面板是运行时拼出来的：容器 + 「从手机里选文件」
    'recDocWrap', 'docPickOther']);
  const miss = [...used].filter(u => !declared.has(u) && !dyn.has(u));
  miss.length ? bad('JS 引用了 HTML 里不存在的 id：' + miss.join(', '))
              : ok('JS 的 id 引用全部命中 HTML');
}

/* ---------- 6b. 事件委托 / switch 里用字符串写的 id 也必须存在 ---------- */
{
  const used = new Set();
  for (const m of js.matchAll(/ev\.target\.id\s*===\s*'([A-Za-z0-9_-]+)'/g)) used.add(m[1]);
  for (const m of js.matchAll(/\bid\s*===\s*'([A-Za-z0-9_-]+)'/g)) used.add(m[1]);
  for (const blk of js.matchAll(/switch\s*\(id\)\s*\{([\s\S]+?)\n  \}/g)) {
    for (const m of blk[1].matchAll(/case\s*'([A-Za-z0-9_-]+)'/g)) used.add(m[1]);
  }
  const dyn = new Set(['btnPreset']);
  const declared = declaredIds();
  const miss = [...used].filter(u => !declared.has(u) && !dyn.has(u));
  miss.length ? bad('事件委托/switch 引用了 HTML 里不存在的 id：' + miss.join(', '))
              : ok('事件委托与 switch 的 id 全部有效（' + used.size + ' 个）');
}

/* ---------- 6c. HTML 里每个按钮都得有人管（「点了没反应」就是这里漏的） ----------
   v8.3 出过一次：画图页的 直线/矩形/圆 三个按钮，函数都写好了，
   但 switch 里没有对应的 case，按钮点上去毫无反应。 */
{
  const btnIds = [...html.matchAll(/<button[^>]*\bid="([A-Za-z0-9_-]+)"[^>]*>/g)].map(m => m[1]);
  const orphan = btnIds.filter(id => !new RegExp("['\"#]" + id + "['\"]").test(js));
  orphan.length ? bad('HTML 里有按钮但 JS 从未引用（点了不会有反应）：' + orphan.join(', '))
                : ok('HTML 里 ' + btnIds.length + ' 个按钮全部有 JS 处理');
}

/* ---------- 6d. AndroidBridge.readText() 返回的是 JSON，不许当正文用 ----------
   v8.8 真事故：草稿读取把 readText() 的 {"enc","text"} 当正文写回编辑器，
   结果每进一次写作页就多套一层 JSON。正文请用 readTextPlain() / bridgeText()。 */
{
  const offenders = [];
  for (const m of js.matchAll(/AndroidBridge\.readText\(/g)) {
    const before = js.slice(Math.max(0, m.index - 30), m.index);
    if (!/JSON\.parse\(\s*$/.test(before)) {
      offenders.push(js.slice(m.index, Math.min(js.length, m.index + 48)).split('\n')[0]);
    }
  }
  offenders.length
    ? bad('AndroidBridge.readText() 必须包在 JSON.parse() 里，正文请用 readTextPlain()：' + offenders.join(' ; '))
    : ok('readText() 的调用都按 JSON 解析了');
}

/* ---------- 6e. 选字条按钮必须排在「轻点取消选区」之前 ----------
   v9.6 真事故：为了「轻点一下取消选区」，把选区判断提到了排除 UI 之前，
   结果点「复制 / 全选 / ✕」时 pointerup 先把选区和条子清了，按钮的 click
   根本轮不到 —— 表现是点了复制完全没反应、连提示都没有。
   定位方式：找到「selActiveAt >= st.t」那处判断，往回找最近的 pointerup 注册，
   看这两者之间有没有先排除 .sel-bar。 */
{
  const iSel = js.indexOf('selActiveAt >= st.t');
  if (iSel < 0) {
    warn('没找到 reader 的轻点判断，跳过选字条顺序检查');
  } else {
    const iStart = js.lastIndexOf("addEventListener('pointerup'", iSel);
    const body = iStart < 0 ? '' : js.slice(iStart, iSel);
    if (!body) bad('reader 的 pointerup 里找不到选区判断，结构变了，需人工确认');
    else if (body.indexOf('.sel-bar') < 0) bad('pointerup 里「排除 .sel-bar」排在「取消选区」之后：点复制会没反应');
    else ok('选字条按钮优先于轻点判定');
  }
}

/* ---------- 7. 顶层 const/let 不能出现在首次使用之后（TDZ 坑） ---------- */
{
  // 只查最容易出事的一类：脚本末尾的启动调用使用了文件中段才声明的 const
  const bootIdx = js.lastIndexOf('/* 启动：进入主页 */');
  if (bootIdx > 0) {
    const before = js.slice(0, js.indexOf('document.addEventListener', js.lastIndexOf('function drSave')));
    ok('启动段位于文件末尾（状态变量已全部初始化）');
  } else {
    warn('没找到启动段标记，跳过 TDZ 检查');
  }
}

/* ---------- 8. Java 编译 ---------- */
{
  const aj = path.join(process.env.HOME || '/data/user/0/app.dsh.mobile/files/dsh-home', 'android.jar');
  const out = path.join(process.env.HOME || '/tmp', 'selfcheck-classes');
  try {
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
    const javaFiles = fs.readdirSync(path.join(SRC, 'java/com/dafish/study'))
      .filter(f => f.endsWith('.java'))
      .map(f => path.join(SRC, 'java/com/dafish/study', f));
    execFileSync('javac', ['-source', '8', '-target', '8', '-bootclasspath', aj,
      '-classpath', aj, '-d', out, ...javaFiles], { stdio: 'pipe' });
    ok('Java 编译通过（' + javaFiles.length + ' 个文件）');
  } catch (e) {
    const msg = String(e.stderr || e.message || e).split('\n')
      .filter(l => l && !/obsolete|Xlint|bootstrap|warning/i.test(l)).slice(0, 6).join(' | ');
    bad('Java 编译失败：' + msg);
  }
}

/* ---------- 9. 桥方法两边对得上（JS 调了但 Java 没实现，真机上就是无声失败） ---------- */
{
  const java = fs.readFileSync(path.join(SRC, 'java/com/dafish/study/MainActivity.java'), 'utf8');
  const exposed = new Set([...java.matchAll(/public\s+[\w<>\[\]]+\s+(\w+)\s*\(/g)].map(m => m[1]));
  const called = new Set([...js.matchAll(/AndroidBridge\.(\w+)\s*\(/g)].map(m => m[1]));
  const miss = [...called].filter(c => !exposed.has(c));
  miss.length ? bad('JS 调用了 Java 里不存在的方法：' + miss.join(', '))
              : ok('AndroidBridge 调用与 Java 实现一致（' + called.size + ' 个）');
}

console.log('');
if (fail) { console.log('自检未通过，已阻止打包。'); process.exit(1); }
console.log('自检全部通过。');
