import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FOUNDING, monthlyCreditsFor } from "@atelier/shared";
import { serviceDb } from "@/lib/db";
import { acceptInvite, createConciergeWorkspace, sendInvite } from "@/lib/concierge";

const sql = () => serviceDb();
const users: string[] = [];
const workspaces: string[] = [];
const stamp = Date.now();

async function makeUser(tag: string) {
  const email = `${tag}-${stamp}@test.local`;
  const [u] = await sql()<{ id: string }[]>`insert into auth.users (email) values (${email}) returning id`;
  const [w] = await sql()<{ id: string }[]>`select id from workspaces where owner_id = ${u!.id}`;
  users.push(u!.id);
  workspaces.push(w!.id);
  return { id: u!.id, email, wsId: w!.id };
}

let admin: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  admin = await makeUser("concierge-admin");
});

afterAll(async () => {
  await sql()`delete from workspaces where id = any(${workspaces}::uuid[])`;
  await sql()`delete from workspaces where slug like ${`cc-${stamp}%`}`;
  await sql()`delete from auth.users where id = any(${users}::uuid[])`;
});

describe("concierge workspaces", () => {
  it("creates a founding workspace with consent on record and Pro credits from day one", async () => {
    const { workspaceId } = await createConciergeWorkspace({
      adminId: admin.id, brandName: "Fern & Co", founderEmail: "founder@fern.test", slug: `cc-${stamp}-a`,
      consent: "Founder agreed on a call to let Atelier upload their own photos and logo.", founding: true,
    });
    workspaces.push(workspaceId);
    const [w] = await sql()<{ founding_member: boolean; days: number; credits_balance: number; consent: boolean }[]>`
      select founding_member, extract(day from founding_expires_at - now())::int as days, credits_balance,
        concierge_consent is not null and concierge_consent_at is not null as consent
      from workspaces where id = ${workspaceId}`;
    expect(w!.founding_member).toBe(true);
    expect(w!.days).toBeGreaterThanOrEqual(181);
    expect(w!.consent).toBe(true);
    expect(w!.credits_balance).toBe(10 + monthlyCreditsFor("pro", 1));
  });

  it("refuses a taken slug", async () => {
    await expect(createConciergeWorkspace({
      adminId: admin.id, brandName: "Dup", founderEmail: "x@y.test", slug: `cc-${stamp}-a`, consent: "x".repeat(30), founding: false,
    })).rejects.toThrow(/taken/);
  });

  it("caps founding brands", async () => {
    const [c] = await sql()<{ n: number }[]>`select count(*)::int as n from workspaces where founding_member`;
    const fill = FOUNDING.maxBrands - c!.n;
    // Fill the remaining spots cheaply, then the next founding create must fail.
    const filler: string[] = [];
    for (let i = 0; i < fill; i++) {
      const [w] = await sql()<{ id: string }[]>`insert into workspaces (slug, name, owner_id, founding_member)
        values (${`cc-${stamp}-fill-${i}`}, 'Filler', ${admin.id}, true) returning id`;
      filler.push(w!.id);
    }
    try {
      await expect(createConciergeWorkspace({
        adminId: admin.id, brandName: "Late", founderEmail: "late@y.test", slug: `cc-${stamp}-late`, consent: "x".repeat(30), founding: true,
      })).rejects.toThrow(/founding spots are taken/);
    } finally {
      await sql()`delete from workspaces where id = any(${filler}::uuid[])`;
    }
  });

  it("hands the workspace over: founder becomes owner, admin leaves, the founder's empty auto-workspace goes", async () => {
    const { workspaceId } = await createConciergeWorkspace({
      adminId: admin.id, brandName: "Moss Studio", founderEmail: "moss@test.local", slug: `cc-${stamp}-b`,
      consent: "Founder emailed consent for us to upload their product shots.", founding: false,
    });
    workspaces.push(workspaceId);
    await sql()`insert into taste_profiles (workspace_id, version, is_active, style_brief) values (${workspaceId}, 1, true, 'warm, earthy')`;
    const founder = await makeUser("moss-founder");
    const url = await sendInvite({ workspaceId, email: founder.email, role: "owner", invitedBy: admin.id, kind: "concierge" });
    const token = url.split("/invite/")[1]!;

    const res = await acceptInvite(token, { id: founder.id, email: founder.email });
    expect(res?.workspaceId).toBe(workspaceId);

    const [w] = await sql()<{ owner_id: string; onboarded: boolean }[]>`
      select owner_id, onboarding_completed_at is not null as onboarded from workspaces where id = ${workspaceId}`;
    expect(w!.owner_id).toBe(founder.id);
    expect(w!.onboarded).toBe(true);
    const members = await sql()<{ user_id: string; role: string }[]>`select user_id, role from workspace_members where workspace_id = ${workspaceId}`;
    expect(members).toEqual([{ user_id: founder.id, role: "owner" }]);
    const [auto] = await sql()<{ n: number }[]>`select count(*)::int as n from workspaces where id = ${founder.wsId}`;
    expect(auto!.n).toBe(0);
    const [log] = await sql()<{ n: number }[]>`select count(*)::int as n from audit_logs where workspace_id = ${workspaceId} and action = 'concierge.handoff'`;
    expect(log!.n).toBe(1);

    // The token is single-use.
    expect(await acceptInvite(token, { id: founder.id, email: founder.email })).toBeNull();
  });

  it("keeps a founder's auto-workspace once it has content", async () => {
    const { workspaceId } = await createConciergeWorkspace({
      adminId: admin.id, brandName: "Kiln", founderEmail: "kiln@test.local", slug: `cc-${stamp}-c`,
      consent: "Founder agreed in writing to the concierge upload.", founding: false,
    });
    workspaces.push(workspaceId);
    const founder = await makeUser("kiln-founder");
    await sql()`insert into boards (workspace_id, name, created_by) values (${founder.wsId}, 'Mine', ${founder.id})`;
    const url = await sendInvite({ workspaceId, email: founder.email, role: "owner", invitedBy: admin.id, kind: "concierge" });
    await acceptInvite(url.split("/invite/")[1]!, { id: founder.id, email: founder.email });
    const [auto] = await sql()<{ n: number }[]>`select count(*)::int as n from workspaces where id = ${founder.wsId}`;
    expect(auto!.n).toBe(1);
  });
});
