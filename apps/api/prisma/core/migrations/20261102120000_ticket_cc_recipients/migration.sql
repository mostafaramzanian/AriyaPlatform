-- Ticket CC recipients: real read-only participants copied on a request.
-- Additive only — existing tickets, comments and attachments are untouched.
CREATE TABLE "TicketCcRecipient" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "addedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TicketCcRecipient_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TicketCcRecipient_ticketId_userId_key" ON "TicketCcRecipient"("ticketId", "userId");
CREATE INDEX "TicketCcRecipient_userId_createdAt_id_idx" ON "TicketCcRecipient"("userId", "createdAt" DESC, "id" DESC);

ALTER TABLE "TicketCcRecipient" ADD CONSTRAINT "TicketCcRecipient_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TicketCcRecipient" ADD CONSTRAINT "TicketCcRecipient_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TicketCcRecipient" ADD CONSTRAINT "TicketCcRecipient_addedById_fkey" FOREIGN KEY ("addedById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
