import type { Brainer } from '../brainer/index.js';
import { guardBrainer, type AiCredits } from './ai-credits.js';
import type { AiPriority, AiRequest, FreeAi, FreeJob } from './free-ai.js';

export type AiModeName = 'paid' | 'free';

/**
 * Paid or free models, for the whole app. Modules get their Brainer from here, so every AI call follows the
 * admin's switch and none can reach a paid model in free mode. A call already running finishes in its own mode.
 */
export class AiMode {
  constructor(
    private readonly mode: () => Promise<AiModeName>,
    private readonly credits: AiCredits,
    readonly free: FreeAi,
  ) {}

  brainer(brainer: Brainer, priority: AiPriority): Brainer {
    return guardBrainer(brainer, async (call, capability, tier, request) => (await this.mode()) === 'free'
      ? this.free.run(brainer, capability, tier, request as AiRequest, priority)
      : this.credits.run(call));
  }

  /** Background workers ask this before they claim AI work. */
  async paused(job: FreeJob, priority: AiPriority): Promise<boolean> {
    return (await this.mode()) === 'free' ? this.free.paused(job, priority) : this.credits.paused();
  }

  /** For showing "0 credits". Free models still work then, so it is not shown in free mode. */
  async exhausted(): Promise<boolean> {
    return (await this.mode()) === 'free' ? false : this.credits.exhausted();
  }
}
