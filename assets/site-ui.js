/* Shared site chrome reads the same published snapshot as the dashboard. */
(async () => {
  try {
    const response = await fetch('data/summary.json');
    if (!response.ok) return;
    const summary = await response.json();
    const freshness = document.getElementById('data-freshness');
    if (summary.source?.last_date && freshness) {
      freshness.textContent = `${summary.source.last_date} · fetched ${summary.source.fetched_at || 'Unavailable'}`;
    }
    for (const element of document.querySelectorAll('[data-summary]')) {
      const value = element.dataset.summary === 'p2pk' ? summary.types?.p2pk?.btc : summary[element.dataset.summary];
      if (Number.isFinite(value)) element.textContent = `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(value)} BTC`;
    }
  } catch { /* Unavailable stays visible if the published snapshot cannot load. */ }
})();
