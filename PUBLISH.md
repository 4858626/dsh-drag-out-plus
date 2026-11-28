# 发布步骤

当前目录已经是可发布的 `dsh-drag-out-plus` 0.3.0 源码。

## 1. 建 Git 仓库

在 GitHub 新建仓库：

```text
dsh-drag-out-plus
```

把本目录全部文件推上去。

## 2. 替换占位符

编辑 `package.json`：

```text
REPLACE_ME → 你的 GitHub 账号
```

编辑 `market-index.example.json`：

```text
REPLACE_ME       → 你的 GitHub 账号
000000...000    → 实际 push 后的 40 位 commit SHA
publishTimestamp → 实际发布时间（Unix 秒）
```

## 3. 部署索引

把填好的 `market-index.example.json` 改名为 `index.json`，放到：

- GitHub Pages；或
- 任意 HTTPS 静态托管；或
- 仓库 raw 地址。

索引必须通过 HTTPS 访问，且不能带查询参数或片段。

## 4. 在 DSH 添加索引

打开：

```text
插件 → 发现 → 管理索引源 → 添加索引源
```

填入索引 URL，例如：

```text
https://<你的账号>.github.io/dsh-drag-out-plus/index.json
```

保存后即可在「发现」里搜索：

```text
拖出增强版
Drag Out Plus
dsh-drag-out-plus
```

## 5. 校验

可以用 DSH 的插件索引校验器检查：

```text
@deepseek-ai/dsh-plugin-market-index
```

或直接在 DSH 里添加索引；格式错误会在索引源下方显示。

## 注意

- 索引不签名，条目只是声明；实际安装内容由仓库 commit 决定；
- 同一索引内插件名不能重复；
- 图标使用相对路径 `assets/icon.png`，会相对索引 URL 解析；
- 截图在 `docs/hero.png` 和 `docs/how-it-works.png`，README 已引用。
