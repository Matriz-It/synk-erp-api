import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  PLATFORM_ADMIN_SCOPE,
  isAdminConfigured,
  type PlatformAdminConfig,
  type PlatformAdminToken,
} from '../admin-session';

/** Aceita só o token emitido pelo login do painel (segredo e escopo próprios). */
@Injectable()
export class PlatformAdminGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const cfg =
      this.config.getOrThrow<PlatformAdminConfig>('app.platformAdmin');
    if (!isAdminConfigured(cfg)) throw new UnauthorizedException();

    const request = context
      .switchToHttp()
      .getRequest<{ headers?: { authorization?: string } }>();
    const header = request.headers?.authorization;
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedException();

    try {
      const payload = await this.jwt.verifyAsync<PlatformAdminToken>(
        header.slice(7),
        { secret: cfg.jwtSecret },
      );
      if (payload.scope !== PLATFORM_ADMIN_SCOPE) throw new Error('scope');
      return true;
    } catch {
      throw new UnauthorizedException('Sessão do painel expirada.');
    }
  }
}
