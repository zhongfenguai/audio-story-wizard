# 书版字体

`render_bookplate.py` 优先使用本目录的霞鹜文楷（LXGW WenKai）Median 字重；找不到时按
`PingFang → Hiragino Sans GB → STHeiti → Songti` 逐级回落系统字体，版式会随机器漂移，
因此产线机器应本地补齐本文件。

## 为什么不入库

单文件 24MB，超过能稳定推送的体积（本仓库其余资产均在 6MB 以内，2MB 级别可正常推）。
字体属可公开再获取的 OFL 资源，入库只会让仓库永久背 24MB。

## 补齐方式

任选其一，放到本目录并保持文件名 `LXGWWenKai-Medium.ttf`：

1. Google Fonts 搜 `LXGW WenKai TC` / `LXGW WenKai`，下载后取 Medium 字重
2. GitHub Releases：<https://github.com/lxgw/LxgwWenKai/releases>
3. Homebrew：`brew install --cask font-lxgw-wenkai`

## 校验

产线在用的这份是 v1.x Medium，25379848 字节：

```
shasum -a 256 LXGWWenKai-Medium.ttf
# d4bdeb38a39151d74d084cba5090f8cb7d20bf83eedb78c35939ae70b9f4e3f6
```

字节数或哈希不一致时不必强求一致，但换字体会改变书版字距，先渲染一版对照再上产线。
