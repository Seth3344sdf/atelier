"use client";
import { createContext, useContext } from "react";

export interface WsInfo {
  id: string;
  slug: string;
  name: string;
  role: "owner" | "editor" | "viewer";
  plan: string;
  credits: number;
  userId: string;
  userEmail: string;
  supabase: { url: string; anonKey: string } | null;
}

const Ctx = createContext<WsInfo | null>(null);

export function WorkspaceProvider({ value, children }: { value: WsInfo; children: React.ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWorkspace(): WsInfo {
  const v = useContext(Ctx);
  if (!v) throw new Error("useWorkspace outside WorkspaceProvider");
  return v;
}

export function canEdit(ws: WsInfo) {
  return ws.role !== "viewer";
}
