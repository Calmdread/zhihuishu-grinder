// CLI: 刷单个知识点到全对(带自愈重试)
// 用法: node grind.mjs <pointId>
import { sleepMs, closeExamTabs, navToExam } from "./autoAnswer.mjs";
import { attemptWithItems, getRefItems, allCorrect } from "./grind2.mjs";

// 一个点刷到全对: 默认答案试一轮 → 解析拿参考答案 → 关键词匹配重做, 未全对自动再来
export async function grindPoint(pointId, maxRounds = 4) {
  for (let outer = 0; outer < 3; outer++) {
    try {
      await closeExamTabs();
      await navToExam(pointId);
      let score = await attemptWithItems(null);
      console.log('  fast:', score || '(pending)');
      for (let round = 0; round < maxRounds; round++) {
        if (allCorrect(score)) { await closeExamTabs().catch(() => {}); return score; }
        let items = [];
        try { items = await getRefItems(); } catch {}
        console.log('  refs:', JSON.stringify(items.map(i => i.r)));
        try {
          score = await attemptWithItems(items);
        } catch (e) {
          // 中途断连(提交导航会掐断CDP): 重导航续跑
          console.log('  reconnect:', String(e).slice(0, 60));
          await closeExamTabs();
          await navToExam(pointId);
          score = await attemptWithItems(items.length ? items : null);
        }
        console.log('  round' + (round + 1) + ':', score || '(pending)');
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

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(/[\\/]/).pop())) {
  const id = process.argv[2];
  if (!id) { console.log('usage: node grind.mjs <pointId>'); process.exit(1); }
  const t0 = Date.now();
  const score = await grindPoint(id);
  console.log('FINAL', id, score || '(pending)', Math.round((Date.now() - t0) / 1000) + 's');
}
