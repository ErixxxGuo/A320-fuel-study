# Stage A 飞前预测器

双击打开 [predictor.html](predictor.html) 即可离线使用（单配置可视化界面，默认本机 ToLiss A320neo V1.3.2，支持 LEAP-1A26 / PW1127G-JM，右下角点击 `Calculate` 计算并可导出预测 JSON）。

## 目录结构

- [predictor.html](predictor.html)：可视化飞前预测单页工具（离线自包含，与 `src/engine.mjs` 物理核心完全同步）。
- [src/engine.mjs](src/engine.mjs)：Stage A 物理计算引擎（双层 ISA、ESF 加速爬升、OpenAP `A20N` 极曲线与 Korn–Gur 波阻、Bartel & Young 推力、BADA 3.x 燃油流量、变质量巡航）。
- [test/engine.test.mjs](test/engine.test.mjs)：单元测试，运行 `node --test test/engine.test.mjs` 核查物理连续性、收敛性与 HTML 同步一致性。
- [建模公式与文献研究.md](建模公式与文献研究.md)：离线物理公式手册与文献出处。
- [examples/爬升预测.mjs](examples/爬升预测.mjs)：早期 200 NM 固定输入教学算例。
