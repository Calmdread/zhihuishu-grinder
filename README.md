# zhihuishu-grinder · 知到智慧课程知识点练习自动刷题工具

针对智慧树「知到」ai-smart-course 网页端的**知识点练习**自动化工具：后台驱动浏览器完成
「答题 → 提交 → 读解析 → 按参考答案重做」循环，把每个知识点的掌握度刷到最高。
全程走 CDP 协议，**不抢鼠标键盘焦点**，可以一边干别的一边刷。

> ⚠️ **免责声明**：本项目仅供学习与研究自动化技术使用。用它代刷作业属于违反平台规则的行为，
> 可能导致成绩作废、账号封禁等后果，**一切风险由使用者本人承担**。请勿在他人账号上使用。

## 原理

1. **CDP 直连**：浏览器以 `--remote-debugging-port=9222` 启动后，通过手写的 WebSocket
   CDP 客户端（`cdp.mjs`，零依赖）在页面里执行 JS、派发受信任的鼠标事件、开关标签页。
2. **Vue2 组件注入**：答题页的选项写入不走 DOM 点击（会被站点拦截/漏记），而是直接调用
   组件自身方法：多选 `vm.checkArry = ids; vm.checkboxs()`；单选/判断 `vm.chooseAnswer(opt)`。
3. **解析页收割答案**：第一遍用默认答案提交 → 打开「查看作答记录与解析」→ 解析页是纯文本
   （Vue3 拿不到实例），直接解析「参考答案：X」。
4. **题干关键词匹配重做**：题库每次 attempt 会随机换题、换题型、换题序，所以参考答案不按
   题号对齐，而是按**题干关键词**匹配；同题干有单选/多选两种抽法的，用题干**尾部**差异词区分，
   且只接受与题型兼容的答案（判断题要求含“对/错”，选择题要求含 A-D 字母）。
5. **多选保存格式**：服务端保存多选答案要求**逗号串**格式（`sh.userAnswer = ids.join(',')`），
   且 `currentQuesCopy` 必须补齐 `questionId` 字段，否则服务端报「题目ID不能为空」。

## 环境要求

- Windows（其他平台未验证）
- 夸克浏览器（或任意 Chromium 内核浏览器）
- Node.js ≥ 18（**零 npm 依赖**，clone 即用）

## 使用

### 1. 带调试端口启动浏览器（登录态保留）

```bash
taskkill //IM quark.exe //F
cmd //c start "" "<夸克安装路径>\quark.exe" --remote-debugging-port=9222
```

验证：`curl http://127.0.0.1:9222/json/version` 返回 JSON 即成功。

### 2. 配置课程

浏览器里打开你的课程知识列表页，URL 长这样：

```
https://ai-smart-course-student-pro.zhihuishu.com/singleCourse/knowledgeStudy/{courseId}/{chapterId}
```

复制 `config.example.json` 为 `config.json`，填入这两个 ID。

### 3. 登录课程页面，然后跑脚本

```bash
node scan.mjs              # 扫描：列出全部 0% 与 <90% 的知识点（免考项自动跳过）
node grind.mjs <pointId>   # 刷一个知识点到全对（自动重试直到 总题数=已答对）
```

批量：把 `scan.mjs` 输出的 pointId 逐个喂给 `grind.mjs`（可用 shell 循环）：

```bash
for id in <id1> <id2> <id3>; do node grind.mjs $id; done
```

单点耗时 1~5 分钟（取决于题数和题库换题频率）。中途报错不用管，脚本会自动关掉卡死的
答题标签重开新 attempt 再试。

## 已知坑与对策（踩坑实录）

| 坑 | 对策 |
|---|---|
| 题库每次 attempt 随机换题/换序/换题型 | 参考答案按题干关键词匹配，不按题号 |
| 同题干被抽成单选(C)或多选(ABCD)两种 | 用题干尾部差异词做更长的关键词，且按题型过滤答案 |
| 题目懒加载，导航后立刻读会读到“暂无试题” | 等选项元素真正渲染再继续 |
| 多选答案服务端不认、报“题目ID不能为空” | `currentQuesCopy` 补 `questionId` 字段 + 逗号串格式 |
| 最后一题死活不登记、提交弹“还有题目未完成” | 关掉答题标签重开新 attempt，别试图修复旧的 |
| 结果页成绩接口慢，读出来是空的 | 轮询“总题数 N 已答对 M”直到出现 |
| 网页有防调试 `debugger` 循环 | CDP 直连不受影响；手动开 DevTools 需先“停用断点” |
| 关标签 `/json/close` 静默失败 | 用 WS 版 `Target.closeTarget` |
| `preDatas` 是复用块组件的槽位 | 别往里塞别的题的数据，污染后保存链会崩 |

## 文件结构

```
cdp.mjs           极简 CDP 客户端(手写 WS 帧): cdpEval / cdpClick / cdpType / listTargets / closePageTarget
autoAnswer.mjs    业务管线: 导航→答题→提交→读解析→重做 (课程ID从 config.json 读)
grind2.mjs        核心求解循环: attemptWithItems(items) / getRefItems() / allCorrect()
grind.mjs         CLI 入口: 刷单个知识点到全对(带自愈重试)
scan.mjs          扫描掌握度列表, 输出待刷清单
config.example.json  配置模板(复制为 config.json)
```

## 原理细节（给想改的人）

- 答题页是 Vue2：从 `label.el-checkbox` / `ul.radio-view li` 向上爬 `__vue__` 找块组件，
  数据模型写入 + 手动触发上报，绕过 DOM 事件。
- 解析页是 Vue3（拿不到实例）：纯文本正则解析 `参考答案：A、B、C`。
- 成绩判定：结果页正则 `总题数 N 已答对 M`，相等即全对。
- 保存答案走站点自己的 `saveAnswer` 方法（混淆过的），直接调用并拦截 XHR 可看到
  `studentexamtest.zhihuishu.com/gateway/t/v1/answer/saveAnswer` 的加密 payload。
