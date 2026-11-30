import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import type { Request } from "express";
import { PrismaService } from "../prisma/prisma.service";
import { ADMIN_COOKIE, AdminPayload } from "./auth.constants";

type AdminRequest = Request & { admin?: AdminPayload };

function bearerToken(header?: string): string | undefined {
  if (!header?.startsWith("Bearer ")) {
    return undefined;
  }
  return header.slice("Bearer ".length).trim() || undefined;
}

@Injectable()
export class AdminAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AdminRequest>();
    const token =
      request.cookies?.[ADMIN_COOKIE] ?? bearerToken(request.headers.authorization);

    if (!token) {
      throw new UnauthorizedException("Sesión no iniciada");
    }

    try {
      const payload = await this.jwt.verifyAsync<{
        sub: string;
        email: string;
        tokenVersion?: number;
      }>(token);
      const admin = await this.prisma.admin.findUnique({
        where: { id: payload.sub },
        select: { id: true, email: true, tokenVersion: true },
      });

      if (!admin || admin.tokenVersion !== (payload.tokenVersion ?? 0)) {
        throw new UnauthorizedException("Sesión inválida o expirada");
      }

      request.admin = {
        id: admin.id,
        email: admin.email,
        tokenVersion: admin.tokenVersion,
      };
      return true;
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }
      throw new UnauthorizedException("Sesión inválida o expirada");
    }
  }
}
