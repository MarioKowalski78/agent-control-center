# Do four roles help?

This is a proposed experiment. No live comparison results are claimed.

Compare one author and one reviewer handling the whole task with separate planning and coding pairs. Use the same two providers, pinned model versions, effort settings, permissions, time budget and starting commit. Keep a fresh copy for each run. Alternate provider assignments and run order.

1. Select at least ten representative changes before testing. Include a small bug, a multi-file change and a task where the obvious implementation passes visible tests but misses a boundary case.
2. Write acceptance tests before either run. Keep at least one test per task hidden from both teams. Give a blinded reviewer the two resulting diffs in random order.
3. Record time to an accepted patch, independent test failures, material reviewer findings, user interventions, model calls and cost or quota consumed. Keep timeouts and abandoned runs in the denominator.
4. Repeat with a simulated reviewer limit. Record time spent idle, work saved after recovery and whether the author could accidentally approve their own change. Keep these results separate from the ordinary runs.
5. Publish paired outcomes per task. Count a four-role win only when the quality or intervention benefit justifies the extra time and quota under criteria chosen before the trial.

| Task | Starting commit | Mode | Hidden tests passed | User interventions | Minutes | Model calls | Quota | Independent approval |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
