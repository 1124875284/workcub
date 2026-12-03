# 参与开发

这是一个 Electron + 原生 Canvas 的桌面应用，没有打包器、没有框架、没有 TypeScript。改之前建议先读 `docs/design.md`——里面写了每个决策的取舍，能省掉很多「为什么不那样做」的来回。

## 环境

```bash
node -v          # 需要 20+
npm install
npm start        # 直接起应用，改代码后重启窗口
```

国内装 Electron 二进制超时：

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ \
npm install --registry=https://registry.npmmirror.com
```

## 提交之前

三个测试必须全绿，一个都别跳：

| 命令 | 覆盖什么 | 何时必须跑 |
|---|---|---|
| `npm test` | lint（静态检查）+ 单测 + 体重模型 | 每次 |
| `npm run e2e` | 集成：推荐引擎、去重、持久化 | 动了 `shared/` 或 `health-service.js` |
| `npm run test:ui` | 布局：6 组 × 5 项，检查折行、裁切、重叠 | 动了面板 CSS / 文案 |

**动了界面就要给截图。** PR 里贴一张改动前后的对比图，比十行描述有用。

## 代码约定

1. **不要引入打包器。** 页面直接 `<script src>` 加载，共享模块用 IIFE 包住再挂到 `window`。
2. **不要在多个 `<script>` 顶层声明同名 `const`。** 它们共享同一个词法作用域，重名会让整个渲染脚本静默不执行——宠物不画、点击无响应，而主进程日志干干净净。`node --check` 也查不出来。这个坑踩过两次，`scripts/lint.js` 现在专门查它。
3. **纯逻辑放 `src/shared/`，不碰 Electron。** 只有 `main.js` / `preload.js` / `store.js` 可以 `require('electron')`，这样核心逻辑能脱离图形环境跑测试。
4. **主进程不信任渲染层坐标。** 窗口位置一律过 `clampToArea()`，显示器拔掉、换分辨率之后不能让用户找不回窗口。
5. **注释写「为什么」，不写「做了什么」。** 这个仓库里比较长的注释，都是在解释某个决定挡住了哪种更直觉但更差的写法。

## 提交信息

格式 `类型: 说明`，说明用中文，一行讲清楚改了什么：

```
feat: 加会议模式，提醒全部静音
fix: 双击后单击不再误开面板
docs: README 补隐私说明
chore: 升级 electron-builder
```

类型用 `feat` / `fix` / `docs` / `chore` / `refactor` / `test`。

## 身份钩子（可选）

`.githooks/pre-commit` 默认不生效，不会拦任何人。它只在你**主动配置**之后才校验：

```bash
git config core.hooksPath .githooks
git config user.guardIdentity "你的名字 <你的邮箱>"
```

适合想锁死自己提交身份的场景；不配就完全放行。

## PR

- 说明**为什么改**，而不只是改了什么
- UI 改动附截图
- 涉及行为变更时，同步更新 `README.md` 或 `docs/design.md`
- 不要提交 `dist/`、`node_modules/`、`state.json`；`npm run dist:*` 属于发版动作，由维护者执行

## 发版（维护者）

```bash
npm run dist:mac      # → dist/WorkCub-<version>-arm64.dmg / .zip
npm run dist:win      # → dist/WorkCub-<version>-x64.exe
```

版本号在 `package.json`；打 `v*` tag 会触发 `.github/workflows/build.yml` 在 GitHub 上重新构建两平台产物。