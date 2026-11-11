import { z } from 'zod';
import type { ProviderInbound } from '../providers/pingcode-adapter.js';
import type { PcMessageCheckpoint } from './model.js';

const timestamp = z.iso.datetime({ offset: true });
const checkpointSchema = z.object({
  version: z.literal(1),
  completedThrough: timestamp.nullable(),
  scan: z.object({ createdAfter: timestamp.nullable(), cursor: z.string().min(1), headCreatedAt: timestamp.nullable() }).nullable(),
});

export type MessagePage = { hasMore: boolean; nextCursor?: string | null };
export type CheckpointAdvance = {
  checkpoint: PcMessageCheckpoint;
  repeatedCursor: boolean;
  missingCreatedAt: number;
  headCreatedAt: string | null;
};

/** Parses persisted progress without letting one corrupt row stop message polling forever. */
export function parseMessageCheckpoint(raw: unknown): { checkpoint: PcMessageCheckpoint; corrupt: boolean } {
  if (raw === null || raw === undefined) return { checkpoint: { version: 1, completedThrough: null, scan: null }, corrupt: false };
  const parsed = checkpointSchema.safeParse(raw);
  return parsed.success
    ? { checkpoint: parsed.data, corrupt: false }
    : { checkpoint: { version: 1, completedThrough: null, scan: null }, corrupt: true };
}

/**
 * Advances one page. A repeated cursor is reported instead of thrown so the caller can clear only
 * the scan and restart from the newest message; a message without upstreamCreatedAt is still routed
 * but cannot contribute to the next completedThrough boundary.
 */
export function advanceMessageCheckpoint(checkpoint: PcMessageCheckpoint, messages: ProviderInbound[],
  page: MessagePage, seenCursors: Set<string>, createdAfter: string | null): CheckpointAdvance {
  let headCreatedAt = checkpoint.scan?.headCreatedAt ?? null;
  let missingCreatedAt = 0;
  for (const message of messages) {
    if (!message.upstreamCreatedAt) { missingCreatedAt += 1; continue; }
    if (!headCreatedAt || Date.parse(message.upstreamCreatedAt) > Date.parse(headCreatedAt)) {
      headCreatedAt = message.upstreamCreatedAt;
    }
  }
  const nextCursor = page.hasMore ? page.nextCursor : null;
  if (nextCursor && seenCursors.has(nextCursor)) {
    return { checkpoint, repeatedCursor: true, missingCreatedAt, headCreatedAt };
  }
  const next: PcMessageCheckpoint = {
    version: 1,
    completedThrough: nextCursor ? checkpoint.completedThrough : headCreatedAt ?? checkpoint.completedThrough,
    scan: nextCursor ? { createdAfter, cursor: nextCursor, headCreatedAt } : null,
  };
  return { checkpoint: next, repeatedCursor: false, missingCreatedAt, headCreatedAt };
}
