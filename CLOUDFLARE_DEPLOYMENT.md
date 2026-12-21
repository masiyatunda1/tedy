# Cloudflare Pages deployment checks

The Pages build output is `dist/`. Deploy the latest `main` commit after running `npm run build`.
To publish APKs on Pages, set `QUNDA_RELEASE_BASE_URL` to an HTTPS directory that contains both a valid `QUNDA.apk` and its `version.json`; otherwise the build intentionally publishes no APK or download metadata.

If `https://www.masiyatunda.com/` still returns a 301/302 after deployment:

1. In **Workers & Pages → qunda-project → Deployments**, confirm the latest production deployment succeeded and its commit matches the deployed `deploymentId` in `/qunda/`.
2. In **Workers & Pages → qunda-project → Settings → Builds & deployments**, verify the build command is `npm run build` and the build output directory is `dist`.
3. In **Rules → Redirect Rules**, disable or remove any rule that redirects `/` or `www.masiyatunda.com/*` to `/qunda/`. The repository `_redirects` rule internally rewrites only `/` to `/qunda/` with status `200`; the apex-host canonical redirect in `functions/_middleware.js` is separate.
4. After confirming the correct production deployment and rules, open **Caching → Configuration → Purge Everything** and confirm the purge. This clears Cloudflare cache; browser-installed service workers may still require a hard reload or clearing site data.

The root `404.html` is intentional. Cloudflare Pages uses it for missing paths, preventing absent stylesheets, release metadata, and APKs from falling back to the root HTML with a misleading `200`.
