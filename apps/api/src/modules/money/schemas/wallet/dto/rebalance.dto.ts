import { IsNumber, IsObject, IsOptional, Max, Min } from "class-validator";

export class RebalancePreferenceDto {
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(10)
  riskLevel?: number;

  @IsOptional()
  @IsObject()
  targets?: Record<string, unknown>;
}

export class RiskProfileDto {
  @IsNumber()
  @Min(1)
  @Max(10)
  riskLevel!: number;
}
