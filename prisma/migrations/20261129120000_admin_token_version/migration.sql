-- Revocación de sesiones admin: versión de credencial incluida en el JWT.
ALTER TABLE "admins" ADD COLUMN "token_version" INTEGER NOT NULL DEFAULT 0;
