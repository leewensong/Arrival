/**
 * 房间里的声音（arrival.space 的 CustomSoundEntity）：
 * 按与听者的距离调音量，走远就停下；浏览器要求先有用户操作才允许播放，
 * 所以第一次 play() 被拒时，等用户第一次交互后自动重试。
 */
import * as THREE from "three";
import type { Quat, RoomSound, Vec3 } from "../lib/rooms";

/** 声音的最大音量 */
export const MAX_VOLUME = 0.8;
/**
 * 数据里没有 distance 时的默认可听半径。
 * arrival.space 上显式给过的值是 20–45 米，这里取 25 米：没有半径的声音也不该整间屋都响。
 */
export const DEFAULT_RADIUS = 25;

/**
 * 听者到声音的距离对应的音量。
 * radius 是可听半径：半径内按距离二次衰减（靠近才听得清），到半径处归零。
 */
export function soundVolume(distance: number, radius: number, max: number): number {
  if (radius <= 0) return 0;
  if (distance >= radius) return 0;
  const near = 1 - distance / radius;
  return max * near * near;
}

interface Voice {
  audio: HTMLAudioElement;
  /** 世界坐标里的位置 */
  position: THREE.Vector3;
  /** 可听半径（米）：超过就听不见 */
  radius: number;
  playing: boolean;
}

export interface RoomSoundsOptions {
  /** 房间的世界变换：声音位置是空间坐标，要按它换算到世界坐标 */
  transform?: { position: Vec3; quaternion: Quat; scale: number };
  /** 最大音量 */
  maxVolume?: number;
}

export class RoomSounds {
  private readonly voices: Voice[] = [];
  /** 浏览器拦下了自动播放 */
  private blocked = false;
  /** 用户已经有过交互，可以再试一次播放 */
  private unlocked = false;
  private readonly maxVolume: number;

  constructor(sounds: readonly RoomSound[], options: RoomSoundsOptions = {}) {
    this.maxVolume = options.maxVolume ?? MAX_VOLUME;
    const transform = options.transform;
    const quat = transform ? new THREE.Quaternion().fromArray(transform.quaternion) : null;
    const origin = transform ? new THREE.Vector3(...transform.position) : null;
    for (const sound of sounds) {
      const audio = new Audio(sound.url);
      audio.preload = "auto";
      audio.loop = sound.loop;
      audio.volume = 0;
      const position = new THREE.Vector3(...sound.position);
      if (quat && origin) {
        position.applyQuaternion(quat).multiplyScalar(transform!.scale).add(origin);
      }
      this.voices.push({ audio, position, radius: sound.distance ?? DEFAULT_RADIUS, playing: false });
    }
    if (this.voices.length > 0 && typeof window !== "undefined") {
      window.addEventListener("pointerdown", this.onGesture, { passive: true });
      window.addEventListener("keydown", this.onGesture, { passive: true });
    }
  }

  /** 每帧调用：按听者位置算音量，起停播放。 */
  update(listener: THREE.Vector3): void {
    for (const voice of this.voices) {
      const volume = soundVolume(listener.distanceTo(voice.position), voice.radius, this.maxVolume);
      voice.audio.volume = volume;
      if (volume > 0.01) {
        if (!voice.playing && (!this.blocked || this.unlocked)) this.play(voice);
      } else if (voice.playing) {
        voice.audio.pause();
        voice.playing = false;
      }
    }
  }

  private play(voice: Voice): void {
    voice.playing = true;
    voice.audio.play().catch(() => {
      // 还没允许自动播放：等用户第一次交互后再试
      voice.playing = false;
      this.blocked = true;
    });
  }

  private readonly onGesture = (): void => {
    if (typeof window === "undefined") return;
    window.removeEventListener("pointerdown", this.onGesture);
    window.removeEventListener("keydown", this.onGesture);
    this.unlocked = true;
    this.blocked = false;
  };

  dispose(): void {
    if (typeof window !== "undefined") {
      window.removeEventListener("pointerdown", this.onGesture);
      window.removeEventListener("keydown", this.onGesture);
    }
    for (const voice of this.voices) {
      voice.audio.pause();
      voice.audio.removeAttribute("src");
      voice.playing = false;
    }
    this.voices.length = 0;
  }
}
