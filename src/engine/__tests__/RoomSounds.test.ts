import { describe, expect, it } from "vitest";
import { DEFAULT_RADIUS, MAX_VOLUME, soundVolume } from "../RoomSounds";

describe("soundVolume", () => {
  it("半径内按距离二次衰减：靠近才听得清", () => {
    expect(soundVolume(0, 20, MAX_VOLUME)).toBeCloseTo(MAX_VOLUME);
    expect(soundVolume(5, 20, MAX_VOLUME)).toBeCloseTo(MAX_VOLUME * 0.75 * 0.75);
    expect(soundVolume(10, 20, MAX_VOLUME)).toBeCloseTo(MAX_VOLUME * 0.25);
    expect(soundVolume(15, 20, MAX_VOLUME)).toBeCloseTo(MAX_VOLUME * 0.0625);
  });

  it("到半径处归零，出了半径听不见", () => {
    expect(soundVolume(20, 20, MAX_VOLUME)).toBe(0);
    expect(soundVolume(35, 20, MAX_VOLUME)).toBe(0);
  });

  it("半径为零或负数时没有声音", () => {
    expect(soundVolume(5, 0, MAX_VOLUME)).toBe(0);
    expect(soundVolume(5, -3, MAX_VOLUME)).toBe(0);
  });

  it("没有 distance 的声音也有半径（不是整间屋都响）", () => {
    expect(DEFAULT_RADIUS).toBeGreaterThan(0);
    expect(soundVolume(DEFAULT_RADIUS * 2, DEFAULT_RADIUS, MAX_VOLUME)).toBe(0);
    expect(soundVolume(1, DEFAULT_RADIUS, MAX_VOLUME)).toBeGreaterThan(0);
  });
});
