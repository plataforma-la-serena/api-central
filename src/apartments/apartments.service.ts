import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { addDays, assertDateRange, toIsoDate } from "../common/dates";
import { PrismaService } from "../prisma/prisma.service";
import { AvailabilityQueryDto } from "./dto/availability-query.dto";
import { CreateApartmentDto } from "./dto/create-apartment.dto";
import { CreateBlockDto } from "./dto/create-block.dto";
import { UpdateApartmentDto } from "./dto/update-apartment.dto";

const contextSelect = {
  id: true,
  title: true,
  description: true,
  pricePerNight: true,
  capacity: true,
  features: true,
  images: true,
  coverIndex: true,
  latitude: true,
  longitude: true,
} satisfies Prisma.ApartmentSelect;

interface BlockedRange {
  startDate: string;
  endDate: string;
  type: "booking" | "block";
  status?: string;
  reason?: string | null;
}

const MEDIA_URL = /^\/media\/([a-z0-9-]{8,64})$/i;

function mediaIds(images: string[] | undefined): string[] {
  return [
    ...new Set(
      (images ?? [])
        .map((url) => url.match(MEDIA_URL)?.[1])
        .filter((id): id is string => Boolean(id)),
    ),
  ];
}

@Injectable()
export class ApartmentsService {
  constructor(private readonly prisma: PrismaService) {}

  list(activeOnly: boolean) {
    return this.prisma.apartment.findMany({
      where: activeOnly ? { isActive: true } : undefined,
      orderBy: { createdAt: "asc" },
    });
  }

  async findOne(id: string) {
    const apartment = await this.prisma.apartment.findUnique({ where: { id } });
    if (!apartment) {
      throw new NotFoundException("Departamento no encontrado");
    }
    return apartment;
  }

  create(dto: CreateApartmentDto) {
    this.assertLocation(dto.latitude, dto.longitude);
    return this.prisma.apartment.create({ data: dto });
  }

  async update(id: string, dto: UpdateApartmentDto) {
    const current = await this.findOne(id);
    this.assertLocation(
      dto.latitude === undefined ? current.latitude : dto.latitude,
      dto.longitude === undefined ? current.longitude : dto.longitude,
    );
    const updated = await this.prisma.apartment.update({
      where: { id },
      data: dto,
    });

    if (dto.images) {
      const next = new Set(mediaIds(dto.images));
      const removed = mediaIds(current.images).filter((imageId) => !next.has(imageId));
      await this.deleteOrphanedImages(removed);
    }

    return updated;
  }

  async remove(id: string) {
    const apartment = await this.findOne(id);
    await this.prisma.apartment.delete({ where: { id } });
    await this.deleteOrphanedImages(mediaIds(apartment.images));
    return { ok: true };
  }

  private assertLocation(
    latitude: number | null | undefined,
    longitude: number | null | undefined,
  ): void {
    const hasLatitude = typeof latitude === "number";
    const hasLongitude = typeof longitude === "number";
    if (hasLatitude !== hasLongitude) {
      throw new BadRequestException(
        "Latitud y longitud deben informarse juntas",
      );
    }
  }

  private async deleteOrphanedImages(ids: string[]): Promise<void> {
    for (const id of ids) {
      const stillUsed = await this.prisma.apartment.count({
        where: { images: { has: `/media/${id}` } },
      });
      if (stillUsed === 0) {
        await this.prisma.apartmentImage.deleteMany({ where: { id } });
      }
    }
  }

  async availability(id: string, query: AvailabilityQueryDto) {
    await this.findOne(id);
    const from = query.from ? new Date(query.from) : new Date();
    const to = query.to ? new Date(query.to) : addDays(from, 120);
    const ranges = await this.findRanges(id, from, to);
    return { from: toIsoDate(from), to: toIsoDate(to), ranges };
  }

  async createBlock(id: string, dto: CreateBlockDto) {
    await this.findOne(id);
    const startDate = new Date(dto.startDate);
    const endDate = new Date(dto.endDate);

    try {
      assertDateRange(startDate, endDate);
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }

    return this.prisma.availabilityBlock.create({
      data: { apartmentId: id, startDate, endDate, reason: dto.reason },
    });
  }

  async deleteBlock(id: string, blockId: string) {
    const block = await this.prisma.availabilityBlock.findFirst({
      where: { id: blockId, apartmentId: id },
    });
    if (!block) {
      throw new NotFoundException("Bloqueo no encontrado");
    }
    await this.prisma.availabilityBlock.delete({ where: { id: blockId } });
    return { ok: true };
  }

  async context() {
    const apartments = await this.prisma.apartment.findMany({
      where: { isActive: true },
      orderBy: { createdAt: "asc" },
      select: contextSelect,
    });

    if (apartments.length === 0) {
      return [];
    }

    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const horizon = addDays(today, 365);
    const apartmentIds = apartments.map((apartment) => apartment.id);
    const window = {
      apartmentId: { in: apartmentIds },
      startDate: { lte: horizon },
      endDate: { gte: today },
    };

    const [bookings, blocks] = await Promise.all([
      this.prisma.booking.findMany({
        where: {
          ...window,
          status: { in: ["PENDING", "CONFIRMED"] },
        },
        select: {
          apartmentId: true,
          startDate: true,
          endDate: true,
          status: true,
        },
        orderBy: { startDate: "asc" },
      }),
      this.prisma.availabilityBlock.findMany({
        where: window,
        select: {
          apartmentId: true,
          startDate: true,
          endDate: true,
          reason: true,
        },
        orderBy: { startDate: "asc" },
      }),
    ]);

    const ranges = new Map<string, BlockedRange[]>();
    for (const booking of bookings) {
      const list = ranges.get(booking.apartmentId) ?? [];
      list.push({
        startDate: toIsoDate(booking.startDate),
        endDate: toIsoDate(booking.endDate),
        type: "booking",
        status: booking.status,
      });
      ranges.set(booking.apartmentId, list);
    }
    for (const block of blocks) {
      const list = ranges.get(block.apartmentId) ?? [];
      list.push({
        startDate: toIsoDate(block.startDate),
        endDate: toIsoDate(block.endDate),
        type: "block",
        reason: block.reason,
      });
      ranges.set(block.apartmentId, list);
    }

    return apartments.map((apartment) => ({
      ...apartment,
      blockedRanges: ranges.get(apartment.id) ?? [],
    }));
  }

  private async findRanges(id: string, from: Date, to: Date) {
    const window = { startDate: { lt: to }, endDate: { gt: from } };
    const [bookings, blocks] = await Promise.all([
      this.prisma.booking.findMany({
        where: {
          apartmentId: id,
          status: { in: ["PENDING", "CONFIRMED"] },
          ...window,
        },
        orderBy: { startDate: "asc" },
      }),
      this.prisma.availabilityBlock.findMany({
        where: { apartmentId: id, ...window },
        orderBy: { startDate: "asc" },
      }),
    ]);

    return [
      ...bookings.map((booking) => ({
        type: "booking" as const,
        startDate: toIsoDate(booking.startDate),
        endDate: toIsoDate(booking.endDate),
        status: booking.status,
      })),
      ...blocks.map((block) => ({
        type: "block" as const,
        startDate: toIsoDate(block.startDate),
        endDate: toIsoDate(block.endDate),
        reason: block.reason,
      })),
    ];
  }
}
