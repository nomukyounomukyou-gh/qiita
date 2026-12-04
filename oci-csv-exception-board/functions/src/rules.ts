import { parse } from "csv-parse/sync";

export const csvMaxBytes = 256 * 1024;
export type Category = "staffing" | "inspection";
export type Exception = {
  branch: string;
  subject: string;
  reason: string;
  details: Record<string, string | number>;
  severity: number;
};

export class InvalidCsv extends Error {}

const staffing = ["branch", "shift_date", "shift", "required", "assigned"];
const inspection = ["branch", "equipment_id", "damaged", "photo_attached"];

function required(value: string, field: string, max: number): string {
  const text = value.trim();
  if (!text || text.length > max) throw new InvalidCsv(`${field} is missing or too long`);
  return text;
}

function count(value: string, field: string): number {
  if (!/^\d{1,5}$/.test(value)) throw new InvalidCsv(`${field} must be a nonnegative integer`);
  return Number(value);
}

function boolean(value: string, field: string): boolean {
  if (value !== "true" && value !== "false") throw new InvalidCsv(`${field} must be true or false`);
  return value === "true";
}

function staffingRule(row: Record<string, string>, branch: string): Exception | undefined {
  const date = row.shift_date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new InvalidCsv("shift_date must be YYYY-MM-DD");
  const instant = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(instant.valueOf()) || instant.toISOString().slice(0, 10) !== date) {
    throw new InvalidCsv("shift_date must be a valid date");
  }
  const shift = required(row.shift, "shift", 80);
  const demand = count(row.required, "required");
  const assigned = count(row.assigned, "assigned");
  const missing = demand - assigned;
  if (missing <= 0) return;
  return {
    branch,
    subject: `${date} ${shift}`,
    reason: `${missing}名不足`,
    details: { "対象日": date, "時間帯": shift, "必要人数": demand, "確定人数": assigned, "不足人数": missing },
    severity: missing,
  };
}

function inspectionRule(row: Record<string, string>, branch: string): Exception | undefined {
  const equipment = required(row.equipment_id, "equipment_id", 120);
  const damaged = boolean(row.damaged, "damaged");
  const photo = boolean(row.photo_attached, "photo_attached");
  if (!damaged || photo) return;
  return {
    branch, subject: equipment, reason: "傷あり・写真未添付",
    details: { "機材ID": equipment, "傷": "あり", "写真": "未添付" },
    severity: 1,
  };
}

export function evaluateCsv(input: Uint8Array): { category: Category; rowCount: number; exceptions: Exception[] } {
  if (input.length > csvMaxBytes) throw new InvalidCsv("CSV exceeds 256 KiB");
  let rows: string[][];
  try {
    rows = parse(new TextDecoder("utf-8", { fatal: true }).decode(input), {
      bom: true, skip_empty_lines: true, trim: true, max_record_size: 4096,
    });
  } catch {
    throw new InvalidCsv("Input must be a well-formed UTF-8 CSV");
  }
  if (!rows.length || rows.length > 1001) throw new InvalidCsv("CSV requires a header and at most 1,000 records");
  const [header, ...records] = rows;
  const matches = (fields: string[]) => header.length === fields.length && fields.every((field) => header.includes(field));
  const category = matches(staffing) ? "staffing" : matches(inspection) ? "inspection" : undefined;
  if (!category) throw new InvalidCsv("CSV headers do not match a supported template");
  if (!records.length) throw new InvalidCsv("CSV contains no data records");
  const exceptions: Exception[] = [];
  const evaluate = category === "staffing" ? staffingRule : inspectionRule;
  for (const record of records) {
    const row = Object.fromEntries(header.map((field, index) => [field, record[index]]));
    const exception = evaluate(row, required(row.branch, "branch", 120));
    if (exception) exceptions.push(exception);
  }
  return { category, rowCount: records.length, exceptions };
}
