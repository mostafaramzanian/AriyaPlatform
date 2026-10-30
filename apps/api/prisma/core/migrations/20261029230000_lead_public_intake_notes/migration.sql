-- PHASE 8.1 — public lead intake keeps what the prospect wrote.
--
-- WHY. The marketing site's forms ask for four things no `Lead` column could hold: the
-- "additional details" of a demo request, the message of a contact form, the sender's job title,
-- and their implementation timeline. Without these columns the API would have to either drop that
-- input or store it in a column that means something else (for example `modulesInterested`), and
-- both are misrepresentation: the first loses a customer's words, the second makes the sales
-- team's filters lie.
--
-- Every column is NULLABLE and ADDITIVE, so existing rows and every form without these fields are
-- unaffected. The one that matters most is `notes`: it is what makes it possible to stop the
-- public site from discarding a paragraph a person typed.
ALTER TABLE "Lead" ADD COLUMN "notes" TEXT;
ALTER TABLE "Lead" ADD COLUMN "jobTitle" TEXT;
ALTER TABLE "Lead" ADD COLUMN "timeline" TEXT;

-- A newsletter opt-in supplies an address and nothing else, so the name can no longer be required.
-- `NOT NULL` is dropped rather than satisfied with a manufactured value ("newsletter subscriber"):
-- the API's DTO still requires a real name for every other source, so a null name means exactly one
-- thing — this visitor subscribed and never introduced themselves.
ALTER TABLE "Lead" ALTER COLUMN "name" DROP NOT NULL;

