import type { DialectSpec, NextPlaceholder, SqlValueType } from "./types.js";

export class PlaceholderGenerator {
  private index = 0;

  public constructor(private spec: DialectSpec) {}

  public next(valueType?: SqlValueType) {
    this.index += 1;

    const placeholder = this.spec.formatPlaceholder(this.index);

    if (!valueType) return placeholder;

    return (
      this.spec.formatColumnPlaceholder?.(placeholder, valueType) ?? placeholder
    );
  }

  public asFn(): NextPlaceholder {
    return (valueType) => this.next(valueType);
  }
}
