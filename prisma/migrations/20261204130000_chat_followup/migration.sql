-- Seguimiento automático de conversaciones sin respuesta.
-- Se envía una sola vez por sesión, con plantilla aprobada, después de 24 h.
ALTER TABLE "chat_sessions" ADD COLUMN "followup_sent_at" TIMESTAMP(3);
ALTER TABLE "chat_sessions" ADD COLUMN "followup_opt_out" BOOLEAN NOT NULL DEFAULT false;
