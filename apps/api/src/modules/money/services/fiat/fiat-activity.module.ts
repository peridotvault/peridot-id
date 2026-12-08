import { Module } from "@nestjs/common";
import { FiatActivityRepository } from "../../repositories/fiat/fiat-activity.repository";
import { FiatActivityService } from "./fiat-activity.service";
@Module({ providers: [FiatActivityRepository, FiatActivityService], exports: [FiatActivityService] })
export class FiatActivityModule {}
