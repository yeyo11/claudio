import type { Locale } from '@/i18n/index.ts';
import type { Histogram as Data } from './histogram.ts';
import { count, fill, longDay, shortDay } from './format.ts';
import { changelogText } from './text.ts';

/** The drawing's own units; the CSS scales it, never below a width where its text can be read */
const WIDTH = 720;
const PLOT = { left: 30, right: 10, top: 22, height: 120 };
const AXIS = PLOT.top + PLOT.height;
const HEIGHT = AXIS + 50;
/** Room one version's label needs, in drawing units */
const LABEL_GAP = 66;
const DATE_GAP = 64;
const DAY = 86_400_000;
/** Half the width a version's or a date's label takes: a label is kept this far inside the drawing */
const LABEL_HALF = 28;

/** Where a centred label stands so that none runs off either edge: the newest are the ones a phone sees first */
const inside = (x: number) => Math.min(WIDTH - LABEL_HALF, Math.max(LABEL_HALF, x));

/**
 * A year of releases as one bar per week, drawn as inline SVG from the numbers the changelog
 * holds. It is neutral and still on purpose: it informs, it is not what is working now. The
 * summary beside it and the table behind it carry the same numbers for a reader who cannot see
 * the bars.
 */
export function Histogram({ locale, data }: { locale: Locale; data: Data }) {
  const t = changelogText(locale);
  const { weeks, max } = data;
  if (weeks.length === 0) return null;
  const first = weeks[0];
  const last = weeks[weeks.length - 1];
  if (!first || !last) return null;

  const plotWidth = WIDTH - PLOT.left - PLOT.right;
  const pitch = plotWidth / weeks.length;
  const barWidth = Math.max(2, Math.min(pitch * 0.72, 36));
  const scale = max > 0 ? PLOT.height / max : 0;
  const slot = (index: number) => PLOT.left + index * pitch;

  // Every release is a tick at its day; a label goes on as many as fit, newest first
  // Releases of one day share its slice of the week, spread out oldest to newest so none hides another
  const ticks = weeks.flatMap((week, index) =>
    week.releases.map((release) => {
      const day = (Date.parse(`${release.date}T00:00:00Z`) - Date.parse(`${week.start}T00:00:00Z`)) / DAY;
      const sameDay = week.releases.filter((r) => r.date === release.date);
      const order = sameDay.length - 1 - sameDay.indexOf(release);
      return { version: release.version, x: slot(index) + ((day + (order + 0.5) / sameDay.length) / 7) * pitch };
    }),
  );
  const labelled = new Set<string>();
  let edge = Number.POSITIVE_INFINITY;
  for (const tick of [...ticks].sort((a, b) => b.x - a.x)) {
    if (tick.x <= edge - LABEL_GAP) {
      labelled.add(tick.version);
      edge = tick.x;
    }
  }

  const everyWeeks = Math.max(1, Math.ceil(DATE_GAP / pitch));
  const countsEverywhere = pitch >= 24;
  const busiest = weeks.reduce((best, week) => (week.entries > best.entries ? week : best), first);

  const summary = fill(t.chart.summary, {
    from: longDay(data.from, locale),
    to: longDay(data.to, locale),
    releases: count(locale, t.count.releases, data.releases),
    entries: count(locale, t.count.entries, data.entries),
    weeks: count(locale, t.count.weeks, weeks.length),
    busiest: longDay(busiest.start, locale),
    top: count(locale, t.count.entries, busiest.entries),
  });

  return (
    <section className="hist" aria-labelledby="hist-title">
      <div className="hist-figure">
        <h2 id="hist-title" className="hist-title">
          {t.chart.title}
        </h2>
        {/* A narrow screen scrolls the drawing sideways instead of shrinking its text */}
        <div className="hist-scroll" tabIndex={0} role="group" aria-label={t.chart.scroll}>
          <svg className="hist-svg" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={t.chart.label}>
            <line className="hist-base" x1={PLOT.left} x2={WIDTH - PLOT.right} y1={AXIS} y2={AXIS} />
            {/* No number at the top of the axis: the tallest bar carries its own count, the same number */}
            <text className="hist-y" x={PLOT.left - 6} y={AXIS} textAnchor="end">
              0
            </text>
            {weeks.map((week, index) => {
              const height = week.entries * scale;
              const x = slot(index) + (pitch - barWidth) / 2;
              const showCount = week.entries > 0 && (countsEverywhere || week.entries === max);
              return (
                <g key={week.start}>
                  {week.entries > 0 && <rect className="hist-bar" x={x} y={AXIS - height} width={barWidth} height={height} />}
                  {showCount && (
                    <text className="hist-count" x={x + barWidth / 2} y={AXIS - height - 5} textAnchor="middle">
                      {week.entries}
                    </text>
                  )}
                  {index % everyWeeks === 0 && (
                    <text className="hist-date" x={inside(x + barWidth / 2)} y={AXIS + 44} textAnchor="middle">
                      {shortDay(week.start, locale)}
                    </text>
                  )}
                </g>
              );
            })}
            {ticks.map((tick) => (
              <g key={tick.version}>
                <line className="hist-tick" x1={tick.x} x2={tick.x} y1={AXIS} y2={AXIS + 7} />
                {labelled.has(tick.version) && (
                  <text className="hist-version" x={inside(tick.x)} y={AXIS + 20} textAnchor="middle">
                    {tick.version}
                  </text>
                )}
              </g>
            ))}
          </svg>
        </div>
      </div>
      <div className="hist-side">
        <p>{summary}</p>
        <p className="hist-basis">{t.chart.basis}</p>
        <details className="hist-table">
          <summary>{t.chart.table}</summary>
          <div className="hist-table-scroll">
            <table>
              <caption className="cl-hidden">{t.chart.title}</caption>
              <thead>
                <tr>
                  <th scope="col">{t.chart.week}</th>
                  <th scope="col">{t.chart.entries}</th>
                  <th scope="col">{t.chart.releases}</th>
                </tr>
              </thead>
              <tbody>
                {[...weeks].reverse().map((week) => (
                  <tr key={week.start}>
                    <th scope="row">
                      <time dateTime={week.start}>{longDay(week.start, locale)}</time>
                    </th>
                    <td>{week.entries}</td>
                    <td>
                      {week.releases.map((r, i) => (
                        <span key={r.version}>
                          {i > 0 && ', '}
                          <a className="link cl-mono" href={`#v${r.version}`}>
                            {r.version}
                          </a>
                        </span>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </div>
    </section>
  );
}
