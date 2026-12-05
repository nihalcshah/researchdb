// Collapses catalog filters on narrow screens and submits changes to the sort order.

const filters = document.querySelector('#catalog-filters');
const sort = document.querySelector('#catalog-sort');
const narrow = window.matchMedia('(max-width: 720px)');

function fitFilters() {
  filters.open = !narrow.matches;
}

fitFilters();
narrow.addEventListener('change', fitFilters);
sort.addEventListener('change', () => sort.form.requestSubmit());
