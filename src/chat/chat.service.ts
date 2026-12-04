import { Injectable, NotFoundException } from "@nestjs/common";
import { MessageRole, Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";

const FOLLOWUP_AFTER_MS = 24 * 60 * 60 * 1000;
const FOLLOWUP_MAX_MS = 48 * 60 * 60 * 1000;

const FOLLOWUP_INTEREST =
  /(disponib|precio|valor|cu[aá]nto|reserv|alquil|arriend|fecha|noche|temporada|enero|febrero|marzo|diciembre|vacaciones)/i;
const FOLLOWUP_OPT_OUT =
  /^(no|no,|no gracias|gracias|listo|ya reserv|ya consegui|no me interesa|basta|no molestar)/i;
const AFFIRMATIVE =
  /^(si|dale|ok|okay|de una|por favor|confirmo|claro|listo|obvio|perfecto|hacelo)\b/i;

export interface DueFollowup {
  id: string;
  phoneNumber: string;
  customerName: string | null;
  lastUserMessageAt: string;
  wantsReservation: boolean;
}

function normalizeText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

@Injectable()
export class ChatService {
  constructor(private readonly prisma: PrismaService) {}

  listSessions() {
    return this.prisma.chatSession.findMany({
      orderBy: { lastInteraction: "desc" },
      include: {
        messages: { orderBy: { createdAt: "desc" }, take: 1 },
      },
    });
  }

  async getMessages(id: string) {
    const session = await this.findSession(id);
    const messages = await this.prisma.chatMessage.findMany({
      where: { sessionId: session.id },
      orderBy: { createdAt: "asc" },
    });
    return { session, messages };
  }

  async appendOperatorMessage(id: string, content: string) {
    const session = await this.findSession(id);
    const message = await this.prisma.chatMessage.create({
      data: { sessionId: session.id, role: MessageRole.OPERATOR, content },
    });
    await this.prisma.chatSession.update({
      where: { id: session.id },
      data: { lastInteraction: new Date() },
    });
    return message;
  }

  async setBotActive(id: string, botActive: boolean) {
    await this.findSession(id);
    return this.prisma.chatSession.update({
      where: { id },
      data: { botActive },
    });
  }

  async updateSession(
    id: string,
    dto: {
      botActive?: boolean;
      wantsReservation?: boolean;
      wantsHuman?: boolean;
    },
  ) {
    await this.findSession(id);
    return this.prisma.chatSession.update({
      where: { id },
      data: {
        botActive: dto.botActive,
        wantsReservation: dto.wantsReservation,
        wantsHuman: dto.wantsHuman,
      },
    });
  }

  async getSessionByPhone(phone: string) {
    const session = await this.ensureSession(phone);
    const messages = await this.prisma.chatMessage.findMany({
      where: { sessionId: session.id },
      orderBy: { createdAt: "desc" },
      take: 30,
    });
    return { session, messages: messages.reverse() };
  }

  async appendMessage(phone: string, role: MessageRole, content: string) {
    const session = await this.ensureSession(phone);
    const message = await this.prisma.chatMessage.create({
      data: { sessionId: session.id, role, content },
    });
    await this.prisma.chatSession.update({
      where: { id: session.id },
      data: { lastInteraction: new Date() },
    });
    return message;
  }

  async setBotActiveByPhone(phone: string, botActive: boolean) {
    const session = await this.ensureSession(phone);
    return this.prisma.chatSession.update({
      where: { id: session.id },
      data: { botActive },
    });
  }

  async dueFollowups(now = new Date()): Promise<DueFollowup[]> {
    const minDate = new Date(now.getTime() - FOLLOWUP_MAX_MS);
    const maxDate = new Date(now.getTime() - FOLLOWUP_AFTER_MS);
    const sessions = await this.prisma.chatSession.findMany({
      where: {
        botActive: true,
        wantsHuman: false,
        followupSentAt: null,
        followupOptOut: false,
        lastInteraction: { gte: minDate, lte: maxDate },
      },
      include: {
        messages: { orderBy: { createdAt: "desc" }, take: 12 },
      },
    });

    return sessions.flatMap((session) => {
      const lastMessage = session.messages[0];
      const lastUser = session.messages.find(
        (message) => message.role === MessageRole.USER,
      );

      if (!lastMessage || !lastUser) {
        return [];
      }
      if (lastMessage.role === MessageRole.OPERATOR) {
        return [];
      }

      const age = now.getTime() - lastUser.createdAt.getTime();
      if (age < FOLLOWUP_AFTER_MS || age > FOLLOWUP_MAX_MS) {
        return [];
      }

      // Si el bot respondió hace poco, hay que darle tiempo al cliente.
      const lastMessageAge = now.getTime() - lastMessage.createdAt.getTime();
      if (lastMessageAge < FOLLOWUP_AFTER_MS) {
        return [];
      }

      const operatorReplied = session.messages.some(
        (message) =>
          message.role === MessageRole.OPERATOR &&
          message.createdAt > lastUser.createdAt,
      );
      if (operatorReplied) {
        return [];
      }

      const text = normalizeText(lastUser.content);
      if (FOLLOWUP_OPT_OUT.test(text)) {
        return [];
      }

      const lastAssistant = session.messages.find(
        (message) => message.role === MessageRole.ASSISTANT,
      );
      const assistantOffered =
        lastAssistant !== undefined &&
        /(disponib|precio|opciones|reserv|fecha|noche|departamento|depto)/i.test(
          normalizeText(lastAssistant.content),
        );

      const interested =
        session.wantsReservation ||
        FOLLOWUP_INTEREST.test(text) ||
        (assistantOffered && AFFIRMATIVE.test(text));

      if (!interested) {
        return [];
      }

      return [
        {
          id: session.id,
          phoneNumber: session.phoneNumber,
          customerName: session.customerName,
          lastUserMessageAt: lastUser.createdAt.toISOString(),
          wantsReservation: session.wantsReservation,
        },
      ];
    });
  }

  async markFollowupSent(id: string, content: string) {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const updated = await tx.chatSession.updateMany({
        where: { id, followupSentAt: null },
        data: { followupSentAt: now, lastInteraction: now },
      });

      if (updated.count === 0) {
        return { sent: false };
      }

      await tx.chatMessage.create({
        data: {
          sessionId: id,
          role: MessageRole.ASSISTANT,
          content,
        },
      });

      return { sent: true };
    });
  }

  async setLeadByPhone(
    phone: string,
    name?: string,
    wantsReservation?: boolean,
    wantsHuman?: boolean,
  ) {
    const session = await this.ensureSession(phone);
    return this.prisma.chatSession.update({
      where: { id: session.id },
      data: {
        customerName: name,
        wantsReservation,
        wantsHuman,
      },
    });
  }

  async windowByPhone(phone: string) {
    const session = await this.prisma.chatSession.findUnique({
      where: { phoneNumber: phone },
    });

    if (!session) {
      return { open: false, lastUserMessageAt: null };
    }

    const lastUserMessage = await this.prisma.chatMessage.findFirst({
      where: { sessionId: session.id, role: MessageRole.USER },
      orderBy: { createdAt: "desc" },
    });

    const open =
      lastUserMessage !== null &&
      Date.now() - lastUserMessage.createdAt.getTime() < 24 * 60 * 60 * 1000;

    return {
      open,
      lastUserMessageAt: lastUserMessage?.createdAt ?? null,
    };
  }

  private async ensureSession(phone: string) {
    try {
      return await this.prisma.chatSession.upsert({
        where: { phoneNumber: phone },
        update: {},
        create: { phoneNumber: phone },
      });
    } catch (error) {
      // Dos mensajes simultáneos del mismo número pueden competir en el alta.
      // Si otro request ya creó la sesión, se reutiliza.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        const existing = await this.prisma.chatSession.findUnique({
          where: { phoneNumber: phone },
        });
        if (existing) {
          return existing;
        }
      }
      throw error;
    }
  }

  private async findSession(id: string) {
    const session = await this.prisma.chatSession.findUnique({ where: { id } });
    if (!session) {
      throw new NotFoundException("Conversación no encontrada");
    }
    return session;
  }
}
