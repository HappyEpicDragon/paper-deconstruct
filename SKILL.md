---
name: paper-deconstruct
description: "论文论证结构恢复器——把一篇论文重建为可追溯的研究结构（quote 全程机器校验），产出两页 paper-map、evidence-ledger 和 5–10 个真正需要人判断的问题。不是论文总结器。输入可以是单个 PDF/md/txt，也可以是一个装着多篇 PDF 的目录（每篇独立处理）；交付物落在论文自己所在目录下的同名子目录里，不建独立的输出树。Use when the user asks to 拆论文 / deconstruct a paper (or a folder of papers) / run paper-deconstruct on a PDF, markdown file, or directory. Modes — triage (10 分钟判断值不值得深拆) / full (完整重建)."
---

# paper-deconstruct

一次运行的交付物：**一张可追溯的研究结构图 + 一套必要证据 + 几个真正需要用户亲自判断的问题**。

铁律（先读，贯穿全程）：
1. `论文明确说了什么 ≠ 你重建了什么 ≠ 需要用户判断什么`——三者在 model 里必须机器可分（origin 字段）。
2. 每条信息挂 quote，quote 由脚本校验，**校验失败 = 你在编造，回原文重抽**。
3. 报告由脚本渲染，你不撰写报告；你只产出 `paper-model.json`。
4. 严格限制在单篇论文内部：不查文献、不判 novelty、不建议创新点、不给论文打分。

## 前置

- Node ≥ 18.3（脚本零 npm 依赖）
- `mineru-open-api`（npm 全局）：PDF 转换。full 模式需要 token（`mineru-open-api auth`）
- 输入为 `.md`/`.txt` 时不需要 MinerU

本 skill 根目录记为 `<skill>`（本文件所在目录）。所有脚本用 `node <skill>/scripts/<name>.mjs` 调用。

## 流程

### 第 0 步：发现论文、确定输出目录、模式

输入是**一个目录**（里面放一篇或几篇 PDF）或**单个 PDF/md/txt 文件**。两种情况统一处理：

```bash
node <skill>/scripts/discover_papers.mjs <input 是文件就用它的父目录，是目录就用它本身>
```

这个脚本只读盘不写盘，对目录里每个顶层 PDF 返回 `{ pdf, slug, outDir, status }`：`outDir` 是**这篇论文自己所在目录下的同名子目录**——交付物永远落在输入所在的地方，不建一棵独立的 `output/` 树。`status` 是 `new`（还没跑过）/ `triage-done` / `full-no-audit` / `complete`（三关卡 + 审查都跑完了）/ `error`。slug 从文件名派生，碰撞会自动加 `-2`/`-3` 后缀，不会覆盖已有产物。

- 若输入是单个文件：只处理 discover 结果里对应这一篇的条目，忽略目录里其它 PDF。
- 若输入是目录且发现 **1 篇**待处理（`status` 不是 `complete`，或用户明确要求重跑）：往下直接做，用这篇的 `outDir` 走完第 1–6 步。
- 若发现 **多篇**待处理：给每篇单独起一个 Agent（Agent 工具，同一条消息里多个调用即可并行），每个 agent 收到「对 `<pdf>` 独立跑一遍 `<skill>/SKILL.md` 第 1–6 步，输出目录固定为 `<outDir>`」，互不共享上下文——不要在一个 agent 里顺序拆好几篇，每篇的通读+重建都是大量 token，串在一起会互相污染判断也会爆 context。等所有 agent 完成后再汇总向用户交付（第 6 步）。
- `status` 已是 `triage-done` 而这次要 `full`：在已有 `paper-model.json` 上续填，不推倒重来。已是 `complete` 的：默认跳过，除非用户明确要求重跑（重跑覆盖前先确认，因为会连带清掉已有的 `human_answer` 之外的所有内容——实际上 `resolve` 尚未实现，`human_answer` 目前也是手写进同一个文件，重跑前有值得保留的回答要先备份）。
- 模式（`triage`/`full`）对 discover 结果里的每篇论文分别指定；用户未指明时默认 `triage`。
- 下文出现的 `<outDir>` 一律代表 discover 结果里那个字段的**绝对路径**——cwd 在多次调用之间不保证不变，脚本参数别用相对路径。

### 第 1 步：获取正典文本

```bash
node <skill>/scripts/convert_paper.mjs <input> -o <outDir> --mode <full|triage>
```

- full 产出 `source/`：`paper.md`（正典）、`paper.raw.md`、`content.json`（逐块页码）、`images/`、`original.pdf`。
- 输出出现 `CONVERT DEGRADED` 时：如实转告用户（无图无页码、figure 证据将不可核验），继续但不掩盖。
- 数据外流提示：文档会发送到 mineru.net。用户给的是未发表稿件时先确认。

### 第 2 步：通读正典文本

完整读 `source/paper.md`。不通读不许开始抽取。

### 第 3 步：重建

读 `<skill>/references/epistemic-protocol.md`（写作纪律）和 `<skill>/references/reconstruction.md`（抽取协议），按协议手填 `<outDir>/paper-model.json`。schema 见 `<skill>/assets/paper-model.schema.json`。

- triage 模式按 reconstruction.md 末节裁剪，必填 `triage_verdict`。
- full 模式四个窄类目必须穷举；figure 里的数字用 Read 工具读 `source/images/` 提取，填在同一条 figure evidence 的 `extraction` 上，并且**必须**给出图文一致性判定（`extraction.consistency.verdict`）。

### 第 4 步：过三道关卡（顺序固定，全绿才算完成）

```bash
node <skill>/scripts/validate_model.mjs <outDir>   # 结构 + 引用完整性 + queue 硬约束
node <skill>/scripts/verify_quotes.mjs  <outDir>   # quote 真实性 + source_hash 钉
node <skill>/scripts/render_report.mjs  <outDir>   # 渲染三份报告（内含二次校验）
```

任何 FAIL：修 model（回原文重抽该条），重跑。**不许通过改写 quote 措辞来绕过匹配，不许删掉不通过的条目来清零错误**——条目该在而 quote 找不到，说明该条要么改 origin: reconstructed 要么本身立为发现。

### 第 5 步：审查层（codex 交叉验证）

第 4 步全绿后跑：

```bash
node <skill>/scripts/cross_audit.mjs <outDir>
```

做什么：5 个独立的 codex 调用（4 条固定判定链 + 逐张读图证据的读图复核），每条判定链的 finding 强制带 quote 并过与 `verify_quotes.mjs` 相同的校验，校验不过的丢弃计入 `discarded_unverifiable`；读图复核是纯视觉判断，不可 quote 校验，改与已记录的 `extraction.consistency.verdict` 比对。与本模型现有判定**不一致**的写进 `judgment_queue`（标 `CROSS-MODEL DISAGREEMENT`，if_a/if_b 是按 issue_type 机械生成的固定模板，不由 Claude 现场撰写）；与本模型**已经承认的弱点一致**的降权只进 `evidence-ledger.md`。queue 有 10 条硬上限——审查通常会打满它，溢出的发现**不会丢**，仍完整保留在 ledger 里，paper-map 顶部会标注还有多少条没挤进 queue。

跑完后**重跑第 4 步全部三关卡**——`cross_audit.mjs` 会往 `judgment_queue` 和 `audit` 字段写入内容，必须让它们重新过关。

已知边界：
- codex **有视觉**能读图（已实测验证，勿假设它没有）。但对"图与正文是否一致"这类精细判定，默认 `reasoning effort: none` 的判断不稳定（同一张图重复问过给出过三种不同结论）——`cross_audit.mjs` 已固定传 `-c model_reasoning_effort=high`，仍可能有边界模糊（`confirms` vs `partial`）的正常噪音，这也是为什么这类分歧要交给人判断，不自动裁决。
- 本容器内核不支持非特权 user namespace，codex 自带的 shell 沙箱（bwrap）在这里**不可用**——`cross_audit.mjs` 因此把 `paper.md` 和 `paper-model.json` 直接内嵌进 prompt，不让 codex 通过 shell 读文件，全程保持 `-s read-only`，不需要放宽到 `danger-full-access`。这是刻意的工程选择：论文内容来自不可信的第三方 PDF，给一个联网模型开无限制 shell 存在提示注入风险，绕开比接受这个风险更好。
- 数据外流：论文全文和图会发给 codex 当前配置的端点（**不是** mineru.net，是独立的第二次外流）。已发表论文通常无所谓；未发表/审稿中/保密稿件，先跟用户确认要不要跳过这一步。
- taste 型问题（例如指标权重结构性偏袒某个方案）codex 给不了，那是 `domain-priors.md`（设计 §2.7，尚未实现）的职责，不要指望审查层覆盖。
- triage 模式不接审查层。

`codex exec` 需要在权限设置里放行（`.claude/settings.json` 加 `Bash(codex exec:*)` 到 allowlist），否则每次调用都会弹审批打断自动化。

若 codex 不可用（未安装/未认证/`codex --version` 失败）：`cross_audit.mjs` 会直接报错退出且**不写任何 audit 字段**，不会假装审查过。这时按设计 §3.8 降级：你（执行 skill 的 agent）自己用 Agent 工具起一个新鲜的、不共享推理链的 subagent，喂它同样的 4 条固定 prompt（`references/audit-prompt-chain{1..4}.txt`，把 paper.md 和 paper-model.json 内容贴进去），拿到 finding 后手动过 `verify_quotes.mjs --json <findings> --text source/paper.md` 校验，再手填 `audit` 字段：`degraded: true`、`auditor: "claude-subagent"`、并在 `paper-map.md` 顶部会自动透传的 audit 行里能看到这条记录。同模型族审查独立性弱于跨模型，如实告知用户。

### 第 6 步：交付

向用户汇报（不是复述报告），每篇论文一份：
- `paper-map.md` 的位置 + 一句话世界 + 最重要的 2–3 个结构发现（support: none/conflicting、DESIGN_LINK_WEAK）；
- judgment-queue 有几条、各自一句话；提醒用户回答不阻塞任何事，但回答后应回写（resolve 命令未实现前，人工把答案写进对应 Q 的 `human_answer` 并填 `affects`，重跑三关卡）。

多篇论文并行跑完后，汇总成一份简短的总览再逐篇展开——不要把 N 篇论文的完整汇报文本原样堆在一起，用户先要知道全局，再决定深入哪一篇。

## 输出布局

每篇论文的交付物落在**它自己所在目录**下、与它同级的一个子目录里（`discover_papers.mjs` 给出的 `outDir`，通常是 `<pdf 所在目录>/<slug>/`）——不集中到别处：

```
<pdf 所在目录>/
  some-paper.pdf
  some-paper/                # = outDir，slug 从文件名派生
    paper-map.md          # 日常读的，两页内
    evidence-ledger.md    # 审计材料，怀疑结论时才进去看
    judgment-queue.md     # 真正需要用户判断的问题
    paper-model.json      # 单一事实来源；给未来的领域地图 skill 消费
    source/               # 正典文本 + 原始产物 + 图
    audit/                # cross_audit.mjs 跑过后才有：每条链的原始 prompt/结果/stderr，可追溯
  another-paper.pdf
  another-paper/             # 同一目录里第二篇论文，独立的 outDir
    ...
```
