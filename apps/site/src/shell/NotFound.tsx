import { dictionary, type Locale, localePath } from '@/i18n/index.ts';

/** The 404 of a language: what happened and the way back */
export function NotFound({ locale }: { locale: Locale }) {
  const t = dictionary(locale);
  return (
    <article className="page page-missing">
      <header className="page-head">
        <h1>{t.pages.notFound.title}</h1>
        <p className="page-lead">{t.pages.notFound.lead}</p>
      </header>
      <p>
        <a className="btn btn-quiet" href={localePath(locale)}>
          {t.shell.home}
        </a>
      </p>
    </article>
  );
}
