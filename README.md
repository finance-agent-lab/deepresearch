# Vane 🔍

[![GitHub Repo stars](https://img.shields.io/github/stars/ItzCrazyKns/Vane?style=social)](https://github.com/ItzCrazyKns/Vane/stargazers)
[![GitHub forks](https://img.shields.io/github/forks/ItzCrazyKns/Vane?style=social)](https://github.com/ItzCrazyKns/Vane/network/members)
[![GitHub watchers](https://img.shields.io/github/watchers/ItzCrazyKns/Vane?style=social)](https://github.com/ItzCrazyKns/Vane/watchers)
[![Docker Pulls](https://img.shields.io/docker/pulls/itzcrazykns1337/vane?color=blue)](https://hub.docker.com/r/itzcrazykns1337/vane)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/ItzCrazyKns/Vane/blob/master/LICENSE)
[![GitHub last commit](https://img.shields.io/github/last-commit/ItzCrazyKns/Vane?color=green)](https://github.com/ItzCrazyKns/Vane/commits/master)
[![Discord](https://dcbadge.limes.pink/api/server/26aArMy8tT?style=flat)](https://discord.gg/26aArMy8tT)

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/template/qnHm0V)


Vane combines web search with AI models to generate answers and charts with cited sources. When using a cloud provider, your questions and relevant search results are sent to that provider.

![preview](.assets/vane-screenshot.png)

Want to know more about its architecture and how it works? You can read it [here](https://github.com/ItzCrazyKns/Vane/tree/master/docs/architecture/README.md).

## ✨ Features

🤖 **Official OpenAI models** handle planning, evidence review, generation and opt-in image reading. Local SQLite stores original upload text and page locations without embedding requests.

⚡ **Search modes** include Speed, Balanced, Quality and an explicit Deep Research mode that plans sections, revisits gaps and checks the completed report.

🧭 **Pick your sources** - Search the web, discussions, or academic papers. More sources and integrations are in progress.

🧩 **Widgets** - Helpful UI cards that show up when relevant, like weather, calculations, stock prices, and other quick lookups.

🔍 **Web search powered by SearxNG** - Access multiple search engines while keeping your identity private. Support for Tavily and Exa coming soon for even better results.

📷 **Image and video search** - Find visual content alongside text results. Search isn't limited to just articles anymore.

📄 **File uploads** - Upload documents and ask questions about them. PDFs, text files, images - Vane understands them all.

🌐 **Search specific domains** - Limit your search to specific websites when you know where to look. Perfect for technical documentation or research papers.

💡 **Smart suggestions** - Get intelligent search suggestions as you type, helping you formulate better queries.

📚 **Discover** - Browse interesting articles and trending content throughout the day. Stay informed without even searching.

🕒 **Search history** - Every search is saved locally so you can revisit your discoveries anytime. Your research is never lost.

✨ **More coming soon** - We're actively developing new features based on community feedback. Join our Discord to help shape Vane's future!

## Sponsors

Vane's development is powered by the generous support of our sponsors. Their contributions help keep this project free, open-source, and accessible to everyone.

We'd like to thank the following partners for their generous support:

<table>
  <tr>
    <td width="100" align="center">
      <a href="https://dashboard.exa.ai" target="_blank">
        <img src=".assets/sponsers/exa.png" alt="Exa" width="80" height="80" style="border-radius: .75rem;" />
      </a>
    </td>
    <td>
      <a href="https://dashboard.exa.ai">Exa</a> • The Perfect Web Search API for LLMs - web search, crawling, deep research, and answer APIs
    </td>
  </tr>
</table>

## 工作区结构

项目使用 pnpm workspaces，共用根目录的依赖锁文件。日常命令在仓库根目录运行。

| 目录 | 职责 |
| --- | --- |
| [apps/web](apps/web) | Next.js、API、检索与写作、上传和导出，使用 `@vane/pdf` 处理下载与上传的 PDF |
| [packages/pdf](packages/pdf) | 独立的 Node.js 解析包，包含原生文本、财务表格列对齐、跨页表头、图表检测、视觉回调与本地 OCR |
| [scripts](scripts) | 本地搜索安装、开发启动与真实报告记录工具 |
| `data/` | 原有配置、SQLite、上传索引与测试记录，默认仍在根目录，已排除版本控制 |

`pnpm --filter @vane/pdf test:offline` 单独检查解析包。`pnpm --filter @vane/web typecheck` 检查应用。新增工作区放在 `apps/*` 或 `packages/*`，内部依赖使用 `workspace:*`。

## 使用 pnpm 本地开发

本项目使用 Node.js 24 和 pnpm 11 开发。macOS 和 Linux 可通过 Git 和 uv 安装独立的 SearXNG 实例。没有 uv 时，可使用支持 venv 的 Python 3.12 或 3.13。

```sh
pnpm i
pnpm setup:search
pnpm setup:browser
pnpm dev
```

首次安装后只需运行 `pnpm dev`。它会在 [本机 3000 端口](http://127.0.0.1:3000) 启动 Vane，并在 4000 端口启动或复用 SearXNG。按 Ctrl+C 退出时只会停止本次启动的进程。本机搜索环境位于 `~/.local/share/vane`，可用 `VANE_SEARCH_HOME` 指定其他目录。已有外部实例时可跳过 `pnpm setup:search`，在 `.env.local` 设置 `SEARXNG_API_URL`，实例需启用 JSON 搜索。

首次打开页面可点「搜索」测试真实网页检索和来源分布图。该测试不调用模型。金融图表库使用示例数据。

### OpenAI 配置与检索

- 根目录的 [`.env`](.env) 随 Git 提交，保存官方接口、模型和等待上限。请把 `OPENAI_API_KEY` 写进本机的 `.env.local`，或通过运行环境注入，重启后生效。进程环境优先于 `.env.local`，后者优先于 `.env`。可选覆盖项见[示例配置](.env.example)。聊天默认使用 `gpt-6.2-sol`。对项目已识别的推理型号，规划、工具、写作和复核均显式请求高思考（`high`），包括重试。高思考可能增加等待时间和用量。其他型号不附加推理参数。模型须对当前账号开放，并支持工具调用、流式输出和严格 JSON。可在首页验证聊天连接，界面保存的密钥会写入本机 `data/config.json`，请限制访问。
- 仅连接 `https://api.openai.com/v1`。连接和模型只接受当前配置字段。用 `OPENAI_CHAT_MODEL` 指定聊天模型。建库在本地完成，纯文本上传不调用模型。提问、相关历史和所选来源原文会发送给 OpenAI。公开搜索使用独立的 SearXNG，用户在问题中写入的敏感信息无法保证被自动剔除。
- 附件原始字节、页文、物理页和识别方式统一写入本地 `data/uploads/attachments.sqlite`。同一份文件的相同解析只存一份。不同页、不同版本和不同视觉转录分别保留。网页搜索按 BM25、引擎顺位和来源多样性排列候选。摘要只用来发现线索，正文和附件共用原文阅读流程。
- 查询失败、证据不足、模型拒答或断流均不会触发换模。结构或引文出错时允许同一模型进行一次针对性纠正。检索可继续查找其他原文。校验仍不通过时终止并保留错误，失败稿无法导出。

### 调研与报告

输入「中国半导体」「城市热岛」这样的短主题即可。首页、追问和重新生成都使用深度研究。即使上一条历史消息用的是快速模式，新提问也会重新研究。明确提出篇幅、截止日、目录或不要图表时，写作器沿用这些约束。

普通问答和深度研究共用一次结构化请求解读。模型根据用户原话判断任务、来源权限、指定链接、篇幅和是否允许计算。程序检查权限冲突、链接原文、日期和长度范围。无效结果允许同一模型纠正一次，仍无效则停止。请求解读和逐句审稿会增加调用量与等待时间。

公开调研先在时间线列出研究问题、范围和分章问题。规划器为每个问题设计比较基准、另一种解释和检验它所需的材料。行业、实证、政策、方案比较、历史与原理解释各有侧重。对开放题通常拟写 6 至 8 章，不为非商业话题强加财务分析。短篇和限定材料的任务使用更紧凑的计划。

金融深度研究会区分行业、公司、业绩、估值和信用任务。模型按研究时点、可比口径和缺口提出补查。终审按章核对关键行、原文、物理页和能改变判断的证据，离线复核会重新检查定稿。详见[金融研报方法与验收记录](docs/architecture/financial-research.md)及[中国半导体独立复核版](output/pdf/中国半导体-金融研究复核版-20261216.pdf)。

每轮每个检索工具最多收到 3 条查询。深度研究使用 Quality 预算，先按计划检索，再按缺失的比较、反证和新线索最多补查 5 轮。普通短报告最多补查 3 轮。每批网页以读到 6 篇正文为目标。每轮检查原件、可比观测、反证和竞争解释。关键问题已有依据，或换方向后仍无进展、可查线索耗尽、达到轮次上限时停止。同一出处、位置和版本的相同记录只纳入一次。不同页的相同文字、原文中的重复行和不同机构的相似说法均予以保留。网站拒绝下载、表格格式不明或证据不足时，报告应交代具体限制。

深研按所选模型分配上下文，保留相关对话和用户限制。短材料整份传入，长材料按原文位置分批逐块核对。综合时能装下就保留完整原文。超出证据预算时先保留关键证据，其他窗口仍可补查。必要材料无法同时容纳时会明确报错。分批阅读、独立复核和分块写作会增加调用量。详见[深研取证、计算与分块验收](docs/architecture/deep-research-depth.md)。

可在根目录 `.env.local` 通过 `OPENAI_MODEL_CONTEXT_WINDOWS` 按模型 ID 配置容量。内置型号可以只覆盖窗口大小。未收录的型号必须同时指定上下文窗口 `windowTokens` 和最大输出 `maxOutput`，两者均为正整数 token 数，最大输出不超过窗口。日期快照的专用配置优先于基础型号。配置无效或所选型号缺少容量信息时，应用在发送模型请求前报错。以下仅演示两种配置格式，部署时请使用所选模型的实际规格。

```dotenv
OPENAI_MODEL_CONTEXT_WINDOWS='{"gpt-4o":128000,"gpt-4.1":{"windowTokens":1047576,"maxOutput":32768}}'
```

模型根据题意和原文判断要不要算、算什么，以及“壹佰万元”等写法的金额和单位。需要计算时，同一模型另起一次请求读原件核对。两次读数一致、原句可定位且计算步骤有效时，程序才用高精度十进制执行指定运算。横向比较按主体和计算步骤核验。每项获准的最终结果都要写明，并给出输入的来源与页码。写明「不要计算」可禁止推导。

仅使用附件时可关闭网页来源，写明「仅基于上传文件」。仅附件请求不触发公开搜索。混合任务中，附件正文在外部检索结束后才进入模型。使用远程模型时，获准附件的完整正文可能分一次或多次发送给该模型。每次研究最多选 8 份不同附件。服务只读取现行原文库。其他部署若只有旧附件索引，需从原件重新上传。

`/api/chat` 和 `/api/search` 缺省使用深度研究。请显式提供允许访问的 `sources`。历史消息使用 `user` 和 `assistant`，未知字段或角色会返回 HTTP 400。仅传 `optimizationMode` 不会关闭深度研究。如需普通问答，须明确传 `deepResearch: false`，此时才使用原有的速度预算。普通问答仍会识别明确要求撰写研报的任务。

要读取指定链接，请启用网页来源并在本轮问题中附上链接。普通问答最多读取 3 条，默认深度研究最多 32 条。超出上限会提示分批提交。对带签名或特殊标点的网址，建议用尖括号标出完整地址。

在正文中悬停或用 Tab 聚焦编号可预览摘录。触屏首次点击显示预览，再点一次打开网页。Markdown 和 PDF 中的网页编号也可直接打开原文。PDF 页码按文件的物理页序计算，同一来源的不同引用可分别跳页。阅读器若忽略链接中的 `#page=`，请按标注页码手动定位。上传附件只显示文件名与位置，导出的 PDF 可跳到文末对应条目。上传材料里的仿页码不能覆盖解析器记录的物理页。

模型按上下文核查正文中的数量、单位、主体和期间，程序校验引文、来源和物理页。图表中的观测值和预测基数也会重新读原件核对。两次模型复核仍可能出现相同误读，重要判断请回看原表、表头和脚注。

按收入预测市场规模时，原文或附件必须能定位到同一年份、金额和单位。数量与单价的增速按乘法合成，也可直接假设金额增速。程序计算逐年结果、复合增速和逐一变动 1 个百分点的敏感性。引用匹配只说明文本中出现相应数值，不能证明统计口径、归因或假设正确。PDF 附实际引用的来源清单。

缺少同口径的收入基数时，报告会说明缺口。只有用户要求预测、允许计算且基期通过复核时才生成情景表。

### 分组写作与全文复核

多章深研按目录分组，单章长稿再按论证任务分块，时间线显示组与块的进度。补查改变证据后，程序会重新综合并核验全文。通过终审后，聊天与流式 API 按章节、段落或整句发送，使用同一套来源编号。非流式 API 返回拼接后的完整正文。

[全流程排查与联网实测](docs/architecture/deep-research-audit.md)记录了规划、检索、压缩、写作和导出各阶段的问题。多章深度研究在选好原文后，会说明每章承接的前文和要增加的分析。运行 `pnpm trace:review ./data/traces/运行编号` 可对照计划和定稿引文。运行 `pnpm monitor:prose ./data/traces` 可查看各次的计划查询执行情况、摘录压缩、续写、改写和最后记录阶段。

每次研报写作会在 `DATA_DIR` 下新建独立的 `data/reports/<随机编号>/`。写作时按组暂存提纲与草稿，下一组读回前文，引用仍须回到原始资料。终审通过后清理分组稿与审稿临时文件，只保留一份附有编号来源的 `report.md` 和内部状态清单。失败时保留检查现场。即使关闭调试记录，工作区仍含研究材料，请按数据保留要求清理。只有 `manifest.json` 标记为 `completed` 的工作区才通过终审，异常中断的正文可能不完整。

公开深度调研会在写作前由模型判断是否需要图表，选择口径一致、可直接引用的观测值。模型另起请求，逐点核对指标、类别或期间、数值和单位。程序核对原文位置、两次读数和图表配置，剔除未通过核验的序列。纯文字任务跳过选图。

公开长报告在检索结束后，按章分开整理原文和待验证的初步结论。写作器必须回到原文，逐章解释机制、比较不同解释、给出限制和后续验证方法。审稿器要指出正文中哪一行给出了分析。只写事件、标题或数据表会触发修订。长报告按章保留原文位置、支持材料、反证及缺口。实质性章节需在正文标注依据，证据不足时须明确缺什么、因此无法得出什么结论。写完后，使用同一模型的新上下文读取整稿与原始证据，逐章按行号核对关键判断及其局限。审稿只能定位修改独立段落，改动后重查引注、数字和整稿。结构、图表、测算区不允许直接改写。无法核实的段落或表格数据行可定点修订。修订后仍须重新通过分组与整稿检查。未解决的实质性问题会阻止发布。

整组改写后，仍无法核实的数值和可定位的事实断言会触发局部修订。表头、首列和未受影响的单元格必须保留。若剩余问题都能定位到数字核验，每个写作组还有一次重新核对原文与相关推论的机会。全文审稿最多六轮，最后一次改动必须经过新一轮确认。这些步骤会增加模型调用费用。

多章长稿须用一项具体比较区分两种解释，写明不同结果会怎样改变判断。审稿按来源及 PDF 物理页列出所有引用位置，逐项定位代表性原文。程序核对物理页、逐字引文、来源编号和计算步骤。模型按原文判断年份、单位和因果关系。它不能保证每条引文都足以支持作者的推断。参见[跨主题复测和失败案例](docs/architecture/deep-research-verification.md)。

[财报、引文与因果复核记录](docs/architecture/deep-research-reliability.md)说明如何检查分部列、跨页年表、审稿抄错原文和错误归因。可对照[快递业自动稿](output/pdf/快递业-写作与审稿复测-20261220.md)和[补查原件后的研究报告](output/pdf/快递业研究-件量增长如何影响顺丰与圆通利润-20261220.pdf)。

审稿会回到终稿中定位每章的判断、理由和适用条件。多章长稿还会核对结尾如何使用前文依据。可运行 `pnpm monitor:prose ./data/traces` 离线对比历史结果。详见[正文分析与复核方法](docs/architecture/prose-quality.md)、[实测验收记录](output/中国半导体-正文深度实测-验收记录.md)和[半导体与电力改写示例](output/正文分析对照样稿.md)。

生成时可查看证据核对、图表准备、分组写作、修订、全文复核和发布进度。断线后重新连接会恢复当前进度。完成前不会展示草稿或开放下载。

新调研的计算计划和底稿见 `semanticCalculations.ts`。市场预测使用 `financialMath.ts` 计算各期结果、复合增速和单因素敏感性。离线检查从当次原文、读数和步骤复算，核对终稿和证据版本。缺少现行记录的归档不能通过验收。

### 下载报告和查看审稿意见

报告完成后，在该条回答下方选择「导出研报 PDF」阅读排版稿，或选择「导出 Markdown」下载一份可编辑的报告。浏览器在本地将通过校验的图表转为 PNG，图片和原始 ECharts 代码都保存在同一份 Markdown 内。支持内嵌图片的阅读器可离线看图，展开图下方的配置即可核对数据。图表校验或绘制失败时保留原始代码。文末按原编号列出正文和图表用到的来源，网页可点击回查，上传材料显示文件名和可用的摘录页码。

设计了分章取证方案的长报告若被审稿退回，程序会尝试按原稿行号修订。每轮最多修订五处，最多两轮。修订范围限于指定的普通正文段落，或有原始引注、明确标为待核且被审稿点名的表格单元格。人工撰写的表头、首列、其他单元格及程序生成的图表和测算始终受保护。修订后重新审查全文。若找不到依据、问题反复出现或仍有关键错误，就停止发布。

在报告下方展开「审稿意见」，可查看分组检查、修订情况和全文终审结果。审稿意见留在对话里，不另生成下载文件。重新打开历史对话即可查看，只有带有本次审稿记录和版本摘要的报告才显示导出按钮。顶部分享菜单可导出最近一篇已完成的报告，普通问答仍可导出完整对话。

[搜索 API](docs/API/SEARCH.md#reviewed-reports) 在通过终审后返回报告正文 `reportMarkdown` 和审稿元数据 `reportReview`。下载报告或查看审稿意见均无需开启运行记录，也无需再次调用模型。

### 慢网页、模型和长报告

[环境变量示例](.env.example) 列出所有等待上限，单位为毫秒。留空用默认值，设置后重启服务。无效配置会报错。

| 操作 | 默认等待 | 环境变量 |
| --- | --- | --- |
| 单页下载 | 90 秒 | `VANE_PAGE_TIMEOUT_MS` |
| 动态页面渲染 | 45 秒 | `VANE_RENDER_TIMEOUT_MS` |
| 单次 SearXNG 查询 | 60 秒 | `VANE_SEARCH_TIMEOUT_MS` |
| 单次 OpenAI 对话或工具调用 | 10 分钟 | `VANE_MODEL_TIMEOUT_MS` |
| 单张图像识别 | 3 分钟 | `VANE_VISION_TIMEOUT_MS` |
| 单份网页 PDF 解析 | 10 分钟 | `VANE_WEB_PDF_TIMEOUT_MS` |
| 单份上传 PDF 解析 | 20 分钟 | `VANE_UPLOAD_PDF_TIMEOUT_MS` |
| 验收脚本及报告脚本中的整次请求 | 2 小时 | `VANE_REPORT_TIMEOUT_MS` |

本机 SearXNG 的单引擎默认等待 12 秒，服务端允许的最大值为 30 秒。外部实例和托管网关也可能有独立时限。网页下载超时会记录并排除该页。模型遇到可识别的临时断线时，未发布的当前请求最多重发一次，同一研究共用两次重发额度，沿用原时限。重发可能产生额外费用。连接提前超时且原请求仍有剩余时间时可重试。未发布的结构化请求遇到 HTTP 524 网关超时也共用上述额度，按原参数重试，网关明确禁止重试时除外。总时限已到、取消、限流、其他 HTTP 错误和拒答均不会触发断线重试。检索服务整体失败或重试耗尽时终止。PDF 未读完的部分标记为不完整。普通交互不会在两小时后强制截断报告，生成期间的重连记录按活动刷新。延长等待不会自动增加重试。

重新生成已完成的回答时，原稿、后续对话和原有附件选择一直保留到新回答成功保存。新稿成功后才替换原稿、应用本次选择并移除后续消息。重写失败或服务重启时仍可读取原对话。运行中的任务和重连缓存由同一个服务进程维护。

直接调用 `/api/chat` 时，新消息使用新的 `messageId`。重试已有消息需同时提交 `message.replace`，其中 `target` 是原消息的 `backendId`，`tail` 是当前最后一条消息的 `backendId`。重复提交、版本过期或同一会话仍在生成时，服务返回 HTTP 409。请重新读取 `/api/chats/{id}` 后核对对话。

纯网页深度研报在写作或审稿时因模型连接中断或 HTTP 524 网关超时、尚未发布正文时，可在同一服务进程中对原消息重试。失败会话保留 30 分钟，跨 UTC 日期或题目、历史消息、资料范围、模型及指令改变时会重新调研。恢复时复用已取得的资料，逐组重新核验已写正文，并对整篇稿件重新审查。附件任务和内容核验失败的任务均从头开始。

报告按全文的硬性字数或词数范围分配篇幅，写作和终审使用相同的计数方法。包含标题、引注和插入的预测表，忽略空白和围栏代码。词数由 Intl.Segmenter 统计。近似目标只影响分组和写作提示。摘要和单章长度不充当全文上限。

### 图片与图表识别

在项目根目录的 `.env.local` 设置服务端 `OPENAI_API_KEY` 和 `OPENAI_CHAT_MODEL`，`OPENAI_BASE_URL` 留空或填 `https://api.openai.com/v1`。视觉识别默认沿用该聊天模型，也可以用 `OPENAI_VISION_MODEL` 指定支持图像输入及结构化输出的模型。仅浏览器内配置的服务商不会被自动用于传图。重启应用生效。

- 上传时每批勾选「本批启用 OpenAI 视觉识别」。PNG、JPEG、静态 WebP 会先校验格式、纠正方向、移除元数据并缩至最长边 2048 像素。PDF 优先读原文和表格，再处理扫描、损坏、混合图文和矢量图表候选页。识别会发送**整页**，包括图表之外的文字。未勾选时不发送图像。应用不启用本地 OCR 模型。
- 每批最多 8 个文件、合计 64 MiB、每张图片 12 MiB 且不超过 2400 万像素。每批最多发起 12 次视觉请求。纯视觉资料无法识别时返回错误，PDF 的可读正文仍保留。结果写入本地附件库，查询时可能将完整转录发送给所选 OpenAI 模型。
- 公开网页识别默认关闭。服务端设置 `VANE_WEB_VISION=1` 后，每次调研最多 4 次视觉请求，支持公开图片链接、PDF 和正文中有明确图表说明的同源配图（每页至多 2 张）。图像及页数筛选可能漏掉小图、动态画布、跨域配图或低分辨率标签。开启前请确认材料允许外发，并限制实例访问权限，视觉请求会计费。
- 同一批或同一次调研内，内容相同的 PNG 只调用一次。视觉转录保留物理页码、图例、单位、原始数字和无法确认的部分，单独标记待核。阅读时核对原件。未确认的数值不能作为自动计算基数或实绩图表的核验依据。更换识别方式后需重新上传才能更新转录内容。

视觉端到端复验使用合成图、扫描表和混合 PDF。在隔离的本机测试实例开启运行记录，客户端设置同一 `OPENAI_CHAT_MODEL` 和可选的 `VANE_TEST_URL`、`VANE_TEST_OUTPUT`（结果目录），执行 `pnpm test:vision --live`。命令会上传合成样本、调用真实视觉与报告模型、检查引用和 PDF 导出，产生费用。离线检查使用 `pnpm test:offline`。

### PDF 与部署

工作区在根目录读取 `.env.local`。可设置绝对路径 `DATA_DIR` 指定 `data/` 的父目录。附件仅使用当前格式的原文库。缺失或损坏的原文需要重新上传。应用不使用 PDF 子包的可选本地 OCR。

`pnpm build` 输出 `apps/web/.next/standalone`。部署时复制整个目录并执行 `node apps/web/server.js`，设置 `DATA_DIR`、`HOSTNAME`、`PORT` 及模型环境变量。目标主机需有与构建版本匹配的 Playwright Chromium。仓库内可直接执行 `pnpm start`。不要把本机密钥或数据目录复制进镜像。

### 验证

`pnpm verify` 依次执行类型检查、Lint、离线回归、生产构建和隔离服务验收。先完成 Chromium 安装。生产测试以专用子进程拦截 OpenAI 网络请求，不需要密钥。推送、PR 与手动触发的 [GitHub Actions](.github/workflows/research.yml) 使用同一命令。

`pnpm verify:live` 是**付费**验收。先构建生产包并启动 SearXNG，配置官方账号和可选的 `SEARXNG_API_URL`。脚本在独立目录启动临时应用，核对官方账号模型清单，验证真实搜索、跨文件原文核对、联网回答、三章深度研究、混合 PDF、图片追问及导出。如果 Node 无法直连 OpenAI 而浏览器已使用系统代理，可以在启动进程前配置可信的 `HTTPS_PROXY`、`NODE_USE_ENV_PROXY=1` 和 `NO_PROXY=127.0.0.1,localhost,::1`，保持官方 API 地址不变。用电量检查依据[国家能源局发布的 2024 年度统计](https://www.nea.gov.cn/20250120/4f7f249bac714e7693adecac996d742f/c.html)。结果写到 `data/evaluations/acceptance-*/acceptance.json`。检查失败返回非零退出码，记录与输入只保存在本机，CI 不运行付费验证。

`pnpm test:search` 单测已启动实例的联网检索。`pnpm test:search --with-model` 和 `pnpm test:report --live` 会调用真实环境模型，客户端和服务端须指定相同的 `OPENAI_CHAT_MODEL`。

### 保存调研运行记录

在本机服务端设定 `VANE_TRACE=1` 并重启后，上传、聊天和搜索请求会将运行编号放在响应头 `X-Vane-Trace-Id`。上传记录仅含运行信息、文件编号、识别状态和用量，不记录图片字节或文件名。记录默认关闭。启用后会保存该实例的所有有效聊天和搜索请求，建议使用独立的 `DATA_DIR`。在同一项目目录执行以下命令，客户端须与服务端使用相同的 `DATA_DIR` 和 `OPENAI_CHAT_MODEL`。

```sh
pnpm trace:report ./prompt.md
pnpm trace:review ./data/traces/运行编号
```

第一条会使用指定的环境模型发起真实 Quality 研报请求并导出 PDF。请只传入问题正文，切勿把含密钥的笔记直接传入。第二条仅复查已有文件，使用时将路径替换为首条命令打印的真实目录。通用复查会对照本次问题、实际提纲、编号证据与审稿记录。原有 AI 与电力专项可显式指定 `--profile=ai-power`。

`data/traces/<运行编号>/` 中的 `run.json` 记录状态、耗时、模型调用次数及服务商实际返回的用量。`events.jsonl` 按时间记录查询、候选排名、页面解析文本、证据、模型请求与可见回复、分章草稿、数字核对、重写和异常。`request.json` 和 `prompt.md` 保存输入，`sources.json`、`blocks.json` 与 `answer.md` 保存过程区块、最终资料与正文。命令行成功生成后另有 `client.json`、`report.pdf` 和 `review.md`、`review.json`。缺失的用量不做估算。若进程异常终止，状态可能保持 running，可从最后一条事件开始排查。

运行记录开启时，通过终审的报告还会保存带编号来源的 `report.md`。命令行的 `review.md` 与 `review.json` 仅供本地复查脚本使用。

记录会过滤常见凭据、请求头和向量，仍含提问、对话、网页及附件内容。请在调试后关闭开关，按需删除对应的本地目录。不要公开上传原始运行记录。

## Installation

There are mainly 2 ways of installing Vane - With Docker, Without Docker. Using Docker is highly recommended.

### Getting Started with Docker (Recommended)

Vane can be easily run using Docker. Simply run the following command:

```bash
docker run -d -p 3000:3000 -v vane-data:/home/vane/data --name vane itzcrazykns1337/vane:latest
```

This will pull and start the Vane container with the bundled SearxNG search engine. Once running, open your browser and navigate to http://localhost:3000. You can then configure your settings (API keys, models, etc.) directly in the setup screen.

**Note**: The image includes both Vane and SearxNG, so no additional setup is required. The `-v` flags create persistent volumes for your data and uploaded files.

#### Using Vane with Your Own SearxNG Instance

If you already have SearxNG running, you can use the slim version of Vane:

```bash
docker run -d -p 3000:3000 -e SEARXNG_API_URL=http://your-searxng-url:8080 -v vane-data:/home/vane/data --name vane itzcrazykns1337/vane:slim-latest
```

**Important**: Make sure your SearxNG instance has:

- JSON format enabled in the settings
- Wolfram Alpha search engine enabled

Replace `http://your-searxng-url:8080` with your actual SearxNG URL. Then configure your AI provider settings in the setup screen at http://localhost:3000.

#### Advanced Setup (Building from Source)

If you prefer to build from source or need more control:

1. Ensure Docker is installed and running on your system.
2. Clone the Vane repository:

   ```bash
   git clone https://github.com/ItzCrazyKns/Vane.git
   ```

3. After cloning, navigate to the directory containing the project files.

4. Build and run using Docker:

   ```bash
   docker build -t vane .
   docker run -d -p 3000:3000 -v vane-data:/home/vane/data --name vane vane
   ```

5. Access Vane at http://localhost:3000 and configure your settings in the setup screen.

**Note**: After the containers are built, you can start Vane directly from Docker without having to open a terminal.

### Non-Docker Installation

1. Install SearXNG and allow `JSON` format in the SearXNG settings. Make sure Wolfram Alpha search engine is also enabled.
2. Clone the repository:

   ```bash
   git clone https://github.com/ItzCrazyKns/Vane.git
   cd Vane
   ```

3. Install dependencies:

   ```bash
   pnpm install --frozen-lockfile
   pnpm setup:browser
   ```

4. Build the application:

   ```bash
   pnpm build
   ```

5. Start the application:

   ```bash
   pnpm start
   ```

6. Open your browser and navigate to http://localhost:3000 to complete the setup and configure your settings (API keys, models, SearxNG URL, etc.) in the setup screen.

**Note**: Using Docker is recommended as it simplifies the setup process, especially for managing environment variables and dependencies.

See the [installation documentation](https://github.com/ItzCrazyKns/Vane/tree/master/docs/installation) for more information like updating, etc.

### Troubleshooting

Verify that the configured OpenAI account has access to the exact model ID. When an old connection is unavailable, select an official OpenAI connection in Settings. For web research, check that the SearXNG endpoint returns JSON and that original pages are readable.

## Using as a Search Engine

If you wish to use Vane as an alternative to traditional search engines like Google or Bing, or if you want to add a shortcut for quick access from your browser's search bar, follow these steps:

1. Open your browser's settings.
2. Navigate to the 'Search Engines' section.
3. Add a new site search with the following URL: `http://localhost:3000/?q=%s`. Replace `localhost` with your IP address or domain name, and `3000` with the port number if Vane is not hosted locally.
4. Click the add button. Now, you can use Vane directly from your browser's search bar.

## Using Vane's API

Vane also provides an API for developers looking to integrate its powerful search engine into their own applications. You can run searches, use multiple models and get answers to your queries.

For more details, check out the full documentation [here](https://github.com/ItzCrazyKns/Vane/tree/master/docs/API/SEARCH.md).

## Expose Vane to network

Vane runs on Next.js and handles all API requests. It works right away on the same network and stays accessible even with port forwarding.

## One-Click Deployment

[![Deploy to Sealos](https://raw.githubusercontent.com/labring-actions/templates/main/Deploy-on-Sealos.svg)](https://usw.sealos.io/?openapp=system-template%3FtemplateName%3Dperplexica)
[![Deploy to RepoCloud](https://d16t0pc4846x52.cloudfront.net/deploylobe.svg)](https://repocloud.io/details/?app_id=267)
[![Run on ClawCloud](https://raw.githubusercontent.com/ClawCloud/Run-Template/refs/heads/main/Run-on-ClawCloud.svg)](https://template.run.claw.cloud/?referralCode=U11MRQ8U9RM4&openapp=system-fastdeploy%3FtemplateName%3Dperplexica)
[![Deploy on Hostinger](https://assets.hostinger.com/vps/deploy.svg)](https://www.hostinger.com/vps/docker-hosting?compose_url=https://raw.githubusercontent.com/ItzCrazyKns/Vane/refs/heads/master/docker-compose.yaml)

## Upcoming Features

- [ ] Adding more widgets, integrations, search sources
- [ ] Adding ability to create custom agents (name T.B.D.)
- [ ] Adding authentication

## Support Us

If you find Vane useful, consider giving us a star on GitHub. This helps more people discover Vane and supports the development of new features. Your support is greatly appreciated.

### Donations

We also accept donations to help sustain our project. If you would like to contribute, you can use the following options to donate. Thank you for your support!

| Ethereum                                              |
| ----------------------------------------------------- |
| Address: `0xB025a84b2F269570Eb8D4b05DEdaA41D8525B6DD` |

## Contribution

Vane is built on the idea that AI and large language models should be easy for everyone to use. If you find bugs or have ideas, please share them in via GitHub Issues. For more information on contributing to Vane you can read the [CONTRIBUTING.md](CONTRIBUTING.md) file to learn more about Vane and how you can contribute to it.

## Help and Support

If you have any questions or feedback, please feel free to reach out to us. You can create an issue on GitHub or join our Discord server. There, you can connect with other users, share your experiences and reviews, and receive more personalized help. [Click here](https://discord.gg/EFwsmQDgAu) to join the Discord server. To discuss matters outside of regular support, feel free to contact me on Discord at `itzcrazykns`.

Thank you for exploring Vane, the AI-powered search engine designed to enhance your search experience. We are constantly working to improve Vane and expand its capabilities. We value your feedback and contributions which help us make Vane even better. Don't forget to check back for updates and new features!
