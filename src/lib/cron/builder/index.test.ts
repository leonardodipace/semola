import { describe, expect, test } from "bun:test";
import { EmptyListError, OutOfBoundError } from "../errors.js";
import { cronJobBuilder, list, range, step } from "./index.js";

describe("Cron Expression Builder", () => {
  describe("Custom expressions", () => {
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
