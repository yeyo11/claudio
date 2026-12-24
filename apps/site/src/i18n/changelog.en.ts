/** The changelog page's copy. The entries themselves are CHANGELOG.md's English, whatever the language. */
export const changelog = {
  /** One form per plural category an English count needs; `{n}` is the number */
  count: {
    entries: { one: '{n} entry', other: '{n} entries' },
    releases: { one: '{n} release', other: '{n} releases' },
    weeks: { one: '{n} week', other: '{n} weeks' },
  },
  groups: {
    breaking: 'Breaking changes',
    features: 'Features',
    fixes: 'Bug fixes',
    performance: 'Performance',
    refactoring: 'Refactoring',
    docs: 'Documentation',
    build: 'Build and packaging',
  },
  release: {
    breaking: 'Breaking',
    link: 'Link to {version}',
    entriesNote: 'The entries are written in English.',
  },
  entry: {
    pr: 'Pull request {n}',
    commit: 'Commit {sha}',
  },
  filters: {
    group: 'Show',
    all: 'All',
    features: 'Features',
    fixes: 'Bug fixes',
    search: 'Filter entries',
    placeholder: 'Words, a scope or #123',
    /** Said after every change of the filters; {entries} and {releases} are counts as above */
    status: 'Showing {entries} in {releases}.',
    none: 'No entry matches these filters.',
    clear: 'Clear the filters',
  },
  chart: {
    title: 'Entries per week',
    label: 'Entries per week, with the release versions marked on the axis',
    /** {from} and {to} are days, {releases}, {entries} and {weeks} counts, {busiest} the day a week began */
    summary: 'From {from} to {to}, {releases} brought {entries} over {weeks}. The busiest week began on {busiest}, with {top}.',
    basis: 'An entry counts in the week its release was published. Ticks on the axis are releases.',
    table: 'Show the numbers as a table',
    week: 'Week of',
    entries: 'Entries',
    releases: 'Releases',
    scroll: 'Entries per week chart; it scrolls sideways on a narrow screen',
  },
  feed: {
    link: 'RSS feed',
    title: 'Claudio: changelog',
    description: 'Every release of Claudio, with what it brought, from the repository’s CHANGELOG.md.',
    item: 'Release {version}',
  },
};
