// Builds the course-mode link in the browser, so the code goes only into the URL fragment, which is
// never sent to any server, and opens it in a new tab with no referrer.
document.getElementById('go').addEventListener('click', (e) => {
  const b = e.currentTarget;
  const w = window.open(`${b.dataset.origin}${b.dataset.path}#${b.dataset.fragment}`, '_blank', 'noopener,noreferrer');
  if (!w) location.assign(`${b.dataset.origin}${b.dataset.path}#${b.dataset.fragment}`);
});
