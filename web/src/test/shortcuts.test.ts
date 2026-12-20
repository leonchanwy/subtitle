// 快捷鍵：讀 Premiere 的 .kys（這裡用自己寫的小範例，不是任何人的真檔案）
import { describe, expect, it } from "vitest";
import { DEFAULT_BINDINGS, actionFor, formatBinding, parseKys, virtualKeyToCode } from "../lib/shortcuts";

const ch = (c: string) => String(0x80000000 + c.charCodeAt(0));
const item = (i: number, cmd: string, vk: string, mods: Record<string, boolean> = {}) =>
  `<item.${i}><commandname>${cmd}</commandname><virtualkey>${vk}</virtualkey>${Object.entries(mods)
    .map(([k, v]) => `<modifier.${k}>${v}</modifier.${k}>`)
    .join("")}</item.${i}>`;

const SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<PremiereData Version="3"><shortcuts><platform>macintosh</platform>
<context.global>
${item(0, "cmd.transport.toggleplay", "1")}
${item(1, "cmd.tlnav.prev.edit", ch("a"))}
${item(2, "cmd.tlnav.next.edit", ch("s"))}
${item(3, "cmd.sequence.razorateditline", ch("k"), { command: true })}
${item(4, "cmd.caption.edit.merge", ch("m"), { opt: true })}
${item(5, "cmd.unknown.thing", ch("z"))}
${item(6, "cmd.edit.undo", ch("z"), { command: true })}
</context.global>
<context.timeline>
${item(0, "cmd.tlnav.next.edit", "45", { opt: true, command: true })}
${item(1, "cmd.common.setin", ch("s"))}
</context.timeline>
</shortcuts></PremiereData>`;

const press = (code: string, m: { meta?: boolean; alt?: boolean; shift?: boolean; ctrl?: boolean } = {}) => ({
  code,
  metaKey: !!m.meta,
  altKey: !!m.alt,
  shiftKey: !!m.shift,
  ctrlKey: !!m.ctrl,
});

describe("讀 Premiere 的 .kys", () => {
  it("對應到網頁上的動作，同一個鍵只給第一個動作", () => {
    const r = parseKys(SAMPLE);
    expect(r.platform).toBe("macintosh");
    expect(r.found.sort()).toEqual(["merge", "nextCue", "prevCue", "split", "togglePlay", "undo"].sort());
    expect(r.bindings.prevCue).toEqual([{ code: "KeyA", mod: false, alt: false, shift: false, ctrl: false }]);
    expect(r.bindings.nextCue.map((b) => b.code)).toEqual(["KeyS", "ArrowDown"]);
    // S 已經是下一句，timeline 裡的 set in 不能再用 S；setStart 沒從檔案讀到，用預設 I/Q
    expect(r.bindings.setStart.map((b) => b.code)).toEqual(["KeyI", "KeyQ"]);
    // 檔案沒設定的 K（停止）用預設
    expect(r.bindings.stop).toEqual(DEFAULT_BINDINGS.stop);
  });

  it("按鍵找到動作（Mac：⌘ 是 mod）", () => {
    const { bindings } = parseKys(SAMPLE);
    expect(actionFor(press("KeyS"), bindings, true)).toBe("nextCue");
    expect(actionFor(press("ArrowDown", { meta: true, alt: true }), bindings, true)).toBe("nextCue");
    expect(actionFor(press("KeyK", { meta: true }), bindings, true)).toBe("split");
    expect(actionFor(press("KeyK"), bindings, true)).toBe("stop");
    expect(actionFor(press("Space"), bindings, true)).toBe("togglePlay");
    expect(actionFor(press("KeyX"), bindings, true)).toBeNull();
  });

  it("Windows 上 Ctrl 當 mod", () => {
    expect(actionFor(press("KeyZ", { ctrl: true }), DEFAULT_BINDINGS, false)).toBe("undo");
    expect(actionFor(press("KeyZ", { ctrl: true, shift: true }), DEFAULT_BINDINGS, false)).toBe("redo");
    expect(actionFor(press("KeyZ", { meta: true }), DEFAULT_BINDINGS, false)).toBeNull();
  });

  it("顯示按鍵", () => {
    expect(formatBinding({ code: "KeyK", mod: true }, true)).toBe("⌘K");
    expect(formatBinding({ code: "ArrowDown", mod: true, alt: true }, true)).toBe("⌥⌘↓");
    expect(formatBinding({ code: "KeyK", mod: true }, false)).toBe("Ctrl+K");
    expect(formatBinding({ code: "Space" }, true)).toBe("空白鍵");
  });

  it("virtualkey", () => {
    expect(virtualKeyToCode(0x80000000 + "a".charCodeAt(0))).toBe("KeyA");
    expect(virtualKeyToCode(0x80000000 + "2".charCodeAt(0))).toBe("Digit2");
    expect(virtualKeyToCode(45)).toBe("ArrowDown");
    expect(virtualKeyToCode(999)).toBeNull();
  });

  it("不是 .kys 會說清楚", () => {
    expect(() => parseKys("<hello/>")).toThrow("不是 Premiere");
    expect(() => parseKys("not xml")).toThrow();
  });
});
