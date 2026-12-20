"use client";

import { ReportButton } from "@/components/ui/ReportButton";
import { LikeButton, type LikeTargetType } from "@/components/ui/LikeButton";

/** Bottom action bar for Experience, File, and Buzzora detail pages: Report on left, Like on right. */
export function DetailActionBar({
  targetType,
  targetId,
  authorId,
  initialLikesCount,
  initialLiked,
}: {
  targetType: LikeTargetType;
  targetId: string;
  authorId?: string;
  initialLikesCount: number;
  initialLiked: boolean;
}) {
  return (
    <div className="detail-actions-bar">
      <div className="detail-actions-left">
        <ReportButton targetType={targetType} targetId={targetId} authorId={authorId} inline />
      </div>
      <div className="detail-actions-right">
        <LikeButton targetType={targetType} targetId={targetId} initialCount={initialLikesCount} initialLiked={initialLiked} />
      </div>
    </div>
  );
}
