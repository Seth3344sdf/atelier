"use client";
/**
 * "Make it more me" for any image, anywhere in the app (library, boards, campaigns):
 *
 *   <MoreMeButton assetId={asset.id} />
 *
 * One button that states its cost. It opens the image in Create and starts the restyle there, so
 * the person lands on the before/after and the keep-or-discard choice. Nothing is charged until
 * they click.
 */
import Link from "next/link";
import { Sparkles } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { useWorkspace, canEdit } from "@/components/shell/workspace-context";

export function moreMeHref(workspaceSlug: string, assetId: string): string {
  return `/w/${workspaceSlug}/studio?image=${assetId}&do=more-me`;
}

export function MoreMeButton({ assetId, size = "sm", variant = "outline", className }: { assetId: string; size?: ButtonProps["size"]; variant?: ButtonProps["variant"]; className?: string }) {
  const ws = useWorkspace();
  if (!canEdit(ws)) return null;
  return (
    <Button asChild size={size} variant={variant} className={className}>
      <Link href={moreMeHref(ws.slug, assetId)} data-testid="more-me-link" title="Restyles this image toward your taste, keeping the subject and composition. 1 credit."><Sparkles /> Make it more me · 1 credit</Link>
    </Button>
  );
}
