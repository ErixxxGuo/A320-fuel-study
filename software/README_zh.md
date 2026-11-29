# A320 爬升速度数据面板

本地网页通过 X-Plane 12 Web API 读取 ToLiss A320neo 的飞行数据，记录实验条件、原始采样和计算结果，并导出两份 CSV。

## 文件

- `server.mjs`：本地服务和记录流程。
- `xplane.mjs`：X-Plane Web API 与 DataRef。
- `experiment.mjs`：质量规则、计算和 CSV 字段。
- `web/`：页面、图表和交互。
- `test/`：接口与计算测试。
- `recordings/`：实验原始 JSONL。

## 运行

在 X-Plane 12 中载入 ToLiss A320neo，然后在 `D:\EPQ\software` 运行：

```powershell
npm start
```

打开 `http://127.0.0.1:8787`。Node.js 版本为 22 或以上；当前使用 Node.js 24。

模拟器端口默认为 `8086`，面板端口默认为 `8787`。需要修改时设置 `$env:XPLANE_PORT` 或 `$env:EPQ_PORT` 后重新启动。

## 记录流程

1. 填写目标 IAS、目标 Mach、巡航高度、发动机、航路、成本指数、重复序号和起止参照。
2. 如有需要，调整原始 CSV 保存字段。
3. 在共同速度切换点开始记录。
4. 在共同航路点结束记录。
5. 下载 `raw.csv` 和 `metrics.csv`。

实验标签可以留空，系统会生成类似 `300 KIAS run 01` 的名称。记录期间，JSONL 持续写入 `recordings/`。

## 采样

- 采样频率约 1 Hz。
- 优先使用 WebSocket；不可用时使用 REST。
- 时间戳为 UTC，模拟器时间来自 `sim/time/total_flight_time_sec`。
- DataRef ID 在运行时发现，不写死在代码中。
- 页面显示实际绑定、类型、单位和当前读数。

当前记录字段：

- 位置：纬度、经度、真航向。
- 速度：IAS、TAS、Mach、地速、垂直速度。
- 状态：MSL 高度、总重。
- 燃油：剩余燃油、左右发动机流量和总流量。
- 环境：外界温度、风速、风向。
- 运行状态：暂停、倍率、地面倍率、回放和传输方式。
- 实验条件：目标速度、Mach、高度、发动机、航路、成本指数、重复序号和起止参照。

## 计算

### 总耗油

油箱差值：

\[
Fuel\ Used = F_{start} - F_{end}
\]

双发流量积分：

\[
Fuel\ Integrated = \sum \overline{\dot m}_{fuel}\Delta t
\]

### 用时

使用有效区间的模拟器飞行计时差。

### 距离

- `distance_nm`：地速梯形积分。
- `distance_geo_nm`：相邻经纬度的大圆距离。

### 单位距离油耗

- `kg_nm = fuel_used_kg / distance_nm`
- `kg_nm_geo = fuel_used_kg / distance_geo_nm`

### 无效区间

暂停、回放、非 1× 倍率、地面倍率异常、断线、关键字段缺失、采样间隔过长、模拟时间跳变、油量异常增加、换机和飞行计时重置会写入质量标记，并从累计结果中排除。

## CSV

### `raw.csv`

当前 40 列，保存飞行读数、质量状态和实验条件。

`raw.csv` 使用便于分析的常用单位：

- 高度：ft
- 空速和地速：kt
- 垂直速度：ft/min
- 燃油：kg
- 发动机流量：kg/s 和 kg/h
- 温度：°C

米制重复列、发动机原始数组、机型 Base64、DataRef 绑定 JSON 等调试内容只保留在 JSONL 中。

### `metrics.csv`

当前 27 列，保存：

- 累计有效时间。
- 地速积分距离和经纬度距离。
- 地面航迹角。
- 油箱差值耗油和流量积分耗油。
- 平均流量和两种耗油之差。
- 两种 kg/NM。
- 当前区间质量状态。
- 实验标签和条件。

两份 CSV 都包含实验条件，可以直接按 `target_ias_kt`、`target_mach` 和 `run_number` 分组。

## 验证

- `npm test` 当前 9 项通过。
- 测试覆盖 WebSocket、REST 回退、失效 DataRef、发动机数组、实验条件、距离计算、CSV 输出和重启恢复。
- 页面在 1440px 和 375px 浏览器宽度下检查过，无横向溢出。
- 当前 X-Plane 未运行，ToLiss 的燃油、TAS、Mach、温度和风数据仍需实机对照。
