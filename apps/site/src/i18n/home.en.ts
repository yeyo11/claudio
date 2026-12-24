/**
 * The home's links into the features page. The home's own copy stays in en.ts, where the approved
 * prototype wrote it; src/i18n/home.es.ts has the same keys.
 */
export const home = {
  /** Under each chapter of the tour, by the chapter's id */
  tourLinks: {
    chats: 'More about chats',
    orchestrations: 'More about orchestrations',
    changes: 'More about reviewing changes',
    accounts: 'More about accounts',
    schedules: 'More about schedules',
  },
  allFeatures: 'Every feature',
};

export type HomeCopy = typeof home;
