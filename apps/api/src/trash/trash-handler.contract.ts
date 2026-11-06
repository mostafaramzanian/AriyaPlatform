/**
 * Phase 4 — owning modules register restore handlers here (same inversion the
 * inbox-source registry uses), so TrashService never imports the modules it
 * restores INTO and there is no circular dependency: TrashModule exports the
 * token; owners import TrashModule, call register() on init, and the trash
 * service resolves the handler by entityType at restore time.
 */
export const TRASH_HANDLERS = 'TrashHandlers';

export interface TrashHandler {
  /**
   * Restore the entity identified by entityId for the actor (re-checks
   * ownership/tenant inside the OWNING module). Throw NotFoundException when
   * the row no longer exists; ConflictException when a business rule now
   * forbids restoration (reported to the caller as a clear error).
   */
  restore(actor: { userId: string; tenantId: string | null }, entityId: string): Promise<void>;

  /**
   * Optional read-only preview of the soft-deleted entity, resolved inside the
   * OWNING module with the same actor. TrashService only calls this after the
   * same ownership/tenant checks it performs for restore. Return a small,
   * display-safe projection — never the full entity.
   */
  preview?(
    actor: { userId: string; tenantId: string | null },
    entityId: string
  ): Promise<Record<string, unknown>>;

  /**
   * Optional orphan scan for the reconciliation sweep: return up to `limit`
   * of the module's soft-deleted rows so TrashService can re-register any whose
   * TrashItem was lost to a cross-database failure. Restored rows (deletedAt
   * cleared) must NOT be returned — the sweep is a backstop, not a re-trasher.
   */
  listTrashed?(limit: number): Promise<
    Array<{
      entityId: string;
      tenantId: string | null;
      deletedById: string | null;
      title: string;
    }>
  >;
}

export interface TrashHandlerRegistryPort {
  register(entityType: string, handler: TrashHandler): void;
}
