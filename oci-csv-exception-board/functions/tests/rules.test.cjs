const { readFileSync } = require("node:fs");
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { evaluateCsv, InvalidCsv } = require("../../dist/functions/src/rules");

test("staffing CSV produces a ranked and traceable shortfall", () => {
  const result = evaluateCsv(readFileSync("samples/staffing.csv"));
  assert.equal(result.category, "staffing");
  assert.equal(result.rowCount, 3);
  assert.deepEqual(result.exceptions.map(({ branch, severity }) => [branch, severity]), [
    ["北拠点", 8], ["東拠点", 2],
  ]);
  assert.equal(result.exceptions[0].details["確定人数"], 12);
});

test("same importer recognizes the inspection template", () => {
  const result = evaluateCsv(readFileSync("samples/inspection.csv"));
  assert.equal(result.category, "inspection");
  assert.equal(result.rowCount, 3);
  assert.deepEqual(result.exceptions.map(({ subject, reason }) => [subject, reason]), [
    ["EQ-101", "傷あり・写真未添付"],
  ]);
});

test("malformed input fails validation before any database modification", () => {
  const header = "branch,shift_date,shift,required,assigned\n";
  assert.throws(() => evaluateCsv(Buffer.from(header + "北拠点,2027-02-30,朝,20,12")), InvalidCsv);
  assert.throws(() => evaluateCsv(Buffer.from(header + "北拠点,2027-01-15,朝,20")), InvalidCsv);
  assert.throws(() => evaluateCsv(Buffer.from(header + "北拠点,2027-01-15,朝,-1,12")), InvalidCsv);
  assert.throws(() => evaluateCsv(Buffer.from("unknown\nheader")), InvalidCsv);
  assert.throws(() => evaluateCsv(Buffer.from([255])), InvalidCsv);
});

test("CSV honors column reordering and quoted commas", () => {
  const result = evaluateCsv(Buffer.from(
    "\uFEFFrequired,assigned,shift_date,shift,branch\r\n20,12,2027-01-15,朝,\"北,拠点\"\r\n"
  ));
  assert.equal(result.exceptions[0].branch, "北,拠点");
});
