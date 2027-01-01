# wacz-exhibitor 🏛️
Experimental proxy and wrapper boilerplate for safely and efficiently embedding Web Archives (`.warc`, `.warc.gz`, `.wacz`) into web pages. 

This implementation:
- Wraps [Webrecorder's replayweb.page](https://replayweb.page/docs/embedding) client-side playback technology.
- Serves, proxies and [caches](https://www.nginx.com/blog/smart-efficient-byte-range-caching-nginx/) web archive files using [NGINX](https://www.nginx.com/). 
- Allows for two-way communication between the embedding website and the embedded archive using post messages.

```html
<!-- Embedding a playback of archive.wacz on https://example.com -->
<iframe
  src="https://wacz.example.com/?source=archive.wacz&url=https://what-was-archived.ext/path"
  allow="allow-scripts allow-forms allow-same-origin"
>
</iframe>
```

See also: [Live Demo](https://warcembed-demo.lil.tools), [Blog post](https://lil.law.harvard.edu/blog/2022/09/15/opportunities-and-challenges-of-client-side-playback/ "Blog post on lil.law.harvard.edu - Web Archiving: Opportunities and Challenges of Client-Side Playback")

<a href="https://tools.perma.cc"><img src="https://github.com/harvard-lil/tools.perma.cc/blob/main/perma-tools.png?raw=1" alt="Perma Tools" width="150"></a>

---

## Summary
- [Concept](#concept)
- [Trust model](#trust-model)
- [Routes](#routes)
- [Deployment](#deployment)
- [Local development](#local-development)
- [Communicating with the embedded archive](#communicating-with-the-embedded-archive)
- [Changelog](/CHANGELOG.md)

---

## Concept

### "It's a wrapper"
`wacz-exhibitor` serves an HTML document containing a pre-configured instance of [replayweb.page](https://replayweb.page/), [webrecorder's client-side web archives playback system](https://webrecorder.net/), pointing at a proxied version of the requested WARC/WACZ file. 

The playback will only start if said HTML document is embedded in a cross-origin `<iframe>` for security reasons _(XSS prevention in the context of an `<iframe>` needing both `allow-script` and `allow-same-origin`)_.  

We recommend hosting `wacz-exhibitor` on a subdomain of the embedding website to avoid third-party cookie limitations:
```
www.example.com -> Has iframes pointing at wacz.example.com
wacz.example.com -> Hosts wacz-exhibitor
```

### "It's a proxy"
`wacz-exhibitor` pulls and serves the requested archive file in the format required by `<replay-web-page>` _(right [`Content-Type`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Content-Type), support for [range requests](https://developer.mozilla.org/en-US/docs/Web/HTTP/Range_requests), CORS resolution and Content Security Policy)_.

**The requested web archive file can be sourced from either:**
- The local [`/archives/` folder](/html/archives/). This is where the server will look first.
- A remote location the server will proxy from, defined in `nginx.conf`.

[☝️ Back to summary](#summary)

---

## Trust model

An archived page contains someone else's arbitrary HTML and JavaScript code. An embedded player runs that arbitrary code in the visitor's browser. Only one thing separates that arbitrary code from the site in which it is embedded: the browser's [same-origin policy](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Same-origin_policy). Because the player lives on a different origin from the site that embeds it, the archived page's scripts cannot read or change the embedding site. This principle governs wacz-exhibitor's trust model.

### Assumptions

#### Any archive may be hostile

Archived pages run with scripts enabled on the player's own origin. The player's Content-Security-Policy allows inline scripts and `eval`, because real archived pages need them. ReplayWeb.page rewrites archived pages as it replays them, and the wacz-exhibitor player asks it to put them in a sandboxed `<iframe>`, but neither of these practices is a security boundary.

In particular, the sandbox grants `allow-scripts` and `allow-same-origin` to a frame on the player's own origin, so a script inside it can reach the rest of the player. The sandbox also disappears whenever a link includes `noSandbox`.

#### Anyone can play any archive the player can reach

The player checks only that it is inside a cross-origin `<iframe>`, not which site embeds it, and it sends no `frame-ancestors` policy. Every query parameter, `noSandbox` included, is chosen by whoever writes the link. The player can reach any of the following:

- every file in its [`/archives/` folder](/html/archives/)
- with the NGINX proxy, every path on the remote server whose name contains `.warc` or `.wacz`
- with static hosting, every file on the origins listed in the `connect-src` of its Content-Security-Policy

If an attacker can put a file in any of the above places, such as a bucket that accepts user uploads, they can run arbitrary code on the player's origin.

#### Archives that share a player share a trust level

Every archive played from one origin shares that origin's storage in a visitor's browser, including ReplayWeb.page's cache of archives the visitor has viewed. Consequently, a hostile archive can read what the visitor has loaded from other archives on the same player, as well as the `source` URLs they came from (including signed query strings). A player is only as trustworthy as the least trustworthy archive it can reach.

### What an embedding page must do

#### Give the player its own hostname

Serve nothing else from it: no application, no login, no user uploads. Anything on that origin is available to every archived page.

#### Send the Content-Security-Policy on every response

wacz-exhibitor's `nginx.conf` takes care of this for you; a static host must be configured to do it (see [Static hosting](#static-hosting)). Its `connect-src` limits which archives can be loaded and the servers from which archived scripts can fetch. It does not limit where archived pages navigate or submit forms, so an archived script can still send data to other sites.

#### Account for the parent domain the player shares with you

We recommend a subdomain such as `wacz.example.com`, because browsers that block third-party cookies may also block service workers in third-party frames, and the player cannot work without one. A subdomain is on the same site as `www.example.com` because browsers group hostnames by the registered domain (`example.com`), which has two consequences:

- Cookies set with `Domain=example.com` are sent to the player, and archived scripts can read them unless they are `HttpOnly`. Archived scripts can also set cookies for `example.com` with the same names as yours, which your server may read in place of its own. Scope cookies to the hostname that needs them by leaving out the `Domain` attribute, and prefer the `__Host-` name prefix, which a subdomain cannot set.
- Requests from the player to your site count as same-site, so `SameSite` cookies are attached to them. `SameSite` does not stop an archived page from submitting a form to your site as the visitor; use CSRF tokens.

If your site cannot meet these conditions, host the player on a separate registered domain and accept that it may not play in browsers that block third-party cookies.

#### Treat messages from the player as untrusted input

Because archived scripts run on the player's origin, they can send messages that are indistinguishable from the player's own: the same `event.origin` and `event.source`, and even a convincing `waczExhibitorHref`. Check the sender to rule out other frames, but validate the contents as you would any user input, and never insert them into your page as HTML or code.

#### Keep archives with different audiences on different players

If some archives are private and others are public or submitted by users, serve them from separate player hostnames, so that a hostile public archive cannot read a visitor's private archives.

[☝️ Back to summary](#summary)

---

## Routes

### /?source=X&url=Y

#### Role
Serves [an HTML document containing an instance of `<replay-web-page>`](/html/embed/index.html), pointing at a proxied archive file. 

Must be embedded in a cross-origin `<iframe>`, preferably on the same parent domain to avoid third-party cookie limitations.

#### Methods
`GET`, `HEAD`

#### Query parameters
| Name | Required ? | Description |
| --- | --- | --- |
| `source` | Yes | Filename of the `.warc`, `.warc.gz` or `.wacz`, or an `https:` URL. <br>A filename can contain a path; the file must either be present in the [`/archives/` folder](/html/archives/) or on the remote server defined in `nginx.conf` (or, for static hosting, `html/embed/config.js`). <br>A URL is read directly by the browser, so its server must allow CORS and range requests, and its origin must be allowed by the `connect-src` of the player's Content-Security-Policy (see [Static hosting](#static-hosting)). |
| `url` | No | Url of a page within the archive to display. | 
| `ts`| No | Timestamp of the page to retrieve. Use a UTC capture time (`YYYYMMDDHHMMSS`) or Unix milliseconds. Invalid timestamps are ignored. |
| `embed` | No | `<replay-web-page>`'s [embed mode](https://replayweb.page/docs/embedding). Can be set to `replayonly` to hide its UI. |
| `deepLink` | No | `<replay-web-page>`'s [`deepLink` mode](https://replayweb.page/docs/embedding). |
| `noSandbox` | No | If set, will remove the [`sandbox`](https://replayweb.page/docs/embedding) from the `<replay-web-page>` iframe. May be necessary for [certain playbacks](https://github.com/harvard-lil/wacz-exhibitor/issues/23); e.g., cross-browser compatible playbacks of PDFs. |

#### Examples
```html
<!-- On https://*.domain.ext: -->
<iframe
  src="https://wacz.domain.ext/?source=archive.warc.gz&url=https://what-was-archived.ext/path"
  allow="allow-scripts allow-forms allow-same-origin allow-downloads"
>
</iframe>
```

### /*.[wacz|warc|warc.gz]

### Role
Pulls, caches and serves a given `.warc`, `.warc.gz` or `.wacz` file, with full support for range requests.

Will first look for the path + file given in the local [`/archives/` folder](/html/archives/), and try to proxy it from the remote server defined in `nginx.conf`.

[☝️ Back to summary](#summary)

---

## Deployment
This project consists of a single `Dockerfile` derived from [the official NGINX Docker image](https://hub.docker.com/_/nginx), which can be deployed on any docker-compatible machine. 

### Example
The following example describes the process of deploying `wacz-exhibitor` on [fly.io](https://fly.io), a platform-as-a-service provider. 
1. `nginx.conf` needs to be edited. See comments starting with `EDIT:` in the document for instructions.
2. Install the [`flyctl`](https://fly.io/docs/hands-on/install-flyctl/) client and [sign-in](https://fly.io/docs/hands-on/sign-in/), if not already done.
3. Initialize and deploy the project by running the `flyctl launch` command _(use `flyctl deploy` for subsequent deploys)_. 
4. `wacz-exhibitor` is now live and visible on the [`fly.io` dashboard](https://fly.io/dashboard). 
5. We highly recommend setting up a **custom domain and SSL certificate**. This can be done directly from the `fly.io` dashboard. Ideally, the target domain should be a subdomain of the website on which `wacz-exhibitor` iframes are going to be embedded: for example, `www.domain.ext` embedding an `<iframe>` from `wacz.domain.ext`.

### Static hosting
The player is static files, so it can also be served without NGINX when browsers read archives directly from their own server, passed to `source` as `https:` URLs. [`scripts/build-static.sh`](/scripts/build-static.sh) builds it: `index.html` at the site root, where embedders point, and everything it loads (`index.js`, `config.js` and the ReplayWeb.page files) in a directory named for a hash of the build, plus a `_headers` file carrying the Content-Security-Policy described below and a `404.html`. Each different build is therefore served from paths no browser has cached, and its service worker gets a scope of its own; this matters because hosts that send no `Cache-Control`, as NGINX does by default, leave browsers reusing old copies for weeks. `index.html`, the one file whose URL stays the same, is sent with `Cache-Control: no-cache`, since it names the current build's directory and an earlier one may be gone. [`.github/workflows/pages.yml`](/.github/workflows/pages.yml) uses it to publish this project's own deployment to Cloudflare Pages; other sites can run it from a release tag and deploy the result themselves.

A relative `source` normally reads from the player's own origin. Without the NGINX proxy, [`html/embed/config.js`](/html/embed/config.js) can instead send it to an archive server by the end of its path, as the proxy does: with `[[".wacz", "https://my-waczs.s3.amazonaws.com"]]`, `source=dir/a.wacz?sig=…` is read from `https://my-waczs.s3.amazonaws.com/dir/a.wacz?sig=…`. An embedding site written for the proxy can then switch to static hosting without changing its `source` values. `scripts/build-static.sh` writes it from `RELATIVE_SOURCE_ORIGINS`.

The host must serve `index.html` for the directory paths `/` and `/replay-web-page/`. GitHub Pages, Cloudflare Pages and S3 website endpoints do; an S3 REST endpoint behind a CDN needs a rewrite rule. Without `/replay-web-page/index.html`, a first visit can get stuck on a blank frame (see `nginx.conf`). Other unknown paths must return 404, as NGINX does, not a single-page-app fallback page: Cloudflare Pages needs a top-level `404.html` for that.

**Important:** Unless protected by a content security policy, hosting replayweb.page this way inherently allows cross-site scripting attacks. The host must send a `Content-Security-Policy` header on every file, like the one in `nginx.conf`, with a `connect-src` listing the archive origins:

```
default-src 'self' data: 'unsafe-inline' 'unsafe-hashes' 'unsafe-eval'; connect-src 'self' data: https://my-archives.s3.amazonaws.com
```

Nothing else can effectively enforce the allowlist; without it, static hosting fails open. Archived pages run scripts on the player's origin, and the replay frame at `/replay-web-page/` accepts a `source` of its own, which ReplayWeb's service worker fetches. A check in page scripts or a `<meta>` CSP does not reach the service worker, so anyone could link to the player running an archive of their choosing. Prefer a host that serves the header with the files, such as a Cloudflare Pages or Netlify `_headers` file, so it reaches every hostname the site is served on. GitHub Pages cannot send headers at all, so is not a good fit.

[☝️ Back to summary](#summary)

---

## Local development

### Example: Running `wacz-exhibitor` locally using docker
```bash
docker build . -t wacz-exhibitor-local
docker run --rm -p 8080:8080 wacz-exhibitor-local
# wacz-exhibitor is now accessible at http://localhost:8080
```

Shortcut: `start-dev.sh`

### Development Sandbox
A minimal sandbox is available to test embedding wacz-exhibitor `<iframe>`s in webpages.

You may edit `sandbox/index.html` to make it point to a specific web archive file  and run the following command to start the sandbox:

```bash
# Assuming: wacz-exhibitor is running on port 8080 ...
bash start-sandbox.sh
# The sandbox is now accessible at http://localhost:8000
```

[☝️ Back to summary](#summary)

---

## Communicating with the embedded archive

`wacz-exhibitor` allows the embedding website to communicate with the embedded archive playback using [post messages](https://developer.mozilla.org/en-US/docs/Web/API/Window/postMessage). 
All messages coming _from_ a `wacz-exhibitor` `<iframe>` come with a `waczExhibitorHref` property, helping identify the sender.  

This feature can be used to build [interactive experiences](https://warcembed-demo.lil.tools/test8) using web archive files.

### Messages interpreted by the `wacz-exhibitor` `<iframe>`
`wacz-exhibitor` will look for the following properties in messages coming from the embedding website and react accordingly:

| Property name | Expected value | Description |
| --- | --- | --- |
| `updateUrl` | String | If provided, will replace the current `url` parameter of `<replay-web-page>`. |
| `updateTs` | Number | Set the capture time as for `ts`. Zero selects the Unix epoch. An invalid value leaves the current timestamp unchanged. |
| `getCollInfo` | Boolean | If provided, will send a post message back with `<replay-web-page>`'s `collInfo` object, containing meta information about the currently-loaded archive. |
| `getInited` | Boolean | If provided, will send a post message back with the current value of `<replay-web-page>`s `inited` property, indicating whether or not the service worker is ready. |
| `overrideElementAttribute` | [`HTMLAttributeOverride`](https://github.com/harvard-lil/wacz-exhibitor/blob/main/html/embed/index.js) | If provided, will look for the element with the specified CSS selector inside `<replay-web-page>` and if found, apply the requested HTML attribute to it. If the element is not found, will send a post message back reporting `"status": "timed out"`, along with a copy of the original message's `data`. |

### Messages hoisted from `<replay-web-page>`
`wacz-exhibitor` will forward to the embedding website every post message sent by `<replay-web-page>`'s service worker. 

The most common example is the following, which is sent during navigation within an archive:

```json
{
  "waczExhibitorHref": "https://wacz.domain.ext/?source=archive.warc.gz&url=https://what-was-archived.ext/path",
  "url": "https://what-was-archived.ext/new-path/",
  "view": "pages",
  "ts": "20220816162527"
}
```

### Example: Intercepting messages from a `wacz-exhibitor` `<iframe>`
```javascript
// Assuming: there's only 1 <iframe class="wacz-exhibitor">  
const playback = document.querySelector("iframe.wacz-exhibitor");

window.addEventListener("message", (event) => {
  // This message bears data and comes from the `wacz-exhibitor` <iframe>
  if (event?.data && event.source === playback.contentWindow) {
    console.log(event);
  }
});
```

### Example: Sending a message to a `wacz-exhibitor` `<iframe>`
```javascript
// Assuming: there's only 1 <iframe class="wacz-exhibitor">  
const playback = document.querySelector("iframe.wacz-exhibitor");
const playbackOrigin = new URL(playback.src).origin;

playback.contentWindow.postMessage(
  {"updateUrl": "https://what-was-archived.ext/new-path"},
  playbackOrigin
);
```

[☝️ Back to summary](#summary)
