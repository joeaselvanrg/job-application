/**
 * The one CSV reader/writer used by every script (applications.csv and
 * self-check fixtures). Handles quoted cells, embedded commas, quotes, and
 * newlines, and a leading BOM.
 */

function csvCell(value) {
  const text = String(value ?? "");
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  const source = String(text || "").replace(/^\uFEFF/, "");
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    const next = source[i + 1];
    if (inQuotes) {
      if (char === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') inQuotes = false;
      else cell += char;
    } else if (char === '"') inQuotes = true;
    else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (char !== "\r") cell += char;
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const filled = rows.filter((item) => item.some((value) => String(value).trim()));
  if (filled.length < 2) return [];
  const header = filled[0].map((value) => value.trim());
  return filled.slice(1).map((item) => {
    const record = {};
    header.forEach((key, index) => {
      record[key] = String(item[index] ?? "").trim();
    });
    return record;
  });
}

function toCsv(header, rows) {
  return [header.join(","), ...rows.map((row) => header.map((column) => csvCell(row[column])).join(","))].join("\n");
}

module.exports = { csvCell, parseCsv, toCsv };
