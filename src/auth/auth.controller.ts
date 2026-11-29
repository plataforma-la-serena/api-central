import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Logger,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { isIP } from "node:net";
import { AdminAuthGuard } from "./admin-auth.guard";
import {
  ADMIN_COOKIE,
  AdminPayload,
  adminCookieOptions,
} from "./auth.constants";
import { AuthService } from "./auth.service";
import { CurrentAdmin } from "./current-admin.decorator";
import { LoginDto } from "./dto/login.dto";

const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;
const logger = new Logger("AuthController");
const loginAttempts = new Map<
  string,
  { count: number; resetAt: number }
>();

/**
 * api-central solo es accesible desde los servicios internos. El front reenvía
 * la IP real del visitante en x-client-ip; si no viene o no es válida, se usa
 * la IP de la conexión (front/bot) para no perder el límite.
 */
function clientKey(request: Request): string {
  const header = request.headers?.["x-client-ip"];
  const raw = Array.isArray(header) ? header[0] : header;
  const candidate = raw?.split(",")[0]?.trim();
  if (candidate && isIP(candidate) !== 0) {
    return candidate;
  }
  return request.ip ?? "desconocida";
}

function registerAttempt(ip: string): void {
  const now = Date.now();
  const record = loginAttempts.get(ip);

  if (!record || record.resetAt <= now) {
    loginAttempts.set(ip, { count: 0, resetAt: now + LOGIN_WINDOW_MS });

    if (loginAttempts.size > 1000) {
      for (const [key, value] of loginAttempts) {
        if (value.resetAt <= now) {
          loginAttempts.delete(key);
        }
      }
    }
    return;
  }

  if (record.count >= LOGIN_MAX_ATTEMPTS) {
    logger.warn({ ip }, "login bloqueado por rate limit");
    throw new HttpException(
      "Demasiados intentos. Probá más tarde.",
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

function recordFailure(ip: string): void {
  const record = loginAttempts.get(ip);
  if (record) {
    record.count += 1;
  }
}

@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post("login")
  @HttpCode(200)
  async login(
    @Body() dto: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const ip = clientKey(request);
    registerAttempt(ip);

    try {
      const result = await this.auth.login(dto.email, dto.password);
      loginAttempts.delete(ip);
      response.cookie(ADMIN_COOKIE, result.token, adminCookieOptions());
      return result;
    } catch (error) {
      recordFailure(ip);
      // Nunca se registra la contraseña ni se confirma si el email existe.
      logger.warn({ ip, email: dto.email }, "login fallido");
      throw error;
    }
  }

  @UseGuards(AdminAuthGuard)
  @Post("logout")
  @HttpCode(200)
  async logout(
    @Res({ passthrough: true }) response: Response,
    @CurrentAdmin() admin?: AdminPayload,
  ) {
    if (admin) {
      await this.auth.revoke(admin.id);
    }
    response.clearCookie(ADMIN_COOKIE, { path: "/" });
    return { ok: true };
  }

  @UseGuards(AdminAuthGuard)
  @Get("me")
  me(@CurrentAdmin() admin: AdminPayload | undefined) {
    return admin;
  }
}
