// 批量答题管线 v2: 单题渲染模式 — 提取当前题 → 应用答案 → 前进 → 提交 → 读成绩
import { cdpEval, cdpClick, listTargets } from "./cdp.mjs";
export { cdpEval, cdpClick, listTargets };

// 课程/章节配置: 首次使用先复制 config.example.json 为 config.json 并填入你的 ID
import fs from 'node:fs';
let _cfg;
try {
  _cfg = JSON.parse(fs.readFileSync(new URL('./config.json', import.meta.url), 'utf8'));
} catch {
  throw new Error('缺少 config.json — 请复制 config.example.json 为 config.json 并填入 courseId / chapterId');
}
export const COURSE_ID = _cfg.courseId;
export const CHAPTER_ID = _cfg.chapterId;
export function sleepMs(ms) { return new Promise((r) => setTimeout(r, ms)); }

export async function waitForTarget(urlPart, tries = 18, gap = 800) {
  for (let i = 0; i < tries; i++) {
    const ts = await listTargets();
    const t = ts.find((x) => x.type === "page" && x.url.includes(urlPart));
    if (t) return t;
    await new Promise((r) => setTimeout(r, gap));
  }
  throw new Error(`target wait timeout: ${urlPart}`);
}

// 确保 ai-smart 标签存在(被关掉则重建)
async function ensureTab() {
  const ts = await listTargets();
  if (ts.some(t => t.type === "page" && t.url.includes("ai-smart-course-student-pro"))) return;
  const http = await import("node:http");
  const u = `http://127.0.0.1:9222/json/new?https://ai-smart-course-student-pro.zhihuishu.com/singleCourse/knowledgeStudy/${COURSE_ID}/${CHAPTER_ID}`;
  await new Promise((res, rej) => {
    const req = http.request(u, { method: "PUT" }, r => { r.resume(); r.on("end", res); });
    req.on("error", rej); req.end();
  });
  await sleepMs(3500);
}

// 关闭残留的答题标签(避免 waitForTarget 匹配到旧attempt)
export async function closeExamTabs() {
  const { closePageTarget } = await import("./cdp.mjs");
  const ts = await listTargets();
  for (const t of ts) {
    if (t.type === "page" && t.url.includes("studentReviewTestOrExam")) {
      try { await closePageTarget(t.id); } catch {}
    }
  }
  await sleepMs(1000);
}

// 答题页的题目是懒加载的: 等题块(选项)真正渲染出来再继续
export async function waitForQuestions(tries = 20, gap = 700) {
  for (let i = 0; i < tries; i++) {
    const n = await cdpEval("studentReviewTestOrExam",
      `document.querySelectorAll('label.el-checkbox, ul.radio-view li').length`).catch(() => 0);
    if (n > 0) return n;
    await sleepMs(gap);
  }
  return 0;
}

// 学习页 → 去提升 → 掌握度历史 → 去提升 → 答题页
export async function navToExam(pointId) {
  await closeExamTabs();
  await ensureTab();
  const learnUrl = `https://ai-smart-course-student-pro.zhihuishu.com/learnPage/${COURSE_ID}/${pointId}/${CHAPTER_ID}?catalogActiveTab=personal`;
  await cdpEval("ai-smart-course", `location.href='${learnUrl}'; 'nav'`).catch(() => {});
  await waitForTarget(pointId, 12);
  await sleepMs(1800);

  let toHistory = false;
  for (let i = 0; i < 15 && !toHistory; i++) {
    await cdpEval(pointId, `(() => {
      const b = [...document.querySelectorAll('*')].filter(e => !e.children.length && e.textContent.trim() === '去提升');
      if (!b.length) return 'no';
      b[0].click(); return 'ok';
    })()`).catch(() => {});
    await sleepMs(900);
    if ((await listTargets()).some(x => x.url.includes("masteryHistory"))) toHistory = true;
  }
  if (!toHistory) throw new Error("masteryHistory nav timeout");
  await sleepMs(1500);

  let toExam = false;
  for (let i = 0; i < 15 && !toExam; i++) {
    await cdpEval("masteryHistory", `(() => {
      const b = [...document.querySelectorAll('*')].find(e => !e.children.length && e.textContent.includes('去提升'));
      if (!b) return 'no';
      b.click(); return 'ok';
    })()`).catch(() => {});
    await sleepMs(1000);
    if ((await listTargets()).some(x => x.url.includes("studentReviewTestOrExam"))) toExam = true;
  }
  if (!toExam) throw new Error("exam nav timeout");
  await sleepMs(1500);
  const nq = await waitForQuestions();
  if (!nq) throw new Error("exam questions never rendered");
  return await getCurrentQuestion();
}

// 当前题信息
export async function getCurrentQuestion() {
  const r = await cdpEval("studentReviewTestOrExam", `(() => {
    const cands = document.querySelectorAll('label.el-checkbox, ul.radio-view li, label.el-radio');
    let rt = null;
    for (const el of cands) {
      let n = el;
      for (let i = 0; i < 10 && n; i++) {
        if (n.__vue__) {
          let p = n.__vue__;
          while (p && !(p.$options.name === 'reviewTopic' || (p._data || {}).userAnswerRequestVos !== undefined)) p = p.$parent;
          if (p) { rt = p; break; }
        }
        n = n.parentElement;
      }
      if (rt) break;
    }
    if (!rt) return JSON.stringify({ err: 'no vm' });
    const q = rt.reviewTopicData || {};
    const m = document.body.innerText.match(/(\\d+)\\.\\s*(单选题|多选题|判断题)/);
    return JSON.stringify({
      qnum: m ? parseInt(m[1]) : null,
      id: q.id,
      type: q.questionTypeName,
      content: (q.content || '').slice(0, 420),
      options: (q.optionVos || []).map(o => ({ id: o.id, content: (o.content || '').slice(0, 200), sort: o.sort }))
    });
  })()`);
  return JSON.parse(r);
}

// 在当前题上应用答案(通过组件自身方法上报)
export async function applyAnswer(choiceIds) {
  const res = await cdpEval("studentReviewTestOrExam", `(() => {
    const labs = document.querySelectorAll('label.el-checkbox');
    if (labs.length) {
      const vm = labs[0].__vue__.$parent.$parent;
      vm.checkArry = ${JSON.stringify(choiceIds)};
      vm.checkboxs();
      return 'multi:' + JSON.stringify(vm.checkArry);
    }
    const li = [...document.querySelectorAll('ul.radio-view li')];
    if (li.length) {
      let n = li[0];
      for (let i = 0; i < 10 && n; i++) { if (n.__vue__) break; n = n.parentElement; }
      const vm = n.__vue__;
      const opt = vm.preData.optionVos.find(o => ${JSON.stringify(choiceIds)}.includes(o.id));
      if (!opt) return 'opt-not-found';
      vm.chooseAnswer(opt);
      return 'radio:' + vm.chooseIndex;
    }
    return 'no-block';
  })()`);
  return res;
}

// 下一题; 若题号未变(已是最后一题)返回 null
export async function goNext() {
  const before = await getCurrentQuestion();
  await cdpEval("studentReviewTestOrExam", `(() => {
    const b = [...document.querySelectorAll('*')].find(e => !e.children.length && e.textContent.trim() === '下一题');
    if (b) b.click();
    return 'ok';
  })()`);
  await sleepMs(1100);
  const after = await getCurrentQuestion();
  if (after.qnum && before.qnum && after.qnum !== before.qnum) return after;
  return null;
}

// 结果页要等接口返回才有“总题数/已答对”: 轮询读, 读到为止
export async function readResult(tries = 14, gap = 800) {
  for (let i = 0; i < tries; i++) {
    const t = await cdpEval("/point/", `document.body.innerText.replace(/\\s+/g,' ')`).catch(() => "");
    const m = t && t.match(/总题数\s*\d+\s*已答对\s*\d+/);
    if (m) return m[0];
    await sleepMs(gap);
  }
  return "";
}

// 提交并读取成绩
export async function submitAndReadResult() {
  await cdpEval("studentReviewTestOrExam", `(() => {
    [...document.querySelectorAll('*')].find(e => !e.children.length && e.textContent.trim() === '提交作业').click();
    return 'ok';
  })()`);
  await waitForTarget("/point/", 16, 900);
  return await readResult();
}

// 从结果页进解析 → 重新答题
export async function redoFromPreview() {
  await cdpEval("/point/", `(() => {
    const b = [...document.querySelectorAll('*')].filter(e => !e.children.length && e.textContent.includes('查看作答记录与解析'));
    if (b.length) b[0].click();
    return 'ok';
  })()`).catch(() => {});
  await sleepMs(1800);
  await cdpEval("examPreview", `(() => {
    const b = [...document.querySelectorAll('*')].find(e => !e.children.length && e.textContent.trim() === '重新答题');
    if (b) b.click();
    return 'ok';
  })()`).catch(() => {});
  await waitForTarget("studentReviewTestOrExam");
  await sleepMs(2200);
  return await getCurrentQuestion();
}

// 解析页文本
export async function getAnalysis() {
  await openAnalysis();
  return await cdpEval("examPreview", `document.body.innerText.replace(/\\s+/g,' ').slice(0, 6000)`);
}

// 从结果页打开解析页(带重试)
export async function openAnalysis(tries = 8) {
  for (let i = 0; i < tries; i++) {
    const r = await cdpEval("/point/", `(() => {
      const b = [...document.querySelectorAll('*')].filter(e => !e.children.length && e.textContent.includes('查看作答记录与解析'));
      if (!b.length) return 'no';
      b[0].click(); return 'ok';
    })()`).catch(() => "err");
    if (r === "ok") { await waitForTarget("examPreview", 12, 900); await sleepMs(1800); return; }
    await sleepMs(900);
  }
  throw new Error("open analysis timeout");
}

export function parseCorrectAnswers(analysisText) {
  const out = [];
  const re = /(\d+)\s*、[\s\S]*?参考答案[:：]\s*([A-Z、,，\u4e00-\u9fa5]+)/g;
  let m;
  while ((m = re.exec(analysisText)) !== null) out.push({ sort: parseInt(m[1]), ref: m[2].trim() });
  return out;
}

// ============ 快线流程: 默认答案试一次 → 解析拿正确答案 ============

// 逐题应用默认答案(每题第一个选项)并提交; 若全对直接返回成绩, 否则打开解析提取正确答案
export async function autoAttemptAndGetAnswers() {
  await cdpEval("studentReviewTestOrExam", `(async () => {
    const sleep = ms => new Promise(res => setTimeout(res, ms));
    for (let guard = 0; guard < 30; guard++) {
      const labs = document.querySelectorAll('label.el-checkbox');
      const lis = [...document.querySelectorAll('ul.radio-view li')];
      if (labs.length) {
        const vm = labs[0].__vue__.$parent.$parent;
        const opt = vm.preData.optionVos[0];
        vm.checkArry = [opt.id];
        vm.checkboxs();
      } else if (lis.length) {
        let n = lis[0];
        for (let i = 0; i < 10 && n; i++) { if (n.__vue__) break; n = n.parentElement; }
        const vm = n.__vue__;
        vm.chooseAnswer(vm.preData.optionVos[0]);
      } else break;
      await sleep(400);
      const nextBtn = [...document.querySelectorAll('*')].find(e => !e.children.length && e.textContent.trim() === '下一题');
      if (!nextBtn) break;
      const m = document.body.innerText.match(/(\\d+)\\.\\s*(单选题|多选题|判断题)/);
      nextBtn.click();
      let m2 = null;
      for (let t = 0; t < 6 && !m2; t++) {
        await sleep(600);
        m2 = document.body.innerText.match(/(\\d+)\\.\\s*(单选题|多选题|判断题)/);
        if (m2 && m && m2[1] === m[1]) break;
      }
      if (!m2 || (m && m2[1] === m[1])) break;
    }
    const sb = [...document.querySelectorAll('*')].find(e => !e.children.length && e.textContent.trim() === '提交作业');
    sb.click();
    return 'submitted';
  })()`, { awaitPromise: true });
  await waitForTarget("/point/", 16, 900);
  const result = await readResult();
  const m = result.match(/总题数\s*(\d+)\s*已答对\s*(\d+)/);
  if (m && m[1] === m[2]) return { done: true, result };
  // 未全对 → 解析拿正确答案
  await openAnalysis();
  const questions = await extractAllAnswers();
  return { done: false, result, questions };
}

// 单个知识点全自动: 导航 → 默认答 → (未全对则)解析+重做 → 返回最终成绩
export async function finishPoint(pointId) {
  await navToExam(pointId);
  const r1 = await autoAttemptAndGetAnswers();
  if (r1.done) return { pointId, result: r1.result };
  // 解析页可能还没渲染完, 重试提取
  let questions = null;
  for (let i = 0; i < 6; i++) {
    questions = await extractAllAnswers();
    if (questions.count > 0) break;
    await sleepMs(1200);
  }
  const refMap = {};
  for (const q of questions.questions) refMap[String(q.sort)] = q.ref;
  const out = await redoAndApplyAll(refMap);
  return { pointId, first: r1.result, redoApply: out.apply, result: out.result };
}

// 带自愈的完整流程: 未全对时按最新解析反复重做(最多2轮)
export async function finishPointRobust(pointId) {
  let r = await finishPoint(pointId);
  for (let round = 0; round < 2; round++) {
    const m = (r.result || "").match(/总题数\s*(\d+)\s*已答对\s*(\d+)/);
    if (m && m[1] === m[2]) return r;
    // 当前在 /point/ 页 → 打开解析
    await openAnalysis();
    let qs = null;
    for (let i = 0; i < 5; i++) {
      qs = await extractAllAnswers();
      if (qs.count > 0) break;
      await sleepMs(1200);
    }
    const refMap = {};
    for (const q of qs.questions) refMap[String(q.sort)] = q.ref;
    const out = await redoAndApplyAll(refMap, qs.questions);
    r = { pointId, redoApply: out.apply, result: out.result };
  }
  return r;
}

// 从解析页(examPreview)一次性提取全部题目的正确答案 — 纯文本解析(Vue3 页面无实例)
export async function extractAllAnswers() {
  const txt = await cdpEval("examPreview", `document.body.innerText`);
  const out = [];
  // 按题型+题号切分
  const segs = txt.split(/(?=(?:单选题|多选题|判断题)\s*\d+\s*、)/);
  for (const seg of segs) {
    const head = seg.match(/^(单选题|多选题|判断题)\s*(\d+)\s*、/);
    if (!head) continue;
    const type = head[1], sort = parseInt(head[2]);
    const refMatch = seg.match(/参考答案[:：]\s*([A-Z、,，对错]{1,20})/);
    if (!refMatch) continue;
    out.push({ sort, type, ref: refMatch[1].trim(), head: seg.slice(head[0].length, head[0].length + 30).replace(/\s+/g, ' ') });
  }
  out.sort((a, b) => a.sort - b.sort);
  return { count: out.length, questions: out };
}

// 把参考答案(字母/对错文本)解析成 optionIds
export function refToIds(q, ref) {
  if (!ref) return null;
  const opts = q.options || [];
  // 判断题: 文本匹配 对/错
  const byContent = opts.filter(o => ref.includes(o.content) && o.content.length <= 4);
  if (opts.length === 2 && (ref.includes('对') || ref.includes('错'))) {
    const hit = opts.find(o => ref.includes(o.content));
    return hit ? [hit.id] : null;
  }
  if (byContent.length && byContent.length <= 2 && opts.length === 2) return byContent.map(o => o.id);
  // 字母映射 A/B/C/D → sort
  const letters = (ref.match(/[A-Z]/g) || []);
  if (!letters.length) return null;
  const ids = [];
  for (const L of letters) {
    const idx = L.charCodeAt(0) - 65; // A=0 → sort1
    const opt = opts.find(o => o.sort === idx + 1);
    if (opt) ids.push(opt.id);
  }
  return ids.length ? ids : null;
}

// 重做: 重新答题 → 按(题干匹配优先/题序兜底)灌参考答案 → 提交 → 读成绩
// refMap: { "1": "A、B、C", "2": "对", ... };  stemRefs: [{head, ref}] 可选, 题干匹配
export async function redoAndApplyAll(refMap, stemRefs = null) {
  await cdpEval("examPreview", `(() => {
    const b = [...document.querySelectorAll('*')].find(e => !e.children.length && e.textContent.trim() === '重新答题');
    if (b) b.click();
    return 'ok';
  })()`).catch(() => {});
  await waitForTarget("studentReviewTestOrExam");
  await sleepMs(2500);

  const r = await cdpEval("studentReviewTestOrExam", `(async () => {
    const sleep = ms => new Promise(res => setTimeout(res, ms));
    const map = ${JSON.stringify(refMap)};
    const stems = ${JSON.stringify(stemRefs || [])};
    const norm = s => (s || '').replace(/[\s　]/g, '').slice(0, 20);
    const log = [];
    const refToIds = (opts, ref) => {
      if (!ref) return null;
      if (opts.length === 2 && /对|错/.test(ref)) {
        const hit = opts.find(o => ref.includes(o.content));
        return hit ? [hit.id] : null;
      }
      const letters = (ref.match(/[A-Z]/g) || []);
      const ids = [];
      for (const L of letters) {
        const opt = opts.find(o => o.sort === L.charCodeAt(0) - 64);
        if (opt) ids.push(opt.id);
      }
      return ids.length ? ids : null;
    };
    for (let guard = 0; guard < 30; guard++) {
      let vm = null, multi = false;
      for (let t = 0; t < 14 && !vm; t++) {
        const labs = document.querySelectorAll('label.el-checkbox');
        const lis = [...document.querySelectorAll('ul.radio-view li')];
        if (labs.length) { vm = labs[0].__vue__.$parent.$parent; multi = true; }
        else if (lis.length) { let n = lis[0]; for (let i = 0; i < 10 && n; i++) { if (n.__vue__) break; n = n.parentElement; } vm = n ? n.__vue__ : null; }
        if (!vm) await sleep(600);
      }
      if (!vm) { log.push('no-block'); break; }
      const m = document.body.innerText.match(/(\\d+)\\.\\s*(单选题|多选题|判断题)/);
      const sort = m ? parseInt(m[1]) : guard + 1;
      let ref = map[String(sort)];
      // 题干匹配优先(题库可能刷新/换序)
      if (stems.length) {
        const key = norm(vm.preData.content);
        const hit = stems.find(s => norm(s.head) === key || norm(s.head).includes(key) || key.includes(norm(s.head)));
        if (hit) ref = hit.ref;
      }
      const ids = refToIds(vm.preData.optionVos, ref);
      if (!ids) { log.push('q' + sort + ':no-ref'); }
      else if (multi) {
        vm.checkArry = ids;
        vm.checkboxs();
        log.push('q' + sort + ':multi(' + ids.length + ')');
      } else {
        const opt = vm.preData.optionVos.find(o => ids.includes(o.id));
        if (opt) vm.chooseAnswer(opt);
        log.push('q' + sort + ':radio');
      }
      await sleep(450);
      const nextBtn = [...document.querySelectorAll('*')].find(e => !e.children.length && e.textContent.trim() === '下一题');
      if (!nextBtn) { log.push('no-next'); break; }
      nextBtn.click();
      let m2 = null;
      for (let t = 0; t < 6 && !m2; t++) {
        await sleep(600);
        m2 = document.body.innerText.match(/(\\d+)\\.\\s*(单选题|多选题|判断题)/);
        if (m2 && m && m2[1] === m[1]) { log.push('last-q'); break; }
      }
      if (!m2 || (m && m2[1] === m[1])) { if (m2) log.push('last-q'); break; }
    }
    const sb = [...document.querySelectorAll('*')].find(e => !e.children.length && e.textContent.trim() === '提交作业');
    sb.click();
    await sleep(1200);
    const dlgBtns = [...document.querySelectorAll('button, .el-button, [class*=confirm], [class*=sure]')].filter(e => /确定|确认/.test(e.textContent||''));
    if (dlgBtns.length) dlgBtns[0].click();
    return JSON.stringify({ log });
  })()`, { awaitPromise: true }).catch(e => {
    // 提交导致的页面导航会掐断 CDP 连接, 但页面里的脚本已经跑完 — 视为成功
    if (/navigated or closed|Target closed/i.test(String(e))) return JSON.stringify({ log: ['submitted-nav'] });
    throw e;
  });

  await waitForTarget("/point/", 16, 900);
  const res = await readResult();
  return { apply: r, result: res };
}
