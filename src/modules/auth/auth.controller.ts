import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { SkipBillingGate } from '../../common/decorators/skip-billing-gate.decorator';
import { AuthService } from './auth.service';
import { ChangePasswordDto } from './dto/change-password.dto';
import { CreateCompanyDto } from './dto/create-company.dto';
import { SwitchCompanyDto } from './dto/switch-company.dto';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { JwtRefreshGuard } from './guards/jwt-refresh.guard';
import type { AuthUser } from './strategies/jwt.strategy';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('register')
  register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  login(@Body() dto: LoginDto) {
    return this.authService.login(dto);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtRefreshGuard)
  refresh(@CurrentUser() user: AuthUser) {
    return this.authService.refreshTokens(
      user.id,
      user.email,
      user.role,
      user.tenantId,
    );
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(JwtAuthGuard)
  @SkipBillingGate()
  logout(@CurrentUser() user: AuthUser) {
    return this.authService.logout(user.id);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @SkipBillingGate()
  me(@CurrentUser() user: AuthUser) {
    return this.authService.getMe(user.id, user.tenantId, user.role);
  }

  // Rotas de empresa ignoram o bloqueio por inadimplência: quem está numa
  // empresa bloqueada precisa conseguir trocar para outra ou criar uma nova.

  @Get('companies')
  @UseGuards(JwtAuthGuard)
  @SkipBillingGate()
  listCompanies(@CurrentUser() user: AuthUser) {
    return this.authService.listCompanies(user.id, user.tenantId);
  }

  @Post('companies')
  @UseGuards(JwtAuthGuard)
  @SkipBillingGate()
  createCompany(@CurrentUser() user: AuthUser, @Body() dto: CreateCompanyDto) {
    return this.authService.createCompany(
      user.id,
      user.role,
      user.tenantId,
      dto,
    );
  }

  @Post('switch-company')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @SkipBillingGate()
  switchCompany(@CurrentUser() user: AuthUser, @Body() dto: SwitchCompanyDto) {
    return this.authService.switchCompany(user.id, dto.tenantId);
  }

  @Patch('me')
  @UseGuards(JwtAuthGuard)
  updateProfile(@CurrentUser() user: AuthUser, @Body() dto: UpdateProfileDto) {
    return this.authService.updateProfile(user.id, dto);
  }

  @Patch('me/password')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(JwtAuthGuard)
  changePassword(
    @CurrentUser() user: AuthUser,
    @Body() dto: ChangePasswordDto,
  ) {
    return this.authService.changePassword(user.id, dto);
  }
}
