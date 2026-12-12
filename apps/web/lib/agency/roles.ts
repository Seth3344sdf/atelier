/**
 * Job roles (titles) and what each may do.
 *
 * Permissions are still the three levels the database enforces (owner, editor, viewer). A title
 * names the person's job and maps onto one level; `administrator` additionally manages people and
 * policies, and `creative_director` is an approver by default. Reviewers and clients are
 * review-only: they can look, comment and approve, and change nothing else.
 * People who review through a share link need no account at all.
 *
 * Pure: shared by the server, the Settings page and the tests.
 */
export const LEVELS = ["owner", "editor", "viewer"] as const;
export type Level = (typeof LEVELS)[number];

export const TITLES = ["administrator", "creative_director", "designer", "editor", "reviewer", "client", "viewer"] as const;
export type Title = (typeof TITLES)[number];
export type RoleName = "owner" | Title;

export const ROLE_LABEL: Record<RoleName, string> = {
  owner: "Owner",
  administrator: "Administrator",
  creative_director: "Creative director",
  designer: "Designer",
  editor: "Editor",
  reviewer: "Reviewer",
  client: "Client",
  viewer: "Viewer",
};

export const TITLE_LEVEL: Record<Title, Exclude<Level, "owner">> = {
  administrator: "editor",
  creative_director: "editor",
  designer: "editor",
  editor: "editor",
  reviewer: "viewer",
  client: "viewer",
  viewer: "viewer",
};

export const CAPABILITIES = [
  { id: "view", label: "See the library, boards, campaigns and the brand" },
  { id: "comment", label: "Comment, approve and request changes" },
  { id: "create", label: "Save, upload, generate and edit images" },
  { id: "campaigns", label: "Create campaigns, review links and exports" },
  { id: "brand", label: "Edit the brand kit, rules and taste" },
  { id: "approve_campaign", label: "Count as an internal approver by default" },
  { id: "people", label: "Invite and remove people, set policies, read the activity log" },
  { id: "billing", label: "Billing, renaming and deleting the workspace" },
] as const;
export type Capability = (typeof CAPABILITIES)[number]["id"];

const EDITOR_CAPS: Capability[] = ["view", "comment", "create", "campaigns", "brand"];
const VIEWER_CAPS: Capability[] = ["view", "comment"];

export const ROLE_CAPABILITIES: Record<RoleName, Capability[]> = {
  owner: [...EDITOR_CAPS, "approve_campaign", "people", "billing"],
  administrator: [...EDITOR_CAPS, "people"],
  creative_director: [...EDITOR_CAPS, "approve_campaign"],
  designer: EDITOR_CAPS,
  editor: EDITOR_CAPS,
  reviewer: VIEWER_CAPS,
  client: VIEWER_CAPS,
  viewer: ["view"],
};

export interface MemberRole {
  role: Level;
  title?: string | null;
}

/** The name shown for a member: their title when it fits their level, else the level itself. */
export function roleName(m: MemberRole): RoleName {
  if (m.role === "owner") return "owner";
  const t = m.title as Title | null | undefined;
  if (t && TITLES.includes(t) && TITLE_LEVEL[t] === m.role) return t;
  return m.role;
}

export function can(m: MemberRole, cap: Capability): boolean {
  return ROLE_CAPABILITIES[roleName(m)].includes(cap);
}

/** Owners and administrators manage people and policies. */
export const isWorkspaceAdmin = (m: MemberRole): boolean => can(m, "people");

export function isTitle(v: unknown): v is Title {
  return typeof v === "string" && (TITLES as readonly string[]).includes(v);
}
