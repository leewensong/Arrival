# 设计文档（design）：3DGS 漫游网站

> Kiro Spec · 功能名：`3dgs-roam-site` · 版本：1.2 · 日期：2026-12-05（已按实现回写；1.2 修正漫游高度夹紧与就绪提示）
> 对应需求：`requirements.md`（R1–R8、N1–N6）

## 1. 概述与设计目标

做一个纯前端、单页的 3DGS 漫游站点。核心是三件事：**加载**（把各种来源的 3DGS 文件变成可渲染的场景）、**漫游**（第一人称、贴合地面、键鼠与触屏双端）、**界面**（画廊 + 查看器 + 设置）。架构上把"场景来源"抽象出来，使后续接入后端分享、账号、多人时查看器不需要重写。

设计原则：

1. **渲染运行时与 UI 解耦**：3D 引擎（three + Spark）只暴露一个 `SplatEngine` 类，React 只通过 hook 订阅状态。引擎代码按路由懒加载。
2. **纯逻辑可单测**：格式检测、位姿数学、地面高度图、清单校验、设置全部是不依赖 DOM / WebGL 的纯函数。
3. **字节由我们自己读取**：远程与本地都先读成 `Uint8Array` 再交给 Spark。这样进度、取消、错误分类、缓存都在自己的控制之下。
4. **按需渲染**：相机不动、场景没变化时不重绘。

## 2. 技术选型（已核实的版本）

| 组件 | 版本 | 许可 | 用途 | 选型理由 |
| --- | --- | --- | --- | --- |
| Vite | 8.4.x | MIT | 开发服务器 / 构建 | SPA 回退开箱即用；Rolldown 打包 |
| React + react-router-dom | 19.x / 7.x | MIT | UI 与路由 | 状态多（加载、设置、错误），组件化更易维护 |
| TypeScript | 以 Vite 模板为准 | Apache-2.0 | 类型 | 严格模式 |
| three | **0.180.x（固定）** | MIT | 场景图 / 相机 / WebGL | Spark 的 peer 是 `>=0.180`，其自身构建用的是 0.180；固定在它测试过的版本，避免新版 three 的破坏性变更 |
| @sparkjsdev/spark | 2.4.0 | MIT | 3DGS 渲染 | 2026-10 仍在更新；支持 `.ply/.spz/.splat/.ksplat/.sog`；多 splat 同屏排序；提供 `onDirty` 按需渲染钩子 |
| Vitest | 以模板为准 | MIT | 单元测试 | 与 Vite 同源 |
| CSS | 手写 + CSS 变量 | — | 样式 | 不引入 UI 框架，包体小 |

未采用的方案：

- **PlayCanvas 引擎**（arrival.space 同款）：同样可行，但本项目需要自定义第一人称地面跟随与按需渲染，Three.js 的相机 / 渲染循环更直接。
- **@mkkellogg/gaussian-splats-3d**：最后更新于 2025-01，基本停更。
- **pnpm**：本机 corepack 的 pnpm 损坏（`Cannot find module .../pnpm.cjs`），改用 npm 11.3。

事实来源：

- Spark 文档（Getting Started / Loading Splats / Controls / SparkRenderer / On-demand rendering / Performance tuning）：<https://sparkjs.dev/docs/>
- Spark README（格式支持、MIT）：<https://github.com/sparkjsdev/spark>
- Inria 许可：<https://github.com/graphdeco-inria/gaussian-splatting/blob/main/LICENSE.md>

## 3. 架构总览

```
┌──────────────────────────────────────────────────────────────────────┐
│ React UI（路由、画廊、查看器叠层、设置、帮助、触屏控件）             │
│   HomePage            ViewerPage                                     │
│   GalleryCard        LoadingOverlay / HudBar / SettingsPanel / …     │
└───────────────┬───────────────────────────────────────┬──────────────┘
                │ useViewer() 订阅状态                   │ useSettings()
┌───────────────▼───────────────────────────────────────▼──────────────┐
│ 场景编排（hooks/useViewer.ts）                                       │
│   解析 SceneSource → 读字节 → 检测格式 → 引擎加载 → 分析 → 就绪      │
└───────┬───────────────────────────┬─────────────────────────┬────────┘
        │                           │                         │
┌───────▼────────┐      ┌───────────▼──────────┐   ┌──────────▼────────┐
│ lib/ 纯逻辑     │      │ engine/ 3D 运行时     │   │ lib/settings.ts   │
│ format.ts      │      │ SplatEngine.ts        │   │ localStorage 持久化│
│ pose.ts        │      │ RoamController.ts     │   └───────────────────┘
│ floorMap.ts    │      │ sceneAnalysis.ts      │
│ bounds.ts      │      │ loadSceneBytes.ts     │
│ manifest.ts    │      │ quality.ts            │
└────────────────┘      └──────────────────────┘
```

数据流（一次打开场景）：

```
路由参数 / 用户操作
   → resolveSceneSource()        lib/sceneSource.ts
   → loadSceneBytes()            engine/loadSceneBytes.ts   （fetch / File，进度、取消）
   → detectFormat()              lib/format.ts             （扩展名 + 魔数）
   → SplatEngine.load()          engine/SplatEngine.ts     （Spark 解码 + 渲染）
   → analyzeScene()              engine/sceneAnalysis.ts   （包围盒、地面图、起始位姿）
   → RoamController.reset()      engine/RoamController.ts  （接管相机）
   → 渲染循环（按需）            requestRender() / onDirty
```

## 4. 目录结构

```
Arrival/
├─ .kiro/specs/3dgs-roam-site/        # 本 spec
│   ├─ requirements.md
│   ├─ design.md
│   └─ tasks.md
├─ public/
│   ├─ samples/<id>.splat             # 内置示例（子采样后的 Inria 场景）
│   ├─ posters/<id>.jpg               # 内置示例封面
│   └─ samples/LICENSE-Gaussian-Splatting.md
├─ scripts/prepare-samples.mjs        # 下载 + 子采样 + 生成 samples.generated.json
├─ scripts/analyze-sample.mjs         # 开发工具：离线分析 .splat 的地面与包围盒（调校清单用）
├─ src/
│   ├─ main.tsx  App.tsx              # 路由定义在 App.tsx
│   ├─ styles/tokens.css  styles/global.css
│   ├─ lib/                           # 纯逻辑，无 DOM / WebGL 依赖
│   │   ├─ format.ts                  # 扩展名 + 魔数检测、文件校验
│   │   ├─ pose.ts                    # 位姿数学（偏航 / 俯仰 / 位移向量 / 夹紧）
│   │   ├─ bounds.ts                  # 包围盒、边界夹紧、视角高度估算
│   │   ├─ floorMap.ts                # 地面高度图
│   │   ├─ startPose.ts               # 起始位姿与视角高度
│   │   ├─ manifest.ts                # 内置场景清单与校验
│   │   ├─ sceneSource.ts             # 场景来源类型与解析
│   │   ├─ pendingFile.ts             # 待打开的本地文件（仅内存）
│   │   ├─ settings.ts                # 设置模型、默认值、持久化
│   │   ├─ errors.ts                  # SceneError 与错误分类
│   │   ├─ copy.ts                    # 全部界面文案
│   │   └─ samples.generated.json     # 由脚本生成：字节数、splat 数、sha256、来源
│   ├─ engine/                        # 3D 运行时（仅查看器路由加载）
│   │   ├─ SplatEngine.ts             # three + Spark 封装
│   │   ├─ RoamController.ts          # 输入 → 相机位姿
│   │   ├─ sceneAnalysis.ts           # 读取 splat 采样、构建地面图、起始位姿
│   │   ├─ loadSceneBytes.ts          # fetch / File → Uint8Array
│   │   └─ quality.ts                 # 画质档位 → 渲染参数
│   ├─ hooks/useViewer.ts  useSettings.ts  useMediaQuery.ts
│   │        useOpenFile.ts  useFileDrop.ts  useTheme.ts
│   ├─ components/                    # GalleryCard DropZone LoadingOverlay
│   │                                 # SettingsPanel HelpOverlay TouchJoystick
│   │                                 # ErrorView LicenseNotice UrlImport
│   │                                 # ConfirmDialog Icons
│   ├─ pages/HomePage.tsx  pages/ViewerPage.tsx
│   └─ lib/__tests__/*.test.ts  engine/__tests__/*.test.ts
├─ index.html  package.json  tsconfig.json  vite.config.ts  README.md
```

## 5. 核心抽象与数据模型

```ts
// lib/sceneSource.ts —— 场景来源（R8.1：后续加后端只在这里加一种 kind）
export type SceneSource =
  | { kind: 'builtin'; entry: SceneManifestEntry }
  | { kind: 'file'; file: File }
  | { kind: 'url'; url: string };

// lib/manifest.ts —— 内置场景清单
export interface SceneManifestEntry {
  id: string;                       // 路由参数，如 'room'
  title: string;
  summary: string;
  category: 'indoor' | 'outdoor' | 'object';
  url: string;                      // '/samples/room.splat'
  poster: string;                   // '/posters/room.jpg'
  fileType: 'splat';
  flipY: boolean;                   // COLMAP(RDF) 来源为 true
  /** 翻转之后再施加的扶正旋转（四元数 x, y, z, w）：把场景的上方向转到 +Y */
  alignQuat?: [number, number, number, number];
  /** 可走范围；缺省时由地面高度图自动得出 */
  walkBounds?: Bounds;
  /** 室内平整地面的高度；指定后漫游直接用它，不跟随逐格地面图 */
  floorY?: number;
  splatCount: number;
  bytes: number;
  eyeHeight?: number;               // 场景单位；缺省时自动估算
  start?: { position: [number, number, number]; yawDeg: number; pitchDeg: number };
  attribution: { dataset: string; authors: string; sourceUrl: string; license: string; licenseUrl: string; licenseTextUrl?: string; note: string };
}

// lib/pose.ts
export interface CameraPose { position: Vec3; yaw: number; pitch: number }   // 弧度，YXZ 欧拉
export type Vec3 = [number, number, number];

// lib/floorMap.ts
export interface FloorMap {
  originX: number; originZ: number; cell: number;
  cols: number; rows: number;
  heights: Float32Array;            // cols*rows，NaN 表示无数据
  validRatio: number;               // 有效格子占比
  heightRange: number;              // 有效格子地面高度极差
  tiltDeg: number;                  // 主导地面平面的坡度
  inlierRatio: number;              // 落在主导平面上的格子占比
  bandMin: number; bandMax: number; // 可走高度带
  walkBounds: Bounds | null;        // 可走区域
}
export function buildFloorMap(samples: Float32Array, bounds: Bounds, opts?): FloorMap;   // 采样步长固定为 4（x, y, z, opacity）
export function sampleFloor(map: FloorMap, x: number, z: number, fallback: number): number;
export function sampleFloorInBand(map: FloorMap, x: number, z: number, fallback: number): number;  // 结果夹在可走高度带内
export function obstructionRatio(map: FloorMap, x: number, z: number, y0: number, y1: number): number;  // 视线带内的样本占比

// lib/settings.ts
export interface ViewerSettings {
  quality: 'auto' | 'low' | 'medium' | 'high';
  eyeHeightScale: number;           // 0.25–4
  moveSpeedScale: number;           // 0.25–4
  showStats: boolean;
  theme: 'system' | 'light' | 'dark';
}
```

## 6. 渲染引擎（SplatEngine）

职责：持有 `WebGLRenderer`、`Scene`、`PerspectiveCamera`、`SparkRenderer`；加载 / 释放场景；调整画质；resize；按需渲染。

```ts
class SplatEngine {
  constructor(canvas: HTMLCanvasElement, hooks: { onDirty(): void; onFrame?(stats): void });
  load(bytes: Uint8Array, fileType: SplatFileType | undefined, opts: { flipY: boolean; alignQuat?: readonly [number, number, number, number] }): Promise<LoadedScene>;
  setFlip(flipY: boolean): void;                       // 不重新解码；有 alignQuat 的场景直接返回
  setRenderParams(params: { pixelRatio: number; maxStdDev: number }): void;
  resize(width: number, height: number): void;
  requestRender(): void;
  renderNow(): void;                                   // 同步渲染一帧（截图用）
  dispose(): void;
  readonly camera: THREE.PerspectiveCamera;
  readonly lastRenderedAt: number;                     // 最近一次真正重绘的时刻
}
interface LoadedScene { mesh: SplatMesh; root: THREE.Group; splatCount: number; bounds: Bounds; alignQuat?: readonly [number, number, number, number] }
```

关键决策：

- `new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' })`。Spark 文档明确建议关闭多重采样：splat 不受益，且开销显著。
- `new SparkRenderer({ renderer, onDirty, maxStdDev })` 并 `scene.add(spark)`。
- 场景根节点是一个 `THREE.Group`；`flipY` 通过给根节点设置四元数 `(1,0,0,0)`（绕 X 轴 180°）实现。地面图与包围盒都在**世界坐标**下计算。
- 内置场景在翻转之后还要再乘一个扶正四元数 `alignQuat`（清单给出）；带 `alignQuat` 的场景不提供"上下翻转"开关，否则会丢掉校准结果。用户文件与远程地址保持世界坐标原样，只提供翻转开关。
- 渲染循环用 `renderer.setAnimationLoop`，但只在 `needsRender` 为真时调用 `renderer.render`。`needsRender` 由输入变化、resize、设置变化、Spark 的 `onDirty` 置位。帧率统计只计真正渲染的帧。
- 切换场景：先 `splatMesh.dispose()` 并从场景移除，再加载新场景（N2）。
- **LoD 暂不启用**：Spark 的 `lod: true` 需要在加载时构建 LoD 树，对本地大文件的构建耗时与行为尚未实测；本期用画质档位控制开销。后续在"演进路线"中处理千万级场景。

**已核对的接口**（任务 2，依据 `@sparkjsdev/spark@2.4.0` 的 `dist/types/*.d.ts` 与 `dist/spark.module.js`）：

- `new SplatMesh({ fileBytes: Uint8Array | ArrayBuffer, fileType, fileName?, onProgress?, onLoad?, lod?, paged? })`；`mesh.initialized: Promise<SplatMesh>` 在解码完成后 resolve，解码失败时 reject。
- `SplatFileType` 是字符串枚举：`PLY | SPZ | SPLAT | KSPLAT | PCSOGS | PCSOGSZIP | RAD`。
- `getSplatFileType(bytes)` 按内容判定格式；`getSplatFileTypeFromPath(path)` 按扩展名判定。
- `mesh.packedSplats.numSplats`；`mesh.packedSplats.getSplat(i)` 随机读取单个 splat（center / scales / quaternion / opacity / color，对象空间）；`mesh.forEachSplat(cb)` 全量遍历。
- `mesh.getBoundingBox(centers_only = true)` 返回**对象空间**的 `THREE.Box3`，需要再乘根节点变换。
- `mesh.dispose()` 释放 `packedSplats` 及其纹理。
- `SparkRenderer` 构造参数含 `renderer`、`onDirty`、`maxStdDev`、`lodSplatScale`；实例是 `THREE.Mesh`，必须 `scene.add(spark)`。
- Worker 由内联脚本经 Blob URL 创建；主模块不出现 `SharedArrayBuffer` / `crossOriginIsolated`：**不需要 COOP/COEP 跨源隔离响应头**。

采样方式据此定为：用 `getSplat(i)` 按步长随机抽样（上限 30 万个），避免全量遍历的逐点对象分配；仅当 `packedSplats` 不可用（如 paged / LoD）时退回 `forEachSplat`。

## 7. 漫游控制（RoamController）

相机模型：位置 + 偏航（yaw）+ 俯仰（pitch），欧拉顺序 `YXZ`，无滚转。

| 输入 | 桌面 | 触屏 |
| --- | --- | --- |
| 移动 | W/A/S/D、方向键 | 左半屏虚拟摇杆 |
| 视角 | 鼠标左键拖拽 | 右半屏拖拽 |
| 前后 | 滚轮 | — |
| 加速 | Shift（×3） | — |
| 升降（飞行模式） | Q / E | — |
| 复位 | R | "回到起点"按钮 |

速度：漫游 `0.9 × 视角高度 / 秒`（1.6 m 视角高度对应约 1.4 m/s），飞行 `2.5 × 视角高度 / 秒`，再乘用户的速度倍率（R6.3）。

每帧更新（与帧率无关，R2.11）：

```
v_target = 输入方向 × 速度
v        = lerp(v, v_target, 1 - exp(-dt × 12))      // 指数阻尼，起步 / 停止平滑
p        = p + v × dt
p.xz     = clamp(p.xz, 漫游: 可走范围 / 飞行: 包围盒 + 10%)  // R2.9
p.y      = clamp(p.y, 包围盒 + 10%)                          // R2.9
漫游模式:  y_target = sampleFloorInBand(x, z, y_prev) + eyeHeight × 视角高度倍率
           y        = lerp(y, y_target, 1 - exp(-dt × 10))   // R2.6
pitch    = clamp(pitch, -89°, +89°)                  // R2.10
```

高度方向始终用完整包围盒（外扩 10%）夹紧。可走范围的竖向区间是按**默认**视角高度抬升的地面高度带，只用来描述"相机在默认视角高度下落在哪里"；若用它夹相机，用户把视角高度调高或调低（R6.3）都会立刻被夹住，滑块看起来失效。水平方向在漫游模式下仍限制在可走范围内，相机不会走出有地面的区域。

模式（R2.8）：默认漫游；如果地面图不可靠（见第 8 节的判定），自动切到飞行并提示。切换模式时保留当前位姿，漫游模式从当前高度平滑落到地面。

指针事件统一用 Pointer Events；画布设置 `touch-action: none`（R7.2）。键盘监听挂在 `window`，输入框聚焦时不拦截。

位姿通知（R2.12）：每帧末尾拿结果与**本帧起始位姿**比较 —— 位置变化超过 `1e-6 × max(1, 视角高度)`，或 yaw / pitch 有变化，就把位姿写到相机并调用 `onChange()` 触发重绘。只转视角、位置不变时同样要通知，否则相机会停在旧朝向、画面也不重绘。没有任何输入时不通知，静止时不重绘。

指针状态：`pointerup`、`pointercancel`、`lostpointercapture` 都结束拖拽。结束事件全部丢失时仍要能恢复：同一个指针 id 再次 `pointerdown`（鼠标），或同类指针的主指针再次按下（触屏 / 手写笔 —— 主指针只会在上一根手指抬起之后重新出现），都视为新一次拖拽；同时按下的第二根手指（非主指针）仍然被忽略。窗口 `blur` 只清按键，不打断正在进行的拖拽 —— 失焦可能发生在拖拽中途，清掉指针 id 会让后半段位移全部丢失。

## 8. 地面高度图（floorMap）

目标：从 splat 的位置分布估计"每个网格的地面高度"，让相机能贴着地面走。不做碰撞检测。

输入：世界坐标下的 splat 采样 `(x, y, z, opacity)`，最多取 30 万个（均匀抽样）。

算法：

1. **网格**：在包围盒的 XZ 平面铺网格，格子边长 `cell = max(extentX, extentZ) / 128`，行列数各限制在 16–256。
2. **直方图**：每个格子把样本按 Y 分到 64 个桶（覆盖 `[minY, maxY]`），只统计 `opacity ≥ 0.1` 的样本。
3. **地面候选**：对样本数 ≥ 6 的格子（实现取 6；初稿的 8 会让稀疏场景几乎全格无数据），取 `threshold = max(3, 0.2 × 该格最大桶计数)`，自下而上找到第一个计数 ≥ threshold 的桶，地面高度取该桶内的加权平均。理由：地面通常是场景中最低的、面积大的水平面；桌子等物体在其上方。
4. **邻域一致性**：比 5×5 邻域的低分位高出 `0.25 × 估算视角高度` 的格子（桌面、沙发）吸附到该低分位，避免相机被家具顶面抬高。
5. **去噪**：对有效格子做一次 3×3 中值滤波，去掉孤立尖刺。
6. **查询**：`sampleFloor(x, z)` 对相邻 4 格做双线性插值，只用有效格；全无效时向外扩一圈（最多 3 圈）找最近有效格；仍无则返回 `fallback`（上一个高度）。
7. **主导平面与可靠性判定**：用 RANSAC 拟合占主导的地面平面（最小二乘会被远处的漂浮点带偏），得到坡度 `tiltDeg`、内点占比 `inlierRatio`、可走高度带与可走区域。`inlierRatio ≥ 0.05`、平面内高差 ≤ 0.8 × 竖向范围、且 `tiltDeg ≤ 12°` 才视为可靠；否则判定"无可用地面"，使用飞行模式。漫游时地面高度用 `sampleFloorInBand` 夹在高度带内。

起始位姿（未在清单中指定时）：

- 起点格：离包围盒 XZ 中心最近、且"视线带"（地面以上 0.5–1.5 倍视角高度）内样本占比 < 20% 的有效格；退化为最近的有效格；再退化为中心。
- 朝向：面向全部样本的 XZ 质心；俯仰 0。
- 视角高度自动估算：`eye = clamp(0.2 × diagXZ, 0.02 × diagXZ, 0.45 × extentY)`。COLMAP 场景没有真实尺度，这只是让相机落在"看起来像人眼"的高度；用户可调（R6.3），内置场景在清单里给出调好的值。

实现补充：

- 清单可用 `floorY` 指定平整地面高度（内置的室内场景用它），漫游时不再跟随逐格地面图，家具顶面与地板破洞都不会让相机颠簸。
- 自动得出的可走范围会把高度带整体抬高一个视角高度；它的竖向区间只作参考，相机高度按第 7 节用完整包围盒夹紧。
- 内置场景的 `alignQuat` / `eyeHeight` / `start` / `walkBounds` 都是在浏览器里实测后写进清单的；`scripts/analyze-sample.mjs` 是调校时用的离线工具。

## 9. 加载流程、状态机与错误处理

```
idle ──► resolving ──► fetching ──► decoding ──► analyzing ──► ready
            │             │            │            │
            └─────────────┴────────────┴────────────┴──► cancelled（用户取消）
            └─────────────┴────────────┴────────────┴──► error(code)
```

| 阶段 | 做什么 | 进度 |
| --- | --- | --- |
| resolving | 解析路由 / 待打开文件 → `SceneSource`；校验 | — |
| fetching | `fetch`（远程，带 `AbortSignal`）或 `File.arrayBuffer()`（本地） | 已读字节 / 总字节 |
| decoding | 交给 Spark 解码成 `SplatMesh` | 不确定进度 |
| analyzing | 包围盒、采样、地面图、起始位姿 | 不确定进度 |
| ready | 淡出遮罩，启用输入 | — |

错误分类（R4.5）：

| code | 触发条件 | 文案要点 |
| --- | --- | --- |
| `UNSUPPORTED_FORMAT` | 扩展名不支持且魔数无法识别 | 列出支持的格式 |
| `EMPTY_FILE` | 0 字节 | 提示文件为空 |
| （不抛 SceneError） | > 1 GB | 打开前弹出确认框，用户确认后才加载（R3.4） |
| `HTTP_STATUS` | 响应非 2xx | 显示状态码 |
| `CORS_OR_NETWORK` | `fetch` 抛出 `TypeError` 且无响应 | 可能是跨域限制或网络问题；建议下载后拖入 |
| `DECODE` | Spark 解码失败 / 抛错 | 文件可能损坏或不是 3DGS 数据 |
| `NO_WEBGL2` | 无法创建 WebGL2 上下文 | 提示更换浏览器 |
| `CANCELLED` | 用户取消 | 回到画廊 |
| `NOT_FOUND` | 路由里的场景不存在，或 `/space/local` 没有待打开的文件 | 提示返回画廊 |

另外，响应状态码是 200 但 `content-type` 是 `text/html` 时（配置了 SPA 回退的服务器会把不存在的路径返回成首页），直接报"这个地址返回的是网页，不是场景文件"，避免把 HTML 当成场景字节。

格式检测（`lib/format.ts`）先看魔数，再看扩展名：

| 格式 | 魔数 | 默认翻转 |
| --- | --- | --- |
| PLY | 文件头 `ply\n` / `ply\r\n` | 是 |
| SPZ | 前 4 字节 `4e 47 53 50`（"NGSP"，小端 `0x5053474e`） | 否 |
| SOG / ZIP | `50 4b 03 04`（"PK"） | 否 |
| SPLAT | 无魔数；要求 `byteLength % 32 === 0` | 是 |
| KSPLAT | 无稳定魔数，仅按扩展名 | 是 |

SPZ 的魔数只在未压缩时出现；Spark 编码器写出的 `.spz` 是 gzip 压缩的（实测以 `1f 8b` 开头），此时按扩展名判定，加载行为一致。

## 10. UI 与路由

路由：

| 路径 | 页面 | 说明 |
| --- | --- | --- |
| `/` | HomePage | 画廊、拖放区、URL 导入、许可提示 |
| `/space/:sceneId` | ViewerPage | 内置场景；`sceneId` 不存在时显示错误 |
| `/space/local` | ViewerPage | 本地文件；依赖内存中的待打开文件，刷新后提示重新选择 |
| `/space/remote?url=…` | ViewerPage | 远程 URL（R5.1） |

查看器叠层：

- 左上：返回画廊、标题与简介。
- 右上：模式切换（漫游 / 飞行）、回到起点、上下翻转（仅用户文件与远程地址；内置场景已按清单扶正，不提供）、设置、帮助、全屏。
- 左下：帧率与 splat 数（可关）。
- 加载中：全屏遮罩 + 场景名 + 进度条 + 取消按钮；画布加 CSS 模糊，就绪后过渡到清晰。
- 直接打开 `/space/xxx` 时，查看器分包加载完成前显示与画布同色的占位（`hydrateFallbackElement`），避免白屏闪烁。
- 触屏：左下虚拟摇杆。

视觉：浅色为主、跟随系统的深色模式；大字号细体标题；强调色与 arrival.space 区分（不沿用其标识与配色）。所有文案集中在一个文件，便于以后做多语言。

设置持久化：`localStorage` 键 `arrival.viewer-settings.v1`，读取时与默认值合并并夹紧到合法范围（R6.4）。

## 11. 素材管线与许可

来源：Inria 3D Gaussian Splatting 项目数据集的 `.splat` 转换文件（HuggingFace `cakewalk/splat-data`）。该仓库自述"来自不同来源、许可各异"，因此许可以 Inria 项目为准。

| 场景 | 文件 | 原始大小 | 保留 splat 数 |
| --- | --- | --- | --- |
| room（室内） | room.splat | 51 MB | 500,000 |
| garden（室外） | garden.splat | 187 MB | 500,000 |
| bicycle（室外） | bicycle.splat | 196 MB | 500,000 |

`scripts/prepare-samples.mjs`：

1. 对每个场景用 HTTP `Range` 请求取文件前 `N × 32` 字节（文件更小则取全部）。
2. 校验长度可被 32 整除、位置为有限数。
3. **验证"按重要性排序"**：`antimatter15` 的 `.splat` 转换按 `scale × opacity` 降序排列，取前缀等价于保留最重要的 splat。脚本抽样比较前缀与文件后段的平均重要性并打印比值，作为证据。
4. 写入 `public/samples/<id>.splat`，并生成 `src/lib/samples.generated.json`（字节数、splat 数、sha256、来源 URL）。

许可处理（N6）：

- `public/samples/LICENSE-Gaussian-Splatting.md` 存放许可全文。
- 画廊页与查看器展示来源、作者与许可链接，并注明"仅限非商业用途"。
- README 写明：商业化前必须移除或替换。

封面图：用真实渲染器在清单指定的起始位姿渲染后截取（1280×800，2 倍超采样），存为 `public/posters/<id>.jpg`。截取是在运行中的站点里用一次性脚本完成的，没有随仓库提交生成脚本；换场景或改起始位姿后需要重新截取。

清单调校：`bicycle` 场景里找不到自行车，展示标题改为"林荫草地"（路由 id 不变）；三个场景的 `alignQuat`、`eyeHeight`、`start`、`walkBounds` 都在浏览器里实测后写入 `src/lib/manifest.ts`。

## 12. 测试策略

单元测试（Vitest，`src/lib/__tests__/`）：

| 模块 | 覆盖点 |
| --- | --- |
| format | 扩展名 / 魔数判定表；空文件；不支持格式；splat 长度校验 |
| pose | 俯仰夹紧；前进 / 侧移向量；偏航旋转；边界夹紧；指数阻尼 |
| floorMap | 平面、斜坡、孔洞、无效格回退、可靠性判定 |
| manifest | 清单字段校验；`sceneId` 解析 |
| settings | 默认值、合并、夹紧、损坏 JSON 回退 |

手动验证（内置浏览器，桌面 1280×720 与手机 390×844 视口；内置浏览器无法调整视口，手机视口用 iframe 测试页模拟）：

1. 画廊加载、卡片跳转、许可提示。
2. 每个内置场景：加载进度 → 就绪 → 漫游（键盘、拖拽、滚轮、复位）→ 模式切换。
3. 打开 `.splat` / `.spz` / `.ply`；不支持的扩展名；空文件；超过 1 GB 的确认框。
4. URL 打开：正常地址、404、跨域失败。
5. 控制台无报错；网络面板无失败的本地请求；切换场景后无残留。
6. 移动端：虚拟摇杆、视角拖拽、布局与安全区。

实测范围说明：`.ksplat`、`.sog`、`.zip` 没有做端到端验证（前者没有可用的测试文件，后两者本就标为尽力而为）；摇杆组件用临时测试页验证，控制器侧在真实场景里验证。

## 13. 风险与待核实项

| # | 风险 | 影响 | 应对 |
| --- | --- | --- | --- |
| 1 | Spark 本地字节加载与 splat 读取接口未核对 | 引擎实现方式可能调整 | 已核对并回写第 6 节（任务 2 完成） |
| 2 | three 新版本与 Spark 的兼容性 | 渲染异常 | 固定 `three@0.180.x` |
| 3 | `.splat` 前缀子采样质量 | 画质 | 脚本验证排序 + 目视对比；必要时改用随机采样 |
| 4 | Inria 许可 | 法律 | 已核实为非商用；用户已确认打包；界面与仓库显著标注；商业化前替换 |
| 5 | 超大文件内存占用 | 崩溃 | > 1 GB 提示确认；不设硬上限 |
| 6 | 地面估计在多层 / 楼梯 / 悬空场景不可靠 | 漫游体验 | 可靠性判定 + 飞行模式 + 一键切换 |
| 7 | 未启用 LoD | 千万级场景卡顿 | 本期仅支持百万级；后续接入 Spark LoD / `.rad` |
| 8 | 移动端性能 | 帧率 | 自动画质、像素比上限 1.5 |
| 9 | 远程 URL 依赖对方 CORS | 分享体验 | 明确报错；后续分享功能由自有后端提供 |
| 10 | 用户文件没有扶正，倾斜场景只能飞行 | 漫游体验 | 提供上下翻转开关；倾斜超过 12° 时自动切飞行并提示 |
| 11 | SPA 回退把不存在的地址返回成首页 HTML | 误导性报错 | 按 `content-type` 识别并明确报错（已实现） |

## 14. 演进路线（不在本期）

| 阶段 | 内容 | 触点 |
| --- | --- | --- |
| 2 分享 | 对象存储 + 数据库；上传、分享链接、场景列表 | `SceneSource` 增加 `kind: 'remote'`（后端 API）；`loadSceneBytes` 不变 |
| 3 社区 | 账号、评论、收藏、访问统计 | 新增页面与 API |
| 4 空间构建 | 多 splat 同屏、实体、传送门、碰撞 | `SplatEngine` 支持多 `SplatMesh`（Spark 原生支持） |
| 5 多人 | WebSocket / WebRTC、头像、语音 | `RoamController` 位姿同步 |
| 6 性能与沉浸 | Spark LoD / `.rad` 流式加载、WebXR | `SplatEngine`、查看器 |
