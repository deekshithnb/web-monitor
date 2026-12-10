import { RANGES, type Filters } from "@/lib/filters";

/**
 * Time range and environment selectors, submitted as a GET form so the
 * filters live in the URL. `hidden` keeps other page parameters; `children`
 * adds page-specific fields.
 */
export function FilterBar({
  filters,
  envs,
  hidden = {},
  children,
}: {
  filters: Filters;
  envs: string[];
  hidden?: Record<string, string | undefined>;
  children?: React.ReactNode;
}) {
  const envOptions = filters.env === "all" || envs.includes(filters.env) ? envs : [...envs, filters.env];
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
      {children}
      <button type="submit">Apply</button>
    </form>
  );
}
