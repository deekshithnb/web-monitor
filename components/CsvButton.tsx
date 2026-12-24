"use client";

import { csvFileName, tableRows, toCsv } from "@/lib/csv";

// "CSV" in a card's heading: downloads the card's table as it is shown,
// with the page's filters and the viewer's time zone. Built in the browser
// from the table itself, so no extra request or query is made.

export function CsvButton({ name }: { name: string }) {
  const download = (e: React.MouseEvent<HTMLButtonElement>) => {
    const table = e.currentTarget.closest("section, .card")?.querySelector<HTMLTableElement>(".table-wrap:not(.ts-table) > table");
    if (!table) return;
    // A byte order mark so spreadsheets read the file as UTF-8 (country flags, accents).
    const blob = new Blob(["﻿", toCsv(tableRows(table))], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement("a"), { href: url, download: csvFileName(name) });
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };
  return (
    <button type="button" className="csv-button" onClick={download} title={`Download this table as CSV`} aria-label={`Download ${name} as CSV`}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
      </svg>
      CSV
    </button>
  );
}
