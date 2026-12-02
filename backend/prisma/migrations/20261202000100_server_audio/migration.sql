CREATE TABLE "AudioRecording" (
 "id" UUID PRIMARY KEY, "recordingId" VARCHAR(100) NOT NULL, "doctorUserId" UUID NOT NULL,
 "storageKey" VARCHAR(300) NOT NULL, "originalFilename" VARCHAR(255), "mimeType" VARCHAR(100) NOT NULL,
 "sizeBytes" INTEGER NOT NULL CHECK ("sizeBytes" > 0), "durationMs" INTEGER,
 "sha256" VARCHAR(64) NOT NULL, "status" VARCHAR(30) NOT NULL DEFAULT 'RECEIVED',
 "examName" VARCHAR(1000), "examContextId" VARCHAR(30),
 "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMPTZ(3) NOT NULL,
 "retentionUntil" TIMESTAMPTZ(3), "deletedAt" TIMESTAMPTZ(3), "deleteReason" VARCHAR(100),
 "processingToken" UUID, "processingUntil" TIMESTAMPTZ(3),
 CONSTRAINT "AudioRecording_status_check" CHECK ("status" IN ('RECEIVED','STORED','PROCESSING','PROCESSED','FAILED','DELETING','DELETED')),
 CONSTRAINT "AudioRecording_doctorUserId_fkey" FOREIGN KEY ("doctorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "AudioRecording_recordingId_key" ON "AudioRecording"("recordingId");
CREATE UNIQUE INDEX "AudioRecording_storageKey_key" ON "AudioRecording"("storageKey");
CREATE INDEX "AudioRecording_doctorUserId_createdAt_idx" ON "AudioRecording"("doctorUserId", "createdAt");
CREATE INDEX "AudioRecording_deletedAt_retentionUntil_idx" ON "AudioRecording"("deletedAt", "retentionUntil");
