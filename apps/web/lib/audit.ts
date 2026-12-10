import "server-only";
import { serviceDb } from "./db";

export async function audit(entry: {
  workspaceId?: string | null;
  actorId?: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  meta?: Record<string, unknown>;
  ip?: string | null;
}): Promise<void> {
  await serviceDb()`
    insert into audit_logs (workspace_id, actor_id, action, target_type, target_id, meta, ip)
    values (${entry.workspaceId ?? null}, ${entry.actorId ?? null}, ${entry.action}, ${entry.targetType ?? null},
      ${entry.targetId ?? null}, ${serviceDb().json((entry.meta ?? {}) as never)}, ${entry.ip ?? null})`;
}
