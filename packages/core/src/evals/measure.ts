import {
  EVAL_LIMITS,
  type EvalArmMetrics,
  type EvalDefinition,
  type EvalDifference,
  type EvalHarnessReport,
  type EvalMeanStat,
  type EvalMeasuredCase,
  type EvalMeasurement,
  type EvalRun,
  type EvalSample,
  type EvalVariant,
} from '@claudio/shared';
import { passAtK, wilsonInterval } from './metrics.ts';
import { isScored } from './score.ts';

/*
 * Two arms on the same cases (docs/plans/harnesses.md §9, docs/evals.md "Measuring a harness"). Gate
 * success is the main signal; cost, steps, turns and hook fires stand beside it. A difference is
 * named only when its 95 % interval leaves out zero and each arm has the minimum of scored samples:
 * everything else is "no measurable difference", never a win.
 */

/** 95 % */
const Z = 1.96;

export type MeasuredSample = Pick<EvalSample, 'caseId' | 'variant' | 'outcome' | 'costUsd' | 'turns' | 'steps' | 'hookFires'>;

const none = (reason: EvalDifference['reason'], delta: number | null = null, interval: EvalDifference['interval'] = null): EvalDifference => ({
  verdict: 'no-measurable-difference', delta, interval, reason,
});

const verdictOf = (delta: number, low: number, high: number): EvalDifference => {
  if (low > 0) return { verdict: 'higher', delta, interval: { low, high }, reason: null };
  if (high < 0) return { verdict: 'lower', delta, interval: { low, high }, reason: null };
  return none('within-noise', delta, { low, high });
};

/**
 * The difference of two pass rates, `other` − `base`, with Newcombe's interval (method 10: the
 * Wilson intervals of each side combined), which stays inside [-1, 1] and behaves at 0 and 1.
 */
export function rateDifference(base: { c: number; n: number }, other: { c: number; n: number }, minSamples: number = EVAL_LIMITS.measureMinSamples): EvalDifference {
  if (base.n === 0 || other.n === 0) return none('small-n');
  const p1 = base.c / base.n;
  const p2 = other.c / other.n;
  const delta = p2 - p1;
  if (base.n < minSamples || other.n < minSamples) return none('small-n', delta);
  const w1 = wilsonInterval(base.c, base.n);
  const w2 = wilsonInterval(other.c, other.n);
  const low = delta - Math.sqrt((p2 - w2.low) ** 2 + (w1.high - p1) ** 2);
  const high = delta + Math.sqrt((w2.high - p2) ** 2 + (p1 - w1.low) ** 2);
  return verdictOf(delta, low, high);
}

/** A mean with the normal 95 % interval of its standard error; no interval below two values. */
export function meanStat(values: readonly number[]): EvalMeanStat & { variance: number | null } {
  const n = values.length;
  if (n === 0) return { n, mean: null, interval: null, variance: null };
  const mean = values.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { n, mean, interval: null, variance: null };
  const variance = values.reduce((a, v) => a + (v - mean) ** 2, 0) / (n - 1);
  const margin = Z * Math.sqrt(variance / n);
  return { n, mean, interval: { low: mean - margin, high: mean + margin }, variance };
}

/** The difference of two means, `other` − `base`, with the Welch normal 95 % interval. */
export function meanDifference(base: readonly number[], other: readonly number[], minSamples: number = EVAL_LIMITS.measureMinSamples): EvalDifference {
  const a = meanStat(base);
  const b = meanStat(other);
  if (a.mean === null || b.mean === null) return none('small-n');
  const delta = b.mean - a.mean;
  if (a.n < minSamples || b.n < minSamples || a.variance === null || b.variance === null) return none('small-n', delta);
  const margin = Z * Math.sqrt(a.variance / a.n + b.variance / b.n);
  // Two arms that never vary (no hook in either, the same cost to the cent) differ exactly or not at all
  if (margin === 0) return delta === 0 ? none('within-noise', 0, { low: 0, high: 0 }) : verdictOf(delta, delta, delta);
  return verdictOf(delta, delta - margin, delta + margin);
}

const numbers = (samples: readonly MeasuredSample[], pick: (s: MeasuredSample) => number | null | undefined): number[] =>
  samples.flatMap((s) => {
    const v = pick(s);
    return typeof v === 'number' && Number.isFinite(v) ? [v] : [];
  });

const stat = (values: readonly number[]): EvalMeanStat => {
  const { n, mean, interval } = meanStat(values);
  return { n, mean, interval };
};

function armOf(variant: EvalVariant, samples: readonly MeasuredSample[]): EvalArmMetrics {
  const scored = samples.filter((s) => isScored(s.outcome));
  const c = scored.filter((s) => s.outcome === 'passed').length;
  const hooked = scored.filter((s) => (s.hookFires ?? 0) > 0);
  return {
    variant,
    n: scored.length,
    c,
    rate: scored.length === 0 ? null : c / scored.length,
    interval: wilsonInterval(c, scored.length),
    costUsd: stat(numbers(scored, (s) => s.costUsd)),
    steps: stat(numbers(scored, (s) => s.steps)),
    turns: stat(numbers(scored, (s) => s.turns)),
    hookFires: stat(numbers(scored, (s) => s.hookFires)),
    hooked: hooked.length,
    recovered: hooked.filter((s) => s.outcome === 'passed').length,
  };
}

export interface MeasureOptions {
  /** The file's k; default `EVAL_LIMITS.metricK` */
  k?: number;
  minSamples?: number;
}

/**
 * Measures `other` against `base` over the cases both scored. Overall success needs the minimum on
 * every such case and arm, so a case one arm barely ran cannot tilt it; the other metrics need it
 * over the arm's scored samples.
 */
export function measureArms(base: EvalVariant, other: EvalVariant, samples: readonly MeasuredSample[], options: MeasureOptions = {}): EvalMeasurement {
  const min = options.minSamples ?? EVAL_LIMITS.measureMinSamples;
  const kWanted = Math.max(1, Math.floor(options.k ?? EVAL_LIMITS.metricK.default));
  const ids = [...new Set(samples.map((s) => s.caseId))];
  const scoredOf = (caseId: string, variant: EvalVariant) => samples.filter((s) => s.caseId === caseId && s.variant === variant && isScored(s.outcome));
  const cases: EvalMeasuredCase[] = ids.map((caseId) => {
    const side = (variant: EvalVariant) => {
      const own = scoredOf(caseId, variant);
      const c = own.filter((s) => s.outcome === 'passed').length;
      return { n: own.length, c, passAtK: own.length === 0 ? null : passAtK(own.length, c, Math.min(kWanted, own.length)) };
    };
    const b = side(base);
    const o = side(other);
    return { caseId, base: b, other: o, success: rateDifference(b, o, min) };
  });
  const both = cases.filter((c) => c.base.n > 0 && c.other.n > 0);
  const shared = new Set(both.map((c) => c.caseId));
  const armSamples = (variant: EvalVariant) => samples.filter((s) => s.variant === variant && shared.has(s.caseId));
  const a = armOf(base, armSamples(base));
  const b = armOf(other, armSamples(other));
  const enough = both.length > 0 && both.every((c) => c.base.n >= min && c.other.n >= min);
  const success = rateDifference({ c: a.c, n: a.n }, { c: b.c, n: b.n }, 0);
  const scored = (variant: EvalVariant) => armSamples(variant).filter((s) => isScored(s.outcome));
  const metric = (pick: (s: MeasuredSample) => number | null | undefined) => meanDifference(numbers(scored(base), pick), numbers(scored(other), pick), min);
  return {
    minSamples: min,
    k: kWanted,
    base: a,
    other: b,
    difference: {
      success: enough || success.reason === 'small-n' ? success : none('small-n', success.delta),
      costUsd: metric((s) => s.costUsd),
      steps: metric((s) => s.steps),
      turns: metric((s) => s.turns),
      hookFires: metric((s) => s.hookFires),
    },
    cases,
  };
}

/** Whether a run holds the two arms a harness report reads. */
export const measuresRef = (variants: readonly EvalVariant[]): boolean => variants.includes('pinned') && variants.includes('ref');

/**
 * The report a library commits as `evals/report.json` (docs/plans/harnesses.md §8.2): the `pinned`
 * arm is the harness's absence, the `ref` arm its branch. Null for a run without both.
 */
export function harnessReport(run: EvalRun, definition: EvalDefinition = run.definition): EvalHarnessReport | null {
  if (!measuresRef(run.variants)) return null;
  const ref = run.variantInfo.find((v) => v.variant === 'ref')?.ref;
  if (!ref) return null;
  const measurement = measureArms('pinned', 'ref', run.samples, { ...(definition.k !== undefined ? { k: definition.k } : {}) });
  const success = measurement.difference.success;
  return {
    schema: 1,
    harnesses: ref.harnesses,
    run: {
      id: run.id,
      evalName: run.evalName,
      title: definition.title,
      definitionSha: run.definitionSha,
      outcome: run.outcome,
      samplesPerCase: run.samplesPerCase,
      models: [...new Set(run.samples.flatMap((s) => (s.model ? [s.model] : [])))].sort(),
      costUsd: run.costUsd,
      createdAt: run.createdAt,
      endedAt: run.endedAt,
    },
    base: { commit: ref.base },
    harness: { ref: ref.name, commit: ref.commit },
    instructions: ref.instructions,
    measurement,
    noRegression: success.reason !== 'small-n' && success.verdict !== 'lower',
  };
}
