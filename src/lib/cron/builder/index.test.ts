import { describe, expect, test } from "bun:test";
import { EmptyListError, OutOfBoundError } from "../errors.js";
import { any, cronJobBuilder, list, number, range, step } from "./index.js";
import { Month, WeekDay } from "./types.js";

describe("Cron Expression Builder", () => {
  test("should emit fields in cron order and default unset fields to any", () => {
    const expr = cronJobBuilder((b) =>
      b
        .weekday(number(WeekDay.thu))
        .month(number(Month.jul))
        .minute(number(19))
        .hour(number(20)),
    );

    expect(expr).toEqual("19 20 * 7 4");
  });

  test("should produce an 'any' expression", () => {
    const expr = cronJobBuilder((b) => b.minute(any()).hour(any()));

    expect(expr).toEqual("* * * * *");
  });

  describe("Range", () => {
    test("should emit an expression with a range", () => {
      const expr = cronJobBuilder((b) =>
        b.hour(range({ min: 12, max: 20 })).weekday(range({ min: 1, max: 3 })),
      );

      expect(expr).toEqual("* 12-20 * * 1-3");
    });

    test("should allow a range with equal bounds", () => {
      const expr = cronJobBuilder((b) => b.minute(range({ min: 0, max: 0 })));

      expect(expr).toEqual("0-0 * * * *");
    });

    test("should raise an error if range bounds are incorrect", () => {
      expect(() =>
        cronJobBuilder((b) => b.hour(range({ min: 12, max: 1 }))),
      ).toThrow(OutOfBoundError);
    });
  });

  describe("Step", () => {
    test("should emit step expressions without range, with range and with only a minimum", () => {
      const expr = cronJobBuilder((b) =>
        b
          .minute(step({ step: 5 }))
          .day(step({ step: 2, range: { min: 1, max: 3 } }))
          .month(step({ step: 2, range: { min: 1 } })),
      );

      expect(expr).toEqual("*/5 * 1-3/2 1/2 *");
    });

    test("should keep a zero max instead of treating it as missing", () => {
      const expr = cronJobBuilder((b) =>
        b.minute(step({ step: 1, range: { min: 0, max: 0 } })),
      );

      expect(expr).toEqual("0-0/1 * * * *");
    });

    test("should raise an error if the step value is zero", () => {
      expect(() => cronJobBuilder((b) => b.minute(step({ step: 0 })))).toThrow(
        OutOfBoundError,
      );
      expect(() =>
        cronJobBuilder((b) => b.minute(step({ step: 0, range: { min: 1 } }))),
      ).toThrow(OutOfBoundError);
    });

    test("should raise an error if the step's range bounds are incorrect", () => {
      expect(() =>
        cronJobBuilder((b) =>
          b.minute(step({ step: 3, range: { min: 10, max: 1 } })),
        ),
      ).toThrow(OutOfBoundError);

      expect(() =>
        cronJobBuilder((b) =>
          b.minute(step({ step: 1, range: { min: 5, max: 0 } })),
        ),
      ).toThrow(OutOfBoundError);
    });
  });

  describe("List", () => {
    test("should join numbers, ranges and steps", () => {
      const expr = cronJobBuilder((b) =>
        b
          .minute(list((l) => l.number(2).number(4).number(6)))
          .month(list((l) => l.range({ min: 2, max: 4 }).number(10)))
          .weekday(list((l) => l.step({ step: 2 }).number(3))),
      );

      expect(expr).toEqual("2,4,6 * * 2-4,10 */2,3");
    });

    test("should raise an error for empty list", () => {
      expect(() => cronJobBuilder((b) => b.month(list((l) => l)))).toThrow(
        EmptyListError,
      );
    });
  });
});
