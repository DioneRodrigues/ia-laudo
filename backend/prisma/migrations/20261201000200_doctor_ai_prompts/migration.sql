CREATE TABLE "DoctorVocabularyTerm" (
 "id" UUID PRIMARY KEY, "doctorUserId" UUID NOT NULL, "term" VARCHAR(200) NOT NULL,
 "normalizedTerm" VARCHAR(200) NOT NULL, "active" BOOLEAN NOT NULL DEFAULT true,
 "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMPTZ(3) NOT NULL,
 "createdBy" UUID, "updatedBy" UUID,
 CONSTRAINT "DoctorVocabularyTerm_doctorUserId_fkey" FOREIGN KEY ("doctorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "DoctorVocabularyTerm_doctorUserId_normalizedTerm_key" ON "DoctorVocabularyTerm"("doctorUserId", "normalizedTerm");
CREATE INDEX "DoctorVocabularyTerm_doctorUserId_active_idx" ON "DoctorVocabularyTerm"("doctorUserId", "active");
CREATE TABLE "PromptTemplate" (
 "id" UUID PRIMARY KEY, "key" VARCHAR(100) NOT NULL, "name" VARCHAR(200) NOT NULL,
 "version" INTEGER NOT NULL CHECK ("version" > 0), "content" TEXT NOT NULL,
 "active" BOOLEAN NOT NULL DEFAULT false, "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "createdBy" UUID, "activatedAt" TIMESTAMPTZ(3), "activatedBy" UUID,
 CONSTRAINT "PromptTemplate_key_check" CHECK ("key" IN ('transcription.base', 'clinical_filter.base'))
);
CREATE UNIQUE INDEX "PromptTemplate_key_version_key" ON "PromptTemplate"("key", "version");
CREATE INDEX "PromptTemplate_key_active_idx" ON "PromptTemplate"("key", "active");
CREATE UNIQUE INDEX "PromptTemplate_one_active_key" ON "PromptTemplate"("key") WHERE "active" = true;
-- Historical content/identity is immutable even for accidental direct SQL updates.
CREATE FUNCTION preserve_prompt_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Prompt versions cannot be deleted'; END IF;
 IF ROW(NEW."id", NEW."key", NEW."version", NEW."content", NEW."name", NEW."createdAt", NEW."createdBy")
 IS DISTINCT FROM ROW(OLD."id", OLD."key", OLD."version", OLD."content", OLD."name", OLD."createdAt", OLD."createdBy")
 THEN RAISE EXCEPTION 'Prompt versions are immutable'; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER "PromptTemplate_immutable" BEFORE UPDATE OR DELETE ON "PromptTemplate" FOR EACH ROW EXECUTE FUNCTION preserve_prompt_version();
