import { describe, expect, it } from "vitest";
import type { LogEvent } from "../../src/core/logapi";
import { Joiner, joinSplit } from "../../src/core/split";
import {
  ago,
  amAccess,
  type FakeEvent,
  fragment,
  idmConfig,
  idmCore,
  split,
} from "../fixtures/logs";

const entry = (e: FakeEvent) => ({ event: e as LogEvent, line: JSON.stringify(e) });
const read = (events: readonly FakeEvent[]) => {
  const joiner = new Joiner();
  const out = [...joinSplit(events.map(entry), joiner)].map((e) => e.event);
  return { out, joined: joiner.joined };
};
const save = (at: string, n: number) =>
  idmConfig(at, "repo.ds", { mapping: "x".repeat(40), n }, { mapping: "y".repeat(40), n: n + 1 });

describe("split entries (ADR 0027)", () => {
  it("puts the halves together in either order, with other events between them", () => {
    const whole = save(ago(5), 1);
    const [a, b] = split(whole, 0.4, 20);
    for (const halves of [
      [a, b],
      [b, a],
    ] as const) {
      const other = amAccess(ago(5));
      const { out, joined } = read([halves[0], other, halves[1]]);
      expect(joined).toBe(1);
      expect(out).toEqual([other, whole]);
    }
  });

  it("leaves other events alone: JSON ones, idm-core's text, and a text that is whole JSON", () => {
    const text: FakeEvent = { ...fragment(ago(3)), payload: '{"eventName":"X"}' };
    const events = [amAccess(ago(5)), ...idmCore(ago(4), "INFO"), text];
    expect(read(events)).toEqual({ out: events, joined: 0 });
  });

  it("gives halves without a partner back as they are, at the end", () => {
    const [a] = split(save(ago(5), 1));
    const after = amAccess(ago(4));
    expect(read([a, fragment(ago(4)), after])).toEqual({
      out: [after, a, fragment(ago(4))],
      joined: 0,
    });
  });

  it("never joins halves of different sources, or more than 5 seconds apart", () => {
    const [a, b] = split(save(ago(5), 1));
    expect(read([a, { ...b, source: "am-config" }]).joined).toBe(0);
    expect(read(split(save(ago(5), 1), 0.5, 5000)).joined).toBe(1);
    expect(read(split(save(ago(5), 1), 0.5, 5001)).joined).toBe(0);
  });

  it("never mixes two saves of one object: the nearest half, or none", () => {
    const first = save(ago(5), 1);
    const second = save(ago(5, -2), 1);
    const [a1, b1] = split(first);
    const [a2, b2] = split(second);
    // Cut at the same place, the halves of one fit the other's as well.
    expect(() => JSON.parse(`${a1.payload}${b2.payload}`)).not.toThrow();
    for (const order of [
      [a1, b1, a2, b2],
      [a1, a2, b1, b2],
      [a2, a1, b2, b1],
      [a2, a1, b1, b2],
    ]) {
      const { out, joined } = read(order);
      expect(joined).toBe(2);
      expect(out).toHaveLength(2);
      expect(out).toEqual(expect.arrayContaining([first, second]));
    }
    // Stored at the same moment, nothing says which belongs to which.
    const at = (e: FakeEvent) => ({ ...e, timestamp: ago(5) });
    expect(read([a1, at(a2), b1, at(b2)]).joined).toBe(0);
  });

  it("holds a bounded number of halves, so a source full of text can't fill the memory", () => {
    const joiner = new Joiner();
    let passed = 0;
    for (let i = 0; i < 1000; i++) passed += joiner.push(entry(fragment(ago(5)))).length;
    expect(passed).toBe(800);
    expect(joiner.rest()).toHaveLength(200);
  });
});
