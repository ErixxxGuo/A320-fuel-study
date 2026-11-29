# A320neo 爬升速度研究

**不同爬升目标速度如何影响 A320neo 的燃油消耗和用时？**  
一项基于 X-Plane 12 与 ToLiss A320neo 的 EPQ 对照实验。

在相同机型、航线、重量、天气、成本指数和巡航条件下，比较不同爬升目标速度。主结果使用共同航段的剩余燃油差值，双发燃油流量积分用于交叉核对；同时报告 kg/NM 和飞行用时。

## 目录

| 路径 | 内容 |
|---|---|
| `docs/` | 研究方案和文献背景 |
| `software/` | 本地数据采集面板、测试和原始记录 |
| `logs/` | EPQ 过程日志、早期需求基线和 Prompt 记录 |
| `ai_memory/` | 项目背景、研究方向和当前状态 |

## 快速开始

在 X-Plane 12 中载入 ToLiss A320neo，然后在 `software/` 运行：

```powershell
npm start
```

打开 `http://127.0.0.1:8787`。没有模拟器时可点“预览演示”。完整配置、CSV 字段和计算口径见 [software/README_zh.md](software/README_zh.md)。

研究入口：[研究方案](docs/研究方案.md) · [文献与背景](docs/文献与背景.md)
