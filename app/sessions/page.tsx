import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { FilterBar } from "@/components/FilterBar";
import { Header, StorageError } from "@/components/ui";
import { listFilterOptions, NO_FILTER_OPTIONS, type FilterOptions } from "@/lib/db";
import { formatCount, formatDuration, formatTime } from "@/lib/format";
import {
  listSessions,
  PAGE_SIZE,
  parseSessionParams,
  sessionHref,
  sessionsHref,
  SHOW_OPTIONS,
  type SessionList,
  type SessionListParams,
} from "@/lib/sessions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sessions" };

export default async function SessionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const p = parseSessionParams(await searchParams);
  let data: SessionList | null = null;
  let options: FilterOptions = NO_FILTER_OPTIONS;
  let loadError: string | null = null;
  try {
    [data, options] = await Promise.all([listSessions(p), listFilterOptions()]);
  } catch (err) {
    console.error("Failed to load sessions:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }

  return (
    <div className="shell">
      <Header current="/sessions" />
      <FilterBar filters={p.filters} options={options}>
        <label>
          <span className="muted">Show</span>
          <select name="show" defaultValue={p.show}>
            {SHOW_OPTIONS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="grow">
          <span className="muted">Search</span>
          <input type="search" name="q" defaultValue={p.q} placeholder="Visited page, e.g. /checkout" />
        </label>
        <AutoRefresh />
      </FilterBar>

      {data ? <SessionTable data={data} p={p} /> : <StorageError message={loadError} />}
    </div>
  );
}

function SessionTable({ data, p }: { data: SessionList; p: SessionListParams }) {
  const pages = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
  return (
    <section className="card">
      <h2>
        Sessions <span className="muted">{formatCount(data.total)}</span>
      </h2>
      {data.sessions.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th className="issue-col">Journey</th>
                <th className="num">Pages</th>
                <th className="num hide-narrow">Clicks</th>
                <th className="num">Errors</th>
                <th className="num hide-narrow">Length</th>
                <th className="hide-narrow">Last active</th>
              </tr>
            </thead>
            <tbody>
              {data.sessions.map((s) => (
                <tr key={s.id}>
                  <td>
                    <Link href={sessionHref(s.id, p.filters)} className="issue-title">
                      {s.entry ?? "/"}
                      {s.exit && s.exit !== s.entry ? ` → ${s.exit}` : ""}
                    </Link>
                    <div className="muted issue-meta">
                      {s.browser ? <span>{s.browser}</span> : null}
                      {s.os ? <span>{s.os}</span> : null}
                      {s.env ? <span>{s.env}</span> : null}
                      {s.release ? <span>release {s.release}</span> : null}
                      {s.rage ? <span className="badge warn">rage clicks</span> : null}
                    </div>
                  </td>
                  <td className="num">{formatCount(s.pages)}</td>
                  <td className="num hide-narrow">{formatCount(s.clicks)}</td>
                  <td className="num">{s.errors ? <span className="badge poor">{s.errors}</span> : "0"}</td>
                  <td className="num hide-narrow nowrap">{formatDuration(s.end.getTime() - s.start.getTime())}</td>
                  <td className="nowrap muted hide-narrow">{formatTime(s.end)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="empty">
          No sessions in this time range. Sessions appear once the browser script (v2.1 or later) sends page views; the
          site can turn them off with <code>data-sessions=&quot;false&quot;</code>.
        </p>
      )}

      {pages > 1 ? (
        <nav className="pager" aria-label="Pages">
          {p.page > 1 ? <Link href={sessionsHref(p, p.page - 1)}>Previous</Link> : <span />}
          <span className="muted">
            Page {p.page} of {pages}
          </span>
          {p.page < pages ? <Link href={sessionsHref(p, p.page + 1)}>Next</Link> : <span />}
        </nav>
      ) : null}
    </section>
  );
}
