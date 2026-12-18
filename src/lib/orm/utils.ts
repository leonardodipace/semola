export const quoteIdentifier = (identifier: string) => {
  identifier = identifier.replaceAll('"', '""');

  return `"${identifier}"`;
};

export const quoteLiteral = (value: string) => {
  return `'${value.replaceAll("'", "''")}'`;
};
