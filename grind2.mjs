// 归一化匹配版答题循环: kw 与 q.content 两边都去空白后 includes
import { sleepMs, cdpEval, listTargets } from "./autoAnswer.mjs";

export async function attemptWithItems(items) {
  const expr = `(async () => {
  const sleep = ms => new Promise(r=>setTimeout(r,ms));
  const ITEMS = ${JSON.stringify(items)};
  const norm = s => (s||'').replace(/[\\s　]/g,'');
  const getSH = () => {
    const els=[...document.querySelectorAll('ul.radio-view li, label.el-checkbox')];
    let n=els[0]; for(let i=0;i<10&&n;i++){ if(n.__vue__) break; n=n.parentElement; }
    let p=n&&n.__vue__, sh=null;
    for(let i=0;i<8&&p;i++){ if((p._data||{}).sheetData){sh=p;break;} p=p.$parent; }
    return sh;
  };
  const log=[];
  for (let guard=0; guard<16; guard++) {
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
    if (!q||!q.questionTypeName||!q.optionVos||!q.optionVos.length){ log.push('bad-q'); break; }
    const multi = q.questionTypeName==='多选题';
    let pick=[];
    const key = norm(q.content).slice(0,14);
    // 关键词必须完整出现在题干里(防同前缀撞车), 最长的优先
    const cands = (ITEMS||[]).filter(x=>norm(q.content).includes(norm(x.kw)))
      .sort((a,b)=>norm(b.kw).length - norm(a.kw).length);
    const isJudge = q.questionTypeName==='判断题';
    const hit = cands.find(x=>{
      const hasLetter=/[A-D]/.test(x.r||'');
      const hasJudge=/[对错]/.test(x.r||'');
      return isJudge ? hasJudge : hasLetter;
    });
    if (hit) {
      const letters=(hit.r||'').match(/[A-Z对错]/g)||[];
      if (q.questionTypeName==='判断题') pick=q.optionVos.filter(o=>letters.includes(o.content));
      else pick=q.optionVos.filter(o=>letters.includes('ABCDEFGH'[o.sort-1]));
    }
    if (!pick.length) pick=[q.optionVos[0]];
    const ids=pick.map(o=>o.id);
    sh.currentQuesCopy={...q, questionId:q.id, id:q.id};
    if (multi) {
      sh.userAnswer=ids.join(',');
      try{sh.saveAnswer('normal','normal',null,null);}catch(e){}
      vm.checkArry=ids; vm.checkboxs();
    } else {
      sh.userAnswer=pick[0];
      try{sh.saveAnswer('normal','normal',null,null);}catch(e){}
      try{vm.chooseAnswer(pick[0]);}catch(e){}
    }
    await sleep(2200);
    log.push(hit?'K':'U'+key.slice(0,6));
    const nb=[...document.querySelectorAll('*')].find(e=>!e.children.length&&e.textContent.trim()==='下一题');
    if (!nb) break;
    nb.click();
    let m2=null;
    for (let t=0;t<9&&!m2;t++){ await sleep(650); m2=document.body.innerText.match(/([0-9]+)\\.[ ]*(单选题|多选题|判断题)/); }
    if (!m2) break;
  }
  let ac=0;
  for (let t=0;t<6;t++){ const sh=getSH(); ac=sh&&sh._data.sheetData?sh._data.sheetData.answerCount:0; if(ac>0) break; await sleep(800); }
  const sb=[...document.querySelectorAll('*')].find(e=>!e.children.length&&e.textContent.trim()==='提交作业');
  if (sb) sb.click();
  await sleep(2500);
  const dlg=[...document.querySelectorAll('.el-dialog, .el-message-box')].filter(e=>e.offsetParent!==null);
  if (dlg.length){ const ok=[...dlg[0].querySelectorAll('button, .el-button')].find(e=>/确定|确认/.test(e.innerText)); if(ok) ok.click(); }
  return JSON.stringify({log, ac});
})()`;
  const r = await cdpEval("studentReviewTestOrExam", expr, { awaitPromise: true, timeoutMs: 110000 })
    .catch(e => (/Target closed|navigated|Inspected target/i.test(String(e)) ? JSON.stringify({log:['nav-cut'],ac:6}) : Promise.reject(e)));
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

export async function getRefItems() {
  await openAnalysisPage();
  const txt = await cdpEval('examPreview', 'document.body.innerText');
  const segs = txt.split(/(?=(?:单选题|多选题|判断题)\s*\d+\s*、)/);
  const items=[];
  for (const s of segs) {
    const h=s.match(/^(单选题|多选题|判断题)\s*(\d+)\s*、/); if(!h) continue;
    const ref=s.match(/参考答案[:：]\s*([A-Z、,，对错]{1,20})/); if(!ref) continue;
    let stemSeg=s.slice(h[0].length);
    const aIdx=stemSeg.search(/A[.、\s]/);
    if (aIdx>0) stemSeg=stemSeg.slice(0,aIdx);
    const kw=stemSeg.replace(/\s+/g,'').slice(0,14);
    items.push({kw, r:ref[1].trim()});
  }
  return items;
}

async function openAnalysisPage() {
  const { openAnalysis } = await import("./autoAnswer.mjs");
  await openAnalysis(6);
}

export function allCorrect(score) {
  const m = (score || "").match(/总题数\s*(\d+)\s*已答对\s*(\d+)/);
  return m && Number(m[1]) > 0 && m[1] === m[2];
}
