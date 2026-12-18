# Arrival · 3DGS 漫游

在浏览器里走进 3D Gaussian Splatting 空间：内置三个示例场景，也可以把自己的 `.ply` / `.splat` / `.spz` 文件拖进来第一人称漫游。纯前端、无后端；本地文件只在你的设备上读取，不上传。

## 功能

- **示例画廊**：三个内置场景（房间 / 花园 / 林荫草地），卡片显示封面、格式、splat 数与体积。
- **打开自己的场景**：拖放或点击选择 `.ply` / `.splat` / `.ksplat` / `.spz`（`.sog` / `.zip` 尽力而为）；也可以从 `http` / `https` 地址打开。
- **第一人称漫游**：漫游模式贴地行走并保持视角高度，飞行模式沿视线自由移动；地面数据不可靠时自动切到飞行并提示。
- **键鼠与触屏**：W/A/S/D、鼠标拖拽环顾、滚轮前后、Shift 加速、Q/E 升降、R 复位、F 全屏；触屏左下角摇杆 + 右半屏拖拽。
- **画质与设置**：低 / 中 / 高 / 自动四档（自动档按帧率升降像素比）、视角高度与移动速度倍率、帧率与 splat 数显示、深浅色主题；设置保存在 `localStorage`。
- **加载体验**：进度百分比、取消、可读的错误分类（网络 / 跨域 / 格式 / 解码 / 不支持 WebGL2）。
- **按需渲染**：相机不动、场景没变化时不重绘。

## 运行

```bash
npm install
npm run dev         # 开发服务器，默认 http://127.0.0.1:5173
npm run typecheck   # tsc --noEmit
npm run test        # vitest run（10 个文件 74 个用例）
npm run build       # tsc --noEmit && vite build，产物在 dist/
npm run preview     # 预览 dist/
```

本机 4173 / 4174 端口被其他服务占用时，预览换一个端口：`npx vite preview --port 4390 --strictPort`。

## 目录结构

```text
public/
  samples/<id>.splat              内置示例（子采样后的 Inria 场景）
  samples/LICENSE-Gaussian-Splatting.md
  posters/<id>.jpg                内置示例封面（1280×800）
scripts/
  prepare-samples.mjs             下载 + 子采样 + 生成 samples.generated.json
  analyze-sample.mjs              开发工具：离线分析 .splat 的地面与包围盒（调校清单用）
src/
  main.tsx  App.tsx               路由定义在 App.tsx
  styles/tokens.css  styles/global.css
  lib/                            纯逻辑，无 DOM / WebGL 依赖
    format.ts                     扩展名 + 魔数检测、文件校验
    pose.ts                       位姿数学（偏航 / 俯仰 / 位移向量 / 夹紧）
    bounds.ts                     包围盒、边界夹紧、视角高度估算
    floorMap.ts                   地面高度图
    startPose.ts                  起始位姿与视角高度
    manifest.ts                   内置场景清单与校验
    sceneSource.ts                场景来源类型与解析
    pendingFile.ts                待打开的本地文件（仅内存）
    settings.ts                   设置模型、默认值、持久化
    errors.ts                     SceneError 与错误分类
    copy.ts                       全部界面文案
    samples.generated.json        由脚本生成：字节数、splat 数、sha256、来源
  engine/                         3D 运行时（仅查看器路由加载）
    SplatEngine.ts                three + Spark 封装
    RoamController.ts             输入 → 相机位姿
    sceneAnalysis.ts              读取 splat 采样、构建地面图、起始位姿
    loadSceneBytes.ts             fetch / File → Uint8Array
    quality.ts                    画质档位 → 渲染参数
  hooks/                          useViewer / useSettings / useMediaQuery /
                                  useOpenFile / useFileDrop / useTheme
  components/                     GalleryCard DropZone LoadingOverlay SettingsPanel
                                  HelpOverlay TouchJoystick ErrorView LicenseNotice
                                  UrlImport ConfirmDialog Icons
  pages/HomePage.tsx  pages/ViewerPage.tsx
  lib/__tests__/*.test.ts  engine/__tests__/*.test.ts
index.html  package.json  tsconfig.json  vite.config.ts  README.md
.kiro/specs/3dgs-roam-site/       requirements.md / design.md / tasks.md
```

## 素材与许可

- 三个内置场景来自 Inria 3D Gaussian Splatting 项目的数据集（Kerbl、Kopanas、Leimkühler、Drettakis），经 [cakewalk/splat-data](https://huggingface.co/cakewalk/splat-data) 转换为 `.splat`，各保留最重要的 50 万个 splat（16,000,000 字节）。
- 许可：**Gaussian-Splatting License** —— 仅限非商业的研究与评估用途；再分发须保留许可全文与署名。全文见 `public/samples/LICENSE-Gaussian-Splatting.md`，原始地址 <https://github.com/graphdeco-inria/gaussian-splatting/blob/main/LICENSE.md>。
- **任何商业用途前必须移除或替换这些内置素材。**
- 重新生成：`npm run samples`（按 HTTP Range 只下载前 50 万条记录，校验 sha256 与"按重要性降序"假设，并刷新许可全文）；只生成一个场景：`npm run samples -- room`。

## 如何添加一个内置场景

1. 把文件放到 `public/samples/<id>.splat`；或者扩展 `scripts/prepare-samples.mjs` 里的 `SOURCES` 后运行 `npm run samples -- <id>`，它会更新 `src/lib/samples.generated.json`。
2. 在 `src/lib/manifest.ts` 的 `SCENES` 里加一个条目。常用字段：
   - `id` / `title` / `summary` / `category`：路由与卡片文案。
   - `url` / `poster` / `fileType` / `splatCount` / `bytes`：文件与封面。
   - `flipY`：COLMAP 约定（`.splat` / `.ply` / `.ksplat`）为 `true`，`.spz` 为 `false`。
   - `alignQuat`：把场景上方向转到 +Y 的四元数（COLMAP 重建常常没对齐重力）。
   - `eyeHeight` / `start` / `walkBounds` / `floorY`：视角高度、起始位姿、可走范围、平整地面高度；缺省时自动估算。
   - `attribution`：数据集、作者、来源地址、许可与许可全文地址（界面上的许可提示会跟着变）。
3. 封面放 `public/posters/<id>.jpg`（1280×800，用真实渲染器在起始位姿截图）。
4. 调值：`node scripts/analyze-sample.mjs public/samples/<id>.splat --flip --fit-plane` 拟合地面平面给出 `alignQuat`，再用 `--align x,y,z,w --eye 4.2 --start 1.5,-2,180 --png out.png` 试起始位姿与视角高度。注意 `--align` 的值要写成独立参数，不能用 `=`。
5. `npm run typecheck && npm run test`（清单校验有单测：id 唯一、站内路径、字节数 = splat 数 × 32、许可信息齐全、四元数为单位长度等）。

## 已知限制

- 纯前端 MVP：没有后端、账号、上传与分享链接。场景来源已抽象为 `SceneSource`（内置 / 本地文件 / 远程 URL），后续接后端时查看器不用改。
- `.ksplat`、`.sog`、`.zip` 没有做过端到端验证。
- 触屏与移动端只用合成事件和 iframe 视口验证过，没有在真机上测；移动端帧率未测。
- COLMAP 重建没有真实尺度，"视角高度"是按场景尺寸估算的，可在设置里调整（0.25×–4×）。
- 场景很大时内存占用高：超过 1 GB 的文件会先弹确认框。
- 内置场景不提供"上下翻转"开关（会丢掉清单里的扶正校准）；用户文件与远程地址可以切换。
- 漫游不做碰撞检测，只跟随地面高度图。

## 第三方

| 包 | 版本 | 许可 |
| --- | --- | --- |
| three | 0.180.0 | MIT |
| @sparkjsdev/spark | 2.4.0 | MIT |
| react / react-dom | ^19.3.1 | MIT |
| react-router-dom | ^7.18.7 | MIT |
| vite | ^8.4.1 | MIT |
| vitest | ^5.1.2 | MIT |
| typescript | ^7.0.2 | Apache-2.0 |

另有 `@vitejs/plugin-react`、`@types/*` 等开发依赖。规格文档在 `.kiro/specs/3dgs-roam-site/`，实施记录（偏差、实测数据、未验证项）见 `tasks.md` 文末。
