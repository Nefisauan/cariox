# CARIOX website on Cloudflare Workers

The `cariox` Worker is connected to `Nefisauan/cariox`, production branch `main`. Cloudflare builds and publishes the website from GitHub. No localhost server, local production build, or Vercel redeploy is required. Vercel's Git deployments are disabled in `vercel.json`; its previous deployment is retained as a fallback during the cutover.

| Cloudflare build setting | Value |
| --- | --- |
| Root directory | `/` |
| Production branch | `main` |
| Build command | `npm run cf:build` |
| Deploy command | `npm run cf:deploy` |
| Node / npm | Node 24 from `.nvmrc`; exact npm version from `packageManager` |

The npm pin addresses the dependency-install failure in Workers Builds with npm 10. OpenNext runs Next.js and produces `.open-next/worker.js` and the static assets referenced by `wrangler.jsonc`. The Worker name and self-reference must both match `cariox`. No paid Images or shared cache bindings are required.

The production domain is [carioxgym.com](https://carioxgym.com/). The app uses it for canonical and social URLs and permits search indexing on that hostname. The assigned Workers hostname remains available for direct checks and serves `noindex, nofollow`. If the production domain changes, update **cariox → Settings → Domains & Routes**, set the build variable `NEXT_PUBLIC_SITE_URL` to the new HTTPS origin, and rebuild.

The December 2026 removal notice names `httpscariox-smoky.vercel.app`, an incorrectly entered legacy Vercel hostname, not the gym's domain. Do not re-add that hostname as a DNS zone or attempt to change Vercel's nameservers. On December 7, the real domain used `jean.ns.cloudflare.com` and `sam.ns.cloudflare.com`, and its HTTPS homepage returned 200. A separate check found `www.carioxgym.com` returning 522. Repair that hostname in the `carioxgym.com` zone, preferably with a narrowly scoped redirect to `https://carioxgym.com` preserving paths and query strings; verify the redirect after deployment. Do not change mail records or nameservers to resolve the unrelated removal notice.

Build variables prefixed with `NEXT_PUBLIC_` are compiled into the browser code. Add private runtime values as Cloudflare Worker secrets; never set Resend keys or recipient addresses on the website Worker. The independent trial Worker and D1, email, CMS, and tracking activation steps are in [LAUNCH_SETUP.md](./LAUNCH_SETUP.md). Domain connection does not open trial submissions by itself.

References: [Workers Builds configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/), [npm lockfile troubleshooting](https://developers.cloudflare.com/workers/ci-cd/builds/troubleshoot/), and [OpenNext deployment](https://opennext.js.org/cloudflare/howtos/dev-deploy).
