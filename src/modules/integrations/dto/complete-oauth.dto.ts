import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class CompleteOAuthDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  code: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  state: string;
}
