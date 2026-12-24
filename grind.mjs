// 单点刷分: 快速答→提交→解析拿答案→题干匹配重做→未全对自动再来, 直到全对(最多4轮)
// 用法: node grind.mjs <pointId>
import { sleepMs, openAnalysis, extractAllAnswers, cdpEval, listTargets, closeExamTabs, navToExam } from "./autoAnswer.mjs";

const ANSWER_LOOP = `(async () => {
  const sleep = ms => new Promise(r=>setTimeout(r,ms));
  const ITEMS = __ITEMS__;
  const norm = s => (s||'').replace(/[\\s　]/g,'');
  const log=[];
  for (let guard=0; guard<20; guard++) {
    let vm=null;
    for (let t=0;t<16&&!vm;t++){
      const lis=[...document.querySelectorAll('ul.radio-view li')];
      if (lis.length){ let n=lis[0]; for(let i=0;i<10&&n;i++){ if(n.__vue__) break; n=n.parentElement; } if (n&&n.__vue__&&n.__vue__.preData) vm=n.__vue__; }
      const labs=[...document.querySelectorAll('label.el-checkbox')];
      if (!vm&&labs.length){ const v=labs[0].__vue__.$parent.$parent; if (v&&v.preData) vm=v; }
      if (!vm) await sleep(500);
    }
    if (!vm){ log.push('no-vm'); break; }
    let p=vm, sh=null;
    for(let i=0;i<8&&p;i++){ if((p._data||{}).sheetData){sh=p;break;} p=p.$parent; }
    const q=vm.preData;
    if (!q || !q.questionTypeName || !q.optionVos || !q.optionVos.length) { log.push('bad-q'); break; }
    const multi = q.questionTypeName==='多选题';
    let pick=[];
    if (ITEMS && ITEMS.length) {
      const hit = ITEMS.find(x=>(q.content||'').includes(x.kw));
      if (hit) {
        const letters = (hit.r || '').match(/[A-Z对错]/g) || [];
        if (q.questionTypeName==='判断题') pick = q.optionVos.filter(o=>letters.includes(o.content));
        else pick = q.optionVos.filter(o=>letters.includes('ABCDEFGH'[o.sort-1]));
      }
    }
    if (!pick.length) pick=[q.optionVos[0]];
    const ids = pick.map(o=>o.id);
    sh.currentQuesCopy = {...q, questionId: q.id, id: q.id};
    if (multi) {
      sh.userAnswer = ids.join(',');
      try { sh.saveAnswer('normal','normal',null,null); } catch(e){}
      vm.checkArry=ids; vm.checkboxs();
    } else {
      sh.userAnswer = pick[0];
      try { sh.saveAnswer('normal','normal',null,null); } catch(e){}
      try { vm.chooseAnswer(pick[0]); } catch(e){}
    }
    log.push(pick.length>1?'m':'s');
    await sleep(1400);
    const nb=[...document.querySelectorAll('*')].find(e=>!e.children.length&&e.textContent.trim()==='下一题');
    if (!nb) break;
    nb.click();
    let m2=null;
    for (let t=0;t<9&&!m2;t++){ await sleep(650); m2=document.body.innerText.match(/([0-9]+)\\.[ ]*(单选题|多选题|判断题)/); }
    if (!m2) break;
  }
  let ac=0;
  for (let t=0;t<6;t++){
    const lis=[...document.querySelectorAll('ul.radio-view li, label.el-checkbox')];
    let n=lis[0]; for(let i=0;i<10&&n;i++){ if(n.__vue__) break; n=n.parentElement; }
    let p=n&&n.__vue__, sh=null;
    for(let i=0;i<8&&p;i++){ if((p._data||{}).sheetData){sh=p;break;} p=p.$parent; }
    ac=sh?sh._data.sheetData.answerCount:0;
    if (ac>0) break;
    await sleep(800);
  }
  const sb=[...document.querySelectorAll('*')].find(e=>!e.children.length&&e.textContent.trim()==='提交作业');
  if (sb) sb.click();
  await sleep(2500);
  const dlg=[...document.querySelectorAll('.el-dialog, .el-message-box')].filter(e=>e.offsetParent!==null);
  if (dlg.length){ const ok=[...dlg[0].querySelectorAll('button, .el-button')].find(e=>/确定|确认/.test(e.innerText)); if(ok) ok.click(); }
  return JSON.stringify({log, ac});
})()`;

export async function runAttempt(items) {
  const expr = ANSWER_LOOP.replace('__ITEMS__', JSON.stringify(items));
  const r = await cdpEval("studentReviewTestOrExam", expr, { awaitPromise: true, timeoutMs: 115000 })
    .catch(e => (/Target closed|navigated/i.test(String(e)) ? JSON.stringify({log:['nav-cut'], ac: 6}) : Promise.reject(e)));
  let done = false;
  for (let i = 0; i < 14 && !done; i++) {
    await sleepMs(1500);
    const ts = await listTargets();
    done = ts.some(t => t.url.includes('/point/'));
  }
  let score = '';
  for (let i = 0; i < 16; i++) {
    const t = await cdpEval('/point/', 'document.body.innerText.replace(/\s+/g," ")').catch(() => '');
    const m = t && t.match(/总题数\s*\d+\s*已答对\s*\d+/);
    if (m) { score = m[0]; break; }
    await sleepMs(1200);
  }
  return score;
}

export async function getRefs() {
  await openAnalysis(6);
  let qs = { count: 0 };
  for (let i = 0; i < 5 && qs.count < 1; i++) { qs = await extractAllAnswers(); if (qs.count < 1) await sleepMs(1200); }
  const txt = await cdpEval("examPreview", 'document.body.innerText');
  const segs = txt.split(/(?=(?:单选题|多选题|判断题)\s*\d+\s*、)/);
  const items = [];
  for (const s of segs) {
    const h = s.match(/^(单选题|多选题|判断题)\s*(\d+)\s*、/); if (!h) continue;
    const ref = s.match(/参考答案[:：]\s*([A-Z、,，对错]{1,20})/); if (!ref) continue;
    // 题干关键词: 取题干前30字里的前12个非空白字(避开选项A.干扰, 分隔符前的都是题干)
    let stemSeg = s.slice(h[0].length);
    const aIdx = stemSeg.search(/A[.、\s]/);
    if (aIdx > 0) stemSeg = stemSeg.slice(0, aIdx);
    const kw = stemSeg.replace(/\s+/g, '').slice(0, 14);
    items.push({ kw, r: ref[1].trim() });
  }
  return items;
}

export function allCorrect(score) {
  const m = (score || "").match(/总题数\s*(\d+)\s*已答对\s*(\d+)/);
  return m && Number(m[1]) > 0 && m[1] === m[2];
}

// 主入口: 一个点刷到全对(单步失败自动重导航续跑)
export async function grindPoint(pointId, maxRounds = 4) {
  for (let outer = 0; outer < 3; outer++) {
    try {
      await closeExamTabs();
      await navToExam(pointId);
      let score = await runAttempt(null);
      console.log('  fast:', score);
      for (let round = 0; round < maxRounds; round++) {
        if (allCorrect(score)) { await closeExamTabs().catch(() => {}); return score; }
        let items = [];
        try { items = await getRefs(); } catch {}
        console.log('  refs:', JSON.stringify(items.map(i => i.r)));
        try {
          score = await runAttempt(items);
        } catch (e) {
          // 中途断连: 重导航后按已有 refs 续跑
          console.log('  reconnect:', String(e).slice(0, 60));
          await closeExamTabs();
          await navToExam(pointId);
          score = await runAttempt(items.length ? items : null);
        }
        console.log('  round' + (round + 1) + ':', score);
      }
      await closeExamTabs().catch(() => {});
      return score;
    } catch (e) {
      console.log('  outer-retry' + outer + ':', String(e).slice(0, 80));
      await sleepMs(3000);
    }
  }
  return '';
}

// CLI
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(/[\\/]/).pop())) {
  const id = process.argv[2];
  if (!id) { console.log('usage: node grind.mjs <pointId>'); process.exit(1); }
  const t0 = Date.now();
  const score = await grindPoint(id);
  console.log('FINAL', id, score, Math.round((Date.now() - t0) / 1000) + 's');
}
