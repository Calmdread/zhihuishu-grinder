// 扫描掌握度列表: 汇总全部知识点, 标出 0% 与 <90% 的项(免考项自动跳过)
// 用法: node scan.mjs
import { cdpEval, listTargets } from "./cdp.mjs";
import { sleepMs, waitForTarget, COURSE_ID, CHAPTER_ID } from "./autoAnswer.mjs";
import http from "node:http";

const COURSE_URL = `https://ai-smart-course-student-pro.zhihuishu.com/singleCourse/knowledgeStudy/${COURSE_ID}/${CHAPTER_ID}`;

// 确保课程列表页已打开
const ts = await listTargets();
if (!ts.some(t => t.type === "page" && t.url.includes("singleCourse/knowledgeStudy"))) {
  await new Promise((res, rej) => {
    const req = http.request(`http://127.0.0.1:9222/json/new?${COURSE_URL}`, { method: "PUT" }, r => { r.resume(); r.on("end", res); });
    req.on("error", rej); req.end();
  });
  await sleepMs(4000);
}
await waitForTarget("singleCourse/knowledgeStudy");

// 切到“掌握度”标签并等渲染
await cdpEval('singleCourse/knowledgeStudy', `(() => {
  const el = [...document.querySelectorAll('.tab-item')].find(e => e.textContent.trim() === '掌握度');
  if (el) { el.click(); return 'clicked'; }
  return 'no-tab';
})()`);
await sleepMs(2500);

const cards = await cdpEval('singleCourse/knowledgeStudy', `(() => {
  const out = [];
  for (const el of document.querySelectorAll('[knowledgeid]')) {
    const ring = el.querySelector('[role=progressbar]');
    const now = ring ? parseFloat(ring.getAttribute('aria-valuenow')) : null;
    const t = (el.innerText || '').replace(/\s+/g, ' ').trim();
    // 标题含“免”字视为免考项(无进度环或标记)
    out.push({ id: el.getAttribute('knowledgeid'), now, exempt: /免/.test(t), text: t.slice(0, 60) });
  }
  return JSON.stringify(out);
})()`);

const list = JSON.parse(cards).filter(c => c.now !== null && !c.exempt);
const zero = list.filter(c => c.now === 0);
const below = list.filter(c => c.now > 0 && c.now < 90);
const min = list.length ? Math.min(...list.map(c => c.now)) : 0;

console.log(`非免考知识点: ${list.length} 个 | 最低掌握度: ${min}%`);
console.log(`\n== 0% (${zero.length} 个) ==`);
for (const c of zero) console.log(`  ${c.id}  ${c.text.slice(0, 40)}`);
console.log(`\n== <90% (${below.length} 个) ==`);
for (const c of below.sort((a, b) => a.now - b.now)) console.log(`  ${c.now}%  ${c.id}  ${c.text.slice(0, 40)}`);
if (!zero.length && !below.length) console.log('  (无 — 全部达标 ✅)');
