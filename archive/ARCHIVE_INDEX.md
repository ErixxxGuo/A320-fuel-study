# EPQ 工作区临时归档索引

建立时间：2026-12-19

本目录用于暂存审查后清理出的重复文档、冗余流程说明、已弃用旧版工具、无效试飞数据、官方考纲 PDF 原件及 AI 临时测试残留。所有文件均未删除，确认无用后再手动清理。

---

## 1. `docs-redundant/`（重复、过度展开的流程与模板）

| 文件 | 原位置 | 移入原因 | 替代保留文件 |
|---|---|---|---|
| `project-workflow-overview.md` | `work-documents/` | 十步概览，与根目录说明及研究方案高度重复。 | [README.md](../README.md)、[研究方案.md](../work-documents/研究方案.md) |
| `后续工作流程.md` | `work-documents/` | 篇幅过长且与研究方案、dataReader 说明大量重叠（含鼠标操作教学、虚构手算示例）。 | [研究方案.md](../work-documents/研究方案.md)、[dataReader/README.md](../software/dataReader/README.md) |
| `爬升实验排查单.md` | `experiments/` | 冗长飞前飞后排查表，核心内容已并入研究方案与 dataReader 十项检查。 | [研究方案.md](../work-documents/研究方案.md)、[实验记录模板.md](../experiments/实验记录模板.md) |
| `实验配置模板.md` | `experiments/` | 空置通用登记表，字段与研究方案及 `flight-log.json` 重复。 | [实验记录模板.md](../experiments/实验记录模板.md)、[flight-log.json](../experiments/实验数据库/flight-log.json) |

*(注：`logs/archive/` 中的 2026-11 早期历史文件按工作区约定保留在 `logs/` 内。)*

---

## 2. `software-deprecated/`（已弃用软件与旧原型）

| 文件 / 目录 | 原位置 | 移入原因 |
|---|---|---|
| `recorder-invalid/` | `software/` | 明确标记“暂时弃用”的旧版 Web API 实时记录器。 |
| `dataReader-EN.html` | `software/` | 12 月 12 日旧版单文件英文原型，已被 `software/dataReader/` 模块化版本取代。 |

---

## 3. `experiments-stale/`（无效或空置实验文件）

| 文件 / 目录 | 原位置 | 移入原因 |
|---|---|---|
| `experiments-dataReader/` | `experiments/dataReader/` | 仅含一个空 `flight-log.json`（50 字节），正式数据库在 `experiments/实验数据库/flight-log.json`。 |
| `300-Run1-nonValid.txt` | `experiments/50.8t-FL350/300/` | 地面起飞（~64.9 t、`p-alt` 82 ft MSL）的无效测试日志，避免混入正式 50.8 t 数据目录。 |

*(注：`experiments/Sample-data-for-test-only.txt` 为 `dataReader` 自动化测试依赖文件，已保留在原处。)*

---

## 4. `syllabus-pdfs/`（剑桥官方考纲原件）

| 文件 | 原位置 | 用途 |
|---|---|---|
| `0625_2026_2028.pdf` | `ai_temp/` | Cambridge IGCSE Physics (0625) 2026–2028 官方大纲，对应 [剑桥考纲知识点对照.md](../paper/剑桥考纲知识点对照.md) |
| `0580_2025_2027.pdf` | `ai_temp/` | Cambridge IGCSE Mathematics (0580) 2025–2027 官方大纲 |
| `0478_2026_2028.pdf` | `ai_temp/` | Cambridge IGCSE Computer Science (0478) 2026–2028 官方大纲 |

---

## 5. `ai_temp-scratch/`（早期 AI 调试残留）

- 移自 `ai_temp/`：12 月 UI 验收留下的临时脚本（`*.cjs`）、截图（`*.png`）、网页抓包（`*.html`）及临时浏览器缓存目录（`data-reader-chrome-*`、`review-*`）。
- 保留在 `ai_temp/` 未动：`ai_temp/.tools/`、以及 `ai_temp/ToLiss-backup-20261218/`（ToLiss 飞机备份）。
