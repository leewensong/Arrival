import * as THREE from "three";
import type { SplatMesh } from "@sparkjsdev/spark";
import type { Bounds } from "../lib/bounds";
import { SAMPLE_STRIDE, buildFloorMap, isFloorReliable, type FloorMap } from "../lib/floorMap";
import { degToRad, type CameraPose } from "../lib/pose";
import { resolveStart } from "../lib/startPose";

export interface AnalysisOptions {
  /** 最多抽样多少个 splat（默认 30 万）。 */
  maxSamples?: number;
  /** 清单指定的视角高度（场景单位）。 */
  eyeHeight?: number;
  /** 清单指定的起始位姿（角度制）。 */
  start?: { position: [number, number, number]; yawDeg: number; pitchDeg: number };
  /** 稳健包围盒的下分位（默认 0.02）。 */
  lowFraction?: number;
  /** 稳健包围盒的上分位（默认 0.98）。 */
  highFraction?: number;
}

export interface SceneAnalysis {
  /** 完整包围盒（世界坐标）。 */
  bounds: Bounds;
  /** 去掉离群点后的包围盒：用于地面图、视角高度与漫游范围。 */
  robustBounds: Bounds;
  floor: FloorMap;
  floorReliable: boolean;
  /** 地面坡度（度）。 */
  tiltDeg: number;
  /** 可走区域；地面数据不可用时为 null。 */
  walkBounds: Bounds | null;
  eyeHeight: number;
  start: CameraPose;
  sampleCount: number;
}

function percentile(sorted: Float32Array, fraction: number): number {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round(fraction * (sorted.length - 1))));
  return sorted[index];
}

/**
 * 各轴取分位（默认 2%–98%），去掉远处的漂浮点。
 * COLMAP 场景外围常有大量漂浮 splat，取更宽的分位会把网格撑得很大、地面分辨率变差。
 */
export function robustBounds(samples: Float32Array, low = 0.02, high = 0.98): Bounds | undefined {
  const count = Math.floor(samples.length / SAMPLE_STRIDE);
  if (count === 0) return undefined;
  const min: [number, number, number] = [0, 0, 0];
  const max: [number, number, number] = [0, 0, 0];
  const axis = new Float32Array(count);
  for (let k = 0; k < 3; k++) {
    for (let i = 0; i < count; i++) axis[i] = samples[i * SAMPLE_STRIDE + k];
    axis.sort();
    let lo = percentile(axis, low);
    let hi = percentile(axis, high);
    if (hi <= lo) {
      const epsilon = Math.max(Math.abs(lo) * 0.01, 1e-3);
      lo -= epsilon;
      hi += epsilon;
    }
    min[k] = lo;
    max[k] = hi;
  }
  return { min, max };
}

/**
 * 按步长抽样 splat 的中心与不透明度，并变换到世界坐标。
 * Spark 的 unpackSplat 返回共享对象，这里立刻拷贝数值。
 */
export function collectSamples(mesh: SplatMesh, root: THREE.Object3D, maxSamples: number): Float32Array {
  const packed = mesh.packedSplats;
  const numSplats = mesh.splats?.getNumSplats() ?? packed?.numSplats ?? 0;
  if (numSplats <= 0) return new Float32Array(0);

  const step = Math.max(1, Math.floor(numSplats / Math.max(1, maxSamples)));
  const capacity = Math.ceil(numSplats / step);
  const out = new Float32Array(capacity * SAMPLE_STRIDE);
  const world = new THREE.Vector3();
  let n = 0;

  const push = (center: THREE.Vector3, opacity: number): void => {
    world.copy(center).applyMatrix4(root.matrixWorld);
    const o = n * SAMPLE_STRIDE;
    out[o] = world.x;
    out[o + 1] = world.y;
    out[o + 2] = world.z;
    out[o + 3] = opacity;
    n++;
  };

  if (packed?.packedArray) {
    for (let i = 0; i < numSplats; i += step) {
      const splat = packed.getSplat(i);
      push(splat.center, splat.opacity);
    }
  } else {
    mesh.forEachSplat((index, center, _scales, _quaternion, opacity) => {
      if (index % step === 0) push(center, opacity);
    });
  }

  return n === capacity ? out : out.slice(0, n * SAMPLE_STRIDE);
}

function centroidXZ(samples: Float32Array): { x: number; z: number } | undefined {
  const count = Math.floor(samples.length / SAMPLE_STRIDE);
  if (count === 0) return undefined;
  let x = 0;
  let z = 0;
  for (let i = 0; i < count; i++) {
    x += samples[i * SAMPLE_STRIDE];
    z += samples[i * SAMPLE_STRIDE + 2];
  }
  return { x: x / count, z: z / count };
}

/** 场景分析：包围盒、地面高度图、视角高度与起始位姿（R3.7）。 */
export function analyzeScene(mesh: SplatMesh, root: THREE.Object3D, options: AnalysisOptions = {}): SceneAnalysis {
  root.updateMatrixWorld(true);
  const full = mesh.getBoundingBox(true).applyMatrix4(root.matrixWorld);
  const bounds: Bounds = { min: [full.min.x, full.min.y, full.min.z], max: [full.max.x, full.max.y, full.max.z] };

  const samples = collectSamples(mesh, root, options.maxSamples ?? 300_000);
  const robust = robustBounds(samples, options.lowFraction, options.highFraction) ?? bounds;
  const floor = buildFloorMap(samples, robust);
  const floorReliable = isFloorReliable(floor);
  const walkBounds = floorReliable ? floor.walkBounds : null;
  const resolved = resolveStart(robust, floor, {
    eyeHeight: options.eyeHeight,
    start: options.start
      ? {
          position: options.start.position,
          yaw: degToRad(options.start.yawDeg),
          pitch: degToRad(options.start.pitchDeg),
        }
      : undefined,
    centroid: centroidXZ(samples),
    walkBounds,
  });

  return {
    bounds,
    robustBounds: robust,
    floor,
    floorReliable,
    tiltDeg: floor.tiltDeg,
    walkBounds,
    eyeHeight: resolved.eyeHeight,
    start: resolved.start,
    sampleCount: Math.floor(samples.length / SAMPLE_STRIDE),
  };
}
