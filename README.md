# 我的资料空间

一个独立安装的 DeepSeek Harness 插件包：把一批资料整理成**可追溯、可持续更新**的专题知识 Wiki，并围绕资料进行研究、比较和报告撰写。

- 插件包名：`dsh-knowledge-space`
- Host 入口：`index.js`
- 浏览器入口：`client.js`（侧边栏「我的资料空间」+ 主面板页面）
- 数据目录：默认 `$DSH_HOME/knowledge-space`，可用插件配置 `dataDir` 覆盖；原始文件不被修改。

## 功能

1. **资料空间管理**：新建、重命名、删除；卡片展示文件数、Wiki 页面数、会话数、加工状态和最近使用时间。
2. **资料管理**：批量上传 PDF / DOCX / XLSX / PPTX / TXT / Markdown；自动解析并保留出处（页码、段落、工作表行、幻灯片）；支持预览、重新解析、下载、删除、增量上传。
3. **知识 Wiki**：四阶段流水线
   - 提取（Extractor）：分批调用模型抽取事实、概念、实体、关系、事件与待核实问题，逐条保留来源；
   - 消歧（Resolver）：合并重复实体与事实、统一名称、识别跨资料关联与冲突；
   - 核验（Analyzer）：回到原文段落逐条核验，未核验内容不会被当作已确认事实；
   - 组织（Organizer）：按资料轮转分批组织，生成知识页面、带出处的引用和确定性的知识索引（页面导航、按资料的覆盖度、冲突、待核实问题）；保留历史版本。
4. **AI 研究**：每个资料空间多个独立研究会话；先按问题里的实体命中锚点，再检索知识 Wiki、实体关联与原始片段后回答，关键结论附出处，资料不足时明确说明。复合问题会先拆成 2–4 个子问题分别检索；回答末尾的「仍未确认」会自动回写成该资料空间的待核实问题，供下一轮继续。**回答流式返回并按 Markdown 实时渲染**，可随时「停止」（Esc 也可），已生成的部分会保留为「已停止」；生成中途出错时，已生成的部分会保留为「已中断」并给出原因。**正文里的（文件名 · 位置）可以直接点击**，跳到原文对应段落并高亮；末尾的引用 chips 同样可点，多处引用会一并标出。回答可一键复制；滚上去看旧内容时不会被强行拉回底部，而是显示「回到底部」。研究会话列表支持**按标题搜索**，并可直接**重命名、删除**。研究界面支持**专注模式**：隐藏页头与标签栏、输入框固定在底部、消息区独立滚动，可用 Esc 退出；对话区提供字号调节（13–20px）并记住偏好。**离开面板去工作区再回来，会回到同一个空间、同一个标签页、同一个会话，未发送的草稿、滚动位置和仍在生成的回答都保留。**
5. **成果管理**：把研究回答保存为成果，支持查看、编辑、导出 Markdown。
6. **实体链接与索引**：消歧后把实体名称解析为稳定的实体 id，事实、关系、待核实问题都挂到实体上，并生成 `entityIndex`（实体 → 事实 / 关系 / 问题 / 来源文件）。研究时先按问题里的实体名命中锚点，再沿实体索引取回知识；老空间在首次读取时自动补建，无需重跑加工。
7. **加工进度**：面板显示「已核验 / 总数 · 待核验 · 预计还需 N 轮」，并支持「连续加工到核验完」——每轮跑完自动继续，一轮没有新进展或没有待核验事实时自动停止。
8. **全局搜索**：在资料空间列表顶部一个输入框里搜全部空间——文件名、正文段落和 Wiki 页面一起检索，按相关度排序；文件命中点开就跳到原文那一段，Wiki 命中直接打开对应页面。索引按空间增量维护（复用检索缓存的时间戳），不额外占磁盘；尚未解析的文件会单独提示，不会悄悄消失。
9. **外观跟随系统**：按钮、输入框、悬停 / 选中态、代码块、引用和弹窗全部使用 DSH 主题 token，浅色 / 深色模式自动切换，不写死颜色。
10. **Agent 工具**：`knowledge_space_list`、`knowledge_space_query`、`knowledge_space_read_page`、`knowledge_space_entity`（实体档案：关联事实、关系链路、待核实问题），让普通 Chat 会话也能检索资料空间、读取知识页面并按实体深入追问。

## 安装

本插件是一个独立的 DSH bundle，拿到仓库放到本地任意目录即可：

```bash
git clone https://github.com/Peanut-Rice/dsh-knowledge-space.git
```

然后在 DSH 的 **插件 → 添加插件** 中选择该目录，或让 Agent 调用 `plugin_manager` 的 `install_bundle`，目标为该目录的绝对路径，例如：

```text
D:\DSH\plugins\dsh-knowledge-space
```

安装后侧边栏出现「我的资料空间」入口。本插件不修改 DSH 核心代码，可独立启停。

## 配置

`cordis.patch.yml` 中的行可以增加配置（均可省略）：

```yaml
- insert:
    - id: knowledge-space
      name: 'dsh-knowledge-space'
      config:
        dataDir: 'D:\dsh-data\knowledge-space'  # 数据目录
        provider: deepseek-account              # 模型路由（默认跟随 DSH 默认模型）
        model: deepseek-flash
        maxFileBytes: 52428800                  # 单文件上限，默认 50 MB
        chunkChars: 6000                        # 提取时每个片段的字符预算
        concurrency: 2                          # 单文件内并发模型调用数
        maxChunksPerRun: 120                    # 单次加工最多片段数
        maxAnalyzeFacts: 60                     # 单次核验最多事实数（按资料轮转取数）
        organizeFactLimit: 200                  # 单个组织批次最多多少条已核验事实
        organizeCharBudget: 24000               # 单个组织批次的字符预算
        maxOrganizeBatches: 3                   # 单次加工最多组织几批
        maxWikiPages: 16                        # 单次加工最多写多少个页面
        autoProcess: true                       # 上传后自动开始增量加工
        pdftotextPath: ''                       # 可选：pdftotext 可执行文件路径
```

模型默认使用 DSH 的默认模型（`agentDefaultModel`）。若当前没有可用模型，上传与解析仍可用，但知识加工与研究回答会提示配置模型。

几条上限决定 Wiki 的实际覆盖面。核验与组织都按资料轮转取数：先一份资料取一条，再轮回取，避免「大文件永远先被处理、小文件永远轮不到」。`maxAnalyzeFacts` 控制单轮核验多少条事实，超出部分累积到下一轮（任务日志会提示剩余条数）；`organizeFactLimit` / `organizeCharBudget` / `maxOrganizeBatches` 控制一次加工能组织多少条事实、分几批；`maxWikiPages` 限制单次写出的页面数。没进页面的部分不会静默消失：索引页的「覆盖度」会按资料列出已核验、进入页面、覆盖率，并标出「尚未进入任何页面的资料」。

## 数据布局

```text
<dataDir>/
  spaces.json                    # 资料空间索引
  spaces/<spaceId>/
    meta.json                    # 名称、简介、时间
    files.json                   # 文件列表与解析状态
    originals/<fileId>.<ext>     # 原始文件（只读保存）
    parsed/<fileId>.json         # 解析出的出处定位（页码/段落/行/幻灯片）
    knowledge.json               # 事实、实体、关系、事件、问题、冲突、批次、entityIndex
    tasks.json                   # 后台加工任务与日志
    wiki/index.md                # 知识索引
    wiki/pages/<slug>.md         # 知识页面
    wiki/versions/<时间>/        # 历史版本
    sessions.json + sessions/    # 研究会话（与 DSH 会话独立）
    results.json + results/      # 研究成果
```

## 工作流说明

- 上传后先解析，解析完成即可被研究检索到；知识加工在后台任务中进行，UI 轮询任务进度。
- 增量上传只处理未加工的文件；已有 Wiki 会合并新知识并保留版本。
- 插件重启时，上次中断的任务会被标记为「已中断」，可点「继续加工」恢复（已提取的内容会保留）。
- 「全量重建」清空提取结果并重新加工全部资料。

## HTTP API（Host 内部）

前缀 `/knowledge-space/api`，同源访问：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/state` | 资料空间列表、模型状态 |
| GET | `/search?q=` | 跨空间检索文件段落与 Wiki 页面（返回出处标签与摘要） |
| POST | `/spaces` | 新建空间 |
| GET/PATCH/DELETE | `/spaces/:id` | 详情 / 编辑 / 删除 |
| POST | `/spaces/:id/files` | 上传文件（原始字节 + `x-file-name`） |
| GET | `/spaces/:id/files/:fid` | 下载原始文件 |
| GET | `/spaces/:id/files/:fid/preview` | 出处预览（分页） |
| POST | `/spaces/:id/files/:fid/reparse` | 重新解析 |
| DELETE | `/spaces/:id/files/:fid` | 删除文件 |
| POST | `/spaces/:id/process` | 开始加工 `{mode: 'incremental'\|'full'}` |
| POST | `/spaces/:id/cancel` | 取消加工 |
| GET | `/spaces/:id/task` | 最新任务 |
| GET/PUT | `/spaces/:id/wiki/pages/:slug` | 读取 / 保存知识页面 |
| POST | `/spaces/:id/sessions` | 新建研究会话 |
| GET/PATCH/DELETE | `/spaces/:id/sessions/:sid` | 会话 |
| POST | `/spaces/:id/sessions/:sid/messages` | 提问并返回回答 |
| POST | `/spaces/:id/sessions/:sid/messages/stream` | 提问并以 SSE 流式返回 `stage` / `delta` / `done` / `aborted` / `error` |
| POST | `/spaces/:id/sessions/:sid/stop` | 停止正在生成的回答（已生成部分会保存） |
| POST/GET | `/spaces/:id/results` | 新建 / 列出成果 |
| GET/PATCH/DELETE | `/spaces/:id/results/:rid` | 成果 |
| GET | `/spaces/:id/results/:rid/export` | 导出 Markdown |

## 安全

- Markdown 外链只允许 `http(s)`、`mailto` 和页内 `#` 锚点；`javascript:`、`data:` 等协议与未处理的相对链接按纯文本渲染。
- 内联引用只匹配本空间已解析的文件；文件名不唯一时显示提示、不跳转；找不到时保持纯文本，不做猜测。
- 检索结果按文件、知识和 Wiki 的修改时间缓存，数据变化后自动失效。

## 测试

```bash
node --test test/*.test.mjs
```

测试覆盖 ZIP/OOXML 解析、TXT/Markdown 解析、PDF 内置提取、资料空间存储与 Wiki 版本、实体链接与实体索引、流式回答与停止、内联引用解析与原文定位、链接协议白名单、检索缓存、跨空间搜索（排序、同名文件、未解析提示、索引自动失效）。真实文件冒烟、运行中端到端验证与手工验收清单见 [docs/TESTING.md](docs/TESTING.md)。

## 已知限制

- 扫描版 PDF 没有 OCR，需先转成可选中文本；复杂字体的 PDF 回退提取可能不完整（优先使用 `pdftotext`）。
- 文件预览展示解析出的出处文本；原始文件可下载查看，未内置 PDF/Office 渲染器。
- 旧格式 `.doc` / `.xls` / `.ppt` 不支持，请另存为新格式。
- 知识加工为单空间串行任务，适合个人研究规模的资料集；超大语料需要分批多次加工。
- 单次加工有片段与核验数量上限，超出部分会保留待下次处理；「全量重建」会重新处理全部资料。
- 研究会话与成果保存在插件数据目录，不进入 DSH 会话日志。

## 卸载

在 DSH 插件页停用或移除本 bundle。数据目录不会被自动删除；如需彻底清理，手动删除 `<dataDir>`。

## 许可证

[MIT](LICENSE) © Peanut-Rice

仓库：[github.com/Peanut-Rice/dsh-knowledge-space](https://github.com/Peanut-Rice/dsh-knowledge-space)
