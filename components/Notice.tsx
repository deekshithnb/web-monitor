/** The short message an action leaves in the URL (?notice= or ?error=). */
export function Notice({ notice, error }: { notice?: string; error?: string }) {
  if (error)
    return (
      <p className="notice notice-error" role="alert">
        {error.slice(0, 300)}
      </p>
    );
  if (notice)
    return (
      <p className="notice" role="status">
        {notice.slice(0, 300)}
      </p>
    );
  return null;
}
