import {
  ArrayMaxSize,
  ArrayMinSize,
  IsIn,
  IsOptional,
  IsUUID,
} from 'class-validator';

export class OrderLabelsDto {
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  orderIds: string[];

  @IsOptional()
  @IsIn(['pdf', 'zpl'])
  format?: 'pdf' | 'zpl';
}
