// 快捷鍵：讀 Premiere 的 .kys（這裡用自己寫的小範例，不是任何人的真檔案）
import { describe, expect, it } from "vitest";
import { DEFAULT_BINDINGS, actionFor, bindingKey, formatBinding, loadShortcuts, parseKys, saveShortcuts, virtualKeyToCode } from "../lib/shortcuts";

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
    expect(r.found.sort()).toEqual(["merge", "nextCuePlay", "prevCuePlay", "split", "togglePlay", "undo"].sort());
    expect(r.bindings.prevCuePlay).toEqual([{ code: "KeyA", mod: false, alt: false, shift: false, ctrl: false }]);
    expect(r.bindings.nextCuePlay.map((b) => b.code)).toEqual(["KeyS", "ArrowDown"]);
    // S 已經是下一句，timeline 裡的 set in 不能再用 S；setStart 沒從檔案讀到，用預設 I/Q
    expect(r.bindings.setStart.map((b) => b.code)).toEqual(["KeyI", "KeyQ"]);
    // 檔案沒設定的 K（停止）用預設
    expect(r.bindings.stop).toEqual(DEFAULT_BINDINGS.stop);
  });

  it("按鍵找到動作（Mac：⌘ 是 mod）", () => {
    const { bindings } = parseKys(SAMPLE);
    expect(actionFor(press("KeyS"), bindings, true)).toBe("nextCuePlay");
    expect(actionFor(press("ArrowDown", { meta: true, alt: true }), bindings, true)).toBe("nextCuePlay");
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

  it("Premiere 的加標記（cmd.set.marker）和跳到上／下一個標記對到這裡的標記", () => {
    const kys = `<?xml version="1.0"?><PremiereData Version="3"><shortcuts><platform>macintosh</platform><context.global>
${item(0, "cmd.set.marker", ch("m"))}
${item(1, "cmd.marker.gotomarker.previous", ch("a"), { opt: true, shift: true })}
${item(2, "cmd.marker.gotomarker.next", ch("s"), { opt: true, shift: true })}
</context.global></shortcuts></PremiereData>`;
    const { bindings } = parseKys(kys);
    expect(actionFor(press("KeyM"), bindings, true)).toBe("toggleMark");
    expect(actionFor(press("KeyA", { alt: true, shift: true }), bindings, true)).toBe("prevMark");
    expect(actionFor(press("KeyS", { alt: true, shift: true }), bindings, true)).toBe("nextMark");
  });

  it("不是 .kys 會說清楚", () => {
    expect(() => parseKys("<hello/>")).toThrow("不是 Premiere");
    expect(() => parseKys("not xml")).toThrow();
  });
});

describe("快速校對的鍵", () => {
  it("預設鍵：A、S 上下句，M 標記，Shift+A／S 上下標記，< > 速度，D 聽前後，F 沒問題，而且沒有兩個動作用同一個鍵", () => {
    const sigs = Object.values(DEFAULT_BINDINGS).flatMap((bs) => bs.map(bindingKey));
    expect(new Set(sigs).size).toBe(sigs.length);
    expect(actionFor(press("KeyA"), DEFAULT_BINDINGS, false)).toBe("prevCuePlay");
    expect(actionFor(press("KeyS"), DEFAULT_BINDINGS, false)).toBe("nextCuePlay");
    expect(actionFor(press("KeyM"), DEFAULT_BINDINGS, false)).toBe("toggleMark");
    expect(actionFor(press("KeyM", { alt: true }), DEFAULT_BINDINGS, false)).toBe("merge");
    expect(actionFor(press("KeyS", { shift: true }), DEFAULT_BINDINGS, false)).toBe("nextMark");
    expect(actionFor(press("Period", { shift: true }), DEFAULT_BINDINGS, false)).toBe("speedUp");
    expect(actionFor(press("KeyF"), DEFAULT_BINDINGS, false)).toBe("acceptSuggestion");
    expect(actionFor(press("Enter", { ctrl: true }), DEFAULT_BINDINGS, false)).toBe("acceptSuggestion");
  });

  it("舊的存檔有已經拿掉的動作（選版本）：不讀進來，也不佔住按鍵", () => {
    const k = (code: string) => ({ code, mod: false, alt: false, shift: false, ctrl: false });
    localStorage.setItem("atsub.shortcuts", JSON.stringify({ name: "舊.kys", bindings: { pick1: [k("KeyF")], keepOriginal: [k("KeyG")] }, found: ["pick1"] }));
    const got = loadShortcuts()!;
    expect(Object.keys(got.bindings)).not.toContain("pick1");
    expect(got.found).toEqual([]);
    expect(actionFor(press("KeyF"), got.bindings, false)).toBe("acceptSuggestion");
    localStorage.removeItem("atsub.shortcuts");
  });

  it("舊的 .kys 存檔沒有新動作：補預設鍵，但不搶存檔已經用掉的鍵", () => {
    // 舊版存檔：Premiere 的上一個／下一個剪輯點存成「上一句」「下一句」（不播放）
    const k = (code: string, m: Record<string, boolean> = {}) => ({ code, mod: false, alt: false, shift: false, ctrl: false, ...m });
    const old = { prevCue: [k("KeyA")], nextCue: [k("KeyS"), k("ArrowDown")], togglePlay: [k("Space")], merge: [k("KeyM", { alt: true })] };
    saveShortcuts({ name: "舊的.kys", bindings: old as unknown as ReturnType<typeof parseKys>["bindings"], found: ["prevCue", "nextCue", "togglePlay", "merge"] });
    const loaded = loadShortcuts()!;
    // 檔案裡的 A／S 搬到「上一句、下一句並播放」，↑↓ 留給不播放的上一句、下一句；M 沒被用掉，標記用 M
    expect(loaded.bindings.prevCuePlay.map((b) => b.code)).toEqual(["KeyA"]);
    expect(loaded.bindings.nextCuePlay.map((b) => b.code)).toEqual(["KeyS"]);
    expect(loaded.bindings.prevCue.map((b) => b.code)).toEqual(["ArrowUp"]);
    expect(loaded.found).toContain("prevCuePlay");
    expect(loaded.bindings.toggleMark.map((b) => b.code)).toEqual(["KeyM"]);
    saveShortcuts(null);
  });
});
