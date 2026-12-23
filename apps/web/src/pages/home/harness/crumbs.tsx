import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { useProjects } from '../../../api';
import { harnessTabPath, parseReview } from './model';

/** The project in a harness review's path, or null for any other page. */
export function harnessReviewProjectOf(pathname: string): string | null {
  const id = /^\/projects\/([^/]+)\/harnesses\/review\/?$/.exec(pathname)?.[1];
  return id === undefined ? null : decodeURIComponent(id);
}

/** "Projects / shop / Harnesses / Update", as the reference's top bar reads on the review. */
export function HarnessReviewCrumbs({ projectId, projectsLabel }: { projectId: string; projectsLabel: string }) {
  const { t } = useTranslation('harness');
  const [params] = useSearchParams();
  const project = useProjects(false).data?.find((p) => p.id === projectId);
  const review = parseReview(params);
  return (
    <>
      <Link to="/projects" className="crumb-page muted ellipsis">
        {projectsLabel}
      </Link>
      <span className="crumb-sep" aria-hidden>
        /
      </span>
      {project && (
        <>
          <span className="crumb-page muted ellipsis">{project.name}</span>
          <span className="crumb-sep" aria-hidden>
            /
          </span>
        </>
      )}
      <Link to={harnessTabPath(projectId)} className="crumb-page muted ellipsis">
        {t('crumb.harnesses')}
      </Link>
      {review && (
        <>
          <span className="crumb-sep" aria-hidden>
            /
          </span>
          <span className="crumb-page ellipsis">{t(`review.verb.${review.op}`)}</span>
        </>
      )}
    </>
  );
}
