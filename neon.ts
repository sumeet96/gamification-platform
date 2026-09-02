import { defineConfig } from "@neon/config/v1";

export default defineConfig({
  preview: {
    buckets: {
      lectures: {
        access: "private",
      },
    },
    functions: {
      contentprocessor: {
        name: "PDF Content Processor AI",
        source: "neon-functions/content-processor.ts",
        env: {
          // Deliberately NOT SESSION_SECRET, which is what this used to be. That is
          // the key signing session cookies; passing it to the function meant the
          // app sent it over the network on every upload, so a single logged request
          // header would have allowed forging any student's or instructor's session.
          // The function's own credential rotates independently of student sessions.
          CONTENTPROCESSOR_TOKEN: process.env.CONTENTPROCESSOR_TOKEN!,
          // Read at neon-functions/content-processor.ts:317 to authorize the external
          // scheduler's sweep call, separately from CONTENTPROCESSOR_TOKEN so the
          // scheduler and the instructor's manual "Run sweep now" button can rotate
          // independently.
          SWEEP_TOKEN: process.env.SWEEP_TOKEN!,
          GEMINI_API_KEY: process.env.GEMINI_API_KEY!,
          // createClient('gemini', ...) (scripts/lib/llm-client.mjs) hard-errors without a model --
          // the model is configuration, never a script edit (CLAUDE.md). /boards' crossword clue
          // minting and Connections proposal both route through createClient as of increment 5, so
          // this must be declared alongside the two secrets above. Deliberately NOT DATABASE_URL or
          // the AWS_* vars -- the platform injects those (deploy output: "Utilized services:
          // Postgres, Object Storage, Functions") and the two entries above were deliberately only
          // the secrets the platform does not provide.
          GEMINI_MODEL: process.env.GEMINI_MODEL!,
        },
      },
    },
  },
});
