# Nightly Flush Module Architecture

This document explains the "Nightly Flush" module, which is an LLM-powered background job designed to compile daily student performance logs into high-level "Learning Gaps."

## Why is it parked?
During the initial research pilot, running a daily LLM prompt over event logs for 110 students can quickly add up in token costs (estimated $2–$5/day depending on log volume and model choice). 
Therefore, the code has been written and saved in `lib/nightly-flush.ts`, but it is intentionally **disconnected** from any automated CRON triggers to keep the platform practically free to run.

## How it Works
1. **The Query:** The `nightlyFlush` function connects to the `events` table and queries for all `question_answered` events in the last 24 hours where the student answered incorrectly.
2. **The Aggregation:** It groups the mistakes by `content_item_id` and sorts them to find the top 20 most problematic concepts for that day.
3. **The LLM Synthesis:** It feeds these raw struggle-points into Gemini and asks it to synthesize 3 high-level "Learning Gaps."
4. **The Output:** Currently, it just `console.log`s the insights.

## How to Activate It (Future Work)
When you are ready to expand this platform into a more adaptive "Second Brain" or have a budget for continuous processing, follow these steps to turn it on:

1. **Vercel Cron:** Add a `vercel.json` file to the root of the repository to define a cron schedule:
   ```json
   {
     "crons": [
       {
         "path": "/api/cron/nightly-flush",
         "schedule": "0 0 * * *"
       }
     ]
   }
   ```
2. **Create the API Route:** Create a new file at `app/api/cron/nightly-flush/route.ts` that imports and calls `nightlyFlush(courseId)`.
3. **Update the UI:** Modify the Instructor Dashboard to pull these nightly insights from the database and display them next to the course statistics.
