## Summary: "Cuando la CI se convirtió en un cuello de botella" (Mercadona Tech)

**Access:** The article body loaded without a login. Only a cookie banner and LinkedIn navigation were in the way. The text is in Spanish, and the summary below is my translation. Author: Juan Sebastián Parada Celis, Backend Engineer at Mercadona Tech. The article credits the staff engineering team as well. The page shows a publish date of Dec 16, 2026.

**URL read:** https://www.linkedin.com/pulse/cuando-la-ci-se-convirti%C3%B3-en-un-cuello-de-botella-mercadonatech-icqae/

### The problem
- The author went to code.talks (Hamburg) and heard Randy Shoup on how eBay removed its build, test and PR-validation bottlenecks. He recognised the same bottlenecks in his own team.
- Three e-commerce teams share one repository, so their PRs collide. Since September, Claude Code has written most of the code. The team merges 80 to 180 PRs a week, not counting Dependabot, and about 90% of them carry Claude Code's signature.
- The CI pipeline had not changed since engineers wrote PRs by hand. It was a single job with a median of about 7 minutes and a p95 of almost 10.
- Each PR ran CI 3 to 5 times a week. That was tens of CI hours a week during which the agent could only wait. Flaky tests stopped being an occasional annoyance that someone fixed with a re-run.

### Industry context cited
- DORA 2025: AI acts as an amplifier, so a slow or unreliable CI shows up on every PR.
- Factory and Differ agent-readiness checklists require fast CI.
- Atlassian attributes up to 21% of master build failures in its Jira Frontend repo to flaky tests.
- Gloaguen et al. (ETH Zurich): a long AGENTS.md raises cost by about 20% without improving success. OpenAI uses one of about 100 lines as an index.
- Borg et al.: unhealthy code has about 30% more defect risk when AI refactors it.
- Vercel requires a human in every merge of its software factory.

### What they changed
The article groups the changes by area:
- **Parallelism:** split the single job into two, one for static checks and one for tests. Removed the jobs that only aggregated results. Split tests into 3 shards with **pytest-split**. The author says this gave the biggest time gain.
- **Determinism:** a flaky-test plan fixed 13 root causes in about 32 PRs, with no retries, no skips and no quarantine.
- **Image and cache:** a shared CI image, dependencies locked with **uv**, and a cache that is only warmed from the main branch.
- **Dead time in tests:** some tests waited real seconds on an external service or froze the clock unnecessarily. They simulated that service and removed 125 clock freezes that added nothing.
- **Fewer runs for nothing:** an automerge queue, grouped Dependabot updates, no CI on changes that do not touch code, and removal of automatic AI review.
- **Minimal context:** a 68-line CLAUDE.md that points the agent to the right convention for the code it touches.
- **Agent environment:** a dedicated Docker environment per git worktree, and skills to query logs, metrics and errors.
- **Static validation:** linter, type checks, Django checks and migrations in CI, plus fitness tests that guard architecture.

**Flaky-test method:** they started from 1,887 historical runs, 88 of which had at least one failed attempt. They reproduced each cause on the main branch by forcing the trigger (clock, row order, sequences, random values). Each fix was checked in three steps, the last one with a mutation of the code under test. The author notes that without this check, the sharding would have brought in more flaky tests, because changing each test's neighbours is exactly what triggered several of the causes.

### Numbers reported
- Median CI time: about 7 min down to about 3 min.
- Slow runs (p95): almost 10 min down to about 5 min.
- Retries: from about 5% of runs to none.
- Cancelled runs: from one in three or four down to one in ten.
- Runs per PR: about a third fewer. The author calls this noisy and says it needs a few weeks of tracking before drawing conclusions.
- The split and sharding took two days to roll out.
- The data came from CI run history and merged PRs on GitHub, 31 Aug to 6 Nov 2026, plus the internal flaky-test plan.

### Trade-offs and caveats
- The author says the context and environment work started in September, but CI took two more months to catch up. Speed and reliability of feedback mattered most, and they came last.
- The "fewer runs" figure is noisy. It needs more time before it can be trusted.
- Removing automatic AI review and keeping a human in every merge are deliberate choices. The article gives no numbers on what was lost.
- Keeping CLAUDE.md short is a deliberate limit. The author treats it as an index, not a manual.

### Conclusions and lessons
- Measure first: CI duration, runs per PR, retry rate and time to merge. Without these numbers the problem took a long time to see.
- Set a CI time budget (the example given is 5 min median), and treat exceeding it as a bug.
- Fix flaky tests at the source. No retries or skips that hide them.
- If the same issue is corrected twice in review, turn it into a convention or a fitness test.
- Keep CLAUDE.md a short index.

### Techniques not mentioned
The article does not mention **merge queues in the batching sense** (it has an automerge queue), **test selection** (no affected-tests or impact analysis), or **trunk-based development** as a named practice. It also does not discuss batching of PRs.
