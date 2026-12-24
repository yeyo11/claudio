import { type Locale, REPO_URL } from '@/i18n/index.ts';
import { fill, formatDay, guidesCopy, intlLocale } from './copy.ts';
import type { DiscussionsResult } from './discussions.ts';

/**
 * GitHub Discussions inside the page, as plain links the build wrote: the latest ones when the build
 * could read them, the way to Discussions and Issues when `linkDiscussions` (discussionsOn) says
 * Discussions is there, and otherwise the way to Issues alone.
 */
export function Community({ locale, result, linkDiscussions }: { locale: Locale; result: DiscussionsResult; linkDiscussions: boolean }) {
  const copy = guidesCopy(locale).bestPractices.community;
  const plural = new Intl.PluralRules(intlLocale(locale));
  const count = new Intl.NumberFormat(intlLocale(locale));
  const discussions = result.state === 'ok' ? result.discussions : [];
  return (
    <section className="practice community" aria-labelledby="community">
      <h2 id="community">{copy.title}</h2>
      <p>{linkDiscussions ? copy.lead : copy.leadIssues}</p>
      {!linkDiscussions ? (
        <p className="practice-links">
          <a href={`${REPO_URL}/issues`} className="link" rel="noopener">
            {copy.askIssue}
          </a>
        </p>
      ) : discussions.length > 0 ? (
        <>
          <h3>{copy.latest}</h3>
          <ul className="discussions">
            {discussions.map((d) => (
              <li key={d.url}>
                <a href={d.url} className="link" rel="noopener">
                  {d.title}
                </a>
                <p className="discussion-meta">
                  {[
                    d.category,
                    d.author ? fill(copy.by, { author: d.author }) : '',
                    fill(plural.select(d.comments) === 'one' ? copy.comments.one : copy.comments.other, { count: count.format(d.comments) }),
                    fill(copy.updated, { date: formatDay(d.updatedAt, locale) }),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </li>
            ))}
          </ul>
          <p className="practice-links">
            <a href={`${REPO_URL}/discussions`} className="link" rel="noopener">
              {copy.all}
            </a>
            <a href={`${REPO_URL}/issues`} className="link" rel="noopener">
              {copy.issues}
            </a>
          </p>
        </>
      ) : (
        <>
          <p>{copy.none}</p>
          <p className="practice-links">
            <a href={`${REPO_URL}/discussions`} className="link" rel="noopener">
              {copy.discussionsLink}
            </a>
            <a href={`${REPO_URL}/issues`} className="link" rel="noopener">
              {copy.issuesLink}
            </a>
          </p>
        </>
      )}
    </section>
  );
}
