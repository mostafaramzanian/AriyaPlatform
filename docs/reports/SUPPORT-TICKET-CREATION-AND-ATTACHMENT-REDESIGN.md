# Support Ticket Creation & Attachment Redesign + CC Recipients

Date: 2026-11-02 · Branch: `ui-redesign`

## Reference-adopted features (implemented)

| Feature | State |
|---|---|
| Two-column نوع درخواست / سطح اولویت | ✅ Implemented |
| Subject + body with live counters (160/4000 backend bounds) | ✅ Implemented |
| Drag & drop multi-file zone + pending list (name/size/remove/dedupe) | ✅ Implemented |
| Upload after ticket creation via existing `POST /tickets/:id/attachments` | ✅ Implemented |
| Partial-failure panel: per-file retry without a second ticket | ✅ Implemented |
| Real CC (rónusht) recipients — full stack | ✅ Implemented |

**Intentionally excluded:** department routing, subsystem field, save-draft, SLA promises, CC by arbitrary email — no backend contract exists for them.

## CC RECIPIENTS — IMPLEMENTATION AND VERIFICATION

- **DB:** new `TicketCcRecipient` (ticketId, userId, addedById, unique[ticketId,userId], cascades) — additive migration `20261102120000_ticket_cc_recipients`; no existing data touched.
- **API:** `CreateTicketDto.ccUserIds?: string[]` (max 10, UUID each). `GET /tickets?scope=cc`. `TicketDetailDto.ccRecipients` (allowlisted person projection only).
- **Validation:** dedupe, cap 10, requester refused, every id must be an active same-tenant user — one bad id fails the whole create; recipients + ticket + history row in ONE transaction.
- **Authorization:** `visibility()` extended — non-agent sees `requesterId = me OR cc.some.userId = me`. CC gains read only; internal comments stay filtered (`isInternal` predicate unchanged), internal attachments refused (same assertTicketVisible), all write paths keep their own checks.
- **Notifications:** CC hear about creation, public comments (`notifyCommentAudience` extended) and public status changes (`ticketAudience`). Internal notes never notify.
- **UI:** searchable multi-select chips (`fetchDirectory` debounced, dupes filtered), «رونوشت برای من» scope pill in the list, «گیرندگان رونوشت» read-only section in detail.
- **Attachments:** upload happens only after the ticket exists (route requires visibility). Frontend validation mirrors the backend allowlist + 10 MB; SVG stays excluded; ZIP is stored opaque (no extraction).

## Tests / builds

| Check | Result |
|---|---|
| API `tsc --noEmit` | PASS (Prisma client regenerated) |
| Web `tsc --noEmit` | PASS |
| Web jest (SupportView + TicketDetailView + support-api) | **46/46 PASS** |
| eslint / prettier (changed files) | clean |

**Not verified:** live browser draw of the new form, real MinIO upload round-trip, migration against a live DB, cross-tenant HTTP probes, realtime inbox arrival for CC notifications — need the running stack + migrated DB.
