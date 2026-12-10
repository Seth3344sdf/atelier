"use client";
import dynamic from "next/dynamic";
import { Spinner } from "@/components/ui/primitives";

// tldraw is client-only.
const BoardEditor = dynamic(() => import("./board-editor").then((m) => m.BoardEditor), {
  ssr: false,
  loading: () => <div className="grid h-full place-items-center"><Spinner /></div>,
});

export function BoardClient({ boardId }: { boardId: string }) {
  return (
    <div className="h-screen">
      <BoardEditor boardId={boardId} />
    </div>
  );
}
