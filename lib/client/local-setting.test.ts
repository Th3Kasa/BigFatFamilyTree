import { afterEach, describe, expect, test, vi } from "vitest";
import { createLocalSetting } from "./local-setting";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("a setting remembered on this device", () => {
  test("null until chosen; a choice is stored and announced", () => {
    const setting = createLocalSetting("test.a");
    expect(setting.snapshot()).toBeNull();
    const onChange = vi.fn();
    const off = setting.subscribe(onChange);
    setting.write("1");
    expect(localStorage.getItem("test.a")).toBe("1");
    expect(setting.snapshot()).toBe("1");
    expect(onChange).toHaveBeenCalledTimes(1);
    off();
    setting.write("0");
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  test("blocked storage: the choice still lasts for this page", () => {
    const setting = createLocalSetting("test.b");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    setting.write("1");
    expect(setting.snapshot()).toBe("1");
  });
});
