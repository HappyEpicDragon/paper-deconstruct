# paper-deconstruct

**论文论证结构恢复器 —— 不是论文总结器。**

把一篇论文重建成一张可追溯的研究结构图：世界模型、问题的四段式（怎么产生 / 导致什么 / 现有方法为何不够 / 为什么重要）、贡献声明与性能主张各自配着证据强度、装饰性组件检测（delete-test）、以及 5–10 个**真正需要你自己判断**的问题。每一条陈述都锚着论文原文的逐字引用，由脚本机器校验——不是"相信 AI 没有编造"，是"编造了会被脚本抓到"。

A Claude Code skill that reconstructs a paper's argumentation structure — not a summary. Every claim is anchored to a verbatim quote from the source text and machine-verified; nothing survives that isn't traceable back to the paper.

---

## 快速开始

```bash
npx skills add HappyEpicDragon/paper-deconstruct
```

装完之后，在 Claude Code 里对着一篇 PDF 说"拆一下这篇论文"就行——skill 名本身就是 slash 命令，也可以直接：

```
/paper-deconstruct /path/to/paper.pdf
/paper-deconstruct /path/to/papers-folder full
```

## 为什么不是"总结"

论文总结器回答"这篇论文讲了什么"。这个 skill 回答三个不同的问题，并且**强制在数据结构里把它们分开**（`origin` 字段）：

| | 问题 | 谁负责 |
|---|---|---|
| **stated** | 论文原文明确说了什么 | 论文作者 |
| **reconstructed** | 从论文能不能推出隐含假设、装饰性组件、内部矛盾 | AI 重建 |
| **human** | 剩下几个连读完全文也没法机器判定的问题 | 你 |

三者永不混淆。每条 `stated`/`reconstructed` 的陈述都带 `quote`，逐字锚定清洗后的正典文本；`support`（direct/indirect/none/conflicting）独立于 `origin`——作者完全可以明确宣称一件证据很弱的事，这两个维度不许合并。`origin: human` 这个值 AI 永远不会写，只由你手动回写产生。

## 交付什么

一次运行的产出（full 模式，落在论文自己所在目录下的同名子目录里，不建独立输出树）：

| 文件 | 用途 |
|---|---|
| `paper-map.md` | **日常读这个**——两页内，一句话世界、问题四段式、贡献声明×证据、性能主张×证据、requirement→component 的删除测试结果、图文矛盾（如果审查层抓到）、需要你判断的问题列表 |
| `judgment-queue.md` | 5–10 条真正需要你判断的问题，每条挂着具体结构缺口（哪条证据不够、哪个组件像装饰性的、哪里前后矛盾），并写清楚判 A / 判 B 会如何影响后续结论 |
| `evidence-ledger.md` | 审计材料，怀疑某个结论时才进去看——每条陈述配原文逐字引用（已过机器校验），含审查层跑出来但没挤进 queue 的完整发现 |
| `paper-model.json` | 单一事实来源，机器读的，不用你直接看 |
| `source/` | 转换出来的正典文本、原始 PDF、图片，全程可追溯 |
| `audit/` | 审查层（见下文）跑过后才有：每条判定链的原始 prompt / 结果 / stderr |

## 输入形态

- 单个 `.pdf` / `.md` / `.txt` 文件路径。
- 一个目录：目录内每个顶层 PDF 都当作一篇独立论文，各自出结果，互不污染上下文。多篇时会分给独立的 subagent 并行跑。
- 交付物永远落在**论文自己所在目录**下的同名子目录里（`some-paper.pdf` → `some-paper/`），不集中到某个全局输出目录。

## 两种模式

- **triage**（默认，10 分钟量级）：只判断这篇论文值不值得深拆，不需要任何 token，不接审查层。
- **full**（完整重建）：跑满全部窄类目穷举 + 读图取证 + 三道机器关卡 + codex 交叉审查。需要 MinerU 的 API token。

## 流程（每一步都在 `SKILL.md` 里写明）

```
0 发现论文 + 定输出目录（discover_papers.mjs，纯读盘）
1 转换正典文本（MinerU：PDF → 清洗后的 markdown + 图 + 页码）
2 通读全文（不通读不许开始抽取）
3 按协议重建（epistemic-protocol.md + reconstruction.md → paper-model.json）
4 三道机器关卡（validate_model / verify_quotes / render_report，全绿才算完成）
5 codex 交叉审查（4 条固定判定链 + 逐图读图复核，跨模型抓单模型判断不出的偏差）
6 交付三份报告
```

第 4 步是**信任闸门**，不是可选项：quote 校验失败 = 判定为编造，回原文重抽，不许改写引用措辞去骗过匹配，不许删条目清零错误。第 5 步是**判定层**唯一的外部校验——quote 真实、结构合法的 model 依然可能带着错误的 support 判定全绿通过前三关，审查层专门抓这个。

## 前置条件

- Node ≥ 18.3（所有脚本零 npm 依赖，纯 `node:` 内置模块）
- `mineru-open-api`（`npm i -g mineru-open-api`）：PDF 转换。full 模式需要先 `mineru-open-api auth` 配 token（[申请地址](https://mineru.net/apiManage/token)）
- `codex` CLI（可选，仅 full 模式的审查层用到；未装/未认证时会明确报错退出，不会假装审查过，需要按 `SKILL.md` 第 5 步的降级流程手动兜底）

## 数据外流，两次，分别确认

1. **MinerU**：论文全文（含图）发到 mineru.net 做 PDF 解析。
2. **codex 审查层**：论文全文和图发到 codex 当前配置的模型端点，独立于第 1 次。

已发表论文通常无所谓；未发表/审稿中/保密稿件，先想清楚要不要这两步。不想外流就只跑 triage 模式，或者 full 模式但跳过第 5 步（第 4 步本身已是完整可交付成果）。

## 设计上的几条硬纪律

- **quote 规则**：唯一来源是清洗后的正典 `source/paper.md`，绝不从 PDF/记忆/原始输出复制；散文引用 ≥ 8 词；表格数字用整行 `table_row` 锚点；图的引用只是定位锚，图的内容只能靠视觉读取另立证据。
- **不许写的东西**：数字置信度、页码/block id 当锚点、把已有工作的批评润色成更通顺的因果故事、报告里出现 model 没有的信息、给论文打分、AI 自己写 `origin: human`。
- **judgment-queue 的稀缺性是它的全部价值**：硬上限 10 条，每条必须挂在具体结构缺口上并写清两个判断分支各自的后果，写不出行动后果的问题是假思考，不许进队列。
- **报告由脚本渲染，不由 AI 撰写**：`paper-model.json` 是唯一事实来源，报告缺什么信息，回去补 model 字段，不在渲染层现场编。
- **严格限制在单篇论文内部**：不查文献、不判 novelty、不给创新点建议、不给论文打分。跨论文比较是另一个 skill 的事，且它必须消费**回写过人类判断的** model，不是 AI 的原始重建。

## 已知边界

- **`resolve` 回写命令尚未实现**：现在要把你对 judgment-queue 问题的回答写回 model，得手动编辑 `paper-model.json` 的 `human_answer` 字段并重跑三关卡。这不影响单次拆解的完整性——三份报告本来就是完整交付物，回答与否、什么时候回答都不阻塞任何事。
- **`domain-priors.md` 暂缺**：跨论文积累的"品味型"经验（例如"这类指标权重设计容易结构性偏袒提出的方法"）目前没有落脚的地方，每次重建都是从零开始，审查层也补不了这个——它审的是逻辑一致性，不是学术品味。
- **审查层依赖 codex CLI 的具体行为**，在某些容器环境里默认的 shell 沙箱可能不可用（`cross_audit.mjs` 已经做了不依赖 shell 读文件的规避，把论文内容直接内嵌进 prompt），以及默认推理力度对精细视觉判断不够稳定（已固定传 `-c model_reasoning_effort=high`）。
- **triage 模式不接审查层**，只做窄快筛。

## 项目结构

```
paper-deconstruct/
  SKILL.md                        # 入口：铁律、前置条件、六步流程
  scripts/                        # 全部零依赖 .mjs，node: 内置模块
    discover_papers.mjs           #   发现待拆论文、算输出目录、查进度
    convert_paper.mjs             #   PDF -> 正典文本（MinerU）
    clean_paper.mjs               #   格式清洗（只删不改写）
    textnorm.mjs                  #   quote 匹配用的规范化（OCR 容错）
    validate_model.mjs            #   结构 + 引用完整性 + queue 硬约束
    verify_quotes.mjs             #   quote 真实性 + source_hash 钉
    render_report.mjs             #   渲染三份报告
    cross_audit.mjs               #   codex 交叉审查
  references/                     # 协议文本，執行 agent 必读
    epistemic-protocol.md         #   什么可以写、怎么写、什么不许写
    reconstruction.md             #   八步抽取协议
    audit-prompt-chain{1..4}.txt  #   审查层固定判定链模板
    audit-prompt-figure-recheck.txt
  assets/                         # JSON Schema
    paper-model.schema.json
    audit-output.schema.json
    audit-figure-recheck.schema.json
```

## 手动安装（不用 npx skills）

```bash
git clone https://github.com/HappyEpicDragon/paper-deconstruct.git
ln -s "$(pwd)/paper-deconstruct" /path/to/your/project/.claude/skills/paper-deconstruct
```

`/paper-deconstruct` 已经因为 skill 名本身而可用，不需要额外注册。如果想要一个不同名字的短别名（比如 `/deconstruct-paper`），另建一个薄封装：

```markdown
---
description: 拆解一篇或一个目录内多篇论文的论证结构
argument-hint: [路径] [triage|full]
arguments: [path, mode]
---
对 `$path` 运行 paper-deconstruct skill（见 `.claude/skills/paper-deconstruct/SKILL.md`）。模式：`$mode`（默认 triage）。
```
存到 `.claude/commands/deconstruct-paper.md`。

## License

MIT
