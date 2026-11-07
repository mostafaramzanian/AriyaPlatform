import { coreGet, corePost } from './core-http';

export interface TrashItem {
  id: string;
  entityType:
    | 'SURVEY_DRAFT'
    | 'CORRESPONDENCE_DRAFT'
    | 'REMINDER'
    | 'BLOG_POST'
    | 'MEDIA'
    | 'STOCK_TRANSFER_DRAFT'
    | 'BOM_DRAFT'
    | 'STOCK_COUNT_OPEN'
    | 'PURCHASE_DRAFT'
    | 'CHECK_REQUEST_DRAFT';
  entityId: string;
  title: string;
  deletedAt: string;
  reason?: string | null;
}

export interface TrashCounts {
  SURVEY_DRAFT: number;
  CORRESPONDENCE_DRAFT: number;
  REMINDER: number;
  BLOG_POST: number;
  MEDIA: number;
  STOCK_TRANSFER_DRAFT: number;
  BOM_DRAFT: number;
  STOCK_COUNT_OPEN: number;
  PURCHASE_DRAFT: number;
  CHECK_REQUEST_DRAFT: number;
}

export interface TrashList {
  items: TrashItem[];
  nextCursor: string | null;
  canManage: boolean;
  counts?: TrashCounts;
  total?: number;
}

export function listTrash(
  query: { entityType?: string; search?: string; cursor?: string } = {}
): Promise<TrashList> {
  const params = new URLSearchParams();
  if (query.entityType) params.set('entityType', query.entityType);
  if (query.search) params.set('search', query.search);
  if (query.cursor) params.set('cursor', query.cursor);
  const qs = params.toString();
  return coreGet<TrashList>(`/trash${qs ? `?${qs}` : ''}`);
}

export function restoreTrashItem(id: string): Promise<{ restored: true }> {
  return corePost<{ restored: true }>(`/trash/${encodeURIComponent(id)}/restore`);
}

export interface TrashPreview {
  entityType: TrashItem['entityType'];
  title: string;
  /** Owning-module display fields, flattened into the response body. */
  [field: string]: unknown;
}

export function getTrashPreview(id: string): Promise<TrashPreview> {
  return coreGet<TrashPreview>(`/trash/${encodeURIComponent(id)}`);
}
