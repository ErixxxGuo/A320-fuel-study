# A320 Fuel Study

这个面板用来记录 X-Plane 中的模拟飞行，比较 A320 固定巡航与阶梯爬升的燃油消耗。Node.js 服务只连接本机 X-Plane Web API，读取 DataRef。在浏览器里可以看仪表和趋势、开始或停止记录，并下载两份 CSV。

## 运行

1. 自行启动 X-Plane 12 并载入 ToLiss A320。面板默认访问 `127.0.0.1:8086`。若一直等待连接，先确认航班载入，再检查 X-Plane 的网络页面是否允许本地 Web API 访问。
2. 在 `D:\EPQ\software` 双击 `start_windows.bat`，或在 PowerShell 运行 `node .\server.mjs`。本机用 Node.js 24 验证，无需安装 npm 依赖。
3. 打开 `http://127.0.0.1:8787`。可先点「预览演示」试用界面。返回实时后，检查连接状态和「DataRef 诊断」。面板可用 `$env:EPQ_PORT` 改端口，模拟器端口可用 `$env:XPLANE_PORT` 指定，修改后重启面板。
4. 输入 `Fixed FL300` 或 `Step Climb` 等标签，点击 **开始记录**，完成后点击 **停止记录**，下载原始 CSV 和指标 CSV。浏览器可以关闭或刷新，采样由后台服务继续。软件目录内 `recordings/` 保留每次记录的 JSONL。重启后面板可下载最近一条记录；建议每次停录后立即下载两份 CSV。更早的记录也可将文件名（去掉 `.jsonl`）作为 `<ID>`，访问 `/api/recordings/<ID>/raw.csv` 或 `/api/recordings/<ID>/metrics.csv`。

## 记录和计算

- 约每秒采样一次，UTC 时间戳标明采样时刻。WebSocket 首选，出现连接问题或更新长时间停止时用 REST 读取，随后在后台尝试恢复订阅。DataRef ID 按名称发现。REST 并行读取各字段，时间戳是整组采样的完成时间。
- **燃油消耗（kg）**为每个有效区间的开始油量减去结束油量，再相加。若全程连续有效，这等于首末油量之差。**交叉检查（kg）**取区间两端每秒燃油流量的平均值，乘模拟秒数后相加。发动机总流量使用发动机数量对应的数组前 N 项，乘 3,600 得 kg/h。平均流量用累计积分消耗除以有效模拟时长，再乘 3,600。
- **距离（NM）**取区间两端地速的平均值（kt），乘模拟秒数，再除以 3,600 后累加。1 NM = 1,852 m。**kg/NM**用油箱差值消耗（kg）除以相同有效区间的累计距离（NM）。距离为零、净消耗为负、检测到换机或飞行计时重置时，该值留空。
- 有效区间要求相邻两条样本都有计时、状态、燃油、流量与地速。暂停、回放、加速、采样来源变化、断线、超过 3 秒的墙钟间隔及计时异常会排除相邻区间。单区间油量增加超过 0.1 kg 也会排除。实际模拟倍率大于 1.1 或地面倍率偏离 1 超过 0.001 时排除。模拟时间增量须大于零，且不超过 `墙钟间隔 × 1.5 + 0.25 s`。这些阈值用于原型的数据质量筛查。
- 面板会显示有效时长和排除区间数。存在排除区间时，累计结果只反映观测到的有效部分。采样之间发生的短暂变化可能无法完整捕获，做正式实验时保持 1×、避免暂停、回放和重置。若中途断线或调整飞行条件，建议重新录制这一组。

## CSV 数据字典

`raw.csv` 保留原始读数与基础单位换算，`metrics.csv` 保存按同一个 `timestamp` 关联的计算结果。两份文件均为 UTF‑8，可用 Excel 或 Python 读取。空单元格表示未取得有效读数或无法计算。

| 字段 | 含义 |
|---|---|
| `timestamp`、`sim_time` | UTC 时间（ISO 8601）；模拟器飞行计时器的原始值（s） |
| `latitude`、`longitude` | 纬度、经度（度） |
| `altitude_m`、`altitude_ft` | MSL 海拔（m / ft，1 ft = 0.3048 m） |
| `ias_kt`、`groundspeed_m_s`、`groundspeed_kt`、`vertical_speed_fpm` | 指示空速（kt）、地速（m/s / kt）、垂直速度（ft/min，正值上升） |
| `fuel_remaining_kg`、`total_weight_kg` | 剩余燃油、飞机总重（kg） |
| `engine_fuel_flow_kg_s`、`engine_1_fuel_flow_kg_s`、`engine_2_fuel_flow_kg_s` | 接口数组（JSON）及 1、2 号发动机值（kg/s）；以 `engine_count` 识别有效发动机槽位 |
| `total_fuel_flow_kg_h` | 有效发动机流量的合计（kg/h） |
| `paused`、`replay`、`sim_speed`、`sim_speed_actual`、`ground_speed_multiplier` | 暂停及回放状态（0/1），设定模拟倍率、实际模拟倍率、地面移动倍率 |
| `recording_label`、`aircraft_path`、`aircraft_path_base64` | 实验标签、解码后的 ACF 路径、接口的 Base64 原值 |
| `api_version`、`xplane_version`、`transport`、`bindings_json` | API 与模拟器版本、采样传输方式、此次采样的 DataRef ID / 类型绑定（JSON，字段名与 `xplane.mjs` 的 `refs` 对应） |
| `quality_flags` | 以 `\|` 分隔。`first_sample` 为首点；`disconnected` 为未连接；`missing_data` 为关键字段缺失；`previous_invalid` 为前一采样无效；`paused`、`time_rate`、`replay` 为模拟状态；`source_changed`、`state_changed` 为来源或状态变化；`aircraft_changed`、`flight_reset` 为换机或计时重置；`sample_gap`、`sim_clock` 为墙钟或模拟计时异常；`fuel_increase` 为油量增加 |
| `included`、`excluded`、`invalid_run`、`interval_wall_seconds`、`interval_sim_seconds`、`valid_sim_seconds` | 有效及排除的区间数、是否检测到换机或飞行重置、相邻采样的实际间隔（s）、该有效区间的模拟秒数、有效模拟秒数累计 |
| `distance_nm`、`fuel_used_kg`、`fuel_integrated_kg`、`mean_flow_kg_h`、`fuel_difference_kg`、`kg_nm` | 累计距离、油箱差值消耗、流量积分消耗、区间加权平均流量、两种消耗之差、单位距离消耗 |

## 验证状态

- 本机 `Log.txt` 显示 X-Plane `12.4.4-r2` 曾加载 `Aircraft/ToLissA320_V1p3p2/a320.acf`。发动机选项仍待确认。`xplane.mjs` 的 `refs` 记录本机 `Resources/plugins/DataRefs.txt` 中的名称、类型与单位；界面显示实际绑定、读数及状态。
- 接入协议依据 Laminar Research 的 X-Plane Web API 官方文档（`https://developer.x-plane.com/article/x-plane-web-api/`）。可用 `node --test` 重跑模拟接口测试。当前模拟器未运行，ToLiss 的读数和实飞连续记录仍待验证。
- 做正式记录前，用同一架飞机做 5–10 分钟的质量测试。把面板总油量、左右发动机流量与机载显示对照，并检查 CSV 计时、暂停标记、距离和两种油耗估计。研究结论适用于本次模拟实验及设定条件。
