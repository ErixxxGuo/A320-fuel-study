# A320neo 爬升速度研究

通过飞前预测与 ToLiss A320neo 配对试飞，研究不同爬升目标速度对共同航段耗油和用时的影响，并检验预测误差。

**实验流程**　确定共同配置 → Stage A 保存预测 → Stage B 配对重复试飞 → 比较差值与误差。

| 要做的事 | 入口 |
|---|---|
| 制定实验条件与比较口径 | [研究方案](docs/研究方案.md) · [实验配置模板](experiments/实验配置模板.md) |
| 查阅公式、参数依据与外部对照 | [建模与验证](docs/建模与验证.md) · [文献与数据依据](docs/文献与背景.md) |
| Stage A 飞前预测门户 | [预测器说明与待补功能](software/predictor/README.md) |
| Stage B 在 X-Plane 12 采集航段数据 | [记录器运行、导出与待补功能](software/recorder/README_zh.md) |
| 向导师演示 180 NM 教学案例 | [Climb Lab 双语入口与维护说明](software/demo/README.md) |
| 撰写 EPQ 论文与整理文献 | [论文目录说明](paper/README.md) · [引言初稿](paper/01_Introduction.md) · [文献综述与 Gap](paper/literature/文献综述与Research_Gap.md) |

`experiments/` 存放各轮配置、飞前预测和对比表。`paper/` 保存论文草稿与文献笔记，`logs/` 保存 EPQ 过程记录与旧稿，`ai_memory/` 保存当前项目状态，`ai_temp/` 保存临时产物。
