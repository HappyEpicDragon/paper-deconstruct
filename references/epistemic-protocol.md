# Epistemic Protocol — 什么可以写、怎么写、什么不许写

贯穿一切的三分原则：

```
论文明确说了什么  ≠  AI 根据论文重建了什么  ≠  需要人类自己判断什么
```

model 里每一条信息必须能归入其中一类，且类别机器可见（origin 字段）。

## 1. 两个正交维度

**origin —— 谁说的**

| 值 | 含义 | 规则 |
|---|---|---|
| `stated` | 论文原文明确说的 | 必须有 quote 直接支撑这句话本身 |
| `reconstructed` | 你从论文推断的（隐含假设、requirement、排除因素） | quote 锚定**推断的文本依据**，statement 里写清这是重建 |
| `human` | 人类判断回写的 | 只由 resolve 流程产生，AI 永远不写这个值 |

**support —— 证据多强**（用于 claim / mechanism edge / problem part）

| 值 | 含义 |
|---|---|
| `direct` | 原文直接给出了支撑证据 |
| `indirect` | 有证据但隔了一层推理（如：只有图、只有相关性） |
| `none` | 找不到任何支撑证据——这本身是重要发现，如实写 |
| `conflicting` | 存在互相矛盾的证据——**绝不许圆滑成 indirect** |

两维不许合并：作者可以明确宣称（stated）一件证据很弱（none）的事。

**两条判定规则（固化，消除复现分歧）：**

1. **只有外部引文支撑 = `none`**。某段/某主张唯一依据是引别人的文献（"priority significantly affects performance [10]"），判 `none`——本文内没有证据。理由写 `note`，缺口进 `missing_links`。不是贬低引文，是分清"本文证明了"和"本文引用了"。
2. **读了图也仍是 `indirect`，不升 `direct`**。视觉提取是近似读数（`extraction.precision` 已如实记），能核对趋势与量级，不等同于论文给出了可复算的数值。读图把 `none` 救成 `indirect`，救不到 `direct`。

## 2. Quote 规则

1. **唯一来源是清洗后的正典 `source/paper.md`**。绝不从 PDF、从记忆、从 raw 输出复制。含数学的 quote 必须复制正典文本中压缩后的 LaTeX 原样。
2. **散文 quote ≥ 8 个词**，逐字复制。太短的锚点会假匹配。
3. **表格数字**用 `anchor_type: table_row`，quote 是完整的一行 markdown（含 `|`）。
4. **图**：figure 类型的 evidence 必须 `verifiable: false`。这里 quote 的作用是**定位锚**（标记论文哪里在谈这张图），不是内容证据——图注写"性能更优"不等于图里画的就是更优，所以才标 `verifiable: false`。图的**内容**只有一条获取途径：full 模式下用视觉读 `source/images/` 里的图，另立 evidence，填 `extraction: {method: "read-from-figure", image, reader, precision}`，读出的数值如实标注近似性。读不了图（triage/降级）就承认拿不到。
5. 每写一条 quote，**立即可被 `verify_quotes.mjs` 校验**。写完整个 model 后跑一遍是关卡，不是建议。
6. `meta.source_hash` 必须钉住正典文本的 sha256。校验失败时的第一反应是检查自己是否编造，第二反应才是检查文本是否变更。
7. **正典文本被 OCR 讹坏时不许"顺手改对"**——quote 照抄错样（否则校验不过），真值考证记进 `meta.ocr_issues[]`。正典的权威性来自它不被悄悄编辑。

## 3. 不许写的东西

- **数字置信度**（`confidence: 0.83`）——制造虚假精确感。用 origin/support 两个离散维度。
- **block id / 页码引用充当锚点**——不可被人和机器同时校验的锚点等于没有锚点。
- **润色后的"引用"**——尤其是对已有工作的批评，作者的原话是什么就是什么，不许改写成更通顺的因果故事。
- **model 里没有的信息出现在报告里**——报告由 render_report.mjs 渲染，不由你撰写。报告缺什么，回来补 model 字段。
- **给论文打分**——审查与重建只留 unresolved issues，不给分数。
- **origin: human**——这个值只属于人。

## 4. 发现 schema 不够用时

不要硬塞、不要发明临时字段风格。把需求写进 model 的 `schema_discoveries` 数组，照 schema 现状完成本次运行。schema 的演化发生在 skill 迭代里，不发生在单次运行里。
