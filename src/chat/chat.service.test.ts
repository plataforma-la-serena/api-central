import { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../prisma/prisma.service";
import { ChatService } from "./chat.service";

const PHONE = "+5492615550000";

function uniqueConstraintError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "test",
  });
}

function serviceWith(prisma: unknown): ChatService {
  return new ChatService(prisma as PrismaService);
}

describe("ChatService.getSessionByPhone", () => {
  it("crea la sesión cuando el número es nuevo", async () => {
    const session = { id: "s1", phoneNumber: PHONE };
    const prisma = {
      chatSession: {
        upsert: vi.fn().mockResolvedValue(session),
        findUnique: vi.fn(),
      },
      chatMessage: { findMany: vi.fn().mockResolvedValue([]) },
    };

    const result = await serviceWith(prisma).getSessionByPhone(PHONE);

    expect(result.session).toBe(session);
    expect(prisma.chatSession.upsert).toHaveBeenCalledWith({
      where: { phoneNumber: PHONE },
      update: {},
      create: { phoneNumber: PHONE },
    });
  });

  it("reutiliza la sesión si dos mensajes compiten en el alta", async () => {
    const existing = { id: "s1", phoneNumber: PHONE };
    const prisma = {
      chatSession: {
        upsert: vi.fn().mockRejectedValue(uniqueConstraintError()),
        findUnique: vi.fn().mockResolvedValue(existing),
      },
      chatMessage: { findMany: vi.fn().mockResolvedValue([]) },
    };

    const result = await serviceWith(prisma).getSessionByPhone(PHONE);

    expect(result.session).toBe(existing);
    expect(prisma.chatSession.findUnique).toHaveBeenCalledWith({
      where: { phoneNumber: PHONE },
    });
  });

  it("propaga errores de base que no son de unicidad", async () => {
    const prisma = {
      chatSession: {
        upsert: vi.fn().mockRejectedValue(new Error("sin conexión")),
        findUnique: vi.fn(),
      },
      chatMessage: { findMany: vi.fn().mockResolvedValue([]) },
    };

    await expect(serviceWith(prisma).getSessionByPhone(PHONE)).rejects.toThrow(
      "sin conexión",
    );
    expect(prisma.chatSession.findUnique).not.toHaveBeenCalled();
  });
});

const NOW = new Date("2026-12-03T13:00:00.000Z");

function followupSession(overrides: Record<string, unknown> = {}) {
  return {
    id: "s1",
    phoneNumber: PHONE,
    customerName: "Ana",
    wantsReservation: true,
    wantsHuman: false,
    botActive: true,
    followupSentAt: null,
    followupOptOut: false,
    lastInteraction: new Date("2026-12-02T12:00:00.000Z"),
    messages: [
      {
        role: "ASSISTANT",
        content: "Te paso las opciones disponibles.",
        createdAt: new Date("2026-12-02T12:01:00.000Z"),
      },
      {
        role: "USER",
        content: "¿Hay disponibilidad para enero?",
        createdAt: new Date("2026-12-02T12:00:00.000Z"),
      },
    ],
    ...overrides,
  };
}

describe("ChatService.dueFollowups", () => {
  it("devuelve una conversación con interés y más de 24 h sin respuesta", async () => {
    const prisma = {
      chatSession: {
        findMany: vi.fn().mockResolvedValue([followupSession()]),
      },
    };

    const result = await serviceWith(prisma).dueFollowups(NOW);

    expect(result).toEqual([
      {
        id: "s1",
        phoneNumber: PHONE,
        customerName: "Ana",
        lastUserMessageAt: "2026-12-02T12:00:00.000Z",
        wantsReservation: true,
      },
    ]);
  });

  it("no la devuelve si todavía no pasaron 24 h", async () => {
    const prisma = {
      chatSession: {
        findMany: vi.fn().mockResolvedValue([
          followupSession({
            lastInteraction: new Date("2026-12-03T10:00:00.000Z"),
            messages: [
              {
                role: "ASSISTANT",
                content: "Te paso las opciones.",
                createdAt: new Date("2026-12-03T10:01:00.000Z"),
              },
              {
                role: "USER",
                content: "¿Hay disponibilidad?",
                createdAt: new Date("2026-12-03T10:00:00.000Z"),
              },
            ],
          }),
        ]),
      },
    };

    expect(await serviceWith(prisma).dueFollowups(NOW)).toEqual([]);
  });

  it("no la devuelve si un operador ya respondió", async () => {
    const prisma = {
      chatSession: {
        findMany: vi.fn().mockResolvedValue([
          followupSession({
            messages: [
              {
                role: "OPERATOR",
                content: "Te escribo del equipo.",
                createdAt: new Date("2026-12-02T14:00:00.000Z"),
              },
              {
                role: "USER",
                content: "¿Hay disponibilidad?",
                createdAt: new Date("2026-12-02T12:00:00.000Z"),
              },
            ],
          }),
        ]),
      },
    };

    expect(await serviceWith(prisma).dueFollowups(NOW)).toEqual([]);
  });

  it("no la devuelve si el cliente pidió no recibir más mensajes", async () => {
    const prisma = {
      chatSession: {
        findMany: vi.fn().mockResolvedValue([
          followupSession({
            wantsReservation: false,
            messages: [
              {
                role: "USER",
                content: "No gracias, ya conseguí.",
                createdAt: new Date("2026-12-02T12:00:00.000Z"),
              },
            ],
          }),
        ]),
      },
    };

    expect(await serviceWith(prisma).dueFollowups(NOW)).toEqual([]);
  });

  it("incluye un 'sí' cuando el bot había ofrecido opciones", async () => {
    const prisma = {
      chatSession: {
        findMany: vi.fn().mockResolvedValue([
          followupSession({
            wantsReservation: false,
            messages: [
              {
                role: "ASSISTANT",
                content: "¿Querés que te pase las opciones disponibles?",
                createdAt: new Date("2026-12-02T12:01:00.000Z"),
              },
              {
                role: "USER",
                content: "sí",
                createdAt: new Date("2026-12-02T12:00:00.000Z"),
              },
            ],
          }),
        ]),
      },
    };

    const result = await serviceWith(prisma).dueFollowups(NOW);
    expect(result).toHaveLength(1);
  });

  it("no la devuelve si no hay interés en alquilar", async () => {
    const prisma = {
      chatSession: {
        findMany: vi.fn().mockResolvedValue([
          followupSession({
            wantsReservation: false,
            messages: [
              {
                role: "USER",
                content: "¿Aceptan mascotas?",
                createdAt: new Date("2026-12-02T12:00:00.000Z"),
              },
            ],
          }),
        ]),
      },
    };

    expect(await serviceWith(prisma).dueFollowups(NOW)).toEqual([]);
  });
});

describe("ChatService.markFollowupSent", () => {
  it("marca la sesión y guarda el mensaje enviado", async () => {
    const tx = {
      chatSession: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      chatMessage: {
        create: vi.fn().mockResolvedValue({ id: "m1" }),
      },
    };
    const prisma = {
      $transaction: vi.fn(async (callback: (value: typeof tx) => unknown) =>
        callback(tx),
      ),
    };

    const result = await serviceWith(prisma).markFollowupSent(
      "s1",
      "Hola Ana, te escribimos...",
    );

    expect(result).toEqual({ sent: true });
    expect(tx.chatSession.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "s1", followupSentAt: null } }),
    );
    expect(tx.chatMessage.create).toHaveBeenCalledWith({
      data: {
        sessionId: "s1",
        role: "ASSISTANT",
        content: "Hola Ana, te escribimos...",
      },
    });
  });

  it("no duplica el mensaje si ya estaba marcado", async () => {
    const tx = {
      chatSession: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      chatMessage: {
        create: vi.fn(),
      },
    };
    const prisma = {
      $transaction: vi.fn(async (callback: (value: typeof tx) => unknown) =>
        callback(tx),
      ),
    };

    const result = await serviceWith(prisma).markFollowupSent(
      "s1",
      "Hola Ana...",
    );

    expect(result).toEqual({ sent: false });
    expect(tx.chatMessage.create).not.toHaveBeenCalled();
  });
});

describe("ChatService.dueFollowups — último mensaje", () => {
  it("espera si el bot respondió hace menos de 24 h", async () => {
    const prisma = {
      chatSession: {
        findMany: vi.fn().mockResolvedValue([
          followupSession({
            messages: [
              {
                role: "ASSISTANT",
                content: "Te paso las opciones.",
                createdAt: new Date("2026-12-03T12:00:00.000Z"),
              },
              {
                role: "USER",
                content: "¿Hay disponibilidad?",
                createdAt: new Date("2026-12-02T12:00:00.000Z"),
              },
            ],
          }),
        ]),
      },
    };

    expect(await serviceWith(prisma).dueFollowups(NOW)).toEqual([]);
  });
});
