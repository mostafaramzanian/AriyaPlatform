-- Per-user survey read state: powers the sidebar unread counter. Reading is a
-- per-user fact; participation is a separate SurveyResponse row.
CREATE TABLE "SurveyReadState" (
  "id" TEXT NOT NULL,
  "surveyId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "tenantId" TEXT,
  "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SurveyReadState_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SurveyReadState_surveyId_fkey" FOREIGN KEY ("surveyId") REFERENCES "Survey"("id") ON DELETE CASCADE,
  CONSTRAINT "SurveyReadState_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE
);
CREATE UNIQUE INDEX "SurveyReadState_surveyId_userId_key" ON "SurveyReadState"("surveyId", "userId");
CREATE INDEX "SurveyReadState_userId_surveyId_idx" ON "SurveyReadState"("userId", "surveyId");
