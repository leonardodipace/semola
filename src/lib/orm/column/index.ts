import { OrmError } from "../errors.js";
import type {
  ArrayElementBuilder,
  ArrayElementType,
  ColumnBuilder,
  ColumnBuilderState,
  ColumnRuntimeValueMap,
  ColumnType,
  DateColumnOptions,
  EnumColumnOptions,
} from "./types.js";

const sqlLiteral = (value: unknown) => {
  if (value === null) {
    return "NULL";
  }

  if (value === undefined) {
    throw new OrmError("dbDefault cannot be undefined");
  }

  if (typeof value === "boolean") {
    if (value) {
      return "TRUE";
    }

    return "FALSE";
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new OrmError("dbDefault number must be finite");
    }

    return String(value);
  }

  if (value instanceof Date) {
    return `'${value.toISOString()}'`;
  }

  if (typeof value === "string") {
    return `'${value.replaceAll("'", "''")}'`;
  }

  return `'${JSON.stringify(value).replaceAll("'", "''")}'`;
};

const sqlJsonLiteral = (value: unknown) => {
  if (value === null) {
    return "NULL";
  }

  if (value === undefined) {
    throw new OrmError("dbDefault cannot be undefined");
  }

  return `'${JSON.stringify(value).replaceAll("'", "''")}'`;
};

const dbDefaultLiteral = (type: ColumnType, value: unknown) => {
  if (type === "json") {
    return sqlJsonLiteral(value);
  }

  if (type === "jsonb") {
    return sqlJsonLiteral(value);
  }

  if (type === "array") {
    throw new OrmError(
      'Array columns take .dbDefault(sql, { as: "sql" }) or .default(fn)',
    );
  }

  return sqlLiteral(value);
};

const createColumnBuilder = <
  TType extends ColumnType,
  TNullable extends boolean,
  TPrimaryKey extends boolean,
  TUnique extends boolean,
  THasDefault extends boolean,
  TValue extends ColumnRuntimeValueMap[TType],
>(
  column: ColumnBuilderState<
    TType,
    TNullable,
    TPrimaryKey,
    TUnique,
    THasDefault,
    TValue
  >,
): ColumnBuilder<
  TType,
  TNullable,
  TPrimaryKey,
  TUnique,
  THasDefault,
  TValue
> => {
  const primaryKey: ColumnBuilder<
    TType,
    TNullable,
    TPrimaryKey,
    TUnique,
    THasDefault,
    TValue
  >["primaryKey"] = () => {
    return createColumnBuilder<
      TType,
      false,
      true,
      TUnique,
      THasDefault,
      TValue
    >({
      ...column,
      _meta: {
        ...column._meta,
        isNullable: false,
        isPrimaryKey: true,
      },
    });
  };

  const notNull: ColumnBuilder<
    TType,
    TNullable,
    TPrimaryKey,
    TUnique,
    THasDefault,
    TValue
  >["notNull"] = () => {
    return createColumnBuilder<
      TType,
      false,
      TPrimaryKey,
      TUnique,
      THasDefault,
      TValue
    >({
      ...column,
      _meta: {
        ...column._meta,
        isNullable: false,
      },
    });
  };

  const nullable = (() => {
    if (column._meta.isPrimaryKey) {
      return createColumnBuilder<
        TType,
        false,
        TPrimaryKey,
        TUnique,
        THasDefault,
        TValue
      >({
        ...column,
        _meta: {
          ...column._meta,
          isNullable: false,
        },
      });
    }

    return createColumnBuilder<
      TType,
      true,
      TPrimaryKey,
      TUnique,
      THasDefault,
      TValue
    >({
      ...column,
      _meta: {
        ...column._meta,
        isNullable: true,
      },
    });
  }) as ColumnBuilder<
    TType,
    TNullable,
    TPrimaryKey,
    TUnique,
    THasDefault,
    TValue
  >["nullable"];

  const unique: ColumnBuilder<
    TType,
    TNullable,
    TPrimaryKey,
    TUnique,
    THasDefault,
    TValue
  >["unique"] = () => {
    return createColumnBuilder<
      TType,
      TNullable,
      TPrimaryKey,
      true,
      THasDefault,
      TValue
    >({
      ...column,
      _meta: {
        ...column._meta,
        isUnique: true,
      },
    });
  };

  const defaultHandler: ColumnBuilder<
    TType,
    TNullable,
    TPrimaryKey,
    TUnique,
    THasDefault,
    TValue
  >["default"] = (value) => {
    return createColumnBuilder<
      TType,
      TNullable,
      TPrimaryKey,
      TUnique,
      true,
      TValue
    >({
      ...column,
      _meta: {
        ...column._meta,
        hasDefault: true,
        default: value,
      },
    });
  };

  const dbDefault = ((
    value: TValue | string,
    options?: { as?: "value" | "sql" },
  ) => {
    if (options?.as === "sql") {
      const sql = String(value).trim();

      if (!sql) {
        throw new OrmError(`Column ${column.sqlName} has an empty dbDefault`);
      }

      if (sql.includes(";")) {
        throw new OrmError(
          `Column ${column.sqlName} dbDefault SQL must be a single expression (no ";")`,
        );
      }

      if (sql.includes("--")) {
        throw new OrmError(
          `Column ${column.sqlName} dbDefault SQL cannot contain "--" comments`,
        );
      }

      if (sql.includes("/*")) {
        throw new OrmError(
          `Column ${column.sqlName} dbDefault SQL cannot contain "/*" comments`,
        );
      }

      return createColumnBuilder<
        TType,
        TNullable,
        TPrimaryKey,
        TUnique,
        true,
        TValue
      >({
        ...column,
        _meta: {
          ...column._meta,
          hasDefault: true,
          dbDefault: sql,
        },
      });
    }

    return createColumnBuilder<
      TType,
      TNullable,
      TPrimaryKey,
      TUnique,
      true,
      TValue
    >({
      ...column,
      _meta: {
        ...column._meta,
        hasDefault: true,
        dbDefault: dbDefaultLiteral(column.type, value),
      },
    });
  }) as ColumnBuilder<
    TType,
    TNullable,
    TPrimaryKey,
    TUnique,
    THasDefault,
    TValue
  >["dbDefault"];

  const onUpdate: ColumnBuilder<
    TType,
    TNullable,
    TPrimaryKey,
    TUnique,
    THasDefault,
    TValue
  >["onUpdate"] = (value) => {
    return createColumnBuilder<
      TType,
      TNullable,
      TPrimaryKey,
      TUnique,
      THasDefault,
      TValue
    >({
      ...column,
      _meta: {
        ...column._meta,
        onUpdate: value,
      },
    });
  };

  const referencesBuilder = (tableColumn: () => { sqlName: string }) => {
    return createColumnBuilder<
      TType,
      TNullable,
      TPrimaryKey,
      TUnique,
      THasDefault,
      TValue
    >({
      ...column,
      references: {
        tableColumn,
      },
    });
  };

  const references: ColumnBuilder<
    TType,
    TNullable,
    TPrimaryKey,
    TUnique,
    THasDefault,
    TValue
  >["references"] = referencesBuilder;

  references.tableColumn = column.references?.tableColumn;

  return {
    ...column,
    primaryKey,
    notNull,
    nullable,
    unique,
    default: defaultHandler,
    onUpdate,
    dbDefault,
    references,
  };
};

const createBaseColumn = <
  TType extends ColumnType,
  TValue extends ColumnRuntimeValueMap[TType] = ColumnRuntimeValueMap[TType],
>(
  sqlName: string,
  type: TType,
  extra?: Partial<ColumnBuilderState<TType, true, false, false, false, TValue>>,
) => {
  const column: ColumnBuilderState<TType, true, false, false, false, TValue> = {
    ...extra,
    sqlName,
    type,
    _meta: {
      isNullable: true,
      isPrimaryKey: false,
      isUnique: false,
      hasDefault: false,
    },
  };

  return createColumnBuilder<TType, true, false, false, false, TValue>(column);
};

export const string = (sqlName: string): ColumnBuilder<"string"> => {
  return createBaseColumn(sqlName, "string");
};

export const uuid = (sqlName: string): ColumnBuilder<"string"> => {
  return createBaseColumn(sqlName, "string", { sqlType: "uuid" });
};

export const number = (sqlName: string): ColumnBuilder<"number"> => {
  return createBaseColumn(sqlName, "number");
};

export const integer = (sqlName: string): ColumnBuilder<"number"> => {
  return createBaseColumn(sqlName, "number", { sqlType: "integer" });
};

export const bigint = (sqlName: string): ColumnBuilder<"number"> => {
  return createBaseColumn(sqlName, "number", { sqlType: "bigint" });
};

export const boolean = (sqlName: string): ColumnBuilder<"boolean"> => {
  return createBaseColumn(sqlName, "boolean");
};

// Postgres timestamps keep at most microseconds.
const MAX_DATE_PRECISION = 6;

const isDatePrecision = (precision: number) => {
  if (!Number.isInteger(precision)) return false;
  if (precision < 0) return false;

  return precision <= MAX_DATE_PRECISION;
};

export const date = (
  sqlName: string,
  options?: DateColumnOptions,
): ColumnBuilder<"date"> => {
  const precision = options?.precision;

  if (precision !== undefined) {
    if (!isDatePrecision(precision)) {
      throw new OrmError(
        `date(${sqlName}) precision must be an integer from 0 to ${MAX_DATE_PRECISION}`,
      );
    }
  }

  return createBaseColumn(sqlName, "date", { precision });
};

export const enumType = <const TValues extends readonly string[]>(
  sqlName: string,
  values: TValues,
  options?: EnumColumnOptions,
): ColumnBuilder<"enum", true, false, false, false, TValues[number]> => {
  return createBaseColumn<"enum", TValues[number]>(sqlName, "enum", {
    enumValues: values,
    pgType: options?.pgType,
  });
};

export const json = <T = unknown>(
  sqlName: string,
): ColumnBuilder<"json", true, false, false, false, T> => {
  return createBaseColumn<"json", T>(sqlName, "json");
};

export const jsonb = <T = unknown>(
  sqlName: string,
): ColumnBuilder<"jsonb", true, false, false, false, T> => {
  return createBaseColumn<"jsonb", T>(sqlName, "jsonb");
};

export const array = <
  TType extends ArrayElementType,
  TValue extends ColumnRuntimeValueMap[TType],
>(
  element: ArrayElementBuilder<TType, TValue>,
): ColumnBuilder<"array", true, false, false, false, TValue[]> => {
  const meta = element._meta;
  const modified = [
    !meta.isNullable,
    meta.isPrimaryKey,
    meta.isUnique,
    meta.hasDefault,
    meta.onUpdate !== undefined,
    element.references.tableColumn !== undefined,
  ];

  // The element only supplies a type; constraints and defaults belong on the array.
  if (modified.includes(true)) {
    throw new OrmError(
      `array(${element.sqlName}) takes a plain element builder; put modifiers on the array`,
    );
  }

  return createBaseColumn<"array", TValue[]>(element.sqlName, "array", {
    element: {
      type: element.type,
      sqlType: element.sqlType,
      precision: element.precision,
      enumValues: element.enumValues?.map(String),
      pgType: element.pgType,
    },
  });
};
