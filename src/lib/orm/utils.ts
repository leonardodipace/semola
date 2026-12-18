export const quoteIdentifier = (identifier: string) => {
  identifier = identifier.replaceAll('"', '""');

  return `"${identifier}"`;
};

export const quoteLiteral = (value: string) => {
  return `'${value.replaceAll("'", "''")}'`;
};

// Postgres TIMESTAMP keeps microseconds, the same as TIMESTAMP(6).
export const DEFAULT_DATE_PRECISION = 6;
