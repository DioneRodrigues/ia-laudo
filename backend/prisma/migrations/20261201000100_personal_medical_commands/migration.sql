CREATE TABLE "MedicalCommand" (
 "id" UUID NOT NULL, "doctorUserId" UUID NOT NULL, "label" VARCHAR(200) NOT NULL,
 "replacement" TEXT NOT NULL, "examContextId" VARCHAR(30) NOT NULL,
 "active" BOOLEAN NOT NULL DEFAULT true, "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMPTZ(3) NOT NULL, "createdBy" UUID, "updatedBy" UUID,
 CONSTRAINT "MedicalCommand_pkey" PRIMARY KEY ("id"),
 CONSTRAINT "MedicalCommand_context_check" CHECK ("examContextId" IN ('mama','tireoide','transvaginal','abdome','global')),
 CONSTRAINT "MedicalCommand_doctorUserId_fkey" FOREIGN KEY ("doctorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE TABLE "MedicalCommandAlias" (
 "id" UUID NOT NULL, "medicalCommandId" UUID NOT NULL, "alias" VARCHAR(300) NOT NULL,
 "normalizedAlias" VARCHAR(300) NOT NULL, "active" BOOLEAN NOT NULL DEFAULT true,
 "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMPTZ(3) NOT NULL,
 CONSTRAINT "MedicalCommandAlias_pkey" PRIMARY KEY ("id"),
 CONSTRAINT "MedicalCommandAlias_medicalCommandId_fkey" FOREIGN KEY ("medicalCommandId") REFERENCES "MedicalCommand"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "MedicalCommand_doctorUserId_active_examContextId_idx" ON "MedicalCommand"("doctorUserId", "active", "examContextId");
CREATE UNIQUE INDEX "MedicalCommandAlias_medicalCommandId_normalizedAlias_key" ON "MedicalCommandAlias"("medicalCommandId", "normalizedAlias");
CREATE INDEX "MedicalCommandAlias_normalizedAlias_active_idx" ON "MedicalCommandAlias"("normalizedAlias", "active");
