import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();

/**
 * El seed corre en cada arranque del contenedor. ADMIN_EMAIL/ADMIN_PASSWORD
 * son la fuente de verdad: si el hash guardado ya no coincide con la variable,
 * se rota la contraseña y se incrementa tokenVersion para revocar sesiones.
 */
async function seedAdmin(): Promise<void> {
  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;

  if (!email || !password) {
    console.warn("ADMIN_EMAIL o ADMIN_PASSWORD no definidos: no se crea admin.");
    return;
  }

  const existing = await prisma.admin.findUnique({ where: { email } });

  if (!existing) {
    const passwordHash = await bcrypt.hash(password, 12);
    await prisma.admin.create({ data: { email, passwordHash } });
    return;
  }

  const matches = await bcrypt.compare(password, existing.passwordHash);
  if (matches) {
    return;
  }

  const passwordHash = await bcrypt.hash(password, 12);
  await prisma.admin.update({
    where: { email },
    data: {
      passwordHash,
      tokenVersion: { increment: 1 },
    },
  });
  console.log("Contraseña admin actualizada desde ADMIN_PASSWORD.");
}

async function main(): Promise<void> {
  await seedAdmin();
}

void main()
  .catch((error: unknown) => {
    console.error("Error en el seed:", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
