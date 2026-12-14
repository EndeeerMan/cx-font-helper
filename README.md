# cx-font-helper · 超星字体校正

在浏览器本地识别学习通网页里的 `font-cxsecret` 字形，让页面上能确认的字也能按原意复制。脚本只处理文字，不答题、不提交表单、不改变课程进度。

**[安装或更新 1.2.2](https://raw.githubusercontent.com/EndeeerMan/cx-font-helper/main/cx-font-helper.user.js)** · [脚本文件](cx-font-helper.user.js) · [查看源码](src/) · [查看测试结果](font-samples/README.md)

## 使用

1. 打开上方安装链接，或在用户脚本管理器中导入本地的 `cx-font-helper.user.js`。核对名称「超星字体校正（本地版）」和版本，确认安装或覆盖同名脚本。
2. 保存正在编辑的内容，重新打开题目页。脚本在页面加载时自动运行，不需要 OCS、Python、API 密钥或调试端口。
3. 遇到虚线提示时请核对页面原字形。复制出来的 `微〔待核字〕方程` 表示第二个字仍无法确定。尤其要留意否定词、数字、符号和仅差一字的选项。

发布文件约 5.83 MB，包含两份压缩参考表。识别不上传页面内容，也不联网下载字库。脚本禁用了自动更新，升级时重新打开安装链接即可。

## 支持范围

仅在 `chaoxing.com` 及子域的 HTTPS 页面或内嵌页上运行。页面路径以 `/work/doHomeWorkNew`、`/mooc2/work/dowork` 或 `/mooc2/exam/preview` 结尾，允许末尾斜杠。只接管标有 `.font-cxsecret` 的区域，保留图片、输入框和已经渲染的数学公式。

| 处理步骤 | 判断方式 |
| --- | --- |
| 确定字符范围 | 从内嵌字体的 Unicode `cmap` 获取码点及字形编号，避免用系统回退字体判断普通字。 |
| 优先匹配轮廓 | 对 1,000 UPM 的静态 TrueType 字形，比对曲线上端点与 30,373 个参考字形。 |
| 逐字回退 | 轮廓不支持或结果存疑时，用 16×16 和 24×24 两种灰度网格与 7,027 个候选字比较。 |
| 显示与复制 | 确认后写回文本节点。无法确认时保留原字形预览，复制和提取用 `〔待核字〕` 标记。 |

**1.2.2 的题型标签保护**在字体尚未就绪时，核对章节测验的题型编号和标题开头的明文标签。例如，单选题开头的 `【单选题】` 会保留明文，方便 OCS 正常提取。页面动态更换题型标识或调整标题顺序时，脚本会重新核对。若题型不符、缺少编号或字形本身无法确认，仍按原有流程识别。正文、选项和同一题里再次出现的标签不享受这项豁免。已有的 `〔待核字〕` 保留原样。

**1.2.1 的负号修正**只针对 `li.before-after > .after` 中完整内容为破折号紧跟整数或小数的选项。例如 `—1` 会变成 `-1`。正文、数字范围、图片和公式保留原样。

支持内嵌 sfnt 和 WOFF 1.0，每帧同时使用一套字体，最多缓存三套。暂不支持 WOFF2、远程字体和同名多套范围拼接。字体版本、字重和坐标变化可能导致误识别。脚本不控制其他扩展的读取时机，过早读取可能得到占位符，已经被其他脚本覆盖的文字也可能无法恢复。

开发者工具中的 `data-cx-font-fix` 标记有三种状态。等待字体时为 `pending`，处理完成为 `done`，仍需核对时为 `retained`。

## 构建和验证

使用 Node.js 24，在仓库根目录运行以下命令。构建和单元测试只使用 Node 内置模块。

```shell
node build.cjs
node --test test/cmap.test.cjs test/recognize.test.cjs test/outline-reader.test.cjs test/outline-match.test.cjs
```

Windows 上的浏览器回归还需要 Chrome、Python 3.12 和 fontTools 4.67.0。测试使用临时浏览器配置和合成字体，无需打开学习通或登录账号。

```shell
python -B test/chrome.py
python -B test/chrome.py test/fixtures/outline.ttf
python -B test/benchmark_integrated.py
```

若同级目录有 [ocsjs](https://github.com/ocsjs/ocsjs) 的 Git 仓库且包含 `5.7.1` 和 `5.9.0` 标签，浏览器测试还会验证模拟请求。也可运行 `node --no-warnings test/ocs-flow.cjs` 单独检查。没有该仓库时，浏览器测试会明确跳过这一项。

## 参考数据

- [思源黑体 CN Normal 1.000](font-samples/source-han-1.000/) 用于生成轮廓索引和合成测试字体。保留 [Adobe 许可证](font-samples/source-han-1.000/LICENSE.txt)及 [CMap 中的声明](font-samples/source-han-1.000/UniSourceHanSansCN-UTF32-H)。
- 灰度字形表来自 [OCS 的 FRB2 参考表](https://cdn.ocsjs.com/resources/font/font_ref_cx.bin)，随附 [OCS 许可证](OCS-LICENSE.txt)。

[1.2.2 脚本文件](cx-font-helper.user.js)的 SHA-256 为 `c67f03b85d8d52e721386392628c35ea8c07ccc9cec9b9bd489136e88099179e`。
