import type { Brain, BrainReply, ChatRequest, ChatUsage } from '../../src/brain/types.js';

export class FakeBrain implements Brain {
  calls: ChatRequest[] = [];
  /** Respuestas preparadas; se consumen en orden antes de usar `text`. */
  replies: BrainReply[] = [];
  text: string;
  usage: ChatUsage;
  healthy = true;
  error?: Error;

  constructor(text = 'Hola, soy KaraKord.', usage: ChatUsage = { promptTokens: 12, completionTokens: 6, totalTokens: 18 }) {
    this.text = text;
    this.usage = usage;
  }

  private nextReply(streamed: boolean): BrainReply | null {
    const next = this.replies.shift();
    if (!next) return null;
    return { ...next, streamed };
  }

  async chat(request: ChatRequest): Promise<BrainReply> {
    this.calls.push(request);
    if (this.error) throw this.error;
    const prepared = this.nextReply(false);
    if (prepared) return prepared;
    return {
      text: this.text,
      usage: this.usage,
      latencyMs: 12,
      model: 'openclaw/karakord',
      streamed: false,
    };
  }

  async stream(request: ChatRequest, onToken: (token: string) => void): Promise<BrainReply> {
    this.calls.push(request);
    if (this.error) throw this.error;
    const prepared = this.nextReply(true);
    if (prepared) {
      if (prepared.text) onToken(prepared.text);
      return prepared;
    }
    onToken(this.text);
    return {
      text: this.text,
      usage: this.usage,
      latencyMs: 9,
      model: 'openclaw/karakord',
      streamed: true,
    };
  }

  async health(): Promise<boolean> {
    return this.healthy;
  }
}
