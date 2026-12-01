import type { Column } from "../column/types.js";
import type { DialectSpec, NextPlaceholder } from "./types.js";

export class PlaceholderGenerator {
  private index = 0;

  public constructor(private spec: DialectSpec) {}

  public next(column?: Column) {
    this.index += 1;

    const placeholder = this.spec.formatPlaceholder(this.index);

    if (!column) return placeholder;

    return (
      this.spec.formatColumnPlaceholder?.(placeholder, column) ?? placeholder
    );
  }

  public asFn(): NextPlaceholder {
    return (column) => this.next(column);
  }
}
