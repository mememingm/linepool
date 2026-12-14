import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Environment } from '../environment.js';
import { OwnlineForwarding } from './forwarding.js';
import { isLeaseFamily } from '../lease-family.js';

const POLL_INTERVAL_MS = 15_000;
const CLAIM_BATCH = 50;

@Injectable()
export class OwnlineForwardWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(private readonly environment: Environment, private readonly forwarding: OwnlineForwarding) {}

  onApplicationBootstrap() {
    if (!this.environment.isWorker || !isLeaseFamily(this.environment.siteId)
      || !this.environment.values.OWNLINE_FORWARD_ENABLED) return;
    this.timer = setInterval(() => this.tick(), POLL_INTERVAL_MS);
    this.timer.unref();
    this.tick();
  }

  private tick() {
    if (this.running) return;
    this.running = this.cycle().catch(() => {
      console.error('OwnLine forwarding worker cycle failed');
    }).finally(() => { this.running = undefined; });
  }

  private async cycle() {
    await this.forwarding.pollTelegramBindings().catch(() => {
      console.error('OwnLine Telegram binding poll failed');
    });
    const jobs = await this.forwarding.enqueueDue(CLAIM_BATCH);
    for (const job of jobs) {
      try {
        await this.forwarding.processClaimed(job.id, job.target_id);
      } catch {
        console.error('OwnLine forwarding job processing failed');
      }
    }
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }
}
