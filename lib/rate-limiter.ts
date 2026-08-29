export class RateLimiter {
  private timestamps: number[] = [];
  private tokenCounts: { time: number, tokens: number }[] = [];
  private maxRpm: number;
  private maxTpm: number;

  constructor(maxRpm: number, maxTpm: number) {
    this.maxRpm = maxRpm;
    this.maxTpm = maxTpm;
  }

  async wait(tokens: number) {
    while (true) {
      const now = Date.now();
      // Remove events older than 60 seconds
      this.timestamps = this.timestamps.filter(t => now - t < 60000);
      this.tokenCounts = this.tokenCounts.filter(t => now - t.time < 60000);
      
      const currentTokens = this.tokenCounts.reduce((sum, t) => sum + t.tokens, 0);
      
      // Check if we can proceed
      if (this.timestamps.length < this.maxRpm && currentTokens + tokens <= this.maxTpm) {
        this.timestamps.push(now);
        this.tokenCounts.push({ time: now, tokens });
        return;
      }
      
      // Wait a bit before checking again
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
}
