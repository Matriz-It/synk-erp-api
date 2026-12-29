import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class AdminDeleteTenantDto {
  /** Nome da empresa digitado pelo admin, para confirmar a exclusão */
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  confirmName: string;
}
