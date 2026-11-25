from pathlib import Path
from datetime import datetime
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent / '.tools/excel'))
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.worksheet.table import Table, TableStyleInfo
from openpyxl.utils import get_column_letter

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'logs'
wb = Workbook()
ws = wb.active
ws.title = '过程日志'
ws.append(['日期（约记）', '阶段', '工作与来源', '结果与下一步'])
entries = [
(2, '下载 X-Plane',
 'work：下载并安装 X-Plane 12，准备飞行模拟环境。\nsource：X-Plane 12；本地目录 E:\\X-Plane 12。',
 '结果：模拟环境已准备。\n下一步：研究如何读取飞行和燃油数据。'),
(6, '调研接口调用方式',
 'work：调研 REST、WebSocket 和 DataRefs，选择本地网页配合只读数据接口的方案。\nsource：X-Plane Web API 官方文档；DataRefs 字段说明。',
 '结果：确定用 WebSocket 接收实时数据，REST 查找字段并作回退。\n下一步：明确界面与实验记录功能。'),
(10, '明确界面设计',
 'work：确定高度、速度、剩余燃油、燃油流量等显示项，以及趋势图、实验标签、开始/停止记录和 CSV 导出。\nsource：项目需求文档；A320 燃油研究指标。',
 '结果：明确简洁的网页仪表布局及操作流程。\n下一步：整理需求并编写 AI prompt。'),
(14, '编写 AI prompt',
 'work：把项目目标、界面功能、数据计算和只读限制整理成 AI 开发要求。\nsource：需求接力文档；AI Prompt 表。',
 '结果：形成最小原型的构建指令。\n下一步：由 AI 辅助构建，核查关键功能。'),
(18, '初版构建完成',
 'work：完成本地服务、网页面板、数据采样、油耗与距离计算，以及原始和指标 CSV 导出。\nsource：software/server.mjs；software/xplane.mjs；software/experiment.mjs；software/web/；software/README_zh.md。',
 '结果：最小可用原型已完成。\n下一步：优化接口、计算和界面细节。'),
(21, '关键点优化',
 'work：优化重连、失效 DataRef ID、发动机流量空值、采样间隔记录和网页布局。\nsource：优化 prompt；software/test/prototype.test.mjs；浏览器检查。',
 '结果：5 项自动测试通过，桌面与窄屏界面检查通过。\n下一步：加载 ToLiss A320，做 5–10 分钟数据对照与记录测试。'),
]
for day, stage, work, result in entries:
    ws.append([datetime(2026, 11, day), stage, work, result])
    ws.cell(ws.max_row, 1).number_format='yyyy-mm-dd'

ps = wb.create_sheet('AI Prompt')
ps.append(['编号', '用途', 'Prompt 原文', 'source'])
prompts = [
('P01', '初版构建', '阅读本地的项目要求及记忆，根据我的md要求，打造一个最小可用原型，我的本地xplane在E:\\X-Plane 12，不要更改xplane文件夹下的内容，只能读取', '本次对话；附带项目需求文档。'),
('P02', '优化打磨', '优化打磨，进行细节问题的优化，看看接口是否都按照规范使用了，保证基本的数据、计算合理且能正常调用，html美观合理简洁。不要过于深入地完全逐行扫描你的代码，只对关键点核查', '本次对话。'),
]
for row in prompts: ps.append(row)

for sheet, widths in [(ws,[17,23,77,66]),(ps,[10,19,108,37])]:
    sheet.freeze_panes='C2'
    sheet.sheet_view.showGridLines=False
    sheet.sheet_view.zoomScale=85
    for i,width in enumerate(widths,1): sheet.column_dimensions[get_column_letter(i)].width=width
    for cell in sheet[1]:
        cell.font=Font(name='Microsoft YaHei',size=11,bold=True,color='FFFFFF')
        cell.fill=PatternFill('solid',fgColor='17354B')
        cell.alignment=Alignment(wrap_text=True,vertical='center')
    sheet.row_dimensions[1].height=30
    for row in sheet.iter_rows(min_row=2):
        for cell in row:
            cell.font=Font(name='Microsoft YaHei',size=11,color='243B4A')
            cell.alignment=Alignment(wrap_text=True,vertical='top')
        sheet.row_dimensions[row[0].row].height=105 if sheet==ws else 100
    table=Table(displayName='ProgressLog' if sheet==ws else 'Prompts',ref=sheet.dimensions)
    table.tableStyleInfo=TableStyleInfo(name='TableStyleMedium2',showRowStripes=True)
    sheet.add_table(table)
    sheet.sheet_properties.pageSetUpPr.fitToPage=True
    sheet.page_setup.orientation='landscape'
    sheet.page_setup.paperSize=sheet.PAPERSIZE_A3
    sheet.page_setup.fitToWidth=1
    sheet.page_setup.fitToHeight=1
    sheet.print_title_rows='1:1'

path=OUT/'EPQ_Process_Log.xlsx'
wb.save(path)
md=['# AI Prompt', '']
for pid,stage,text,source in prompts:
    md += [f'## {pid} · {stage}', '', text, '', f'source：{source}', '']
(OUT/'AI_Prompts_2026-11-21.md').write_text('\n'.join(md),encoding='utf-8')
check=load_workbook(path)
assert check.sheetnames==['过程日志','AI Prompt']
assert check['过程日志'].max_row==7
assert [check['过程日志'].cell(r,1).value.day for r in range(2,8)]==[2,6,10,14,18,21]
assert all('work：' in check['过程日志'].cell(r,3).value and 'source：' in check['过程日志'].cell(r,3).value for r in range(2,8))
assert check['AI Prompt'].max_row==3
print(f'Saved and verified: {path}; 2 sheets, 6 entries, 2 development prompts.')
