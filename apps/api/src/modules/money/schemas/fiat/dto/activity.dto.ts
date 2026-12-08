import { Type } from "class-transformer";
import { IsInt, IsOptional, IsUUID, Max, Min } from "class-validator";
export class FiatActivityQuery {
  @IsOptional() @IsUUID() before?: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 50;
}
