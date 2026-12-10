import "server-only";
import { Resend } from "resend";
import { serviceDb } from "./db";
import { env } from "./env";

export interface EmailInput {
  to: string;
  subject: string;
  html: string;
  kind: string;
}

/**
 * Every email is written to email_outbox. With RESEND_API_KEY it is sent via
 * Resend; otherwise it is logged (local dev) so flows stay testable.
 */
export async function sendEmail(input: EmailInput): Promise<{ id: string; status: string }> {
  const sql = serviceDb();
  const [row] = await sql<{ id: string }[]>`
    insert into email_outbox (to_email, subject, html, kind)
    values (${input.to}, ${input.subject}, ${input.html}, ${input.kind}) returning id`;
  const id = row!.id;
  const key = env().RESEND_API_KEY;
  if (!key) {
    if (env().NODE_ENV !== "test") console.info(`[email:${input.kind}] to=${input.to} subject="${input.subject}"\n${input.html}`);
    await sql`update email_outbox set status = 'logged' where id = ${id}`;
    return { id, status: "logged" };
  }
  try {
    const resend = new Resend(key);
    const res = await resend.emails.send({ from: env().EMAIL_FROM, to: input.to, subject: input.subject, html: input.html });
    if (res.error) throw new Error(res.error.message);
    await sql`update email_outbox set status = 'sent', provider_id = ${res.data?.id ?? null} where id = ${id}`;
    return { id, status: "sent" };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await sql`update email_outbox set status = 'failed', error = ${msg} where id = ${id}`;
    return { id, status: "failed" };
  }
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
