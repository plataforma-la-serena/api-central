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
