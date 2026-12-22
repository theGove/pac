/**
 * The connector's few static files, inline so every platform (Node, Workers) serves the same bytes
 * without file access. Served at /static/<name>.
 */

// Builds the course-mode link in the browser, so the code goes only into the URL fragment, which is
// never sent to any server, and opens it in a new tab with no referrer. (With noopener, window.open
// returns null even when the tab opened, so there is no fallback to navigating this frame: course mode
// refuses to be framed anyway.)
const launch = `document.getElementById('go').addEventListener('click', function (e) {
  var b = e.currentTarget;
  window.open(b.dataset.origin + b.dataset.path + '#' + b.dataset.fragment, '_blank', 'noopener,noreferrer');
});
`;

// Posts the Deep Linking response back to the LMS.
const autopost = `document.getElementById('autopost').submit();
`;

const css = `body { margin: 0; font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: #1d2a2e; background: #f7f9fa; }
main { max-width: 46rem; margin: 0 auto; padding: 1.5rem 1rem 3rem; }
h1 { color: #0d4f5c; font-size: 1.5rem; }
.words { font-size: 1.8rem; font-weight: 700; color: #0d4f5c; margin: .2rem 0 1rem; }
button, .button { font: inherit; padding: .5rem 1rem; border-radius: 6px; border: 1px solid #0d4f5c; background: #fff; color: #0d4f5c; cursor: pointer; text-decoration: none; display: inline-block; }
button.primary { background: #0d4f5c; color: #fff; }
button:focus-visible, a:focus-visible, input:focus-visible { outline: 3px solid #ff8a1f; outline-offset: 2px; }
.muted { color: #5b6b70; font-size: .92rem; }
table { border-collapse: collapse; width: 100%; margin: 1rem 0; font-size: .92rem; }
th, td { border-bottom: 1px solid #d5dde0; padding: .35rem .5rem; text-align: left; vertical-align: top; }
fieldset { border: 1px solid #d5dde0; border-radius: 6px; margin: 1rem 0; }
label { display: block; margin: .25rem 0; }
.ok { color: #1d7a3a; } .bad { color: #a33; }
code { font-size: .85em; }
`;

export const STATIC_FILES = {
  'launch.js': { body: launch, type: 'text/javascript' },
  'autopost.js': { body: autopost, type: 'text/javascript' },
  'connector.css': { body: css, type: 'text/css' },
};
