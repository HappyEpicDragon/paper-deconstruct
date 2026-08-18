# Reconstruction Protocol — 从正典文本到 paper-model.json

前置：已读完 `references/epistemic-protocol.md`；`source/paper.md` 已存在且你已**通读全文**（不是扫读——後面每一步都依赖你见过全文）。

抽取顺序如下。原则（来自设计 §2.5）：**窄类目穷举 + 其余按需**。只对四类穷举，其余字段按需回原文取证。

## 1. system —— 论文的世界

- `world`：一段话说清实体、任务/数据怎么到达、每步决策是什么、流动方向。**特别注意与领域惯例相反的结构**（如试点论文中卸载方向是 server→vehicle），发现了就加 `world_note` 带 quote。
- `excluded_factors`：这个世界**排除了什么**。问自己：现实里这个问题有哪些因素，模型里没有？（移动性、回传、能耗、激励、误差……）多数是你看出来的（`origin: reconstructed`，无需 quote）；论文自己划定范围的（"we just focus on the energy consumption on devices"）是 `origin: stated`，**必须带 quote**——别把作者明说的排除误记成你的重建。

## 2. problem —— 强制四段式

`mechanism`（问题怎么产生）→ `consequence`（导致什么坏事）→ `insufficiency`（现有方法为何不够）→ `significance`（为什么重要）。

每段带 quote。**论文没建立起来的段不许替它编**：该段照写、`support: none`，并把缺口写进 `missing_links`。"没找到"本身就是有价值的阅读结果。

## 3. mechanism_graph

把问题的因果结构画成边：`from —relation→ to`，relation 从 causes / enables / requires / forces / constrains 里选或自造。每条边带 origin/support/quote。**没有 domain-priors 输入时宁可边少而实，不要写"资源有限导致竞争"这种谁都写得出的空泛边。**

## 4. 窄类目穷举（四类，一类都不能少）

1. **assumptions**：显式的照抄（stated）；隐含的单独立条（reconstructed，quote 锚推断依据）。特别检查：仿真参数表里被固定的量，是否与正文宣称的动态机制矛盾——矛盾本身立为 assumption 并标 `support: conflicting`（让矛盾机器可见，不许只写在 statement 文字里；参照试点 A7/A8）。**矛盾是双方对象：`support: conflicting` 时 `quote` 锚主张侧、`quote2` 锚打脸侧（`section2` 记后者章节），两侧都必须可校验**——只锚一边、另一边靠 statement 叙述的写法，validator 直接报错。
2. **prior_work_criticism**：作者对每个 baseline/相关工作的批评，**必须原话**。作者话里的自相矛盾（批评别人不可扩展、自己只测 4 个节点）记在 note 里。
3. **contribution_claims**：逐字抽贡献声明，然后独立地连证据、下 support 判定。声明里的每个形容词（novel、double、self-optimized）都是待核对项。
4. **实验数字及成立条件**：所有实验数字进 evidence，**记下成立条件**（参数、规模、场景）。按数字长在哪里选 type：

   | 数字在哪 | type | verifiable | 锚点 |
   |---|---|---|---|
   | 表格里 | `table` | true | `anchor_type: table_row`，quote 是整行 |
   | 正文散句里（论文无结果表时常见） | `text-result` | true | 散文 quote，内容本身可校验 |
   | 只在图里 | `figure` | **false** | quote 是定位锚（论文哪里在谈这张图） |
   | 散文论证（复杂度/开销/维度推理） | `analysis` | true | 散文 quote |

   图的内容用 `extraction` 取：full 模式下读 `source/images/` 里的图，**填在同一条 figure evidence 上**（`method`/`image`/`reader`/`precision`），不要拆成"定位条目 + 读图条目"两条近重复的。**读图范围的下限**：凡是某个 claim 的唯一证据是图，就必须至少读到能核对该 claim 的那些面板（不必穷举所有子图）。读图时**必须**核对正文描述与图是否一致，结果填 `extraction.consistency.verdict`（`confirms` / `partial` / `contradicts`）——这不是可选项，`contradicts` 会被渲染器提到 paper-map 顶层（参照 Fig.5(a) 反超、Fig.7(b) 低优先级完成率反超两个先例）。

## 5. claims 与 evidence 分开抽，再连线

先独立列 claim（含性能主张），再独立列 evidence，最后连 Claim–Evidence Graph。顺序不能反——先看实验再写 claim 会不自觉地把 claim 写成实验能支持的样子。连线后给每个 claim 下 support 判定：

- 检查数字之间的**内部一致性**（同一个量在两处不同 = conflicting，照实标）。
- 检查约束/前提是否有实验证明（宣称"满足约束"但没有约束满足实验 = 该主张 support 降级）。

## 6. requirements 与 method_components

- requirement 全部 `[RECONSTRUCTED]`：从 problem 的哪个性质推出需要什么。`from_problem` 指向 mechanism_graph 的**边 id**（合成来源写 `e2+e5`；也可指四段式部件名如 `consequence+e6`）——validator 会查这个引用，写错的 id 不再静默通过。
- 对每个 method component 做**删除测试**：删掉它，哪个 requirement 无法满足？答不上来的组件，对应 requirement 标 `link: DESIGN_LINK_WEAK`——这是发现"装饰性组件"的主要工具（试点论文的 AIoT 预测层就是这样暴露的）。

## 7. judgment_queue —— 5–10 条，两条硬约束

1. 每条必须挂在具体结构缺口上（`hook`：某条 support: none/conflicting、某个 DESIGN_LINK_WEAK、某处内部不一致）。挂不上的不许进。**`hook_refs` 列出 hook 里点到的 model id**（也可写 `problem.consequence` 这类四段式部件名）——validator 查存在性，让"挂在真缺口上"这条硬约束从自由文本变成可机器验证。
2. 每条必须写 `if_a` / `if_b`：答案是 A 该怎么行动，是 B 该怎么行动。写不出行动后果的问题是假思考。

`human_answer` 一律 null（`affects` 可省略或空数组，回答后才必填）。一致/不重要的发现降权进 ledger（渲染自动处理），不进 queue——**queue 的稀缺性是它的全部价值**。

## 8. 收尾（顺序固定）

1. 补 `meta`（含 `source_hash`，从 `sha256sum source/paper.md` 取前 16 位十六进制，格式 `sha256:<hex>`；`venue` 等正文取不到的字段直接省略，不许猜）；`audit` 置 null。若过程中发现 OCR 讹误并靠别的来源（PDF 文本层、图、上下文）考证出真值，记进 `meta.ocr_issues[]`（`garbled_quote` 照抄 paper.md 里的错样以保持可校验 / `resolved_reading` / `method` / `affects`），不要塞进某条 evidence 的 conditions 里。
2. `node validate_model.mjs <dir>` → 修到 0 errors。
3. `node verify_quotes.mjs <dir>` → 修到 0 failed。**校验失败的条目回原文重抽，不许微调 quote 措辞来"骗过"匹配。**
4. `node render_report.mjs <dir>` → 产出三份报告；paper-map 超两页警告时压缩 statement/note，不删条目。

## triage 模式的裁剪

只填：meta / system / problem / mechanism_graph（可少）/ contribution_claims / claims（不连 evidence，可 support 缺省 none）/ `triage_verdict`（值不值得深拆 + 理由）。其余数组留空。同样过三个关卡。triage 的 model 是 full 的合法子集，深拆时在其上续填，不推倒重来。
