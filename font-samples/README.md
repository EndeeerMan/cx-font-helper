# 字体参考数据与离线测试

仓库使用[合成测试字体](../test/fixtures/outline.ttf)和[逐字对照](../test/fixtures/outline.json)。合成字形来自思源黑体，重编码到 Unicode 私用区。仓库不包含实际课程页面、章节字体、账号或题库配置。

## 轮廓索引

[Adobe 思源黑体 1.000](https://github.com/adobe-fonts/source-han-sans/tree/1.000) 的 CN Normal 字形和 Unicode 到 CID 的映射保存在 [source-han-1.000](source-han-1.000/)。生成前核对两份源文件的 SHA-256。[字库索引](source-han-1.000/unicode-cid.csv)包含 30,757 个码点，对应 30,373 个有数据的 CID。多个码点可能共用一个字形。

脚本忽略控制点、轮廓起点和绕行方向，按端点集合的交集大小除以并集大小计算相似度。采纳结果需要至少 4 个重合端点、相似度不低于 0.85、领先第二名至少 0.12，并且能确定目标字符。同一 CID 仅由一个统一汉字和它的部首或兼容形式共用时优先选统一汉字。其余歧义交给灰度识别。

## 结果和边界

同一组 7,027 个 Adobe 字形转换为二次曲线后，按原字宽合成一份临时 TTF。每个码点测试一次。

| 方式 | 采纳正确 | 采纳错误 | 待核 |
| --- | ---: | ---: | ---: |
| [灰度匹配基线](benchmark/source.json) | 7,003 | 3 | 21 |
| [单独使用轮廓匹配](benchmark/outlines.json) | 6,990 | 0 | 37 |
| [1.2.1 发布包实测](benchmark/integrated.json) | 7,023 | 0 | 4 |

发布包在独立 Chrome 中通过轮廓直接确认 6,990 个字，灰度识别补充 33 个。待核的是 E（U+0045）、〜（U+301C）、－（U+FF0D）和 ～（U+FF5E）。每个结果和识别方式都与[离线组合实验](benchmark/outlines.csv)相符。[例外清单](benchmark/review.csv)可用于检查灰度基线的误认和待核项。CSV 中部分标点加了前导单引号，程序应读取码点列。

测试字形和轮廓索引来自同一字库，无法代表其他字重、真实课程、表外字或跨平台差异。[FRB2 内部自检](reference/summary.json)仅用于发现参考表中的重复项。

## 复现

在仓库根目录按需执行。前两条分别生成轮廓索引和公开测试字体。其余命令重建对照表和测试报告，可能覆盖已有的生成文件。依赖见[主说明](../README.md)。

```shell
python -B build_outline_index.py
python -B test/fixtures/generate.py
python -B test/outline_map.py
node test/full-reference.cjs
python -B test/benchmark_source.py
python -B test/compare_outlines.py
node build.cjs
python -B test/benchmark_integrated.py
```

`outline_map.py` 默认使用公开合成字体，也接受本地 TTF 路径。按字体摘要命名的目录默认不进入版本控制。可选的 `test/capture-font.py` 是开发采样工具，依赖 websockets 和用户允许的本机 Chrome 调试连接，安装和运行用户脚本均不需要它。
