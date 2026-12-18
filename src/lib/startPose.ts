import { estimateEyeHeight, type Bounds } from "./bounds";
import { obstructionRatio, sampleFloor, type FloorMap } from "./floorMap";
import { yawToward, type CameraPose } from "./pose";

export interface StartOptions {
  /** 清单指定的视角高度（场景单位）；缺省时自动估算。 */
  eyeHeight?: number;
  /** 清单指定的起始位姿；缺省时自动选择。 */
  start?: CameraPose;
  /** 样本的 XZ 质心，自动选择时用来决定朝向。 */
  centroid?: { x: number; z: number };
  /** 可走区域；给定后只在其中选起点。 */
  walkBounds?: Bounds | null;
}

export interface StartResult {
  eyeHeight: number;
  start: CameraPose;
}

/**
 * 自动选择起始位姿：
 * 在有地面、且"视线带"（地面以上 0.5–1.5 倍视角高度）内没有多少样本的格子中，
 * 取离包围盒中心最近的一格；面向样本质心。
 */
export function chooseStartPose(
  bounds: Bounds,
  floor: FloorMap,
  eyeHeight: number,
  centroid?: { x: number; z: number },
  walkBounds?: Bounds | null,
): CameraPose {
  const region = walkBounds ?? bounds;
  const centerX = (region.min[0] + region.max[0]) / 2;
  const centerZ = (region.min[2] + region.max[2]) / 2;

  let bestX = centerX;
  let bestZ = centerZ;
  let bestScore = Number.POSITIVE_INFINITY;
  let found = false;

  if (floor.bins > 0) {
    for (let row = 0; row < floor.rows; row++) {
      for (let col = 0; col < floor.cols; col++) {
        const h = floor.heights[row * floor.cols + col];
        // 离群格（漂浮点堆出来的假地面）不作为起点
        if (Number.isNaN(h) || h < floor.bandMin || h > floor.bandMax) continue;
        const x = floor.originX + (col + 0.5) * floor.cell;
        const z = floor.originZ + (row + 0.5) * floor.cell;
        const blocked = obstructionRatio(floor, x, z, h + 0.5 * eyeHeight, h + 1.5 * eyeHeight) > 0.2;
        const score = Math.hypot(x - centerX, z - centerZ) + (blocked ? 1e9 : 0);
        if (score < bestScore) {
          bestScore = score;
          bestX = x;
          bestZ = z;
          found = true;
        }
      }
    }
  }

  const ground = found ? sampleFloor(floor, bestX, bestZ, region.min[1]) : region.min[1];
  const yaw = centroid ? yawToward(bestX, bestZ, centroid.x, centroid.z) : 0;
  return { position: [bestX, ground + eyeHeight, bestZ], yaw, pitch: 0 };
}

export function resolveStart(bounds: Bounds, floor: FloorMap, options: StartOptions = {}): StartResult {
  const eyeHeight = options.eyeHeight ?? estimateEyeHeight(bounds);
  const start = options.start ?? chooseStartPose(bounds, floor, eyeHeight, options.centroid, options.walkBounds);
  return { eyeHeight, start };
}
