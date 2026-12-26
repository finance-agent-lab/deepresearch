# @vane/pdf

接收本地 `Uint8Array` 或 Node.js `Buffer`，按 PDF 物理页返回可检索文字。网页下载和文件上传共用此包。它不接受 URL，不依赖数据库、模型密钥或 Next.js。源码由工作区直接消费，使用 Node.js 24 或支持 TypeScript 的打包器。

```ts
import { readFile } from 'node:fs/promises';
import { parsePdf, extractPdfText } from '@vane/pdf';

const bytes = await readFile('annual-report.pdf');
const { title, pages, summary } = await parsePdf(bytes, { profile: 'upload' });
const { content } = await extractPdfText(bytes, { profile: 'web' });
```

`parsePdf` 将页码、原生文字、重建表格行及提取方式分别保存在 `number`、`text`、`rows` 和 `method`。空白页不参与检索，也不影响后续页码。方法为 `native`、`damaged` 或 `ocr`。`extractPdfText` 输出带页标的扁平文本及 `pdf` 摘要。表格行根据坐标补全列名，同一数值也可能出现在原文中，请勿重复计数。跨页继承要求表格相邻、列位置一致、单位明确且无冲突。多层嵌套、旋转、缺列或断行时应回查原页。

| 内置预算 | 文件字节 | 单页解码估算 | 文本及页记录估算 | 整份文档 | 识别候选检查 | 视觉回调 | 本地 OCR |
| -------- | -------: | -----------: | ---------------: | -------: | -----------: | -------: | -------: |
| web      |   20 MiB |       20 MiB |           20 MiB |  10 分钟 |        80 页 |     4 页 |     4 页 |
| upload   |   64 MiB |       64 MiB |           64 MiB |  20 分钟 |       200 页 |    12 页 |    24 页 |

默认逐页扫描至文档末尾。可选的 `maxPages`、`maxChars` 用于显式预览。网页研究和上传均使用 `nativeOnly: true` 读取原生文字，保留物理页码。单页内流式读取文字片段，按页还原字距和表格布局，每 16 页让出事件循环。单页错误记入 `summary.errors` 并中断跨页表格继承，后续页继续读取。即使 `scannedPages === totalPages` 也需核对 `readablePages`、`errors`、`emptyPages`、`damagedPages`、`partialPage`、`truncated` 及识别状态。

输入、单页解码和累计留存分别计量。按 UTF-16 估算文本字节，单页另计每个文字片段或样式 256 字节，累计留存另计每个物理页 2 KiB 和每条表格行 64 字节。该计量限制调用方保留的数据，进程总内存还受 PDF.js 内部对象和渲染开销影响。超出解码或留存预算会抛出 `PdfResourceLimit` 并附带 `summary.truncated = 'resources'`。整份文档共用 `timeoutMs`，超时后仅返回已完成的内容并记录 `timeout`。没有可读内容时抛错。外部 `signal` 取消会终止读取。

启用 `nativeOnly: true` 以及 `resumeNativeTimeout: true` 时，单页可能占完总时限的长等待会分开处理。有后续页面时，先把等待超时的页记入失败清单，照常读取后页，最后在原始总时限内为每个延后的页重试一次。只有成功关闭的页才能解除失败标记。该模式不支持预览限额和跨页表格重建。

`extractPdfText` 另返回 `pdfSegments`。每项记录物理页码 `page`、方式 `method`、页签起点 `start` 和正文的半开区间 `[body, end)`。偏移按 `content` 的 UTF-16 单元计量，跳过解析器添加的页签、提示和末尾截断说明。原文中形似页签的字符串保持原样。

`summary.nativeScanVersion` 独立于 PDF.js 版本。同版上传超时后，应用可在校验同一原件、授权和页文后传入 `resumeNative`。仅支持未使用视觉和 OCR 的原生文字恢复，完成页必须逐页对应，不能跳过中断页。续读仍计入已读页的累计留存预算。读取旧的截断附件时，Web 应用从已校验的原件重新提取原生文字，只保留同一授权记录中与成功状态逐页对应的视觉转录。重读不修改历史记录，也不会再次发起外部识别。

## 可选视觉回调

包默认只提取文字层。调用方通过 `vision` 提供识别函数，决定是否将页面图片发送给外部服务。请在调用前确认传输范围，回调收到的是整页 PNG，包括图表外的正文。传入 `vision` 和 `ocr: true` 时只运行视觉回调，失败后保留原生结果，不会改用本地 OCR。

`PdfVision` 接收 `{ png, page, kind, signal }`，应响应取消信号，返回 `Promise<{ status: string, text?: string }>`。只有 `status` 为 `ok`、文字非空且不超过 16,000 字符时才采纳。结果单独保存在 `PdfPage.visual`，纯视觉页的 `text` 为空串。扁平文本中的每段视觉内容均带独立的物理页码和 `[视觉识别 待核]`。识别内容需要核对原页。回调应只在 `status` 中返回短状态码。收到 `budget`、`http_401`、`http_403` 或 `http_429` 后停止该文档后续视觉识别。查看 `summary.vision` 可了解各次识别或跳过的原因，普通文字页不逐条记录。

- `scan` 与 `image` 分别表示缺乏正文的扫描页和图文混排页。以图片在物理页上的显示范围筛选，单幅面积至少占 8%，排除小图标。
- `damaged` 表示出现不可解码字符或原生读取失败。对这类页面保留更稀疏的墨迹。
- `vector` 用于疑似图表，要求至少三个填充图形合计占 4%，或一条足够复杂的非矩形路径占 5%。单一背景、常规表格线和纯文字均不触发。几何规则可能漏掉分块扫描、小图或过于简单的折线，也可能选中装饰图形。
- 渲染后抽样排除空白，长边限 1,600 像素，PNG 限 6 MiB。检查和渲染使用整份文档的时间预算，识别回调另受 `visionTimeoutMs` 限制，默认 3 分钟。同一模块实例最多同时检查和渲染 2 页，排队 16 页，满载时记录 `busy` 并停止该文档的视觉处理。进入回调前即释放渲染资源。调用方可另设服务并发和总费用限制。

## 可选本地 OCR

服务进程的 PATH 中需有 `tesseract`，可用 `tesseract --list-langs` 检查 `chi_sim` 和 `eng`。直接调用时显式传 `{ ocr: true }`。只尝试无文字、只有页码或存在损坏字符的候选页，识别受 `visionTimeoutMs` 及整份文档剩余时间约束。识别段落标有 `[OCR 待核]`，不作自动预测基数或事实图表的核验依据。

## 来源与维护

适配自 [finance-agent-lab/pi-agent](https://github.com/finance-agent-lab/pi-agent/tree/6650e0deddc698ae0102c47250db7bcb57e23519)，保留 [MIT 许可](LICENSE)。参考模块包括 `packages/common/document-engine/src/writing` 的分页和文字坐标、`parsers/pdf` 的文件头与页面渲染、`parsers/local-tesseract.ts` 的本地识别，以及桌面项目 `pdf-financial-table.ts` 的列对齐与续表校验。几何测试使用该版本的三份小型财务表格夹具。此包只引入研究所需的读取能力，未引入桌面编辑器、知识库或完整文档转换服务。

在根目录运行 `pnpm test:pdf` 检查子包及 Web 侧的 PDF 集成。PDF.js 主程序与 worker 应始终从同一个安装版本解析，避免在同一进程引入其他版本的全局 worker。
