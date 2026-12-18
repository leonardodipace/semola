import type {
  OrmClientInput,
  SqlClient,
  SqlExecutor,
  SqlTransaction,
} from "../client/types.js";
import type { BaseColumn, Column } from "../column/types.js";
import type { Adapter } from "../dialect/index.js";
import type { Table } from "../table/types.js";

export type HasMany<T extends Table> = {
  _type: "hasMany";
  _table: T;
};

export type HasOne<T extends Table, TKey extends string = string> = {
  _type: "hasOne";
  _table: T;
  _foreignKey: TKey;
};

export type ManyToMany<T extends Table, TThrough extends Table = Table> = {
  _type: "manyToMany";
  _table: T;
  _through: TThrough;
  _from: string;
  _to: string;
};

export type ManyToManyConfig<TThrough extends Table> = {
  through: () => TThrough;
  from: keyof TThrough["columns"] & string;
  to: keyof TThrough["columns"] & string;
};

export type Relation = HasMany<Table> | HasOne<Table> | ManyToMany<Table>;

export type TableRelations = Record<string, Relation>;

export type RelationsFor<T extends Record<string, Table>> = {
  [TTableName in keyof T]?: {
    [key: string]:
      | HasMany<Table>
      | HasOne<Table, keyof T[TTableName]["columns"] & string>
      | ManyToMany<Table>;
  };
};

export type OmitConfig<T extends Record<string, Table>> = {
  [TTableName in keyof T]?: {
    [TColumnName in keyof T[TTableName]["columns"]]?: true;
  };
};

type Prettify<T> = {
  [TKey in keyof T]: T[TKey];
} & {};

type ExactlyOne<T extends Record<PropertyKey, unknown>> = {
  [TKey in keyof T]: {
    [TSelected in TKey]-?: T[TSelected];
  } & {
    [TOmitted in Exclude<keyof T, TKey>]?: never;
  };
}[keyof T];

export type OrmQueryOptions = {
  $skipHooks?: boolean;
};

export type CreateOrmOptions<
  T extends Record<string, Table> = Record<string, Table>,
  R extends RelationsFor<T> = RelationsFor<T>,
  TOmit extends OmitConfig<T> = OmitConfig<T>,
> = {
  client: OrmClientInput;
  tables: T;
  relations?: R;
  omit?: TOmit;
  hooks?: OrmHooksConfig<T, R>;
};

// Matches a table type against all tables to find its key. Bidirectional extends requires an exact match.
type TableKeyByType<
  TTable extends Table,
  TAllTables extends Record<string, Table>,
> = {
  [K in keyof TAllTables]: TAllTables[K] extends TTable
    ? TTable extends TAllTables[K]
      ? K
      : never
    : never;
}[keyof TAllTables];

type RelationsForTableByType<
  TTable extends Table,
  TAllTables extends Record<string, Table>,
  TAllRelations,
> = TableKeyByType<TTable, TAllTables> extends infer K
  ? [K] extends [never]
    ? Record<never, never>
    : K extends keyof TAllRelations
      ? NonNullable<TAllRelations[K]> extends infer R extends TableRelations
        ? R
        : Record<never, never>
      : Record<never, never>
  : Record<never, never>;

type OmitSettingsForTable<
  TTable extends Table,
  TAllTables extends Record<string, Table>,
  TOmit,
> = TableKeyByType<TTable, TAllTables> extends infer K
  ? [K] extends [never]
    ? Record<never, never>
    : K extends keyof TOmit
      ? NonNullable<TOmit[K]>
      : Record<never, never>
  : Record<never, never>;

// A required `true` always hides the column; an optional one (a widened config) may not.
type SurelyOmittedKeys<TSettings> = {
  [K in keyof TSettings]-?: Record<never, never> extends Pick<TSettings, K>
    ? never
    : K;
}[keyof TSettings];

// Raw relations lookup for a table by its JS name key.
export type TableRelationsFor<
  TRelations,
  TTableName extends PropertyKey,
> = TTableName extends keyof TRelations
  ? NonNullable<TRelations[TTableName]>
  : Record<never, never>;

export type ScopeRules<
  T extends Record<string, Table>,
  R extends RelationsFor<T>,
  TContext,
> = {
  [TTableName in keyof T]?: (
    context: TContext,
  ) => TableWhere<T[TTableName], TableRelationsFor<R, TTableName>, T, R>;
};

type TableClients<
  T extends Record<string, Table>,
  R extends RelationsFor<T>,
  TOmit,
> = {
  [TTableName in keyof T]: TableClient<
    T[TTableName],
    TableRelationsFor<R, TTableName>,
    T,
    R,
    TOmit
  >;
};

export type OrmClient<
  T extends Record<string, Table> = Record<string, Table>,
  R extends RelationsFor<T> = RelationsFor<T>,
  TOmit = Record<never, never>,
> = TableClients<T, R, TOmit> & {
  $raw: SqlClient;
  $config: {
    adapter: Adapter;
    tables: T;
  };
  $transaction: <TResult>(
    callback: (tx: TransactionClient<T, R, TOmit>) => Promise<TResult>,
  ) => Promise<TResult>;
  $scope: <TContext>(
    rules: ScopeRules<T, R, TContext>,
  ) => (context: TContext) => ScopedClient<T, R, TOmit>;
  $ping: () => Promise<void>;
};

export type ScopedClient<
  T extends Record<string, Table>,
  R extends RelationsFor<T> = RelationsFor<T>,
  TOmit = Record<never, never>,
> = TableClients<T, R, TOmit> & {
  $transaction: <TResult>(
    callback: (tx: TableClients<T, R, TOmit>) => Promise<TResult>,
  ) => Promise<TResult>;
};

export type TransactionClient<
  T extends Record<string, Table>,
  R extends RelationsFor<T> = RelationsFor<T>,
  TOmit = Record<never, never>,
> = TableClients<T, R, TOmit> & {
  $raw: SqlTransaction;
};

export type StringKeyOf<T extends object> = Extract<keyof T, string>;

export type ObjectEntries<T extends object> = {
  [K in StringKeyOf<T>]: [K, T[K]];
}[StringKeyOf<T>][];

export type OrmTableClients<
  T extends Record<string, Table>,
  R extends RelationsFor<T>,
> = {
  [K in keyof T]: TableClient<T[K], TableRelationsFor<R, K>>;
};

type ColumnRuntimeValue<T extends Column> =
  T extends BaseColumn<boolean, boolean, boolean, boolean, infer TValue>
    ? TValue
    : never;

type ColumnValue<T extends Column> = T["_meta"]["isNullable"] extends false
  ? ColumnRuntimeValue<T>
  : ColumnRuntimeValue<T> | null;

type NonNullableColumnValue<T extends Column> = Exclude<ColumnValue<T>, null>;

type ArrayElementValue<T extends Column> =
  NonNullableColumnValue<T> extends Array<infer TElement> ? TElement : never;

type InWhereOperators<T extends Column> = {
  in?: NonNullableColumnValue<T>[];
  notIn?: NonNullableColumnValue<T>[];
};

type StringWhereOperators<T extends Column> = InWhereOperators<T> & {
  equals?: ColumnValue<T>;
  not?: ColumnValue<T> | StringWhereOperators<T>;
  startsWith?: NonNullableColumnValue<T>;
  endsWith?: NonNullableColumnValue<T>;
  contains?: NonNullableColumnValue<T>;
  mode?: "default" | "insensitive";
};

type RangeWhereOperators<T extends Column> = InWhereOperators<T> & {
  equals?: ColumnValue<T>;
  not?: ColumnValue<T> | RangeWhereOperators<T>;
  gt?: NonNullableColumnValue<T>;
  gte?: NonNullableColumnValue<T>;
  lt?: NonNullableColumnValue<T>;
  lte?: NonNullableColumnValue<T>;
  between?: [NonNullableColumnValue<T>, NonNullableColumnValue<T>];
};

type EqualityWhereOperators<T extends Column> = InWhereOperators<T> & {
  equals?: ColumnValue<T>;
  not?: ColumnValue<T> | EqualityWhereOperators<T>;
};

// Drops plain-object members of a union; arrays and primitives stay direct values.
type NonObjectValue<TValue> = TValue extends readonly unknown[]
  ? TValue
  : TValue extends object
    ? never
    : TValue;

// An object value would read as nested operators, so object-shaped JSON negates via { not: { equals } }.
type JsonWhereOperators<T extends Column> = InWhereOperators<T> & {
  equals?: ColumnValue<T>;
  not?: NonObjectValue<ColumnValue<T>> | JsonWhereOperators<T>;
};

type ArrayWhereOperators<T extends Column> = {
  equals?: ColumnValue<T>;
  not?: ColumnValue<T> | ArrayWhereOperators<T>;
  has?: ArrayElementValue<T>;
  hasSome?: ArrayElementValue<T>[];
  hasEvery?: ArrayElementValue<T>[];
  isEmpty?: boolean;
};

type ColumnWhereOperatorsMap<T extends Column> = {
  string: StringWhereOperators<T>;
  number: RangeWhereOperators<T>;
  boolean: EqualityWhereOperators<T>;
  date: RangeWhereOperators<T>;
  enum: EqualityWhereOperators<T>;
  json: JsonWhereOperators<T>;
  jsonb: JsonWhereOperators<T>;
  array: ArrayWhereOperators<T>;
};

type ColumnWhereOperators<T extends Column> =
  ColumnWhereOperatorsMap<T>[T["type"]];

type ColumnWhere<T extends Column> =
  ColumnRuntimeValue<T> extends object
    ? ColumnWhereOperators<T>
    : ColumnValue<T> | ColumnWhereOperators<T>;

type TableLogicalWhere<
  T extends Table,
  TRelations extends TableRelations,
  TAllTables extends Record<string, Table>,
  TAllRelations,
> = {
  $or?: TableWhere<T, TRelations, TAllTables, TAllRelations>[];
  $and?:
    | TableWhere<T, TRelations, TAllTables, TAllRelations>
    | TableWhere<T, TRelations, TAllTables, TAllRelations>[];
  $not?:
    | TableWhere<T, TRelations, TAllTables, TAllRelations>
    | TableWhere<T, TRelations, TAllTables, TAllRelations>[];
};

type RelationTargetWhere<
  R extends Relation,
  TAllTables extends Record<string, Table>,
  TAllRelations,
> = TableWhere<
  RelationTable<R>,
  RelationTableRelations<R, TAllTables, TAllRelations>,
  TAllTables,
  TAllRelations
>;

type RelationWhereFilter<
  R extends Relation,
  TAllTables extends Record<string, Table>,
  TAllRelations,
> = R extends HasOne<Table>
  ?
      | AtLeastOne<{
          is: RelationTargetWhere<R, TAllTables, TAllRelations> | null;
          isNot: RelationTargetWhere<R, TAllTables, TAllRelations> | null;
        }>
      | ToManyRelationFilter<R, TAllTables, TAllRelations>
  : ToManyRelationFilter<R, TAllTables, TAllRelations>;

type ToManyRelationFilter<
  R extends Relation,
  TAllTables extends Record<string, Table>,
  TAllRelations,
> = AtLeastOne<{
  every: RelationTargetWhere<R, TAllTables, TAllRelations>;
  some: RelationTargetWhere<R, TAllTables, TAllRelations>;
  none: RelationTargetWhere<R, TAllTables, TAllRelations>;
}>;

type AtLeastOne<TShape> = Partial<TShape> &
  { [K in keyof TShape]: Pick<TShape, K> }[keyof TShape];

type IsOpenTableRelations<TRelations extends TableRelations> =
  string extends keyof TRelations ? true : false;

type TableRelationWhere<
  TRelations extends TableRelations,
  TAllTables extends Record<string, Table>,
  TAllRelations,
> = IsOpenTableRelations<TRelations> extends true
  ? Record<never, never>
  : {
      [K in keyof TRelations]?: RelationWhereFilter<
        TRelations[K],
        TAllTables,
        TAllRelations
      >;
    };

export type TableWhere<
  T extends Table,
  TRelations extends TableRelations = Record<never, never>,
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
> = TableLogicalWhere<T, TRelations, TAllTables, TAllRelations> & {
  [TColumnName in keyof T["columns"]]?: ColumnWhere<T["columns"][TColumnName]>;
} & TableRelationWhere<TRelations, TAllTables, TAllRelations>;

export type TableSelect<T extends Table> = {
  [TColumnName in keyof T["columns"]]?: true;
};

export type TableOrderBy<T extends Table> = {
  [TColumnName in keyof T["columns"]]?: "asc" | "desc";
};

export type TableDistinct<T extends Table> = Array<keyof T["columns"] & string>;

type RelationTable<R extends Relation> = R extends {
  _table: infer T extends Table;
}
  ? T
  : never;

// Resolves a relation's target table's known relations, falling back to TableRelations
// when none exist - prevents TypeScript from collapsing include options to never.
type RelationTableRelations<
  R extends Relation,
  TAllTables extends Record<string, Table>,
  TAllRelations,
> = [
  RelationsForTableByType<RelationTable<R>, TAllTables, TAllRelations>,
] extends [never]
  ? TableRelations
  : RelationsForTableByType<RelationTable<R>, TAllTables, TAllRelations>;

// TAllTables/TAllRelations thread through include options so nested include keys
// are validated and result types are inferred correctly at any depth.
export type RelationIncludeOptions<
  R extends Relation,
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
> = {
  where?: RelationTargetWhere<R, TAllTables, TAllRelations>;
  orderBy?: TableOrderBy<RelationTable<R>>;
  take?: number;
  skip?: number;
  select?: TableSelect<RelationTable<R>>;
  include?: TableInclude<
    RelationTableRelations<R, TAllTables, TAllRelations>,
    TAllTables,
    TAllRelations
  >;
};

export type TableInclude<
  TRelations extends TableRelations = TableRelations,
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
> = Partial<{
  [K in keyof TRelations]:
    | boolean
    | RelationIncludeOptions<TRelations[K], TAllTables, TAllRelations>;
}>;

type TableColumns<T extends Table> = T["columns"];

type TableColumnByName<
  T extends Table,
  TColumnName extends keyof TableColumns<T>,
> = TableColumns<T>[TColumnName];

type FindUniqueColumnValue<TColumn extends Column> = NonNullable<
  ColumnValue<TColumn>
>;

type IsUnion<TUnion, TAll = TUnion> = TUnion extends unknown
  ? [TAll] extends [TUnion]
    ? false
    : true
  : never;

type ColumnLevelKeys<T extends Table> = {
  [TColumnName in keyof TableColumns<T>]: TableColumnByName<
    T,
    TColumnName
  >["_meta"]["isPrimaryKey"] extends true
    ? TColumnName
    : never;
}[keyof TableColumns<T>];

// Mirrors the runtime: the table-level key, else every column-level .primaryKey() column.
type KeyColumns<T extends Table> =
  NonNullable<T["primaryKey"]> extends readonly [unknown, ...unknown[]]
    ? NonNullable<T["primaryKey"]>[number] & keyof TableColumns<T>
    : ColumnLevelKeys<T>;

// A one-column key is unique on its own; a wider one only as a whole.
type SingleKeyColumn<T extends Table> =
  IsUnion<KeyColumns<T>> extends false ? KeyColumns<T> : never;

type UniqueColumnKeys<T extends Table> =
  | SingleKeyColumn<T>
  | {
      [TColumnName in keyof TableColumns<T>]: TableColumnByName<
        T,
        TColumnName
      >["_meta"]["isUnique"] extends true
        ? TColumnName
        : never;
    }[keyof TableColumns<T>];

type UniqueColumnWhereShape<T extends Table> = {
  [TColumnName in UniqueColumnKeys<T>]: FindUniqueColumnValue<
    TableColumnByName<T, TColumnName>
  >;
};

type CompositeKeyColumns<T extends Table> =
  IsUnion<KeyColumns<T>> extends true ? KeyColumns<T> : never;

type CompositeKeyWhereShape<T extends Table> = {
  [TColumnName in CompositeKeyColumns<T>]: FindUniqueColumnValue<
    TableColumnByName<T, TColumnName>
  >;
};

type UniqueWhereShape<T extends Table> =
  | ExactlyOne<UniqueColumnWhereShape<T>>
  | ([CompositeKeyColumns<T>] extends [never]
      ? never
      : CompositeKeyWhereShape<T>);

export type TableCursor<T extends Table> = ExactlyOne<
  UniqueColumnWhereShape<T>
>;

export type FindManyOptions<
  T extends Table,
  TRelations extends TableRelations = TableRelations,
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
> = OrmQueryOptions & {
  where?: TableWhere<T, TRelations, TAllTables, TAllRelations>;
  select?: TableSelect<T>;
  orderBy?: TableOrderBy<T>;
  distinct?: TableDistinct<T>;
  include?: TableInclude<TRelations, TAllTables, TAllRelations>;
  cursor?: TableCursor<T>;
  take?: number;
  skip?: number;
};

export type FindFirstOptions<
  T extends Table,
  TRelations extends TableRelations = TableRelations,
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
> = Omit<
  FindManyOptions<T, TRelations, TAllTables, TAllRelations>,
  "take" | "cursor"
>;

type NonUniqueColumnKeys<T extends Table> = Exclude<
  keyof TableColumns<T>,
  UniqueColumnKeys<T> | CompositeKeyColumns<T>
>;

export type FindUniqueWhere<T extends Table> = UniqueWhereShape<T> & {
  [TColumnName in NonUniqueColumnKeys<T>]?: ColumnWhere<
    TableColumnByName<T, TColumnName>
  >;
};

export type FindUniqueOptions<
  T extends Table,
  TRelations extends TableRelations = TableRelations,
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
> = OrmQueryOptions & {
  where: FindUniqueWhere<T>;
  select?: TableSelect<T>;
  include?: TableInclude<TRelations, TAllTables, TAllRelations>;
};

export type TableRow<T extends Table> = Prettify<{
  [TColumnName in keyof T["columns"]]: ColumnValue<T["columns"][TColumnName]>;
}>;

type VisibleTableRow<
  T extends Table,
  TAllTables extends Record<string, Table>,
  TOmit,
> = [keyof TOmit] extends [never]
  ? TableRow<T>
  : OmitSettingsForTable<T, TAllTables, TOmit> extends infer TSettings
    ? [keyof TSettings] extends [never]
      ? TableRow<T>
      : Prettify<
          Omit<TableRow<T>, keyof TSettings> &
            Partial<
              Pick<
                TableRow<T>,
                Exclude<keyof TSettings, SurelyOmittedKeys<TSettings>> &
                  keyof TableRow<T>
              >
            >
        >
    : TableRow<T>;

// After-hook results use a row superset so hooks stay assignable when queries select or include.
export type TableHookResult<T extends Table> = Prettify<
  Partial<TableRow<T>> & Record<string, unknown>
>;

type IsRequiredCreateColumn<TColumn extends Column> =
  TColumn["_meta"]["isNullable"] extends false
    ? TColumn["_meta"]["hasDefault"] extends true
      ? false
      : true
    : false;

type CreateRequiredColumnKeys<T extends Table> = {
  [TColumnName in keyof TableColumns<T>]: IsRequiredCreateColumn<
    TableColumnByName<T, TColumnName>
  > extends true
    ? TColumnName
    : never;
}[keyof TableColumns<T>];

export type CreateData<T extends Table> = Prettify<
  {
    [TColumnName in CreateRequiredColumnKeys<T>]: ColumnValue<
      TableColumnByName<T, TColumnName>
    >;
  } & {
    [TColumnName in Exclude<
      keyof TableColumns<T>,
      CreateRequiredColumnKeys<T>
    >]?: ColumnValue<TableColumnByName<T, TColumnName>>;
  }
>;

type RelationWrite<R extends Relation> =
  R extends HasOne<Table>
    ? { connect?: FindUniqueWhere<RelationTable<R>>; disconnect?: true }
    : R extends ManyToMany<Table>
      ? {
          connect?: FindUniqueWhere<RelationTable<R>>[];
          disconnect?: FindUniqueWhere<RelationTable<R>>[];
          set?: FindUniqueWhere<RelationTable<R>>[];
        }
      : {
          connect?: FindUniqueWhere<RelationTable<R>>[];
          disconnect?: FindUniqueWhere<RelationTable<R>>[];
        };

type RelationWriteData<TRelations extends TableRelations> =
  IsOpenTableRelations<TRelations> extends true
    ? {}
    : { [K in keyof TRelations]?: RelationWrite<TRelations[K]> };

type HasOneForeignKeys<TRelations> = {
  [K in keyof TRelations]: TRelations[K] extends HasOne<Table, infer TKey>
    ? TKey
    : never;
}[keyof TRelations];

export type CreateOptions<
  T extends Table,
  TRelations extends TableRelations = TableRelations,
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
> = OrmQueryOptions & {
  data: Omit<CreateData<T>, HasOneForeignKeys<TRelations>> &
    Partial<CreateData<T>> &
    RelationWriteData<TRelations>;
  select?: TableSelect<T>;
  include?: TableInclude<TRelations, TAllTables, TAllRelations>;
};

export type CreateResult<
  T extends Table,
  TRelations extends TableRelations,
  TOptions extends {
    select?: TableSelect<T>;
    include?: TableInclude<TRelations, TAllTables, TAllRelations>;
  },
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
  TOmit = Record<never, never>,
> = Prettify<
  SelectResult<T, TOptions, TAllTables, TOmit> &
    IncludeResult<TRelations, TOptions, TAllTables, TAllRelations, TOmit>
>;

export type UpdateData<T extends Table> = Partial<{
  [TColumnName in keyof TableColumns<T>]: ColumnValue<
    TableColumnByName<T, TColumnName>
  >;
}>;

export type UpdateOptions<
  T extends Table,
  TRelations extends TableRelations = TableRelations,
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
> = OrmQueryOptions & {
  where: FindUniqueWhere<T>;
  data: UpdateData<T> & RelationWriteData<TRelations>;
  select?: TableSelect<T>;
  include?: TableInclude<TRelations, TAllTables, TAllRelations>;
};

export type UpdateResult<
  T extends Table,
  TRelations extends TableRelations,
  TOptions extends {
    select?: TableSelect<T>;
    include?: TableInclude<TRelations, TAllTables, TAllRelations>;
  },
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
  TOmit = Record<never, never>,
> = CreateResult<T, TRelations, TOptions, TAllTables, TAllRelations, TOmit>;

export type UpsertOptions<
  T extends Table,
  TRelations extends TableRelations = TableRelations,
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
> = {
  where: FindUniqueWhere<T>;
  create: CreateData<T>;
  update: UpdateData<T>;
  select?: TableSelect<T>;
  include?: TableInclude<TRelations, TAllTables, TAllRelations>;
};

export type DeleteOptions<
  T extends Table,
  TRelations extends TableRelations = TableRelations,
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
> = FindUniqueOptions<T, TRelations, TAllTables, TAllRelations>;

export type DeleteResult<
  T extends Table,
  TRelations extends TableRelations,
  TOptions extends {
    select?: TableSelect<T>;
    include?: TableInclude<TRelations, TAllTables, TAllRelations>;
  },
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
  TOmit = Record<never, never>,
> = CreateResult<T, TRelations, TOptions, TAllTables, TAllRelations, TOmit>;

export type CreateManyOptions<T extends Table> = OrmQueryOptions & {
  data: CreateData<T>[];
};

export type UpdateManyOptions<
  T extends Table,
  TRelations extends TableRelations = TableRelations,
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
> = OrmQueryOptions & {
  where?: TableWhere<T, TRelations, TAllTables, TAllRelations>;
  data: UpdateData<T>;
};

export type DeleteManyOptions<
  T extends Table,
  TRelations extends TableRelations = TableRelations,
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
> = OrmQueryOptions & {
  where?: TableWhere<T, TRelations, TAllTables, TAllRelations>;
};

type ColumnKeysOfType<T extends Table, TTypes extends Column["type"]> = {
  [TColumnName in keyof TableColumns<T>]: TableColumnByName<
    T,
    TColumnName
  >["type"] extends TTypes
    ? TColumnName
    : never;
}[keyof TableColumns<T>];

type AggregateFieldSelect<TKeys extends PropertyKey> = {
  [TColumnName in TKeys]?: true;
};

export type CountOptions<
  T extends Table,
  TRelations extends TableRelations = TableRelations,
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
> = {
  where?: TableWhere<T, TRelations, TAllTables, TAllRelations>;
};

export type AggregateOptions<
  T extends Table,
  TRelations extends TableRelations = TableRelations,
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
> = CountOptions<T, TRelations, TAllTables, TAllRelations> & {
  _count?: true | AggregateFieldSelect<keyof TableColumns<T> | "_all">;
  _sum?: AggregateFieldSelect<ColumnKeysOfType<T, "number">>;
  _avg?: AggregateFieldSelect<ColumnKeysOfType<T, "number">>;
  _min?: AggregateFieldSelect<
    ColumnKeysOfType<T, "number" | "date" | "string" | "enum">
  >;
  _max?: AggregateFieldSelect<
    ColumnKeysOfType<T, "number" | "date" | "string" | "enum">
  >;
};

export type GroupByOptions<
  T extends Table,
  TRelations extends TableRelations = TableRelations,
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
> = AggregateOptions<T, TRelations, TAllTables, TAllRelations> & {
  by: readonly (keyof TableColumns<T> & string)[];
  orderBy?: TableOrderBy<T>;
  take?: number;
  skip?: number;
};

type AggregateCountResult<TCount> = TCount extends true
  ? number
  : { [TColumnName in keyof TCount]: number };

type AggregateValueResult<T extends Table, TFields> = {
  [TColumnName in keyof TFields &
    keyof TableColumns<T>]: NonNullableColumnValue<
    TableColumnByName<T, TColumnName>
  > | null;
};

type AggregateNumberResult<TFields> = {
  [TColumnName in keyof TFields]: number | null;
};

export type AggregateResult<T extends Table, TOptions> = Prettify<
  (TOptions extends { _count: infer TCount }
    ? { _count: AggregateCountResult<TCount> }
    : {}) &
    (TOptions extends { _sum: infer TFields }
      ? { _sum: AggregateNumberResult<TFields> }
      : {}) &
    (TOptions extends { _avg: infer TFields }
      ? { _avg: AggregateNumberResult<TFields> }
      : {}) &
    (TOptions extends { _min: infer TFields }
      ? { _min: AggregateValueResult<T, TFields> }
      : {}) &
    (TOptions extends { _max: infer TFields }
      ? { _max: AggregateValueResult<T, TFields> }
      : {})
>;

export type GroupByResult<
  T extends Table,
  TOptions extends { by: readonly string[] },
> = Prettify<
  {
    [TColumnName in TOptions["by"][number] &
      keyof TableColumns<T>]: ColumnValue<TableColumnByName<T, TColumnName>>;
  } & AggregateResult<T, TOptions>
>;

type IncludedKeys<TInclude> = keyof {
  [K in keyof TInclude as TInclude[K] extends false | undefined
    ? never
    : K]: unknown;
};

type SelectResult<
  T extends Table,
  TOptions extends { select?: TableSelect<T> },
  TAllTables extends Record<string, Table>,
  TOmit,
> = TOptions extends { select: infer TSelect extends TableSelect<T> }
  ? [keyof TSelect] extends [never]
    ? VisibleTableRow<T, TAllTables, TOmit>
    : {
        [K in keyof TSelect & keyof T["columns"]]: ColumnValue<T["columns"][K]>;
      }
  : VisibleTableRow<T, TAllTables, TOmit>;

// Computes a single row for a relation result, handling nested select and include.
type RelationRow<
  TTable extends Table,
  TIncludeValue,
  TAllTables extends Record<string, Table>,
  TAllRelations,
  TOmit,
> = Prettify<
  (TIncludeValue extends { select: infer TSelect extends TableSelect<TTable> }
    ? SelectResult<TTable, { select: TSelect }, TAllTables, TOmit>
    : VisibleTableRow<TTable, TAllTables, TOmit>) &
    (TIncludeValue extends { include?: infer TNestedInclude }
      ? IncludeResult<
          RelationsForTableByType<TTable, TAllTables, TAllRelations>,
          TNestedInclude extends TableInclude<
            RelationsForTableByType<TTable, TAllTables, TAllRelations>,
            TAllTables,
            TAllRelations
          >
            ? { include: TNestedInclude }
            : {},
          TAllTables,
          TAllRelations,
          TOmit
        >
      : {})
>;

// Dynamic nested relation lookup - works at any depth without phantom types.
type RelationResultType<
  R extends Relation,
  TIncludeValue,
  TAllTables extends Record<string, Table>,
  TAllRelations,
  TOmit,
> = R extends HasOne<infer TTable>
  ? RelationRow<TTable, TIncludeValue, TAllTables, TAllRelations, TOmit> | null
  : Array<
      RelationRow<
        RelationTable<R>,
        TIncludeValue,
        TAllTables,
        TAllRelations,
        TOmit
      >
    >;

type IncludeResult<
  TRelations extends TableRelations,
  TOptions extends {
    include?: TableInclude<TRelations, TAllTables, TAllRelations>;
  },
  TAllTables extends Record<string, Table>,
  TAllRelations,
  TOmit,
> = [keyof TRelations] extends [never]
  ? {}
  : TOptions["include"] extends TableInclude<
        TRelations,
        TAllTables,
        TAllRelations
      >
    ? {
        [K in IncludedKeys<
          NonNullable<TOptions["include"]>
        >]: K extends keyof TRelations
          ? RelationResultType<
              TRelations[K],
              NonNullable<TOptions["include"]>[K],
              TAllTables,
              TAllRelations,
              TOmit
            >
          : never;
      }
    : {};

export type FindManyResult<
  T extends Table,
  TRelations extends TableRelations,
  TOptions extends FindManyOptions<T, TRelations, TAllTables, TAllRelations>,
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
  TOmit = Record<never, never>,
> = CreateResult<T, TRelations, TOptions, TAllTables, TAllRelations, TOmit>;

export type FindFirstResult<
  T extends Table,
  TRelations extends TableRelations,
  TOptions extends FindFirstOptions<T, TRelations, TAllTables, TAllRelations>,
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
  TOmit = Record<never, never>,
> = CreateResult<
  T,
  TRelations,
  TOptions,
  TAllTables,
  TAllRelations,
  TOmit
> | null;

export type FindUniqueResult<
  T extends Table,
  TRelations extends TableRelations,
  TOptions extends FindUniqueOptions<T, TRelations, TAllTables, TAllRelations>,
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
  TOmit = Record<never, never>,
> = CreateResult<
  T,
  TRelations,
  TOptions,
  TAllTables,
  TAllRelations,
  TOmit
> | null;

export type OrmHookContext<TOptions, TResult = undefined> = {
  tableName: string;
  table: Table;
  options: TOptions;
  result?: TResult;
};

export type OrmReadHookContext<TOptions, TResult = undefined> = {
  tableName: string;
  table: Table;
  readonly options: Readonly<TOptions>;
  result?: TResult;
};

type BeforeHookReturn<TResult> =
  | TResult
  | undefined
  | Promise<TResult | undefined>;

type BeforeCreateHookResult<
  TTable extends Table,
  TRelations extends TableRelations,
> = {
  data?: CreateOptions<TTable, TRelations>["data"];
};

type BeforeCreateManyHookResult<TTable extends Table> = {
  data?: CreateManyOptions<TTable>["data"];
};

type BeforeUpdateHookResult<
  TTable extends Table,
  TRelations extends TableRelations,
> = {
  where?: UpdateOptions<TTable, TRelations>["where"];
  data?: UpdateOptions<TTable, TRelations>["data"];
};

type BeforeUpdateManyHookResult<
  TTable extends Table,
  TRelations extends TableRelations,
> = {
  where?: UpdateManyOptions<TTable, TRelations>["where"];
  data?: UpdateManyOptions<TTable, TRelations>["data"];
};

type BeforeDeleteHookResult<
  TTable extends Table,
  TRelations extends TableRelations,
> = {
  where?: DeleteOptions<TTable, TRelations>["where"];
};

type BeforeDeleteManyHookResult<
  TTable extends Table,
  TRelations extends TableRelations,
> = {
  where?: DeleteManyOptions<TTable, TRelations>["where"];
};

export type GlobalOrmHooks = {
  beforeFindMany?: <T extends Table>(
    ctx: OrmReadHookContext<FindManyOptions<T> | undefined>,
  ) => void | Promise<void>;
  afterFindMany?: <T extends Table>(
    ctx: OrmReadHookContext<FindManyOptions<T> | undefined, unknown[]>,
  ) => void | Promise<void>;
  beforeFindFirst?: <T extends Table>(
    ctx: OrmReadHookContext<FindFirstOptions<T> | undefined>,
  ) => void | Promise<void>;
  afterFindFirst?: <T extends Table>(
    ctx: OrmReadHookContext<FindFirstOptions<T> | undefined, unknown | null>,
  ) => void | Promise<void>;
  beforeFindUnique?: <
    TTable extends Table,
    TRelations extends TableRelations = TableRelations,
  >(
    ctx: OrmReadHookContext<FindUniqueOptions<TTable, TRelations>>,
  ) => void | Promise<void>;
  afterFindUnique?: <
    TTable extends Table,
    TRelations extends TableRelations = TableRelations,
  >(
    ctx: OrmReadHookContext<
      FindUniqueOptions<TTable, TRelations>,
      unknown | null
    >,
  ) => void | Promise<void>;
  beforeCreate?: <
    TTable extends Table,
    TRelations extends TableRelations = TableRelations,
  >(
    ctx: OrmHookContext<CreateOptions<TTable, TRelations>>,
  ) => BeforeHookReturn<BeforeCreateHookResult<TTable, TRelations>>;
  afterCreate?: <
    TTable extends Table,
    TRelations extends TableRelations = TableRelations,
  >(
    ctx: OrmHookContext<CreateOptions<TTable, TRelations>, unknown>,
  ) => void | Promise<void>;
  beforeCreateMany?: <TTable extends Table>(
    ctx: OrmHookContext<CreateManyOptions<TTable>>,
  ) => BeforeHookReturn<BeforeCreateManyHookResult<TTable>>;
  afterCreateMany?: <TTable extends Table>(
    ctx: OrmHookContext<CreateManyOptions<TTable>, unknown[]>,
  ) => void | Promise<void>;
  beforeUpdate?: <
    TTable extends Table,
    TRelations extends TableRelations = TableRelations,
  >(
    ctx: OrmHookContext<UpdateOptions<TTable, TRelations>>,
  ) => BeforeHookReturn<BeforeUpdateHookResult<TTable, TRelations>>;
  afterUpdate?: <
    TTable extends Table,
    TRelations extends TableRelations = TableRelations,
  >(
    ctx: OrmHookContext<UpdateOptions<TTable, TRelations>, unknown>,
  ) => void | Promise<void>;
  beforeUpdateMany?: <
    TTable extends Table,
    TRelations extends TableRelations = TableRelations,
  >(
    ctx: OrmHookContext<UpdateManyOptions<TTable, TRelations>>,
  ) => BeforeHookReturn<BeforeUpdateManyHookResult<TTable, TRelations>>;
  afterUpdateMany?: <
    TTable extends Table,
    TRelations extends TableRelations = TableRelations,
  >(
    ctx: OrmHookContext<UpdateManyOptions<TTable, TRelations>, unknown[]>,
  ) => void | Promise<void>;
  beforeDelete?: <
    TTable extends Table,
    TRelations extends TableRelations = TableRelations,
  >(
    ctx: OrmHookContext<DeleteOptions<TTable, TRelations>>,
  ) => BeforeHookReturn<BeforeDeleteHookResult<TTable, TRelations>>;
  afterDelete?: <
    TTable extends Table,
    TRelations extends TableRelations = TableRelations,
  >(
    ctx: OrmHookContext<DeleteOptions<TTable, TRelations>, unknown>,
  ) => void | Promise<void>;
  beforeDeleteMany?: <
    TTable extends Table,
    TRelations extends TableRelations = TableRelations,
  >(
    ctx: OrmHookContext<DeleteManyOptions<TTable, TRelations>>,
  ) => BeforeHookReturn<BeforeDeleteManyHookResult<TTable, TRelations>>;
  afterDeleteMany?: <
    TTable extends Table,
    TRelations extends TableRelations = TableRelations,
  >(
    ctx: OrmHookContext<DeleteManyOptions<TTable, TRelations>, unknown[]>,
  ) => void | Promise<void>;
};

export type TableHooks<
  TTable extends Table,
  TRelations extends TableRelations = TableRelations,
> = {
  beforeFindMany?: (
    ctx: OrmReadHookContext<FindManyOptions<TTable, TRelations> | undefined>,
  ) => void | Promise<void>;
  afterFindMany?: (
    ctx: OrmReadHookContext<
      FindManyOptions<TTable, TRelations> | undefined,
      Array<TableHookResult<TTable>>
    >,
  ) => void | Promise<void>;
  beforeFindFirst?: (
    ctx: OrmReadHookContext<FindFirstOptions<TTable, TRelations> | undefined>,
  ) => void | Promise<void>;
  afterFindFirst?: (
    ctx: OrmReadHookContext<
      FindFirstOptions<TTable, TRelations> | undefined,
      TableHookResult<TTable> | null
    >,
  ) => void | Promise<void>;
  beforeFindUnique?: (
    ctx: OrmReadHookContext<FindUniqueOptions<TTable, TRelations>>,
  ) => void | Promise<void>;
  afterFindUnique?: (
    ctx: OrmReadHookContext<
      FindUniqueOptions<TTable, TRelations>,
      TableHookResult<TTable> | null
    >,
  ) => void | Promise<void>;
  beforeCreate?: (
    ctx: OrmHookContext<CreateOptions<TTable, TRelations>>,
  ) => BeforeHookReturn<BeforeCreateHookResult<TTable, TRelations>>;
  afterCreate?: (
    ctx: OrmHookContext<
      CreateOptions<TTable, TRelations>,
      TableHookResult<TTable>
    >,
  ) => void | Promise<void>;
  beforeCreateMany?: (
    ctx: OrmHookContext<CreateManyOptions<TTable>>,
  ) => BeforeHookReturn<BeforeCreateManyHookResult<TTable>>;
  afterCreateMany?: (
    ctx: OrmHookContext<CreateManyOptions<TTable>, Array<TableRow<TTable>>>,
  ) => void | Promise<void>;
  beforeUpdate?: (
    ctx: OrmHookContext<UpdateOptions<TTable, TRelations>>,
  ) => BeforeHookReturn<BeforeUpdateHookResult<TTable, TRelations>>;
  afterUpdate?: (
    ctx: OrmHookContext<
      UpdateOptions<TTable, TRelations>,
      TableHookResult<TTable>
    >,
  ) => void | Promise<void>;
  beforeUpdateMany?: (
    ctx: OrmHookContext<UpdateManyOptions<TTable, TRelations>>,
  ) => BeforeHookReturn<BeforeUpdateManyHookResult<TTable, TRelations>>;
  afterUpdateMany?: (
    ctx: OrmHookContext<
      UpdateManyOptions<TTable, TRelations>,
      Array<TableRow<TTable>>
    >,
  ) => void | Promise<void>;
  beforeDelete?: (
    ctx: OrmHookContext<DeleteOptions<TTable, TRelations>>,
  ) => BeforeHookReturn<BeforeDeleteHookResult<TTable, TRelations>>;
  afterDelete?: (
    ctx: OrmHookContext<
      DeleteOptions<TTable, TRelations>,
      TableHookResult<TTable>
    >,
  ) => void | Promise<void>;
  beforeDeleteMany?: (
    ctx: OrmHookContext<DeleteManyOptions<TTable, TRelations>>,
  ) => BeforeHookReturn<BeforeDeleteManyHookResult<TTable, TRelations>>;
  afterDeleteMany?: (
    ctx: OrmHookContext<
      DeleteManyOptions<TTable, TRelations>,
      Array<TableRow<TTable>>
    >,
  ) => void | Promise<void>;
};

export type OrmHooksConfig<
  T extends Record<string, Table>,
  R extends RelationsFor<T> = RelationsFor<T>,
> = GlobalOrmHooks & {
  tables?: {
    [K in keyof T]?: TableHooks<T[K], TableRelationsFor<R, K>>;
  };
};

export type QueryScope = (table: Table) => Record<string, unknown> | undefined;

export type CreateTableClientInput<
  T extends Table = Table,
  TRelations extends TableRelations = TableRelations,
> = {
  sql: SqlExecutor;
  tableName: string;
  table: T;
  adapter: Adapter;
  relations: TRelations;
  tableRelationsMap: Map<Table, TableRelations>;
  omitMap: Map<Table, ReadonlySet<string>>;
  globalHooks?: GlobalOrmHooks;
  tableHooks?: TableHooks<T, TRelations>;
};

export type TableClient<
  T extends Table,
  TRelations extends TableRelations = TableRelations,
  TAllTables extends Record<string, Table> = Record<string, Table>,
  TAllRelations = Record<string, unknown>,
  TOmit = Record<never, never>,
> = {
  findMany<
    const TOptions extends FindManyOptions<
      T,
      TRelations,
      TAllTables,
      TAllRelations
    >,
  >(
    options?: TOptions,
  ): Promise<
    Array<
      FindManyResult<T, TRelations, TOptions, TAllTables, TAllRelations, TOmit>
    >
  >;

  findFirst<
    const TOptions extends FindFirstOptions<
      T,
      TRelations,
      TAllTables,
      TAllRelations
    >,
  >(
    options?: TOptions,
  ): Promise<
    FindFirstResult<T, TRelations, TOptions, TAllTables, TAllRelations, TOmit>
  >;

  findUnique<
    const TOptions extends FindUniqueOptions<
      T,
      TRelations,
      TAllTables,
      TAllRelations
    >,
  >(
    options: TOptions,
  ): Promise<
    FindUniqueResult<T, TRelations, TOptions, TAllTables, TAllRelations, TOmit>
  >;

  count(
    options?: CountOptions<T, TRelations, TAllTables, TAllRelations>,
  ): Promise<number>;

  aggregate<
    const TOptions extends AggregateOptions<
      T,
      TRelations,
      TAllTables,
      TAllRelations
    >,
  >(options: TOptions): Promise<AggregateResult<T, TOptions>>;

  groupBy<
    const TOptions extends GroupByOptions<
      T,
      TRelations,
      TAllTables,
      TAllRelations
    >,
  >(options: TOptions): Promise<Array<GroupByResult<T, TOptions>>>;

  create<
    const TOptions extends CreateOptions<
      T,
      TRelations,
      TAllTables,
      TAllRelations
    >,
  >(
    options: TOptions,
  ): Promise<
    CreateResult<T, TRelations, TOptions, TAllTables, TAllRelations, TOmit>
  >;

  createMany(
    options: CreateManyOptions<T>,
  ): Promise<Array<VisibleTableRow<T, TAllTables, TOmit>>>;

  upsert<
    const TOptions extends UpsertOptions<
      T,
      TRelations,
      TAllTables,
      TAllRelations
    >,
  >(
    options: TOptions,
  ): Promise<
    CreateResult<T, TRelations, TOptions, TAllTables, TAllRelations, TOmit>
  >;

  update<
    const TOptions extends UpdateOptions<
      T,
      TRelations,
      TAllTables,
      TAllRelations
    >,
  >(
    options: TOptions,
  ): Promise<
    UpdateResult<T, TRelations, TOptions, TAllTables, TAllRelations, TOmit>
  >;

  updateMany(
    options: UpdateManyOptions<T, TRelations, TAllTables, TAllRelations>,
  ): Promise<Array<VisibleTableRow<T, TAllTables, TOmit>>>;

  delete<
    const TOptions extends DeleteOptions<
      T,
      TRelations,
      TAllTables,
      TAllRelations
    >,
  >(
    options: TOptions,
  ): Promise<
    DeleteResult<T, TRelations, TOptions, TAllTables, TAllRelations, TOmit>
  >;

  deleteMany(
    options: DeleteManyOptions<T, TRelations, TAllTables, TAllRelations>,
  ): Promise<Array<VisibleTableRow<T, TAllTables, TOmit>>>;
};
