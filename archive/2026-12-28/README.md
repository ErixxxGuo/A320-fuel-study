# A320neo 爬升速度研究

在 X-Plane 12 + ToLiss A320neo 中，先以约 50.8 t 初始总质量比较不同目标 IAS 从 10,000 ft 爬到 FL350 的耗油和用时。用试飞数据拟合经验关系，并用飞行力学解释趋势。

两组都用 managed speed。原有指定 IAS 组未输入 CI。新增 ECON 组先试 CI 0、20、30，记录电脑推荐的爬升 IAS 和 Mach，再比较耗油与用时。ECON 组先按[实验记录模板](experiments/实验记录模板.md)手记并保存 TXT，等 dataReader 支持 CI 后再入库。

## 指定 IAS 组飞完一趟

1. 下一次试飞前，把 X-Plane 的 Data.txt 复制到对应速度目录，按[实验标签](experiments/实验记录模板.md)命名。
2. 双击 [启动 dataReader.cmd](software/dataReader/启动%20dataReader.cmd)，保留命令行窗口。拖入副本，核对飞行剖面、右侧检查项和实验标签。
3. 点「保存并入库」，看到「已入库」后即可关闭。下次启动后进「实验库」即可跨趟比较纯爬升与统一航程（暂定 100 NM）。

[项目总表](experiments/实验数据库/flight-log.json)保存每趟摘要和原件标识。确认入库时原始 TXT 自动存入 [raw](experiments/实验数据库/raw/)。点击实验库里的实验标签即可回看飞行剖面。迁移请用「完整备份（含 TXT）」。

## 项目资料

| 工作内容 | 入口 |
|---|---|
| 研究问题、测量边界与分析方法 | [研究方案](work-documents/研究方案.md) |
| 试飞命名与记录模板 | [实验记录模板](experiments/实验记录模板.md) |
| 入库、备份和导出字段 | [dataReader 使用说明](software/dataReader/README.md) |
| 理论及公开数据 | [文献与数据依据](work-documents/文献与背景.md) |
| 撰写论文与考纲对应 | [论文目录说明](paper/README.md) · [文献综述与研究切入点](paper/literature/文献综述与Research_Gap.md) · [剑桥考纲知识点对照](paper/剑桥考纲知识点对照.md) |
| 临时归档与旧文件 | [归档索引](archive/ARCHIVE_INDEX.md) |

`logs/` 保存过程记录和历史方案。`ai_memory/` 保存当前进度。
