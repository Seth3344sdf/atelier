import { BoardClient } from "@/components/board/board-client";

export const metadata = { title: "Board · Atelier" };

export default async function BoardPage({ params }: { params: Promise<{ boardId: string }> }) {
  const { boardId } = await params;
  return <BoardClient boardId={boardId} />;
}
