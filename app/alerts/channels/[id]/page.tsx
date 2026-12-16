import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Notice } from "@/components/Notice";
import { Header } from "@/components/ui";
import { CHANNEL_TYPES, channelTarget, getChannel, parseId } from "@/lib/alerts/store";
import { firstParam } from "@/lib/filters";
import { canEdit } from "@/lib/session";
import type { AlertChannelDoc, AlertChannelType } from "@/lib/types";
import { saveChannelAction } from "../../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Alert channel" };

const HELP: Record<AlertChannelType, string> = {
  slack:
    "In Slack, create an app with Incoming Webhooks turned on (api.slack.com/apps), add a webhook to the channel that should get alerts, and paste its URL here.",
  email:
    "Messages are sent through the SMTP server set in SMTP_URL on the monitor (for example AWS SES, SendGrid, Mailgun or your mail provider).",
  webhook:
    "The monitor posts a JSON body (event, kind, rule, title, text, url, firedAt) to this URL. With a secret, the X-Web-Monitor-Signature header holds sha256=<HMAC-SHA256 of the body>.",
};

export default async function ChannelPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const isNew = id === "new";
  const editable = await canEdit();
  if (isNew && !editable) redirect("/alerts");
  const objectId = isNew ? null : parseId(id);
  if (!isNew && !objectId) notFound();
  const existing = objectId ? await getChannel(objectId) : null;
  if (!isNew && !existing) notFound();

  const typeParam = firstParam(sp.type) as AlertChannelType | undefined;
  const type = existing?.type ?? (typeParam && typeParam in CHANNEL_TYPES ? typeParam : null);
  if (!type) notFound();

  return (
    <div className="shell">
      <Header current="/alerts" />
      <p>
        <Link href="/alerts">← Alerts</Link>
      </p>
      <Notice error={firstParam(sp.error)} />
      <ChannelForm readOnly={!editable} id={objectId?.toHexString()} type={type} channel={existing} />
    </div>
  );
}

function ChannelForm({
  id,
  type,
  channel,
  readOnly,
}: {
  id?: string;
  type: AlertChannelType;
  channel: AlertChannelDoc | null;
  readOnly: boolean;
}) {
  const smtpMissing = type === "email" && !process.env.SMTP_URL?.trim();
  return (
    <section className="card section">
      <h2>
        {id ? "Edit" : "New"} {CHANNEL_TYPES[type]} channel
      </h2>
      <p className="muted">{HELP[type]}</p>
      {smtpMissing ? (
        <p className="notice notice-error">SMTP_URL is not set on the monitor, so email cannot be sent yet.</p>
      ) : null}
      <form action={saveChannelAction} className="form">
        <fieldset className="form-fieldset" disabled={readOnly}>
          {id ? <input type="hidden" name="id" value={id} /> : null}
          <input type="hidden" name="type" value={type} />
          <label className="field">
            <span>Name</span>
            <input
              name="name"
              defaultValue={channel?.name ?? ""}
              placeholder={type === "slack" ? "#alerts" : type === "email" ? "On-call team" : "Incident tool"}
              maxLength={100}
            />
          </label>

          {type === "email" ? (
            <label className="field">
              <span>Email addresses</span>
              <input name="emails" defaultValue={channel?.emails?.join(", ") ?? ""} placeholder="dev@example.com, ops@example.com" required />
              <span className="field-hint">Separate several with commas. Up to 20.</span>
            </label>
          ) : (
            <label className="field">
              <span>{type === "slack" ? "Slack webhook URL" : "Webhook URL"}</span>
              {/* The saved URL is a secret, so it is not put back in the page. */}
              <input
                name="url"
                type="url"
                placeholder={
                  channel?.url
                    ? `Saved: ${channelTarget(channel)} (leave empty to keep)`
                    : type === "slack"
                      ? "https://hooks.slack.com/services/…"
                      : "https://example.com/hooks/web-monitor"
                }
                required={!channel?.url}
              />
            </label>
          )}

          {type === "webhook" ? (
            <label className="field">
              <span>Signing secret (optional)</span>
              <input name="secret" type="password" autoComplete="off" placeholder={channel?.secret ? "Saved (leave empty to keep)" : ""} />
              {channel?.secret ? (
                <span className="field-hint">
                  <label>
                    <input type="checkbox" name="clearSecret" /> Remove the saved secret
                  </label>
                </span>
              ) : null}
            </label>
          ) : null}

        </fieldset>
        {readOnly ? (
          <p className="muted">Read-only access: sign in with the admin password to change this.</p>
        ) : (
          <div className="form-actions">
            <button type="submit">Save channel</button>
            <Link href="/alerts">Cancel</Link>
          </div>
        )}
      </form>
    </section>
  );
}
