# 文献综述与 Research Gap 梳理

本文基于 [文献与数据依据](../../docs/文献与背景.md) 整理，服务于论文 **Section 1（Introduction）** 与 **Section 2（Literature Review）** 的撰写。

---

## 一、核心参考文献清单（按论文作用分类）

> [!NOTE]
> 以下链接均来自项目已登记的权威出处。正式写入论文 Bibliography 前，请打开对应 DOI/URL 核对完整卷期号与页码（如作者全名、出版年份与页码范围）。

### 1. 理论模型与性能基准
| 引用标识 | 文献信息与来源 | 在论文中的核心作用 |
|---|---|---|
| **EUROCONTROL (2012)** | *User Manual for the Base of Aircraft Data (BADA) Revision 3.4* (§3.1 Total Energy Model). [PDF](https://www.eurocontrol.int/sites/default/files/library/007_User_Manual_BADA_3_4.pdf#page=20) | 推导爬升总能量方程（净推力做功 = 势能变化 + 动能变化）的权威教科书级依据。 |
| **Sun et al. (2020)** | Sun, J., Hoekstra, J. M., & Ellerbroek, J. (2020). OpenAP: An open-source aircraft performance model for air transportation studies and simulations. *Aerospace*, 7(8), 104. [DOI](https://doi.org/10.3390/aerospace7080104) · [A20N 参数](https://raw.githubusercontent.com/junzis/openap/master/openap/data/aircraft/a20n.yml) | 提供 A320neo（`A20N`）公开极曲线阻力系数（$S, C_{D0}, k$）、推力与 `FuelFlow.enroute` 模型的开源参数基准。 |
| **Airbus (2004)** | *Getting to Grips with Fuel Economy* (§5.2.4 Climb Speed Optimisation). [PDF](https://ansperformance.eu/library/airbus-fuel-economy.pdf#page=36) | 阐述 Cost Index、速度、重量与高度的权衡；提供固定航程对比标准（300 vs 320 KIAS 约提前 0.4 min、多耗 30 kg）作为外部量级参照。 |

### 2. 爬升油耗建模与速度敏感性
| 引用标识 | 文献信息与来源 | 在论文中的核心作用 |
|---|---|---|
| **Zhang et al. (2019)** | Zhang, M., Huang, Q., Liu, S., & Zhang, H. (2019). *Sustainability*, 11(16), 4362. [Link](https://www.mdpi.com/2071-1050/11/16/4362) | 分析爬升阶段速度与爬升梯度对燃油消耗的影响；其第 2 节 BADA 型公式 $f/T = C_{f1}(1+V/C_{f2})$ 是本项目推导分层速度敏感度先验 $b(h)$ 的数学基础。 |
| **Poll & Schumann (2025)** | DLR 报告：A320 燃油模型与飞行记录数据的对照. [elib.dlr.de/212199](https://elib.dlr.de/212199/) | 佐证“通用公开燃油模型与特定机型真实飞行记录之间存在偏差”，为本项目引入独立预试校准提供依据。 |

### 3. 模拟器实验方法与 A320neo 实证背景
| 引用标识 | 文献信息与来源 | 在论文中的核心作用 |
|---|---|---|
| **Baumann et al. (2021)** | *CEAS Aeronautical Journal*：X-Plane 中控制条件、重复测量和燃油效率分析的方法. [DOI](https://doi.org/10.1007/s13272-021-00508-8) | 论证 X-Plane 作为科研实验平台的可行性，并支撑本项目“固定天气/质量、交替顺序重复测量”的实验设计规范。 |
| **Gerber et al. (2026)** | *CEAS Aeronautical Journal*：A320neo 连续下降进近实飞研究. [DOI](https://doi.org/10.1007/s13272-025-00924-0) | 体现 A320neo 能量管理在当前航空工程中的研究热度（已有研究多集中于下降阶段 CDA，反衬爬升速度精细验证的补充价值）。 |
| **Laminar Research** | *X-Plane 12 Flight Model Report*. [Link](https://developer.x-plane.com/article/x-plane-12-flight-model-report/) | 说明 X-Plane 12 喷气发动机与燃油流量物理计算机制，用于 Section 5 讨论模拟器局限性。 |

---

## 二、三大 Research Gap（研究空白）提炼

在 EPQ 论文中，Literature Review 必须自然过渡到 Research Gap，从而证明你的实验“非做不可”：

1. **评估边界口径空白（Boundary Inconsistency）**
   - **现状**：许多初级物理建模或学生研究仅比较到达巡航高度（Top of Climb, TOC）时的耗时与耗油。
   - **问题**：高 IAS 爬升平缓、TOC 水平距离更远；若不补齐到同一水平终点（Common Endpoint），会忽略巡航段长度差异，导致“省时/耗油”结论失真。
   - **本文贡献**：严格采用 **双坐标门（Entry/Exit Gates）+ 共同巡航终点** 结算全段性能，与 Airbus（2004）固定航程口径对齐。

2. **速度敏感度参数校准空白（Model-to-Sim Calibration Gap）**
   - **现状**：OpenAP / BADA 提供的是统计平均参数，未必精确匹配特定高保真插件机模（如 ToLiss A320neo 特定发动机选型）在 X-Plane 12 中的燃油-空速响应。
   - **问题**：如果单位推力耗油率对空速的敏感度 $b$ 估计不准，预测出的耗油差值（如 300 vs 320 KIAS）可能从负值变为正值（如教学算例中 $b=0$ 时为 $-9.1$ kg，$b=1$ 时为 $+28.2$ kg）。
   - **本文贡献**：提出“飞前无校准预测 + 独立预试配对校准 $b$ + 第三方速度档（如 315/280 KIAS）盲测验证”的闭环检验方法。

3. **受控实验工具与可重复性空白（Controlled Validation Gap）**
   - **现状**：现实航班受风切变、ATC 雷达引导、载重变化影响极大，难以分离单一变量（IAS）；而普通模拟器飞行又缺乏高精度自动化越门记录工具。
   - **本文贡献**：基于 X-Plane 12 Local Web API 构建了带双时钟窗校验、坐标门线性插值与质量异常拦截的 Stage B 记录器，实现了可重复的配对试飞。

---

## 三、后续拓展检索建议（如老师要求补充更多文献）

若需进一步丰富 Section 2（Literature Review），可在 Google Scholar / ScienceDirect 检索以下关键词：
- `"climb speed schedule" "fuel consumption" "A320" OR "narrow-body"`
- `"Cost Index" "climb" "ECON" "fuel burn" trajectory optimization`
- `"ToLiss" OR "X-Plane" "flight data" validation aerodynamic`
