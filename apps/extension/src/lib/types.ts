export interface Settings {
  appUrl: string;
  token: string | null;
  email: string | null;
  workspaceId: string | null;
  boardId: string | null;
  hoverButton: boolean;
  minSize: number;
}

export interface MeResponse {
  user: { email: string };
  app_url: string;
  workspaces: { id: string; slug: string; name: string; role: string; boards: { id: string; name: string }[] }[];
  recent: { id: string; workspace_id: string; thumb_url: string; page_url: string | null; title: string | null; created_at: string }[];
}

export interface SaveImagePayload {
  image_url: string;
  page_url: string;
  page_title: string;
  alt_text: string;
  natural_width?: number;
  natural_height?: number;
}

export interface SelectionRect {
  x: number;
  y: number;
  width: number;
  height: number;
  devicePixelRatio: number;
}

/** Messages between content script / popup and the service worker. */
export type ExtMessage =
  | { type: "save-image"; payload: SaveImagePayload }
  | { type: "capture-selection"; rect: SelectionRect; page_url: string; page_title: string }
  | { type: "start-selection" }
  | { type: "toast"; tone: "ok" | "error" | "info"; message: string; href?: string }
  | { type: "get-settings" };

export type SaveResult = { ok: true; duplicate: boolean; library_url: string } | { ok: false; error: string };
