# Project website

The project site is published at <https://plicerin.github.io/freecode/>.

## Edit and preview

`site/` contains plain HTML, CSS, JavaScript, and the Bubo SVG. No package install or build step is needed. Keep site feature claims aligned with code published on the default branch; npm releases may lag behind it. The terminal session is labeled as illustrative.

From the repository root, preview with:

```sh
python -m http.server 4173 --bind 127.0.0.1
```

Open <http://127.0.0.1:4173/site/>. Relative asset URLs work both here and under GitHub Pages' `/freecode/` project path.

Check desktop and narrow mobile widths, keyboard focus, installation tabs (arrow keys/Home/End), and copy buttons. The npm instructions remain available without JavaScript. With JavaScript disabled, a quick-start link supplies the other installation options. Reduced-motion preferences disable the cursor animation and smooth scrolling. Clipboard access requires a secure context or localhost; failure displays instructions for manual copying.

The site has no analytics, tracking scripts, cookies, forms, or API calls. Google Fonts supplies Manrope and IBM Plex Mono, so a browser may make requests to Google's font services; fallback fonts work if those requests fail. The content security policy allows local scripts/assets and those font services only.

## Deployment

The repository's Pages publishing source is **GitHub Actions**. `.github/workflows/pages.yml` deploys changes to `site/**` from `main`; it also supports manual dispatch. Official actions are pinned to commit SHAs. Only `site/` is uploaded, so source, local settings, and the rest of the repository are excluded from the website artifact.

The build job has read-only contents access. The deployment job has `pages: write` and `id-token: write`, and uses the `github-pages` environment. Keep deployment restricted to the default branch. No personal token or repository secret is needed by the workflow.

To redeploy, use the **Deploy GitHub Pages** workflow's **Run workflow** action. Inspect the deployment URL and verify the homepage, CSS, JavaScript, and favicon return successfully. If a future custom domain is added, update the canonical URL and Open Graph URL in `site/index.html` as well.
