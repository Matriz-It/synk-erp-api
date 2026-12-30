import { IsEnum, IsIn, IsOptional, IsString } from 'class-validator';
import { ORDER_STAGES, type OrderStage } from '../channel-data';
import { OrderStatus } from '../../../core/enums/enums';

export class ListOrdersDto {
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsEnum(OrderStatus)
  status?: OrderStatus;

  @IsOptional()
  @IsIn(ORDER_STAGES)
  etapa?: OrderStage;
}
