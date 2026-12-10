// DG-5: the weekly job fails only for a systemic problem. Pure, so a test can run it.
export function digestRunFailed(r: DigestCounts): boolean {
  return (r.failed > 0 && r.sent === 0) || r.notMarked > 0;
}

export interface DigestCounts { sent: number; failed: number; notMarked: number }
