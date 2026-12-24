// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { tableRows } from "@/lib/csv";

// Reading a dashboard table as it is shown, for its CSV download.

describe("tableRows", () => {
  it("reads the header and body text of each cell, with whitespace tidied", () => {
    document.body.innerHTML = `<table>
      <thead><tr><th>Country</th><th class="num">Visits</th></tr></thead>
      <tbody><tr><td><span aria-hidden="true">🇮🇳</span>  India</td><td>1,204</td></tr>
      <tr><td><span class="muted">Unknown</span></td><td>
        3</td></tr></tbody></table>`;
    expect(tableRows(document.querySelector("table")!)).toEqual([
      ["Country", "Visits"],
      ["🇮🇳 India", "1,204"],
      ["Unknown", "3"],
    ]);
  });
});
