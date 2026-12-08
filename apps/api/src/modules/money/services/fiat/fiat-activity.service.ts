import { Injectable } from "@nestjs/common";
import { FiatActivityRepository } from "../../repositories/fiat/fiat-activity.repository";
@Injectable()
export class FiatActivityService {
  constructor(private readonly repository: FiatActivityRepository) {}
  page(pid: string, limit: number, before?: string) { return this.repository.page(pid, limit, before); }
}
