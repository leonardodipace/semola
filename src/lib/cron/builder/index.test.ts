import { describe, expect, test } from "bun:test";
import { EmptyListError, OutOfBoundError } from "../errors.js";
import { any, cronJobBuilder, list, number, range, step } from "./index.js";
import { Month, WeekDay } from "./types.js";

describe("Cron Expression Builder", () => {
  describe("Custom expressions", () => {
    test("should emit 'any' and plain number fields", () => {
      const anyExpr = cronJobBuilder((b) =>
        b.minute(any()).hour(any()).day(any()).month(any()).weekday(any()),
      );
      const numberExpr = cronJobBuilder((b) =>
        b
          .minute(number(19))
          .hour(number(20))
          .day(number(3))
          .month(number(Month.jul))
          .weekday(number(WeekDay.thu)),
      );

      expect(anyExpr).toEqual("* * * * *");
      expect(numberExpr).toEqual("19 20 3 7 4");
    });

    describe("List", () => {
      test("should emit a more complex list", () => {
        const expr = cronJobBuilder((b) =>
          b
            .minute(list((l) => l.number(2).number(4).number(6)))
            .month(list((l) => l.range({ min: 2, max: 4 }).number(10)))
            .weekday(list((l) => l.step({ step: 2 }).number(3))),
        );

        expect(expr.split(" ")).toHaveLength(5);
        expect(expr).toEqual("2,4,6 * * 2-4,10 */2,3");
      });

      test("should raise an error for empty list", () => {
        function emptyList() {
          cronJobBuilder((b) => b.month(list((l) => l)));
        }

        expect(emptyList).toThrow(EmptyListError);
      });
    });

    describe("Range", () => {
      test("should raise an error if range bounds are incorrect", () => {
        function inner() {
          cronJobBuilder((b) => b.hour(range({ min: 12, max: 1 })));
        }

        expect(inner).toThrow(OutOfBoundError);
      });
    });

    describe("Step", () => {
      test("should emit a 'step' expression with a range", () => {
        const expr = cronJobBuilder((b) =>
          b.day(step({ step: 2, range: { min: 1, max: 3 } })),
        );

        expect(expr.split(" ")).toHaveLength(5);
        expect(expr).toEqual("* * 1-3/2 * *");
      });

      test("should emit a 'step' expression with only the minimum value for its range", () => {
        const expr = cronJobBuilder((b) =>
          b.day(step({ step: 2, range: { min: 1 } })),
        );

        expect(expr).toEqual("* * 1/2 * *");
      });

      test("should emit a step over a range where min and max are both zero", () => {
        const expr = cronJobBuilder((b) =>
          b.minute(step({ step: 1, range: { min: 0, max: 0 } })),
        );

        expect(expr).toEqual("0-0/1 * * * *");
      });

      test("should raise an error if the step's range bounds are incorrect", () => {
        function inner() {
          cronJobBuilder((b) =>
            b.minute(step({ step: 3, range: { min: 10, max: 1 } })),
          );
        }

        function zeroMax() {
          cronJobBuilder((b) =>
            b.minute(step({ step: 1, range: { min: 5, max: 0 } })),
          );
        }

        expect(inner).toThrow(OutOfBoundError);
        expect(zeroMax).toThrow(OutOfBoundError);
      });

      test("should raise an error if the step value is zero", () => {
        function zeroStepWithoutRange() {
          cronJobBuilder((b) => b.minute(step({ step: 0 })));
        }

        function zeroStepWithRange() {
          cronJobBuilder((b) => b.minute(step({ step: 0, range: { min: 1 } })));
        }

        expect(zeroStepWithoutRange).toThrow(OutOfBoundError);
        expect(zeroStepWithRange).toThrow(OutOfBoundError);
      });
    });
  });
});
