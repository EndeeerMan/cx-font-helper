# 超星字体校正

在 [src/](src/) 修改源码。`cx-font-helper.user.js` 是纳入 Git 的安装文件，由 [build.cjs](build.cjs) 生成。先检查已有改动，构建会覆盖安装文件。单测读取源码，浏览器回归和集成基准读取生成后的脚本。

## 按改动选择验证

| 问题 | 先查 | 最小回归 |
| --- | --- | --- |
| 普通文字被当作加密字 | `src/cmap.js` 的 `readCmap` 和 `src/recognize.js` 的 `openFont` | `node --test test/cmap.test.cjs` |
| 轮廓读错、误认或过多回退 | `src/outline-reader.js` 和 `src/outline-match.js` | `node --test test/outline-reader.test.cjs test/outline-match.test.cjs` |
| 灰度候选排序或置信度变化 | `src/recognize.js` 的 `prepareFace`、`rankGlyph` | `node --test test/recognize.test.cjs` |
| 题型被遮盖、重绘后乱码、显示与复制不一致 | [src/controller.js](src/controller.js) 的 `claim`、`apply`、`write` 和 `flush` | 在 [test/fixture.js](test/fixture.js) 的 `checkPage` 补场景，构建后跑两组浏览器回归 |

`test/fixtures/samples.cjs` 会额外读取 `font-samples/` 子目录下成对的 `original.ttf` 和 `mapping.json`，因此不同机器的测试数可能不同。用公开合成样例复现问题，保留本地采样、映射和浏览记录的忽略规则。

## 识别和页面写回

- 只在匹配的超星 HTTPS 页面内处理 `.font-cxsecret`，保留图片，跳过输入框、可编辑区域和公式。不要上传页面内容、调用答题或课程接口。
- `claim` 会移除原类名并设置 `data-cx-font-fix`。查状态时看这个属性。`pending` 表示还在准备字体，此时可能已经拿到 `cmap`。仅在覆盖范围未知时，`chapterPrefix` 才保护与题型编号吻合的首个标题前缀。
- 轮廓结果有歧义时不能直接选第二名。只让未确认的字走灰度回退，保留其余字的轮廓结果。改判定阈值时对照 `test/outline_map.py`，检查误认数和待核数。
- `done` 表示本轮处理完成，`retained` 表示仍需核对。原字形用 CSS 预览，复制和提取时输出 `〔待核字〕`。断言克隆节点的 `textContent` 不泄露原编码，已有占位符不被重复遮盖。字体切换后忽略旧任务的异步结果。
- `fixNumericMinus` 只修正 `li.before-after > .after` 整项形如 `—1.5` 的选项。正文、范围和公式应保持原样。

## 构建与联测

在仓库根目录使用 Node.js 24。构建和单测只需内置模块。保留唯一的 `runHelper(document,location);` 调用，浏览器测试和基准脚本按此字符串定位入口。

```powershell
node build.cjs
node --test test/cmap.test.cjs test/recognize.test.cjs test/outline-reader.test.cjs test/outline-match.test.cjs
```

Windows 上用 Chrome、Python 3.12 和 fontTools 4.67.0 分别测灰度与轮廓。确认输出的 `pass` 为真。若出现 `expected done, got pending`，先单独重跑失败样例，保留首次结果。检查 `ready` 的等待时间、索引解压及 `getTask` 切换时机。

```powershell
python -B test/chrome.py
python -B test/chrome.py test/fixtures/outline.ttf
```

要核对 OCS 提取的标题、选项和图片编号，再看浏览器报告的 `requests`。为零说明未执行请求联测。缺少同级 `../ocsjs` 时会跳过这一项。下面的独立检查通过 `git show` 读两个标签，无需切分支，只验证模拟请求，不加载字体助手。

```powershell
git -C ../ocsjs tag --list 5.7.1 5.9.0
node --no-warnings test/ocs-flow.cjs
```

## 数据与基准

[测试数据说明](font-samples/README.md) 列出合成字形的来源和复现步骤。只改说明文档时，保留已有安装脚本、版本号和基准文件。

- **重建索引**时，`python -B build_outline_index.py` 从固定版本的思源黑体生成 `outline_ref.bin`。`font_ref_cx.bin` 是独立的灰度参考表。`node build.cjs` 会校验两份表的 SHA-256 并嵌入许可声明。校验失败先核对数据来源。
- **更新合成样例**时，`python -B test/fixtures/generate.py` 会成对重写 `test/fixtures/outline.ttf` 和 `test/fixtures/outline.json`。普通逻辑改动沿用原样例。
- **修改识别算法**后，用新构建运行 `python -B test/benchmark_integrated.py`。它会重写 `font-samples/benchmark/integrated.json`。检查 `differencesFromSimulation`、`exceptions` 和 `counts`。同源合成字形的结果不能代表真实页面准确率。
- **比较灰度结果**时，先核对 `font-samples/benchmark/source.json` 的 `sha256.recognizer` 和 `src/recognize.js` 的摘要。两者不同时，该报告只可作为历史基线。
- **更新基准**时，留存旧数据再依次运行 `python -B test/benchmark_source.py`、`python -B test/compare_outlines.py`、`python -B test/benchmark_integrated.py`。三步都会改写已跟踪的报告，第二步还会更新 `font-samples/source-han-1.000/unicode-cid.csv`。

## 发布核对

1. 脚本有改动时，同步 `src/metadata.txt` 的 `@version` 与控制器的 `data-cx-font-sheet` 版本，再构建、回归并核对集成报告。保留 `@downloadURL` 和 `@updateURL` 的 `none` 设置。
2. 用 `Get-FileHash .\cx-font-helper.user.js -Algorithm SHA256` 核对安装文件。确认集成报告的 `version`、`sha256.bundle`、[主说明](README.md) 及测试数据说明中的对应版本、摘要和实测结果一致。
3. 发布附件使用目标提交中的安装文件。下载后复核 SHA-256，避免混入旧构建或本地采样压缩包。
