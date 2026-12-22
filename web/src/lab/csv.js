// Comma-separated values, as RFC 4180 has them: a field with a comma, a quote or a line break is quoted, and a quote in it doubled.

/** One field. A missing value is empty, and a length of time that never ends is the word. */
export function csvField(value) {
  if (value === null || value === undefined || (typeof value === "number" && Number.isNaN(value))) return "";
  if (value === Infinity) return "never";
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** `columns` are { key, label }; `rows` are objects. The first line names the columns. */
export function toCsv(columns, rows) {
  const lines = [columns.map((c) => csvField(c.label)).join(",")];
  for (const row of rows) lines.push(columns.map((c) => csvField(row[c.key])).join(","));
  return `${lines.join("\n")}\n`;
}
