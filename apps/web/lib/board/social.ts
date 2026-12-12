import "server-only";
/** C22: comments on a board or one of its images (threads, resolve, mentions) and one up-vote per member per image. */
import { z } from "zod";
import { asUser, serviceDb } from "../db";
import { badRequest, notFound } from "../http";

export const commentSchema = z.object({
  body: z.string().trim().min(1).max(2000),
  asset_id: z.string().uuid().nullable().optional(),
  parent_id: z.string().uuid().nullable().optional(),
  mentions: z.array(z.string().uuid()).max(20).default([]),
});

export interface BoardComment {
  id: string;
  asset_id: string | null;
  parent_id: string | null;
  author_id: string;
  author_name: string;
  body: string;
  mentions: string[];
  resolved_at: string | null;
  created_at: string;
}
export interface Member { user_id: string; name: string }

/** Names for the mention picker and for authors. Caller has already checked membership. */
export async function boardMembers(workspaceId: string): Promise<Member[]> {
  const rows = await serviceDb()<{ user_id: string; email: string | null; full_name: string | null }[]>`
    select m.user_id, p.email, p.full_name from workspace_members m left join profiles p on p.id = m.user_id
    where m.workspace_id = ${workspaceId} order by m.created_at`;
  return rows.map((r) => ({ user_id: r.user_id, name: r.full_name?.trim() || r.email?.split("@")[0] || "Member" }));
}

/** "@name" tokens in the text that match a member, as user ids. Longest names first so "Ana Maria" wins over "Ana". */
export function extractMentions(body: string, members: Member[]): string[] {
  let lower = body.toLowerCase();
  const out: string[] = [];
  for (const m of [...members].sort((a, b) => b.name.length - a.name.length)) {
    const token = `@${m.name.toLowerCase()}`;
    for (let at = lower.indexOf(token); at >= 0; at = lower.indexOf(token, at + 1)) {
      const after = lower[at + token.length];
      if (after !== undefined && /[a-z0-9]/.test(after)) continue;
      out.push(m.user_id);
      // Blank the match so a shorter name inside it ("Ana" in "Ana Maria") is not counted too.
      lower = lower.slice(0, at) + " ".repeat(token.length) + lower.slice(at + token.length);
      break;
    }
  }
  return [...new Set(out)];
}

export async function listSocial(userId: string, boardId: string, workspaceId: string) {
  const members = await boardMembers(workspaceId);
  const name = new Map(members.map((m) => [m.user_id, m.name]));
  return asUser(userId, async (tx) => {
    const comments = await tx<{ id: string; asset_id: string | null; parent_id: string | null; author_id: string; body: string; mentions: string[]; resolved_at: Date | null; created_at: Date }[]>`
      select id, asset_id, parent_id, author_id, body, mentions, resolved_at, created_at from board_comments where board_id = ${boardId} order by created_at limit 1000`;
    const votes = await tx<{ asset_id: string; n: number; mine: boolean }[]>`
      select asset_id, count(*)::int as n, bool_or(user_id = ${userId}) as mine from board_votes where board_id = ${boardId} group by asset_id`;
    return {
      members,
      comments: comments.map((c): BoardComment => ({ ...c, author_name: name.get(c.author_id) ?? "Former member", resolved_at: c.resolved_at?.toISOString() ?? null, created_at: c.created_at.toISOString() })),
      votes: Object.fromEntries(votes.map((v) => [v.asset_id, { count: v.n, mine: v.mine }])) as Record<string, { count: number; mine: boolean }>,
    };
  });
}

export async function addComment(userId: string, boardId: string, workspaceId: string, input: z.infer<typeof commentSchema>): Promise<{ id: string }> {
  const members = await boardMembers(workspaceId);
  const valid = new Set(members.map((m) => m.user_id));
  const mentions = [...new Set([...input.mentions.filter((m) => valid.has(m)), ...extractMentions(input.body, members)])];
  return asUser(userId, async (tx) => {
    let assetId = input.asset_id ?? null;
    if (input.parent_id) {
      const [p] = await tx<{ asset_id: string | null; parent_id: string | null }[]>`select asset_id, parent_id from board_comments where id = ${input.parent_id} and board_id = ${boardId}`;
      if (!p) throw notFound("That comment is gone");
      if (p.parent_id) throw badRequest("Reply to the first comment of the thread");
      assetId = p.asset_id;
    } else if (assetId) {
      const [on] = await tx`select 1 from board_items where board_id = ${boardId} and asset_id = ${assetId} limit 1`;
      if (!on) throw badRequest("That image is not on this board");
    }
    const [row] = await tx<{ id: string }[]>`
      insert into board_comments (board_id, asset_id, parent_id, author_id, body, mentions)
      values (${boardId}, ${assetId}, ${input.parent_id ?? null}, ${userId}, ${input.body}, ${mentions}::uuid[]) returning id`;
    return row!;
  });
}

export async function resolveComment(userId: string, boardId: string, commentId: string, resolved: boolean): Promise<void> {
  const rows = await asUser(userId, (tx) => tx`
    update board_comments set resolved_at = ${resolved ? new Date() : null}, resolved_by = ${resolved ? userId : null}
    where id = ${commentId} and board_id = ${boardId} and parent_id is null returning id`);
  if (!rows.length) throw notFound("Comment not found, or you cannot change it");
}

export async function deleteComment(userId: string, boardId: string, commentId: string): Promise<void> {
  const rows = await asUser(userId, (tx) => tx`delete from board_comments where id = ${commentId} and board_id = ${boardId} returning id`);
  if (!rows.length) throw notFound("Comment not found, or you cannot delete it");
}

/** Toggle the caller's up-vote on an image of the board. */
export async function toggleVote(userId: string, boardId: string, assetId: string): Promise<{ voted: boolean; count: number }> {
  return asUser(userId, async (tx) => {
    const [on] = await tx`select 1 from board_items where board_id = ${boardId} and asset_id = ${assetId} limit 1`;
    if (!on) throw badRequest("That image is not on this board");
    const removed = await tx`delete from board_votes where board_id = ${boardId} and asset_id = ${assetId} and user_id = ${userId} returning user_id`;
    if (!removed.length) await tx`insert into board_votes (board_id, asset_id, user_id) values (${boardId}, ${assetId}, ${userId})`;
    const [c] = await tx<{ n: number }[]>`select count(*)::int as n from board_votes where board_id = ${boardId} and asset_id = ${assetId}`;
    return { voted: !removed.length, count: c?.n ?? 0 };
  });
}
