import "server-only";
import { serviceDb } from "../db";
import { env } from "../env";
import { hashToken, randomToken } from "../crypto";
import { sendEmail } from "../email";

const TTL_MINUTES = 20;

/** Local-auth magic link. In Supabase mode the browser calls supabase.auth.signInWithOtp instead. */
export async function createMagicLink(email: string, next = "/"): Promise<{ url: string }> {
  const token = randomToken();
  const normalized = email.trim().toLowerCase();
  await serviceDb()`
    insert into auth.dev_magic_links (token_hash, email, redirect_to, expires_at)
    values (${hashToken(token)}, ${normalized}, ${next}, now() + make_interval(mins => ${TTL_MINUTES}))`;
  const url = `${env().APP_URL}/callback?token=${encodeURIComponent(token)}&next=${encodeURIComponent(next)}`;
  await sendEmail({
    to: normalized,
    kind: "magic_link",
    subject: "Your Atelier sign-in link",
    html: `<p>Click to sign in to Atelier (valid for ${TTL_MINUTES} minutes):</p><p><a href="${url}">Sign in</a></p>`,
  });
  return { url };
}

/** Consume a magic link; creates the auth user on first sign-in (trigger bootstraps the workspace). */
export async function consumeMagicLink(token: string): Promise<{ id: string; email: string; next: string } | null> {
  const sql = serviceDb();
  return sql.begin(async (tx) => {
    const [link] = await tx<{ email: string; redirect_to: string | null }[]>`
      update auth.dev_magic_links set used_at = now()
      where token_hash = ${hashToken(token)} and used_at is null and expires_at > now()
      returning email, redirect_to`;
    if (!link) return null;
    const [existing] = await tx<{ id: string }[]>`select id from auth.users where email = ${link.email}`;
    const id =
      existing?.id ??
      (await tx<{ id: string }[]>`insert into auth.users (email) values (${link.email}) returning id`)[0]!.id;
    await tx`update auth.users set last_sign_in_at = now() where id = ${id}`;
    return { id, email: link.email, next: link.redirect_to ?? "/" };
  });
}
