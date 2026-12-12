import { BoardSheet } from "@/components/board/board-sheet";

export const metadata = { title: "Board brief · Atelier" };

export default async function BoardBriefPage({ params, searchParams }: { params: Promise<{ boardId: string }>; searchParams: Promise<{ doc?: string }> }) {
  const { boardId } = await params;
  const { doc } = await searchParams;
  return <BoardSheet boardId={boardId} doc={doc === "identity" ? "identity" : "brief"} />;
}
