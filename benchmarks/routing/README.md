# Benchmark: the traffic cop (layer 1)

Which way should a message go: a direct `answer`, a `quick_fix` by one fast specialist, `orchestrate` (planning and
several specialists), or `clarify` (one short question)? `prompts.json` holds 76 labelled messages in Swedish and
English: questions, trivial changes, medium and complex tasks, and unclear messages. The plan is
`docs/plan-tre-lager-orkestrering.md`.

```
BENCH_PRINT=1 npx vitest run apps/desktop/src/main/route-bench.test.ts
```

prints, for each classifier, how many messages got the right route, how many went a heavier or a lighter way than
they needed, how often it fell back to `orchestrate` (fail-safe), and every miss. No model is called.

Rules:

- The labels say what a careful person would choose for the message alone, with no earlier chat.
- Half the messages are `holdout`: they are measured, but never used to tune a classifier. When a classifier is
  changed to fix a miss, the miss must be in the `dev` half.
- Change a label only with a reason in the commit message, never to make a classifier look better.
