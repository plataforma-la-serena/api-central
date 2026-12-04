import { BadRequestException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../prisma/prisma.service";
import { ApartmentsService } from "./apartments.service";

const IMAGE_ID = "11111111-1111-1111-1111-111111111111";
const IMAGE_URL = `/media/${IMAGE_ID}`;

function serviceWith(prisma: unknown): ApartmentsService {
  return new ApartmentsService(prisma as PrismaService);
}

describe("ApartmentsService image lifecycle", () => {
  it("borra las imágenes del departamento al eliminarlo", async () => {
    const prisma = {
      apartment: {
        findUnique: vi.fn().mockResolvedValue({
          id: "a1",
          images: [IMAGE_URL],
        }),
        delete: vi.fn().mockResolvedValue({}),
        count: vi.fn().mockResolvedValue(0),
      },
      apartmentImage: {
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    await serviceWith(prisma).remove("a1");

    expect(prisma.apartmentImage.deleteMany).toHaveBeenCalledWith({
      where: { id: IMAGE_ID },
    });
  });

  it("borra una foto quitada de la galería si nadie más la usa", async () => {
    const prisma = {
      apartment: {
        findUnique: vi.fn().mockResolvedValue({
          id: "a1",
          images: [IMAGE_URL],
        }),
        update: vi.fn().mockResolvedValue({ id: "a1", images: [] }),
        count: vi.fn().mockResolvedValue(0),
      },
      apartmentImage: {
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    await serviceWith(prisma).update("a1", { images: [] });

    expect(prisma.apartmentImage.deleteMany).toHaveBeenCalledWith({
      where: { id: IMAGE_ID },
    });
  });

  it("conserva una foto que todavía usa otro departamento", async () => {
    const prisma = {
      apartment: {
        findUnique: vi.fn().mockResolvedValue({
          id: "a1",
          images: [IMAGE_URL],
        }),
        update: vi.fn().mockResolvedValue({ id: "a1", images: [] }),
        count: vi.fn().mockResolvedValue(1),
      },
      apartmentImage: {
        deleteMany: vi.fn(),
      },
    };

    await serviceWith(prisma).update("a1", { images: [] });

    expect(prisma.apartmentImage.deleteMany).not.toHaveBeenCalled();
  });
});

describe("ApartmentsService location", () => {
  const base = {
    id: "a1",
    images: [],
    latitude: null as number | null,
    longitude: null as number | null,
  };

  function locationService(overrides: Partial<typeof base> = {}) {
    const current = { ...base, ...overrides };
    const prisma = {
      apartment: {
        findUnique: vi.fn().mockResolvedValue(current),
        create: vi.fn().mockImplementation(({ data }) => ({ ...current, ...data })),
        update: vi
          .fn()
          .mockImplementation(({ data }) => ({ ...current, ...data })),
      },
      apartmentImage: {
        deleteMany: vi.fn(),
      },
    };

    return { service: serviceWith(prisma), prisma };
  }

  it("rechaza crear una ubicación con solo latitud", () => {
    const { service } = locationService();

    expect(() => service.create({ latitude: -29.9 } as never)).toThrow(
      BadRequestException,
    );
  });

  it("permite crear sin ubicación", () => {
    const { service } = locationService();

    expect(() => service.create({} as never)).not.toThrow();
  });

  it("rechaza borrar solo una de las dos coordenadas", async () => {
    const { service, prisma } = locationService({
      latitude: -29.9,
      longitude: -71.2,
    });

    await expect(
      service.update("a1", { latitude: null } as never),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.apartment.update).not.toHaveBeenCalled();
  });

  it("acepta latitud y longitud juntas", async () => {
    const { service, prisma } = locationService();

    await service.update("a1", {
      latitude: -29.9,
      longitude: -71.2,
    } as never);

    expect(prisma.apartment.update).toHaveBeenCalledWith({
      where: { id: "a1" },
      data: { latitude: -29.9, longitude: -71.2 },
    });
  });

  it("acepta borrar la ubicación completa", async () => {
    const { service, prisma } = locationService({
      latitude: -29.9,
      longitude: -71.2,
    });

    await service.update("a1", {
      latitude: null,
      longitude: null,
    } as never);

    expect(prisma.apartment.update).toHaveBeenCalled();
  });
});

describe("ApartmentsService context", () => {
  it("incluye reservas y bloqueos en el contexto de la IA", async () => {
    const prisma = {
      apartment: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "a1",
            title: "Dpto. Gladys Piso 3",
            description: "Dos dormitorios",
            pricePerNight: 55000,
            capacity: 4,
            features: ["Wi-Fi"],
            images: [],
            coverIndex: 0,
            latitude: -29.93,
            longitude: -71.27,
          },
        ]),
      },
      booking: {
        findMany: vi.fn().mockResolvedValue([
          {
            apartmentId: "a1",
            startDate: new Date("2026-12-31T00:00:00Z"),
            endDate: new Date("2027-01-02T00:00:00Z"),
            status: "CONFIRMED",
          },
        ]),
      },
      availabilityBlock: {
        findMany: vi.fn().mockResolvedValue([
          {
            apartmentId: "a1",
            startDate: new Date("2027-02-10T00:00:00Z"),
            endDate: new Date("2027-02-12T00:00:00Z"),
            reason: "Mantenimiento",
          },
        ]),
      },
    };

    const result = await serviceWith(prisma).context();

    expect(result).toHaveLength(1);
    expect(result[0].blockedRanges).toEqual([
      {
        startDate: "2026-12-31",
        endDate: "2027-01-02",
        type: "booking",
        status: "CONFIRMED",
      },
      {
        startDate: "2027-02-10",
        endDate: "2027-02-12",
        type: "block",
        reason: "Mantenimiento",
      },
    ]);
  });

  it("no consulta reservas si no hay departamentos activos", async () => {
    const prisma = {
      apartment: { findMany: vi.fn().mockResolvedValue([]) },
      booking: { findMany: vi.fn() },
      availabilityBlock: { findMany: vi.fn() },
    };

    const result = await serviceWith(prisma).context();

    expect(result).toEqual([]);
    expect(prisma.booking.findMany).not.toHaveBeenCalled();
  });
});
