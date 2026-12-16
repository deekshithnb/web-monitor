import type { FilterOptions } from "@/lib/db";
import { RANGES, type Filters } from "@/lib/filters";

// A value from the URL stays selectable even if no recent data has it.
const withSelected = (values: string[], selected: string) =>
  selected === "all" || values.includes(selected) ? values : [...values, selected];

/**
 * Time range, environment and release selectors, submitted as a GET form so
 * the filters live in the URL. `hidden` keeps other page parameters;
 * `children` adds page-specific fields.
 */
export function FilterBar({
  filters,
  options,
  hidden = {},
  children,
}: {
  filters: Filters;
  options: FilterOptions;
  hidden?: Record<string, string | undefined>;
  children?: React.ReactNode;
}) {
  const envOptions = withSelected(options.envs, filters.env);
  const releaseOptions = withSelected(options.releases, filters.release);
  return (
    <form method="get" className="filters card">
      {Object.entries(hidden).map(([name, value]) =>
        value ? <input key={name} type="hidden" name={name} value={value} /> : null,
      )}
      <label>
        <span className="muted">Time</span>
        <select name="range" defaultValue={filters.range}>
          {Object.entries(RANGES).map(([key, r]) => (
            <option key={key} value={key}>
              {r.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span className="muted">Environment</span>
        <select name="env" defaultValue={filters.env}>
          <option value="all">All</option>
          {envOptions.map((env) => (
            <option key={env} value={env}>
              {env}
            </option>
          ))}
        </select>
      </label>
      {releaseOptions.length ? (
        <label>
          <span className="muted">Release</span>
          <select name="release" defaultValue={filters.release}>
            <option value="all">All</option>
            {releaseOptions.map((release) => (
              <option key={release} value={release}>
                {release}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {children}
      <button type="submit">Apply</button>
    </form>
  );
}
