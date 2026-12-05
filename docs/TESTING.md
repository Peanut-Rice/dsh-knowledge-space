# 测试说明与验证记录

## 自动化测试

```bash
cd D:\DSH\MySpace\dsh-knowledge-space
node --test test/*.test.mjs
```

覆盖范围：

- `test/parse.test.mjs`
  - TXT / Markdown 段落出处
  - DOCX 段落、实体解码、制表符
  - XLSX 共享字符串、数值单元格、工作表行出处
  - PPTX 幻灯片顺序与文本
  - 内置 PDF 文本操作符提取
  - 不支持格式的明确报错
- `test/store.test.mjs`
  - 资料空间 CRUD
  - 文件保存、解析记录、状态更新
  - 知识、任务、会话、成果持久化
  - Wiki 页面写入、历史版本、手工更新
  - 异常任务与半解析文件的恢复

## 真实文件冒烟测试

使用 Python 的 `python-docx`、`openpyxl`、`python-pptx` 生成真实 OOXML 文件，并用 `pdftotext`（xpdf 4.06）验证 PDF：

| 文件 | 解析器 | 结果 |
| --- | --- | --- |
| sample.docx | docx | 7 个段落出处，表格文本可读 |
| sample.xlsx | xlsx | 3 行出处，A/B/C 单元格与数值正确 |
| sample.pptx | pptx | 2 张幻灯片，标题与正文正确 |
| sample.pdf | pdf | 2 页出处，页内文本正确 |

## 运行中端到端验证（2026-12-01，desktop profile）

在 DSH Web（`http://127.0.0.1:7476`）中安装 `dsh-knowledge-space@1.0.0` 后：

1. `GET /knowledge-space/api/state` 返回 200，模型为 `deepseek-account / deepseek-flash`。
2. 创建「并购尽调示例」，上传 docx / xlsx / pptx / pdf / txt 共 6 个文件；全部解析为 `parsed`。
3. 知识加工任务完成：6 个片段，23–28 条事实（消歧后 23 条），22 条通过原文核验，生成 6 个 Wiki 页面；事实出处精确到「段落 2」「工作表第 2 行」「第 1 张幻灯片」「第 1 页」。
4. 研究会话提问返回带（文件名 · 位置）引用的回答；资料不足与口径问题被明确标注。
5. 成果保存、编辑、Markdown 导出成功；删除空间后数据目录与列表同步清理。
6. Agent 工具 `knowledge_space_list`、`knowledge_space_query`、`knowledge_space_read_page`、`knowledge_space_entity` 在 Chat 会话中可调用并返回带出处内容。
7. Client 槽位验证：`sidebar.panellist` 注册 `knowledge-space`（order 20，active），`main` 注册 `knowledge-space`（active）。

## 未验证项

- 没有浏览器自动化控制，因此未做截图级视觉验证；页面渲染、滚动、深浅色主题与弹窗交互需在 GUI 中人工确认。
- 扫描版 PDF 的 OCR、旧格式 `.doc/.xls/.ppt`、超大语料的分批多次加工不在本次自动化覆盖范围。

## 手工验收清单

- [ ] 侧边栏出现「我的资料空间」，点击打开页面。
- [ ] 新建空间后列表出现卡片，可重命名、删除。
- [ ] 批量上传 6 类文件，资料页显示解析状态与出处预览。
- [ ] 加工进度可见，完成后 Wiki 索引与页面可浏览、可编辑。
- [ ] 研究页新建会话并提问，回答带出处；历史会话可继续。
- [ ] 最大化窗口后研究页对话区随高度铺满，不再固定为 620px；字号 A−/A+ 可调，刷新后保持。
- [ ] 回答「保存为成果」，成果可编辑与导出 Markdown。
- [ ] 增量上传后旧 Wiki 更新并保留版本；删除资料空间后数据被清理。
- [ ] 深色/浅色主题下按钮、文字、弹窗对比度正常，长页面可滚动。
