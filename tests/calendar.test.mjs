import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync, writeFileSync} from "node:fs";
import {books, breaks, day, num, date, first, last, workbookSlot} from "../portal/workbook-calendar.js";

const path = new URL("../supabase/functions/workbook-studio/slots.json", import.meta.url);
const iso = n => date(n).toISOString().slice(0, 10);
const rows = Object.entries(books).flatMap(([title, chapters]) =>
  chapters.map(([chapter, , , start, end], i) => ({title, i, chapter, start: num(start), end: num(end)}))
);
const all = rows.flatMap(row => [1, 2].map(weeks => ({
  ...row, weeks, key: [row.title, row.i, weeks].join("|"),
  ...workbookSlot(row.title, row.i, weeks)
})));
const expected = Object.fromEntries(all.filter(x => !x.reason)
  .map(x => [x.key, [iso(x.a), iso(x.b), x.chapter]]));

// After updating the teaching dates, regenerate server rows with
// node tests/calendar.test.mjs --write-slots. Ordinary tests only read them.
if (process.argv.includes("--write-slots")) writeFileSync(path, JSON.stringify(expected, null, 1) + "\n");

test("each chapter starts and ends on a class day within the year", () => {
  assert.equal(day, 86400000);
  assert.equal(Object.keys(books).length, 11);
  assert.equal(rows.length, 169);
  for (const {title, chapter, start, end} of rows) {
    const name = title + " / " + chapter;
    assert.ok(first <= start && start <= end && end <= last, name);
    for (const n of [start, end]) {
      assert.notEqual(date(n).getUTCDay(), 0, name);
      assert.ok(!breaks.some(([,a,b]) => num(a) <= n && n <= num(b)), name);
    }
  }
});

test("Chemistry follows the textbook pages and uses teaching days only", () => {
  const classes = [];
  for (let n = first; n <= last; n++) {
    if (date(n).getUTCDay() && !breaks.some(([,a,b]) => num(a) <= n && n <= num(b))) classes.push(n);
  }
  let nextPage = 1;
  for (const [name, from, to, start, end] of books.Chemistry) {
    assert.equal(from, nextPage, name);
    assert.equal(start, iso(classes[Math.round((from - 1) * classes.length / 177)]), name);
    assert.equal(end, iso(classes[Math.round(to * classes.length / 177) - 1]), name);
    nextPage = to + 1;
  }
  assert.equal(nextPage, 178, "The glossary is separate from the chapters");
  assert.equal(workbookSlot("Chemistry", 8, 1).reason, "End of school year");
  for (const title of ["General Knowledge", "Hindi Grammar"]) {
    assert.throws(() => workbookSlot(title, 0, 1), RangeError);
  }
});

test("Reproduction in Humans starts the Monday after the quarterly exams", () => {
  for (const weeks of [1, 2]) {
    assert.deepEqual(workbookSlot("Biology", 2, weeks), {
      a: num("2027-07-12"), b: num(weeks === 1 ? "2027-07-18" : "2027-07-25"),
      reason: "", shifted: "Quarterly exams"
    });
  }
});

test("only durations overlapping an exam move, even when the exam starts in week two", () => {
  assert.deepEqual(expected["English Grammar|10|1"].slice(0, 2), ["2027-06-18","2027-06-24"]);
  assert.deepEqual(expected["English Grammar|10|2"].slice(0, 2), ["2027-07-12","2027-07-25"]);
  assert.deepEqual(expected["English Grammar|25|1"].slice(0, 2), ["2027-09-30","2027-10-06"]);
  assert.deepEqual(expected["English Grammar|25|2"].slice(0, 2), ["2027-10-25","2027-11-07"]);
  assert.equal(workbookSlot("English Grammar", 25, 2).shifted, "Half-yearly exams");
});

test("vacations allow consecutive workbook days, including across New Year", () => {
  assert.deepEqual(expected["Biology|1|2"].slice(0, 2), ["2027-05-05","2027-05-18"]);
  assert.deepEqual(expected["Biology|5|2"].slice(0, 2), ["2027-09-28","2027-10-11"]);
  assert.deepEqual(expected["History|12|2"].slice(0, 2), ["2027-12-20","2028-01-02"]);
});

test("all chapter-duration pairs use the earliest uninterrupted calendar window or explicitly reach year-end", () => {
  // Find eligible dates independently by walking individual calendar days.
  const blocked = new Set();
  for (const [, start, end, allowed] of breaks) {
    if (!allowed) for (let n = num(start); n <= num(end); n++) blocked.add(n);
  }
  for (const s of all) {
    const days = s.weeks * 7;
    let earliest = s.end + 1;
    while (earliest <= last) {
      if (date(earliest).getUTCDay() !== 0 &&
          !Array.from({length: days}, (_, i) => blocked.has(earliest + i)).some(Boolean)) break;
      earliest++;
    }
    assert.equal(s.a, earliest, s.key);
    assert.equal(s.b - s.a + 1, days, s.key);
    assert.equal(s.reason, earliest + days - 1 > last ? "End of school year" : "", s.key);
    const originalStart = s.end + (date(s.end + 1).getUTCDay() === 0 ? 2 : 1);
    assert.equal(Boolean(s.shifted), earliest > originalStart, s.key);
  }
});

test("server and portal offer exactly the same dates and chapters", () => {
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), expected);
});

test("malformed choices cannot look up slots", () => {
  for (const args of [["__proto__",0,2],[["Biology"],0,1],["Biology",-1,2],["Biology",9,1],["History",0,3],["Physics",1,"2"]]) {
    assert.throws(() => workbookSlot(...args), RangeError);
  }
});
