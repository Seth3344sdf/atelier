import { Suspense } from "react";
import { BoardsList } from "@/components/board/boards-list";

export const metadata = { title: "Boards · Atelier" };

export default function BoardsPage() {
  return (
    <Suspense>
      <BoardsList />
    </Suspense>
  );
}
