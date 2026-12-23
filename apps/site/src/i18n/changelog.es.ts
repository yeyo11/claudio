/** El texto de la página de novedades. Las entradas son el inglés de CHANGELOG.md, sea cual sea el idioma. */
export const changelog = {
  count: {
    entries: { one: '{n} cambio', other: '{n} cambios' },
    releases: { one: '{n} versión', other: '{n} versiones' },
    weeks: { one: '{n} semana', other: '{n} semanas' },
  },
  groups: {
    breaking: 'Cambios incompatibles',
    features: 'Funcionalidades',
    fixes: 'Correcciones',
    performance: 'Rendimiento',
    refactoring: 'Refactorización',
    docs: 'Documentación',
    build: 'Compilación y empaquetado',
  },
  release: {
    breaking: 'Incompatible',
    link: 'Enlace a {version}',
    entriesNote: 'Las entradas están escritas en inglés.',
  },
  entry: {
    pr: 'Pull request {n}',
    commit: 'Commit {sha}',
  },
  filters: {
    group: 'Mostrar',
    all: 'Todo',
    features: 'Funcionalidades',
    fixes: 'Correcciones',
    search: 'Filtrar entradas',
    placeholder: 'Palabras, un ámbito o #123',
    status: 'Mostrando {entries} en {releases}.',
    none: 'Ninguna entrada coincide con estos filtros.',
    clear: 'Quitar los filtros',
  },
  chart: {
    title: 'Cambios por semana',
    label: 'Cambios por semana, con las versiones marcadas en el eje',
    summary: 'Del {from} al {to}, {releases} trajeron {entries} en {weeks}. La semana con más cambios empezó el {busiest}, con {top}.',
    basis: 'Un cambio cuenta en la semana en que se publicó su versión. Las marcas del eje son versiones.',
    table: 'Mostrar los números en una tabla',
    week: 'Semana del',
    entries: 'Cambios',
    releases: 'Versiones',
    scroll: 'Gráfico de cambios por semana; se desplaza hacia los lados en una pantalla estrecha',
  },
  feed: {
    link: 'Feed RSS',
    title: 'Claudio: novedades',
    description: 'Todas las versiones de Claudio, con lo que trajo cada una, a partir del CHANGELOG.md del repositorio.',
    item: 'Versión {version}',
  },
};
